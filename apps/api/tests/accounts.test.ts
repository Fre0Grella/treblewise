import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncPage } from '@treblewise/core';

import { accountRoute, LIMITS, signIn, type AccountsEnv } from '../src/accounts.js';
import { database } from './database.js';

const HOME = 'https://treblewise.pages.dev';
let env: AccountsEnv;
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
  env = { DB: database(), GOOGLE_CLIENT_ID: 'us', GOOGLE_CLIENT_SECRET: 's', SYNC: { limit: async () => ({ success: true }) } };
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
    await env.DB.prepare('UPDATE accounts SET bytes = ?1 RETURNING id').bind(LIMITS.allBytes).first();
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
