/**
 * The account, and keeping its copy on the server equal to this device
 * (docs/design/accounts-and-sync.md). The device is the original: nothing here
 * is needed to play, and a sync that fails is tried again later.
 *
 * What to send is found by comparing, not by marking: a finished match whose
 * `updatedAt` the server has not seen. Deletions are never found that way.
 * Only one the player asked for is sent, so a browser that lost its storage
 * cannot empty the account.
 */

import type { Account, AccountRefusal, CodeUsed, People, Rule, SyncPage } from '@treblewise/core';

import { withIds } from '../online/copy.js';
import { deleteMatch, deleteProfile, getMatch, listMatches, listProfiles, loadSettings, mergeIn, putProfile, replaceIds, saveSetting, type Profile } from '../storage/db.js';
import type { AccountRecord, StoredMatch } from '../storage/types.js';
import type { Slice } from '../store/slice.js';
import { fromWire, localId, serverId, toWire } from './wire.js';

export type SyncTrouble = 'offline' | Extract<AccountRefusal, 'signed_out' | 'full' | 'later'>;

export interface AccountState {
  /** Signed in and set up on this device; null when not. */
  account: AccountRecord | null;
  /** Signed in, but this device has not said yet who is who. */
  setup: Setup | null;
  syncing: boolean;
  /** Why the last sync stopped. */
  trouble: SyncTrouble | null;
  lastSync: number | null;
}

export interface Setup {
  account: Account;
  /** The players of the account, from its other devices. */
  players: { id: string; name: string }[];
  /** Players of this device with the name of one of the account's: the same person? */
  twins: { local: Profile; remote: { id: string; name: string } }[];
}

export const NO_ACCOUNT: AccountState = { account: null, setup: null, syncing: false, trouble: null, lastSync: null };

export interface AccountDeps {
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** Stored matches or players changed. */
  changed(): Promise<unknown>;
}

const isRandom = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

class Refused extends Error {
  constructor(readonly why: AccountRefusal | 'offline') {
    super(why);
  }
}

export function createAccount(state: Slice<AccountState>, deps: AccountDeps) {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await deps.fetch(path, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
    } catch {
      throw new Refused('offline');
    }
    const answer = (await response.json().catch(() => null)) as (T & { error?: AccountRefusal }) | null;
    if (!response.ok || !answer) throw new Refused(answer?.error ?? 'offline');
    return answer;
  }

  const keep = async (account: AccountRecord | null) => {
    state.set({ account });
    await saveSetting('account', account);
  };

  /** One at a time, in every tab: two at once would each write their own record. */
  let queue: Promise<unknown> = Promise.resolve();
  function alone<T>(work: () => Promise<T>): Promise<T> {
    const locked = () => (typeof navigator !== 'undefined' && navigator.locks ? (navigator.locks.request('treblewise-account', work) as Promise<T>) : work());
    const next = queue.then(locked, locked);
    queue = next.catch(() => undefined);
    return next;
  }
  /** The record as it is now: another tab may have changed it. */
  const record = async () => {
    const { account } = await loadSettings();
    state.set({ account });
    return account;
  };

  /**
   * Players whose id is still their name get a random one, or the id of the
   * same person in the account. Two different Marcos must not become one.
   */
  async function newIds(chosen: Record<string, string> = {}): Promise<Record<string, string>> {
    const [matches, profiles, { replacedIds }] = await Promise.all([listMatches(), listProfiles(), loadSettings()]);
    const people = matches.map(({ config }) => config.players.filter(({ temporary }) => !temporary).map(({ id }) => id));
    const ids: Record<string, string> = {};
    for (const id of new Set([...profiles.map((profile) => profile.id), ...people.flat()])) {
      const to = Object.hasOwn(chosen, id) ? chosen[id]! : isRandom(id) ? id : Object.hasOwn(replacedIds, id) ? replacedIds[id]! : crypto.randomUUID();
      // One person cannot hold two places in a match, nor two players become one.
      const clash = Object.values(ids).includes(to) || people.some((there) => there.includes(id) && there.includes(to));
      if (to === id) continue;
      ids[id] = clash ? crypto.randomUUID() : to;
    }
    if (Object.keys(ids).length) {
      await replaceIds(ids, withIds);
      await deps.changed();
    }
    return ids;
  }

  async function pull(mine: AccountRecord): Promise<void> {
    for (let more = true; more; ) {
      const page = await call<SyncPage>('GET', `/api/sync?since=${mine.since}`);
      const profiles = new Map((await listProfiles()).map((profile) => [profile.id, profile]));
      for (const { id, name, deleted } of page.players) {
        const here = profiles.get(id);
        // Renamed here since: this device's name goes to the server instead.
        const untouched = !here || here.name === mine.players[id];
        if (deleted) {
          if (here && untouched) await deleteProfile(id);
          delete mine.players[id];
        } else {
          if (!mine.gone.players.includes(id) && untouched) await putProfile(here ? { ...here, name } : { id, name, createdAt: Date.now(), lastPlayedAt: null });
          mine.players[id] = name;
        }
      }
      for (const match of page.matches) {
        const here = await getMatch(localId(match.id));
        if (match.deleted) {
          // Corrected here since: it stays, and goes back up.
          if (here && here.updatedAt === mine.matches[here.id]) await deleteMatch(here.id);
          delete mine.matches[localId(match.id)];
          continue;
        }
        const arrived = await fromWire(match.id, match, mine.playerId, here);
        if (!arrived) continue;
        if (!mine.gone.matches.includes(match.id)) await mergeIn([arrived], []);
        mine.matches[arrived.id] = arrived.updatedAt;
      }
      mine.since = page.seq;
      more = page.more;
      await keep({ ...mine });
      if (page.players.length || page.matches.length) await deps.changed();
    }
  }

  async function push(mine: AccountRecord): Promise<void> {
    /** Done, and if nothing else happened in between, seen: it need not come back down. */
    const done = async ({ seq }: { seq?: number }) => {
      if (seq === mine.since + 1) mine.since = seq;
      await keep({ ...mine });
    };
    for (const kind of ['matches', 'players'] as const) {
      for (const id of [...mine.gone[kind]]) {
        const answer = await call<{ seq?: number }>('DELETE', `/api/${kind}/${encodeURIComponent(id)}`);
        mine.gone = { ...mine.gone, [kind]: mine.gone[kind].filter((one) => one !== id) };
        await done(answer);
      }
    }
    // Another account on this device scored it, or it cannot be sent: it stays here, and the others go on.
    const send = (path: string, body: object) =>
      call<{ seq?: number }>('PUT', path, body).catch((error: unknown) => {
        if (error instanceof Refused && (error.why === 'not_yours' || error.why === 'bad_request')) return {};
        throw error;
      });
    for (const { id, name } of await listProfiles()) {
      if (mine.players[id] === name) continue;
      const answer = await send(`/api/players/${id}`, { name });
      mine.players[id] = name;
      await done(answer);
    }
    for (const match of await listMatches()) {
      if (!match.finished || mine.matches[match.id] === match.updatedAt) continue;
      const answer = await send(`/api/matches/${encodeURIComponent(serverId(match, mine.id))}`, await toWire(match));
      mine.matches[match.id] = match.updatedAt;
      await done(answer);
    }
  }

  /** After a sync that stopped: again in a minute, then two, up to an hour. */
  let wait = 60_000;
  let again: ReturnType<typeof setTimeout> | undefined;

  async function run(): Promise<void> {
    clearTimeout(again);
    const mine = await record();
    if (!mine) return;
    state.set({ syncing: true });
    try {
      // Someone else may have signed in on this browser: nothing of theirs and mine may mix.
      const { id, name, colour, hidden } = await call<Account>('GET', '/api/account');
      if (id !== mine.id) throw new Refused('signed_out');
      mine.name = name ?? mine.name;
      mine.colour = colour;
      mine.hidden = hidden;
      await newIds();
      await pull(mine);
      mine.people = await call<People>('GET', '/api/people');
      await keep({ ...mine });
      await push(mine);
      state.set({ trouble: null, lastSync: Date.now() });
      wait = 60_000;
    } catch (error) {
      const why = error instanceof Refused ? error.why : null;
      if (!why) console.warn('[treblewise] sync:', error);
      const trouble = why === 'signed_out' || why === 'full' || why === 'later' ? why : 'offline';
      state.set({ trouble });
      if (trouble === 'signed_out' || trouble === 'full') return;
      again = setTimeout(() => void sync(), wait);
      wait = Math.min(wait * 2, 3_600_000);
    } finally {
      state.set({ syncing: false });
    }
  }

  const sync = () => alone(run);

  /** Something was deleted by the player: the account is told, now or later. */
  const forget = (kind: 'matches' | 'players', id: string, onServer: (account: string) => string = () => id) =>
    alone(async () => {
      const mine = await record();
      if (!mine || !Object.hasOwn(mine[kind], id)) return;
      delete mine[kind][id];
      await keep({ ...mine, gone: { ...mine.gone, [kind]: [...mine.gone[kind], onServer(mine.id)] } });
    }).then(sync);

  const readPeople = () =>
    alone(async () => {
      const mine = await record();
      if (mine) await keep({ ...mine, people: await call<People>('GET', '/api/people') });
    });
  /** Does it, then shows how things stand; null when it was refused or could not be asked. */
  async function told<T>(method: string, path: string, body?: object): Promise<T | null> {
    try {
      const said = await call<T>(method, path, body);
      await readPeople().catch(() => undefined); // it is done all the same
      void sync();
      return said;
    } catch {
      return null;
    }
  }

  return {
    sync,
    readPeople: () => readPeople().catch(() => undefined),
    /** A code to give: with a player, for their past and future matches; without, to be linked in someone's list. */
    makeCode: async (playerId?: string) => (await told<{ code: string }>('POST', '/api/codes', { playerId }))?.code ?? null,
    useCode: (code: string, playerId?: string) => told<CodeUsed>('POST', `/api/codes/${encodeURIComponent(code)}`, { playerId }),
    /** `say`: what becomes of the matches that wait. `playerId`: who they are in my list. */
    setRule: (id: string, body: { rule: Rule; say?: 'accept' | 'refuse'; playerId?: string }) => told('PUT', `/api/people/${id}`, body),
    /** Not friends, or not any more. */
    part: (id: string) => told('DELETE', `/api/people/${id}`),
    /** My name, the colour of my flight, or whether friends see me online; false when the server could not be told. */
    change: (what: { name?: string; colour?: number; hidden?: boolean }) =>
      alone(async () => {
        const mine = await record();
        if (!mine) return false;
        const next = { ...mine, ...what };
        try {
          await call('PUT', '/api/account', { name: next.name, playerId: next.playerId, colour: what.colour, hidden: what.hidden });
        } catch {
          return false;
        }
        await keep(next);
        return true;
      }),
    recall: async () => {
      if (await record()) await sync();
    },
    forgetMatch: (match: StoredMatch) => forget('matches', match.id, (account) => serverId(match, account)),
    forgetPlayer: (id: string) => forget('players', id),

    /** On the account screen: who is signed in, and whether this device still has to say who is who. */
    async open(): Promise<void> {
      const here = await record();
      try {
        const account = await call<Account>('GET', '/api/account');
        if (here?.id === account.id) {
          state.set({ setup: null });
          return await sync();
        }
        const { players } = await call<SyncPage>('GET', '/api/sync?since=0');
        const known = players.filter(({ deleted }) => !deleted).map(({ id, name }) => ({ id, name }));
        const twins = (await listProfiles()).flatMap((local) => {
          const remote = known.find(({ id, name }) => id !== local.id && sameName(name, local.name));
          return remote && !known.some(({ id }) => id === local.id) ? [{ local, remote }] : [];
        });
        await keep(null);
        state.set({ setup: { account, players: known, twins }, trouble: null });
      } catch (error) {
        const why = error instanceof Refused ? error.why : 'offline';
        state.set({ setup: null, trouble: why === 'signed_out' ? (here ? 'signed_out' : null) : why === 'later' ? 'later' : 'offline' });
      }
    },

    /**
     * Who is who on this device: `me` is a player here or in the account, or a
     * new name; `same` holds the twins that are one person, by their id here.
     */
    finish(me: { id: string } | { name: string }, same: readonly string[]): Promise<void> {
      return alone(async () => {
        const { setup } = state.get();
        if (!setup) return;
        const { account, twins, players } = setup;
        const ids = await newIds(Object.fromEntries(twins.filter(({ local }) => same.includes(local.id)).map(({ local, remote }) => [local.id, remote.id])));
        const [profiles, { replacedIds }] = await Promise.all([listProfiles(), loadSettings()]);
        const added: Profile | null = 'name' in me ? { id: crypto.randomUUID(), name: me.name.trim() || 'Player', createdAt: Date.now(), lastPlayedAt: null } : null;
        // A first try that was cut has already changed the ids that the screen shows.
        const idOf = (id: string) => ids[id] ?? replacedIds[id] ?? id;
        const mine = added ?? [...profiles, ...players].find((one) => one.id === idOf((me as { id: string }).id))!;
        try {
          await call('PUT', '/api/account', { name: mine.name, playerId: mine.id });
        } catch (error) {
          state.set({ trouble: error instanceof Refused && error.why === 'later' ? 'later' : 'offline' });
          return; // asked again next time; the new ids stay, and do no harm
        }
        if (added) await putProfile(added);
        await keep({ id: account.id, email: account.email, name: mine.name, playerId: mine.id, since: 0, matches: {}, players: {}, gone: { matches: [], players: [] } });
        state.set({ setup: null });
      }).then(sync);
    },

    /** The device keeps its matches and players. False when the server could not be asked: only it can end the session. */
    signOut: () =>
      alone(async () => {
        try {
          await call('POST', '/auth/logout');
        } catch (error) {
          if (!(error instanceof Refused) || error.why !== 'signed_out') return false;
        }
        await keep(null);
        state.set({ ...NO_ACCOUNT });
        return true;
      }),

    /** Erases the account and its copy; false when the server could not be asked. This device keeps its own. */
    erase: () =>
      alone(async () => {
        try {
          await call('DELETE', '/api/account');
        } catch {
          return false;
        }
        await keep(null);
        state.set({ ...NO_ACCOUNT });
        return true;
      }),
  };
}
