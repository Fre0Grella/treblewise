import { hit, type GameConfig, type MatchEvent } from '@treblewise/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoredMatch } from '@/storage/types.js';

/** The real server on a real SQLite. Not imported by name: the API is another project to the type checker. */
const API = '../../../api';
interface Server {
  signIn(request: Request, env: object): Promise<Response>;
  accountRoute(request: Request, env: object): Promise<Response>;
}
let server: Server;
let env: { DB: { prepare(sql: string): { all<T>(): Promise<{ results: T[] }> } } };

const HOME = 'https://treblewise.pages.dev';
const dart = (id: string, sector = 20): MatchEvent => ({ type: 'dart.thrown', id, ts: 5, hit: hit(sector, 'treble'), source: 'auto', pos: { x: 0, y: 103 }, frameRef: `photo-${id}` });
const match = (id: string, players: GameConfig['players'], over: Partial<StoredMatch> = {}): StoredMatch => ({
  id,
  createdAt: 1,
  updatedAt: 10,
  finished: true,
  events: [dart('d'), { type: 'match.ended', id: 'e', ts: 6 }],
  config: { startScore: 501, inRule: 'straight', outRule: 'double', legsPerSet: 1, setsToWin: 1, players },
  ...over,
});
const MARCO = { id: 'marco', name: 'Marco' };
const LUCA = { id: 'luca', name: 'Luca' };

/** A device of its own: its own storage, signed in to `sub`'s account when it asks. */
async function device() {
  vi.resetModules();
  const [db, sync, backup] = await Promise.all([import('@/storage/db.js'), import('@/account/sync.js'), import('@/storage/backup.js')]);
  let state = sync.NO_ACCOUNT;
  let cookie = '';
  const it = {
    db,
    backup,
    /** Set to cut the connection after so many requests. */
    requests: Infinity,
    get state() {
      return state;
    },
    account: sync.createAccount(
      { get: () => state, set: (change) => void (state = { ...state, ...change }) },
      {
        changed: async () => undefined,
        async fetch(path, init) {
          if (it.requests-- <= 0) throw new TypeError('offline');
          return server.accountRoute(new Request(HOME + path, { ...init, headers: { ...(init?.headers as Record<string, string>), cookie } }), env);
        },
      },
    ),
    async signIn(sub: string) {
      vi.stubGlobal('fetch', async () => Response.json({ id_token: `h.${btoa(JSON.stringify({ aud: 'us', sub, email: `${sub}@example.com` }))}.s` }));
      const cookies = (response: Response) => response.headers.getSetCookie().map((one) => one.split(';')[0]).join('; ');
      const asked = await server.signIn(new Request(`${HOME}/auth/google`), env);
      const state = new URL(asked.headers.get('location')!).searchParams.get('state');
      cookie = cookies(await server.signIn(new Request(`${HOME}/auth/google?code=c&state=${state}`, { headers: { cookie: cookies(asked) } }), env));
      await it.account.open();
    },
    ids: async () => Object.fromEntries((await db.listProfiles()).map(({ name, id }) => [name, id])),
    /** Each match, with who played it by name: what the statistics are made of. */
    async seen() {
      const profiles = await db.listProfiles();
      return (await db.listMatches())
        .map(({ id, updatedAt, config, events }) => ({ id, updatedAt, darts: events.length, who: config.players.map((one) => (one.temporary ? `(${one.name})` : (profiles.find((profile) => profile.id === one.id)?.name ?? 'nobody'))).join() }))
        .sort((a, b) => a.id.localeCompare(b.id));
    },
  };
  return it;
}
const profile = (one: { id: string; name: string }) => ({ ...one, createdAt: 1, lastPlayedAt: null });

describe('the account', () => {
  async function freshServer() {
    const { database } = (await import(/* @vite-ignore */ `${API}/tests/database.ts`)) as { database: () => typeof env.DB };
    server = (await import(/* @vite-ignore */ `${API}/src/accounts.ts`)) as Server;
    env = { DB: database(), GOOGLE_CLIENT_ID: 'us', GOOGLE_CLIENT_SECRET: 's', SYNC: { limit: async () => ({ success: true }) } } as typeof env;
  }
  beforeEach(freshServer);
  afterEach(() => vi.unstubAllGlobals());

  async function phoneWithHistory() {
    const phone = await device();
    await phone.db.putProfile(profile(MARCO));
    await phone.db.putProfile(profile(LUCA));
    await phone.db.putMatch(match('a', [MARCO, LUCA]));
    await phone.db.putMatch(match('b', [MARCO, { id: 'guest-x', name: 'Anna Rossi', temporary: true }]));
    await phone.db.putMatch(match('live', [MARCO], { finished: false }));
    return phone;
  }

  it('brings the whole history to a second device, and the first one keeps all of it', async () => {
    const phone = await phoneWithHistory();
    const before = await phone.seen();
    const file = JSON.stringify(await phone.backup.makeBackup());
    await phone.signIn('marco');
    await phone.account.finish({ id: 'marco' }, []);
    expect(phone.state).toMatchObject({ trouble: null, setup: null, account: { email: 'marco@example.com', name: 'Marco' } });
    expect(await phone.seen()).toEqual(before);
    expect((await phone.ids()).Marco).not.toBe('marco');
    expect((await phone.db.getMatch('a'))!.events[0]).toMatchObject({ frameRef: 'photo-d' });

    const laptop = await device();
    await laptop.db.putProfile(profile(MARCO)); // the same person, on a device of its own
    await laptop.db.putMatch(match('c', [MARCO]));
    await laptop.signIn('marco');
    expect(laptop.state.setup!.twins).toHaveLength(1);
    await laptop.account.finish({ id: 'marco' }, ['marco']);
    expect(await laptop.ids()).toEqual(await phone.ids());
    await phone.account.sync();
    const finished = [
      { id: 'a', updatedAt: 10, darts: 2, who: 'Marco,Luca' },
      { id: 'b', updatedAt: 10, darts: 2, who: 'Marco,(Guest)' },
      { id: 'c', updatedAt: 10, darts: 2, who: 'Marco' },
    ];
    expect(await laptop.seen()).toEqual(finished);
    expect(await phone.seen()).toEqual([finished[0], { ...finished[1], who: 'Marco,(Anna Rossi)' }, finished[2], before[2]]);

    // A backup made before the ids changed adds nobody twice.
    expect(await phone.backup.loadBackup(file)).toMatchObject({ matches: 0, players: 0 });
    // No name in a body, and no guest's name anywhere.
    const rows = JSON.stringify([(await env.DB.prepare('SELECT * FROM seats').all()).results, (await env.DB.prepare('SELECT id, scored_by FROM matches').all()).results]);
    expect(rows).not.toMatch(/Anna|Rossi/);
  });

  it('keeps two people with the same name apart when told so', async () => {
    const phone = await phoneWithHistory();
    await phone.signIn('marco');
    await phone.account.finish({ id: 'marco' }, []);
    const laptop = await device();
    await laptop.db.putProfile(profile(LUCA));
    await laptop.db.putMatch(match('c', [LUCA]));
    await laptop.signIn('marco');
    await laptop.account.finish({ id: phone.state.account!.playerId }, []);
    expect((await laptop.db.listProfiles()).map(({ name }) => name).sort()).toEqual(['Luca', 'Luca', 'Marco']);
  });

  it('carries corrections, names and deletions, and only those asked for', async () => {
    const phone = await phoneWithHistory();
    await phone.signIn('marco');
    await phone.account.finish({ id: 'marco' }, []);
    const laptop = await device();
    await laptop.signIn('marco');
    await laptop.account.finish({ id: phone.state.account!.playerId }, []);

    const b = (await laptop.db.getMatch('b'))!;
    await laptop.db.putMatch({ ...b, updatedAt: 20, events: [...b.events.slice(0, 1), dart('d2'), b.events[1]!] });
    const luca = (await laptop.db.listProfiles()).find(({ name }) => name === 'Luca')!;
    await laptop.db.putProfile({ ...luca, name: 'Luca B' });
    await laptop.db.deleteMatch('a');
    await laptop.account.forgetMatch(match('a', []));
    await phone.account.sync();
    expect(await phone.seen()).toEqual([
      { id: 'b', updatedAt: 20, darts: 3, who: 'Marco,(Anna Rossi)' },
      { id: 'live', updatedAt: 10, darts: 2, who: 'Marco' },
    ]);
    expect((await phone.db.getMatch('b'))!.events[0]).toMatchObject({ frameRef: 'photo-d' });
    expect(Object.keys(await phone.ids())).toContain('Luca B');

    // The laptop's browser loses its matches but not the account: the others keep theirs.
    await laptop.db.deleteMatch('b');
    await laptop.account.sync();
    await phone.account.sync();
    expect((await phone.seen()).map(({ id }) => id)).toContain('b');
  });

  it('goes on where it was cut, at any request', async () => {
    for (let cut = 1; cut < 9; cut += 1) {
      await freshServer();
      const phone = await phoneWithHistory();
      await phone.signIn(`cut${cut}`);
      phone.requests = cut;
      await phone.account.finish({ id: 'marco' }, []);
      phone.requests = Infinity;
      if (phone.state.setup) await phone.account.finish({ id: 'marco' }, []); // the screen still shows the old id
      else await phone.account.sync();
      const laptop = await device();
      await laptop.signIn(`cut${cut}`);
      await laptop.account.finish({ id: phone.state.account!.playerId }, []);
      expect((await laptop.seen()).map(({ id, who }) => id + who)).toEqual(['aMarco,Luca', 'bMarco,(Guest)']);
    }
  });

  it('tries again by itself when the server asks to wait', async () => {
    const phone = await phoneWithHistory();
    await phone.signIn('marco');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let calls = 0;
    (env as unknown as { SYNC: object }).SYNC = { limit: async () => ({ success: (calls += 1) !== 4 }) };
    await phone.account.finish({ id: 'marco' }, []);
    expect(phone.state.trouble).toBe('later');
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(phone.state).toMatchObject({ trouble: null, syncing: false }));
    expect((await env.DB.prepare('SELECT id FROM matches').all()).results).toHaveLength(2);
  });

  it('keeps the account’s copies of an online match apart, one for each player', async () => {
    const [ann, bob] = [await device(), await device()];
    const online = (me: string, friend: string, seat: 'host' | 'guest') => ({ online: { me, friend, seat, n: 3 } });
    await ann.db.putProfile(profile({ id: 'ann', name: 'Ann' }));
    await bob.db.putProfile(profile({ id: 'bob', name: 'Bob' }));
    await ann.db.putMatch(match('o', [{ id: 'ann', name: 'Ann' }, { id: 'online:bob', name: 'Bob', temporary: true }], online('ann', 'online:bob', 'host')));
    await bob.db.putMatch(match('o', [{ id: 'online:ann', name: 'Ann', temporary: true }, { id: 'bob', name: 'Bob' }], online('bob', 'online:ann', 'guest')));
    await ann.signIn('ann');
    await ann.account.finish({ id: 'ann' }, []);
    await bob.signIn('bob');
    await bob.account.finish({ id: 'bob' }, []);
    const tablet = await device();
    await tablet.signIn('bob');
    await tablet.account.finish({ id: bob.state.account!.playerId }, []);
    expect(await tablet.seen()).toEqual([{ id: 'o', updatedAt: 10, darts: 2, who: '(Guest),Bob' }]);
    expect((await tablet.db.getMatch('o'))!.online).toMatchObject({ me: bob.state.account!.playerId, seat: 'guest' });
  });

  it('brings a claimed player their matches as their own, corrections included', async () => {
    const phone = await phoneWithHistory();
    await phone.signIn('marco');
    await phone.account.finish({ id: 'marco' }, []);
    const luca = await device();
    await luca.signIn('luca');
    await luca.account.finish({ name: 'Luca B' }, []);
    const code = (await phone.account.makeCode((await phone.ids()).Luca))!;
    expect(await luca.account.useCode(code)).toMatchObject({ kind: 'claim', name: 'Marco', linked: true });
    await luca.account.sync();
    const me = luca.state.account!.playerId;
    expect((await luca.db.getMatch('a'))!.config.players).toMatchObject([{ name: 'Marco' }, { id: me, name: 'Luca' }]);

    const a = (await phone.db.getMatch('a'))!;
    await phone.db.putMatch({ ...a, updatedAt: 30, events: [dart('d', 19), a.events[1]!] });
    await phone.account.sync();
    await luca.account.sync();
    const corrected = (await luca.db.getMatch('a'))!;
    expect(corrected).toMatchObject({ updatedAt: 30, events: [{ hit: { sector: 19 } }, {}] });
    expect(corrected.config.players[1]!.id).toBe(me);
    await phone.account.sync(); // with nothing to send
    expect(phone.state.account!.people!.contacts).toMatchObject([{ name: 'Luca B' }]);
    expect(luca.state.trouble).toBeNull();
  });

  it('mixes nothing when someone else has signed in on this browser', async () => {
    const phone = await phoneWithHistory();
    await phone.signIn('marco');
    await phone.account.finish({ id: 'marco' }, []);
    const record = phone.state.account!;
    await phone.signIn('luca'); // the account screen is open and asks who they are
    await phone.db.saveSetting('account', record); // while a sync of before goes on
    await phone.db.putMatch(match('new', [{ id: record.playerId, name: 'Marco' }]));
    await phone.account.sync();
    expect(phone.state.trouble).toBe('signed_out');
    expect((await env.DB.prepare("SELECT id FROM matches WHERE id = 'new'").all()).results).toEqual([]);
  });

  it('adds a new name once, however often it is tried, and says when signing out did not work', async () => {
    const phone = await phoneWithHistory();
    await phone.signIn('marco');
    phone.requests = 0;
    await phone.account.finish({ name: 'Zoe' }, []);
    await phone.account.finish({ name: 'Zoe' }, []);
    phone.requests = Infinity;
    await phone.account.finish({ name: 'Zoe' }, []);
    expect((await phone.db.listProfiles()).filter(({ name }) => name === 'Zoe')).toHaveLength(1);
    phone.requests = 0;
    expect(await phone.account.signOut()).toBe(false);
    expect(phone.state.account).not.toBeNull();
  });

  it('sends the matches even when a player cannot be', async () => {
    const phone = await phoneWithHistory();
    await phone.db.putProfile(profile({ id: 'long', name: 'x'.repeat(201) }));
    await phone.signIn('marco');
    await phone.account.finish({ id: 'marco' }, []);
    expect((await env.DB.prepare('SELECT id FROM matches').all()).results).toHaveLength(2);
  });

  it('leaves the device as it is on signing out or deleting the account', async () => {
    const phone = await phoneWithHistory();
    const before = await phone.seen();
    await phone.signIn('marco');
    await phone.account.finish({ id: 'marco' }, []);
    phone.requests = 0;
    expect(await phone.account.erase()).toBe(false);
    expect(phone.state.account).not.toBeNull();
    phone.requests = Infinity;
    expect(await phone.account.erase()).toBe(true);
    expect(phone.state.account).toBeNull();
    expect(await phone.seen()).toEqual(before);
    expect((await env.DB.prepare('SELECT * FROM matches').all()).results).toEqual([]);
  });
});
