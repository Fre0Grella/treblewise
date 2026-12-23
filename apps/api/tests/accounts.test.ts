import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncPage } from '@treblewise/core';

import { accountRoute, LIMITS, signIn, type AccountsEnv } from '../src/accounts.js';
import { database } from './database.js';

const HOME = 'https://treblewise.pages.dev';
let env: AccountsEnv;
/** Answers with the account it is told. */
const hub: AccountsEnv['PRESENCE'] = { jurisdiction: () => hub, idFromName: () => 0, get: () => ({ fetch: async (request) => new Response(new URL(request.url).searchParams.get('id')) }) };
/** Who Google says is signing in. */
let google: { sub: string; email: string; aud?: string };

/** One browser: it keeps its cookies. */
function browser() {
  const jar = new Map<string, string>();
  const keep = (response: Response) => {
    for (const one of response.headers.getSetCookie()) {
      const [pair, ...flags] = one.split('; ');
      const [name, value] = [pair!.slice(0, pair!.indexOf('=')), pair!.slice(pair!.indexOf('=') + 1)];
      expect(flags).toEqual(expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=Lax']));
      if (flags.includes('Max-Age=0')) jar.delete(name);
      else jar.set(name, value);
    }
    return response;
  };
  const request = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) =>
    new Request(HOME + path, { method, headers: { cookie: [...jar].map((one) => one.join('=')).join('; '), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const it = {
    jar,
    google: async (path = '/auth/google') => keep(await signIn(request(path), env)),
    call: async (...args: Parameters<typeof request>) => keep((await accountRoute(request(...args), env)) ?? new Response(null, { status: 404 })),
    async signIn(sub: string) {
      google = { sub, email: `${sub}@example.com` };
      const to = new URL((await it.google()).headers.get('location')!);
      return it.google(`/auth/google?code=c&state=${to.searchParams.get('state')}`);
    },
    async sync(since = 0) {
      return (await (await it.call(`/api/sync?since=${since}`)).json()) as SyncPage;
    },
    put: (id: string, updatedAt = 1, body = 'AAAA') => it.call(`/api/matches/${id}`, 'PUT', { updatedAt, body, names: [{ id: 'p', name: 'Ann' }] }),
  };
  return it;
}
const rows = async (table: string) => (await env.DB.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>()).results;

beforeEach(() => {
  env = { DB: database(), GOOGLE_CLIENT_ID: 'us', GOOGLE_CLIENT_SECRET: 's', PRESENCE: hub, SYNC: { limit: async () => ({ success: true }) } };
  vi.stubGlobal('fetch', async () => {
    const part = btoa(JSON.stringify({ aud: 'us', ...google })).replace(/=/g, '');
    return Response.json({ id_token: `h.${part}.s` });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('signing in', () => {
  it('makes one account, the same from any browser, and ends its session on signing out', async () => {
    const [phone, laptop] = [browser(), browser()];
    expect((await phone.call('/api/account')).status).toBe(401);
    expect((await phone.signIn('ann')).headers.get('location')).toBe(`${HOME}/account`);
    await laptop.signIn('ann');
    const account = await (await phone.call('/api/account')).json();
    expect(account).toMatchObject({ email: 'ann@example.com', name: null });
    expect(await (await laptop.call('/api/account')).json()).toEqual(account);
    const copy = new Map(phone.jar);
    await phone.call('/auth/logout', 'POST');
    copy.forEach((value, name) => phone.jar.set(name, value));
    expect((await phone.call('/api/account')).status).toBe(401); // a copied cookie is dead too
    expect((await laptop.call('/api/account')).status).toBe(200);
    // Nothing in the database opens a session.
    expect(JSON.stringify(await rows('sessions'))).not.toContain([...laptop.jar.values()][0]);
  });

  it('refuses an answer this browser did not ask for, or meant for another app', async () => {
    const ann = browser();
    const to = new URL((await ann.google()).headers.get('location')!);
    const answer = `/auth/google?code=c&state=${to.searchParams.get('state')}`;
    google = { sub: 'eve', email: 'eve@example.com' };
    expect((await browser().google(answer)).headers.get('location')).toMatch(/signin=failed/);
    google = { sub: 'ann', email: 'a@example.com', aud: 'other' };
    expect((await ann.google(answer)).headers.get('location')).toMatch(/signin=failed/);
    expect(await rows('accounts')).toEqual([]);
  });

  it('takes no new accounts when the database is nearly full, and lets the others in', async () => {
    await browser().signIn('ann');
    (env.DB as ReturnType<typeof database>).size = LIMITS.allBytes;
    expect((await browser().signIn('bob')).headers.get('location')).toMatch(/signin=full/);
    expect((await browser().signIn('ann')).headers.get('location')).toBe(`${HOME}/account`);
  });

  it('refuses a request from another site, a dead session and one too many', async () => {
    const ann = browser();
    await ann.signIn('ann');
    expect((await ann.call('/api/account', 'DELETE', undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    env.SYNC.limit = async () => ({ success: false });
    expect((await ann.call('/api/account')).status).toBe(429);
    env.SYNC.limit = async () => ({ success: true });
    await env.DB.prepare('UPDATE sessions SET expires_at = 1 RETURNING account_id').first();
    expect((await ann.call('/api/account')).status).toBe(401);
  });
});

describe('an account’s matches and players', () => {
  it('reach the other devices, changes and deletions too', async () => {
    const [phone, laptop] = [browser(), browser()];
    await phone.signIn('ann');
    await laptop.signIn('ann');
    await phone.call('/api/players/p', 'PUT', { name: 'Ann' });
    await phone.put('m', 5);
    const first = await laptop.sync();
    expect(first).toEqual({
      seq: 2,
      more: false,
      players: [{ id: 'p', name: 'Ann', deleted: false }],
      matches: [{ id: 'm', deleted: false, updatedAt: 5, body: 'AAAA', names: [{ id: 'p', name: 'Ann' }] }],
    });
    await laptop.put('m', 9, 'BBBB');
    expect((await phone.sync(first.seq)).matches).toMatchObject([{ body: 'BBBB' }]);
    await phone.put('m', 7, 'CCCC'); // older: the newest copy stays
    expect((await laptop.sync()).matches).toMatchObject([{ body: 'BBBB' }]);
    const before = (await laptop.sync()).seq;
    await phone.call('/api/matches/m', 'DELETE');
    await phone.call('/api/players/p', 'DELETE');
    expect(await laptop.sync(before)).toMatchObject({ players: [{ id: 'p', deleted: true }], matches: [{ id: 'm', deleted: true }] });
    expect([await rows('matches'), await rows('seats')]).toEqual([[], []]);
    expect((await rows('accounts'))[0]).toMatchObject({ bytes: 0 });
  });

  it('come a page at a time, none missing and none twice', async () => {
    const ann = browser();
    await ann.signIn('ann');
    for (let i = 0; i < 95; i += 1) await ann.put(`m${i}`, 1, i < 3 ? 'A'.repeat(600_000) : 'AAAA');
    const seen: string[] = [];
    let since = 0;
    for (let page = await ann.sync(); ; page = await ann.sync(since)) {
      seen.push(...page.matches.map(({ id }) => id));
      since = page.seq;
      if (!page.more) break;
    }
    expect(seen).toHaveLength(95);
    expect(new Set(seen).size).toBe(95);
    expect((await ann.sync(since)).matches).toEqual([]);
  });

  it('are out of reach of another account', async () => {
    const [ann, eve] = [browser(), browser()];
    await ann.signIn('ann');
    await eve.signIn('eve');
    await ann.put('m', 5);
    expect((await eve.put('m', 9, 'EVIL')).status).toBe(403);
    await eve.call('/api/matches/m', 'DELETE');
    await eve.call('/api/players/p', 'DELETE');
    expect((await eve.sync()).matches).toEqual([]);
    expect((await ann.sync()).matches).toMatchObject([{ body: 'AAAA' }]);
    await eve.call('/api/account', 'DELETE');
    expect((await ann.sync()).matches).toHaveLength(1);
  });

  it('stop at the account’s space and at the day’s budget, and keep what is there', async () => {
    const ann = browser();
    await ann.signIn('ann');
    await ann.put('m', 1);
    await env.DB.prepare('UPDATE accounts SET bytes = ?1 RETURNING id').bind(LIMITS.accountBytes).first();
    expect((await ann.put('n', 1)).status).toBe(413);
    expect((await ann.put('m', 2)).status).toBe(200); // no bigger than it was
    await env.DB.prepare("UPDATE spent SET used = ?1 WHERE what = 'account-writes' RETURNING used").bind(LIMITS.writesPerDay).first();
    expect((await ann.put('m', 3)).status).toBe(503);
    expect((await ann.sync()).matches).toMatchObject([{ updatedAt: 2 }]);
  });

  it('refuses what is not a match', async () => {
    const ann = browser();
    await ann.signIn('ann');
    for (const body of [{}, { updatedAt: 'x', body: 'A', names: [] }, { updatedAt: 1, body: 'A'.repeat(1_000_001), names: [] }, { updatedAt: 1, body: 'A', names: [{ id: 'p' }] }]) {
      expect((await ann.call('/api/matches/m', 'PUT', body)).status).toBe(400);
    }
    expect(await rows('matches')).toEqual([]);
  });

  it('leaves nothing behind when the account is deleted', async () => {
    const ann = browser();
    await ann.signIn('ann');
    await ann.call('/api/account', 'PUT', { name: 'Ann', playerId: 'p' });
    await ann.call('/api/players/p', 'PUT', { name: 'Ann' });
    await ann.put('m');
    await ann.call('/api/account', 'DELETE');
    for (const table of ['accounts', 'sessions', 'players', 'matches', 'seats', 'history']) expect(await rows(table)).toEqual([]);
    expect(ann.jar.size).toBe(0);
  });
});

describe('other people', () => {
  /** Marco and Luca, each with an account and themselves in their list; Luca is also a player of Marco's. */
  async function both() {
    const [marco, luca] = [browser(), browser()];
    await marco.signIn('marco');
    await luca.signIn('luca');
    await marco.call('/api/players/m-me', 'PUT', { name: 'Marco' });
    await marco.call('/api/players/m-luca', 'PUT', { name: 'Luca' });
    await marco.call('/api/account', 'PUT', { name: 'Marco', playerId: 'm-me' });
    await luca.call('/api/players/l-me', 'PUT', { name: 'Luca B' });
    await luca.call('/api/account', 'PUT', { name: 'Luca B', playerId: 'l-me' });
    const names = [{ id: 'm-me', name: 'Marco' }, { id: 'm-luca', name: 'Luca' }];
    const score = (id: string, updatedAt = 1) => marco.call(`/api/matches/${id}`, 'PUT', { updatedAt, body: 'AAAA', names });
    const post = async (who: typeof marco, path: string, body: object) => {
      const response = await who.call(path, 'POST', body);
      return { status: response.status, ...((await response.json()) as { code?: string; linked?: boolean; name?: string; kind?: string }) };
    };
    const people = async (who: typeof marco) => (await (await who.call('/api/people')).json()) as { contacts: { id: string; name: string; rule: string; playerId: string | null }[]; waiting: { id: string; name: string; matches: number }[] };
    const history = async (who: typeof marco) => {
      const seen: string[] = [];
      for (let since = 0, more = true; more; ) {
        const page = await who.sync(since);
        seen.push(...page.matches.filter(({ deleted }) => !deleted).map(({ id }) => id));
        ({ seq: since, more } = page);
      }
      return seen.sort();
    };
    return { marco, luca, score, post, people, history };
  }

  it('a claim brings the past matches, once, and the new ones by themselves', async () => {
    const { marco, luca, score, post, people, history } = await both();
    for (let i = 0; i < 90; i += 1) await score(`old${i}`);
    // Marco's phone sends one just as Luca uses the code.
    const batch = env.DB.batch.bind(env.DB);
    let late = false;
    env.DB.batch = async (statements) => {
      if (late) {
        late = false;
        await score('late');
      }
      return batch(statements);
    };
    const { code } = await post(marco, '/api/codes', { playerId: 'm-luca' });
    expect((await post(marco, `/api/codes/${code}`, {})).status).toBe(404); // not for its maker
    late = true;
    expect(await post(luca, `/api/codes/${code}`, {})).toMatchObject({ kind: 'claim', name: 'Marco', linked: true });
    expect((await post(luca, `/api/codes/${code}`, {})).status).toBe(404);

    const seen: string[] = [];
    for (let since = 0, more = true; more; ) {
      const page = await luca.sync(since);
      seen.push(...page.matches.map(({ id }) => id));
      expect(page.matches.every((match) => 'seat' in match && match.seat === 'm-luca')).toBe(true);
      ({ seq: since, more } = page);
    }
    expect(new Set(seen).size).toBe(91);
    expect(seen).toHaveLength(91);
    expect(seen).toContain('late');

    const before = (await luca.sync(1e6)).seq;
    await score('new');
    await score('old1', 2); // corrected by the one who scored it
    expect((await luca.sync(before)).matches).toMatchObject([{ id: 'new' }, { id: 'old1', updatedAt: 2 }]);
    expect((await luca.put('old1', 9)).status).toBe(403);
    expect((await people(marco)).contacts).toMatchObject([{ name: 'Luca B', playerId: 'm-luca', rule: 'ask' }]);

    // Each deletes for themselves.
    await marco.call('/api/matches/new', 'DELETE');
    expect(await history(luca)).toContain('new');
    await luca.call('/api/matches/new', 'DELETE');
    expect((await rows('matches')).some(({ id }) => id === 'new')).toBe(false);
  });

  it('a friend is asked first, then about new matches, and never sent the past', async () => {
    const { marco, luca, score, post, people, history } = await both();
    await score('past');
    const { code } = await post(luca, '/api/codes', {});
    expect(await post(marco, `/api/codes/${code}`, {})).toMatchObject({ kind: 'friend', name: 'Luca B', linked: false });
    expect((await post(marco, `/api/codes/${code}`, { playerId: 'm-me' })).status).toBe(404); // that is Marco
    expect(await post(marco, `/api/codes/${code}`, { playerId: 'm-luca' })).toMatchObject({ linked: true });
    for (const id of ['past', 'one', 'two']) await score(id, 5);

    // The request comes first; its matches wait behind it.
    expect((await people(marco)).contacts).toMatchObject([{ name: 'Luca B', rule: 'ask', pending: true, playerId: 'm-luca' }]);
    expect(await people(luca)).toMatchObject({ contacts: [{ name: 'Marco', rule: 'asked', pending: false, playerId: null }], waiting: [] });
    const { id } = (await people(luca)).contacts[0]!;
    const say = async (body: object) => (await luca.call(`/api/people/${id}`, 'PUT', body)).status;
    expect(await say({ rule: 'asked' })).toBe(400);
    expect(await say({ rule: 'ask', playerId: 'l-me' })).toBe(400); // that is Luca
    await luca.call('/api/players/l-marco', 'PUT', { name: 'Marco' });
    expect(await say({ rule: 'ask', playerId: 'l-marco' })).toBe(200);
    expect(await people(luca)).toMatchObject({ contacts: [{ rule: 'ask', playerId: 'l-marco' }], waiting: [{ id, name: 'Marco', matches: 2 }] });
    expect(await history(luca)).toEqual([]);

    await say({ rule: 'ask', say: 'accept' });
    expect(await history(luca)).toEqual(['one', 'two']);
    await score('three');
    await say({ rule: 'ask', say: 'refuse' });
    await score('four');
    await say({ rule: 'always' });
    await score('five');
    expect(await history(luca)).toEqual(['five', 'four', 'one', 'two']);
    await say({ rule: 'blocked' });
    await score('six');
    expect(await history(luca)).toEqual(['five', 'four', 'one', 'two']);
    expect((await people(luca)).waiting).toEqual([]);
    expect(await history(marco)).toHaveLength(7); // Marco keeps all, and is told nothing
  });

  it('parts two people, and leaves everyone else and every accepted match alone', async () => {
    const { marco, luca, score, post, people, history } = await both();
    await post(luca, `/api/codes/${(await post(marco, '/api/codes', { playerId: 'm-luca' })).code}`, {});
    await score('kept');
    const eve = browser();
    await eve.signIn('eve');
    await eve.call('/api/account', 'PUT', { name: 'Eve', playerId: 'e' });
    const { id } = (await people(luca)).contacts[0]!;
    await eve.call(`/api/people/${id}`, 'DELETE');
    expect((await people(marco)).contacts).toHaveLength(1);

    await luca.call(`/api/people/${id}`, 'PUT', { rule: 'ask' });
    await score('waiting');
    await luca.call(`/api/people/${id}`, 'DELETE');
    expect([(await people(marco)).contacts, await people(luca)]).toEqual([[], { contacts: [], waiting: [] }]);
    await score('after');
    expect(await history(luca)).toEqual(['kept']);
    expect((await rows('seats')).filter(({ state }) => state === 'waiting')).toEqual([]);
  });

  it('keeps the colour picked, and only one of the six', async () => {
    const { marco } = await both();
    const colour = async () => ((await (await marco.call('/api/account')).json()) as { colour: number | null }).colour;
    await marco.call('/api/account', 'PUT', { name: 'Marco', playerId: 'm-me', colour: 0 });
    await marco.call('/api/account', 'PUT', { name: 'Marco', playerId: 'm-me' }); // an app from before
    expect(await colour()).toBe(0);
    expect((await marco.call('/api/account', 'PUT', { name: 'Marco', playerId: 'm-me', colour: 6 })).status).toBe(400);
    await marco.call('/api/account', 'PUT', { name: 'Marco', playerId: 'm-me', hidden: true });
    expect(await (await marco.call('/api/account')).json()).toMatchObject({ colour: 0, hidden: true });
  });

  it('opens the presence hub only for who is signed in, from our own page', async () => {
    const ann = browser();
    const open = (headers = {}) => ann.call('/api/presence?id=bob', 'GET', undefined, { upgrade: 'websocket', ...headers });
    expect((await open()).status).toBe(401);
    await ann.signIn('ann');
    const { id } = (await (await ann.call('/api/account')).json()) as { id: string };
    expect(await (await open()).text()).toBe(id);
    expect((await open({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  });

  it('a code is refused when it is old, wrong, or the player is someone already', async () => {
    const { marco, luca, post } = await both();
    expect((await post(marco, '/api/codes', { playerId: 'm-me' })).status).toBe(409);
    expect((await post(marco, '/api/codes', { playerId: 'l-me' })).status).toBe(409);
    expect((await post(luca, '/api/codes/AAAAAA', {})).status).toBe(404);
    const { code: old } = await post(marco, '/api/codes', { playerId: 'm-luca' });
    await env.DB.prepare('UPDATE codes SET expires_at = 1 RETURNING code').first();
    expect((await post(luca, `/api/codes/${old}`, {})).status).toBe(404);
    const [first, second] = [await post(marco, '/api/codes', { playerId: 'm-luca' }), await post(marco, '/api/codes', { playerId: 'm-luca' })];
    expect((await post(luca, `/api/codes/${first.code}`, {})).status).toBe(200);
    const eve = browser();
    await eve.signIn('eve');
    expect((await post(eve, `/api/codes/${second.code}`, {})).status).toBe(404); // Luca is Luca
    expect((await eve.sync()).matches).toEqual([]);
    // Nobody can write to a stranger's rules or answer for them.
    const { id } = ((await (await marco.call('/api/people')).json()) as { contacts: { id: string }[] }).contacts[0]!;
    expect((await eve.call(`/api/people/${id}`, 'PUT', { rule: 'always' })).status).toBe(400);
  });

  it('deleting an account takes its name out of what others keep', async () => {
    const { marco, luca, score, post, history } = await both();
    await score('m');
    const { code } = await post(marco, '/api/codes', { playerId: 'm-luca' });
    await post(luca, `/api/codes/${code}`, {});
    await marco.call('/api/account', 'DELETE');
    expect(await history(luca)).toEqual(['m']);
    expect((await luca.sync()).matches).toMatchObject([{ names: [{ name: 'Luca' }, { name: 'Deleted player' }] }]);
    expect(JSON.stringify([await rows('accounts'), await rows('contacts'), await rows('players'), await rows('seats')])).not.toMatch(/marco/i);
    await luca.call('/api/account', 'DELETE');
    for (const table of ['accounts', 'sessions', 'players', 'matches', 'seats', 'history', 'contacts', 'codes']) expect(await rows(table)).toEqual([]);
  });

  it('a deleted name stays deleted, whoever corrects or was someone else before', async () => {
    const { marco, luca, score, post } = await both();
    await score('m');
    const { code } = await post(marco, '/api/codes', { playerId: 'm-luca' });
    await post(luca, `/api/codes/${code}`, {});
    await luca.call('/api/account', 'DELETE');
    await score('m', 2);
    expect((await rows('seats')).map(({ name }) => name).sort()).toEqual(['Deleted player', 'Marco']);

    const eve = browser();
    await eve.signIn('eve');
    await marco.call('/api/players/m-eve', 'PUT', { name: 'Eve' });
    await marco.call('/api/matches/n', 'PUT', { updatedAt: 1, body: 'AAAA', names: [{ id: 'm-me', name: 'Marco' }, { id: 'm-eve', name: 'Eve' }] });
    await post(eve, `/api/codes/${(await post(marco, '/api/codes', { playerId: 'm-eve' })).code}`, {});
    await marco.call('/api/account', 'PUT', { name: 'Marco G', playerId: 'm-new' });
    await marco.call('/api/account', 'DELETE');
    expect(JSON.stringify(await rows('seats'))).not.toMatch(/marco/i);
  });

  it('a scorer who comes back gets their shared matches back, and pays for none that are gone', async () => {
    const { marco, luca, score, post, history } = await both();
    await score('m');
    await post(luca, `/api/codes/${(await post(marco, '/api/codes', { playerId: 'm-luca' })).code}`, {});
    await marco.call('/api/account', 'DELETE');
    const again = browser();
    await again.signIn('marco');
    expect((await again.put('m', 9, 'BBBB')).status).toBe(200);
    expect(await history(again)).toEqual(['m']);
    expect((await luca.sync()).matches).toMatchObject([{ body: 'AAAA' }]); // Luca's copy is not theirs to change

    // Marco drops a match that only Luca keeps, and then Luca goes.
    await again.call('/api/players/x', 'PUT', { name: 'Luca' });
    await post(luca, `/api/codes/${(await post(again, '/api/codes', { playerId: 'x' })).code}`, {});
    await again.call('/api/matches/z', 'PUT', { updatedAt: 1, body: 'AAAA', names: [{ id: 'x', name: 'Luca' }] });
    await again.call('/api/matches/z', 'DELETE');
    expect(await rows('accounts')).toContainEqual(expect.objectContaining({ google_sub: 'marco', bytes: 4 }));
    await luca.call('/api/account', 'DELETE');
    expect(await rows('accounts')).toMatchObject([{ google_sub: 'marco', bytes: 0 }]);
  });

  it('one account cannot use up the day of the others', async () => {
    const { marco, luca, post } = await both();
    for (let i = 0; i < LIMITS.codesPerDay; i += 1) await post(luca, '/api/codes/AAAAAA', {});
    expect((await post(luca, '/api/codes/AAAAAA', {})).status).toBe(429);
    await env.DB.prepare("UPDATE spent SET used = ?1 WHERE what = 'calls:' || (SELECT id FROM accounts WHERE google_sub = 'luca') RETURNING used").bind(LIMITS.callsPerDay).first();
    expect((await luca.call('/api/sync')).status).toBe(429);
    expect((await marco.call('/api/sync')).status).toBe(200);
    expect((await marco.call('/api/matches/m', 'PUT', { updatedAt: 1, body: 'A', names: Array.from({ length: 21 }, (_, i) => ({ id: `${i}`, name: 'x' })) })).status).toBe(400);
  });
});
