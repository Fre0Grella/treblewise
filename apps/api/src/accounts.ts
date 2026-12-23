/**
 * Sign-in, and the copy of a player's matches on the server
 * (docs/design/accounts-and-sync.md). The device is the original: the app
 * works without any of this.
 *
 * Every query names the account of the session, never one the request names.
 */

import { FLIGHT_COLOURS, MAX_MATCH_BODY, type Account, type AccountRefusal, type MatchUpload, type SyncPage } from '@treblewise/core';

import { spend, type Db } from './budget.js';
import type { Objects } from './presence.js';
import { leaveOthers, makeCode, part, people, setRule, spread, STATE, useCode } from './people.js';

export interface AccountsEnv {
  DB: Db;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** Requests a minute, per account. */
  SYNC: { limit(options: { key: string }): Promise<{ success: boolean }> };
  PRESENCE: Objects;
  LOCAL?: string;
}

export const LIMITS = {
  /** About eight years of play. */
  accountBytes: 20_000_000,
  /** Nothing new past this: the free database holds 500 MB. */
  allBytes: 400_000_000,
  accountsPerDay: 200,
  /** About ten rows each, of the 100,000 a day that all the projects share. */
  writesPerDay: 4000,
  /** One account's share, reads included, so it cannot use up everyone's day. */
  callsPerDay: 2000,
  /** Apps connecting to the presence hub, everyone's: a few thousand of the day's 100,000 requests. */
  presencePerDay: 5000,
  /** Codes one account tries: a claim rewrites all of a player's matches. */
  codesPerDay: 30,
  /** Players and teams of a match: the app stops at 8 and 4. */
  names: 20,
  players: 500,
  pageMatches: 40,
  pageBytes: 1_000_000,
} as const;

const FLIGHTS = Array.from({ length: FLIGHT_COLOURS }, (_, i) => i);
const SESSION_MS = 180 * 86_400_000;
const SESSION = '__Host-session';
const SIGNING_IN = '__Host-signing-in';

const refuse = (status: number, error: AccountRefusal) => Response.json({ error }, { status });
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;

const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_' })[c] ?? '');
const sha256 = async (value: string) => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));

const cookieOf = (request: Request, name: string) =>
  request.headers.get('cookie')?.split('; ').find((one) => one.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;
const cookie = (name: string, value: string, seconds: number) => `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
const go = (to: string, ...cookies: string[]) => {
  const headers = new Headers({ location: to, 'cache-control': 'no-store' });
  cookies.forEach((one) => headers.append('set-cookie', one));
  return new Response(null, { status: 302, headers });
};

/** `/auth/google`: sends the player to Google, and takes them back with its answer. */
export async function signIn(request: Request, env: AccountsEnv): Promise<Response> {
  const origin = env.LOCAL ? 'http://localhost:5173' : 'https://treblewise.pages.dev';
  const redirect = `${origin}/auth/google`;
  const { searchParams } = new URL(request.url);
  if (!searchParams.has('state')) {
    const [state, verifier] = [random(), random()];
    const query = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: redirect,
      response_type: 'code',
      scope: 'openid email',
      state,
      code_challenge: await sha256(verifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return go(`https://accounts.google.com/o/oauth2/v2/auth?${query}`, cookie(SIGNING_IN, `${state}.${verifier}`, 600));
  }

  const failed = (why: 'failed' | 'full') => go(`${origin}/account?signin=${why}`, cookie(SIGNING_IN, '', 0));
  // The answer must be to a question this browser asked: nobody can be signed in to someone else's account.
  const [state, verifier] = cookieOf(request, SIGNING_IN)?.split('.') ?? [];
  const code = searchParams.get('code');
  if (!state || !verifier || !code || searchParams.get('state') !== state) return failed('failed');

  const answer = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirect,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
  });
  if (!answer.ok) return failed('failed');
  const { id_token: token } = (await answer.json()) as { id_token?: string };
  // Straight from Google over TLS, so its signature need not be checked again.
  const who = claims(token);
  if (!who || who.aud !== env.GOOGLE_CLIENT_ID || !text(who.sub, 255) || !text(who.email, 320)) return failed('failed');

  const now = Date.now();
  let account = await env.DB.prepare('UPDATE accounts SET email = ?2 WHERE google_sub = ?1 RETURNING id').bind(who.sub, who.email).first<{ id: string }>();
  if (!account) {
    // The per-account counts of days gone by.
    const { meta } = await env.DB.prepare("DELETE FROM spent WHERE day < ?1 AND what LIKE '%:%' RETURNING day").bind(new Date(now).toISOString().slice(0, 10)).all();
    if (meta.size_after >= LIMITS.allBytes || !(await spend(env.DB, 'accounts', LIMITS.accountsPerDay))) return failed('full');
    account = await env.DB
      .prepare('INSERT INTO accounts (id, google_sub, email, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (google_sub) DO UPDATE SET email = ?3 RETURNING id')
      .bind(crypto.randomUUID(), who.sub, who.email, now)
      .first<{ id: string }>();
  }
  const session = random();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE account_id = ?1 AND expires_at <= ?2').bind(account!.id, now),
    env.DB.prepare('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?1, ?2, ?3)').bind(await sha256(session), account!.id, now + SESSION_MS),
  ]);
  return go(`${origin}/account`, cookie(SIGNING_IN, '', 0), cookie(SESSION, session, SESSION_MS / 1000));
}

function claims(token: string | undefined): { aud?: unknown; sub?: unknown; email?: unknown } | null {
  try {
    const part = token!.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))));
  } catch {
    return null;
  }
}

/** Every route that needs a session. Null when the address is none of them. */
export async function accountRoute(request: Request, env: AccountsEnv): Promise<Response | null> {
  const { pathname, searchParams } = new URL(request.url);
  const [, what, id, rest] = /^\/(auth\/logout|api\/(?:account|sync|matches|players|people|codes|presence))(?:\/([^/]+))?(\/.*)?$/.exec(pathname) ?? [];
  const route = `${request.method} ${what}${id ? '/:id' : ''}${rest ?? ''}`;
  if (!ROUTES.has(route)) return null;
  // Another site's page cannot act for the player; the cookie's SameSite says the same to older browsers.
  const site = request.headers.get('sec-fetch-site');
  if ((request.method !== 'GET' || what === 'api/presence') && site && site !== 'same-origin') return refuse(403, 'bad_request');

  const token = cookieOf(request, SESSION);
  if (!token) return refuse(401, 'signed_out');
  const hash = await sha256(token);
  const me = await env.DB
    .prepare(
      `SELECT accounts.id, email, name, player_id, colour, hidden, bytes FROM sessions JOIN accounts ON accounts.id = account_id
       WHERE token_hash = ?1 AND expires_at > ?2`,
    )
    .bind(hash, Date.now())
    .first<Me>();
  if (!me) return refuse(401, 'signed_out');
  if (!(await env.SYNC.limit({ key: me.id })).success || !(await spend(env.DB, `calls:${me.id}`, LIMITS.callsPerDay))) return refuse(429, 'later');

  switch (route) {
    case 'POST auth/logout':
      await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?1 RETURNING account_id').bind(hash).first();
      return signedOut();
    case 'GET api/account':
      return Response.json({ id: me.id, email: me.email, name: me.name, playerId: me.player_id, colour: me.colour, hidden: me.hidden === 1 } satisfies Account);
    case 'DELETE api/account':
      await erase(env.DB, me.id);
      return signedOut();
    case 'GET api/people':
      return Response.json(await people(env.DB, me.id));
    case 'GET api/presence': {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return refuse(426, 'bad_request');
      if (!(await spend(env.DB, 'presence', LIMITS.presencePerDay))) return refuse(503, 'later');
      const hub = env.LOCAL ? env.PRESENCE : env.PRESENCE.jurisdiction('eu');
      return hub.get(hub.idFromName('hub')).fetch(new Request(`https://presence/?id=${encodeURIComponent(me.id)}`, request));
    }
    case 'GET api/sync':
      return Response.json(await changes(env.DB, me.id, Math.max(0, Math.trunc(Number(searchParams.get('since')) || 0))));
  }

  // What is left writes.
  if (id !== undefined && !text(id, 100)) return refuse(400, 'bad_request');
  const body = request.method === 'DELETE' ? {} : await read(request);
  if (!body) return refuse(400, 'bad_request');
  if (!(await spend(env.DB, 'account-writes', LIMITS.writesPerDay))) return refuse(503, 'later');
  switch (route) {
    case 'PUT api/account':
      if (!text(body.name, 200) || !text(body.playerId, 100) || !(body.colour === undefined || FLIGHTS.includes(body.colour as number)) || !(body.hidden === undefined || typeof body.hidden === 'boolean')) return refuse(400, 'bad_request');
      await env.DB
        .prepare(
          `UPDATE accounts SET name = ?2, player_id = ?3, colour = COALESCE(?4, colour), hidden = COALESCE(?5, hidden),
             was = CASE WHEN player_id <> ?3 AND json_array_length(was) < 50 THEN json_insert(was, '$[#]', player_id) ELSE was END
           WHERE id = ?1 RETURNING id`,
        )
        .bind(me.id, body.name, body.playerId, body.colour ?? null, body.hidden === undefined ? null : Number(body.hidden)).first();
      return Response.json({});
    case 'POST api/codes': {
      const made = await makeCode(env.DB, me.id, body.playerId);
      return made ? Response.json(made) : refuse(409, 'bad_code');
    }
    case 'POST api/codes/:id': {
      if (!(await spend(env.DB, `codes:${me.id}`, LIMITS.codesPerDay))) return refuse(429, 'later');
      const used = await useCode(env.DB, me.id, id!, body.playerId);
      return used ? Response.json(used) : refuse(404, 'bad_code');
    }
    case 'PUT api/people/:id':
      return (await setRule(env.DB, me.id, id!, body)) ? Response.json({}) : refuse(400, 'bad_request');
    case 'DELETE api/people/:id':
      await part(env.DB, me.id, id!);
      return Response.json({});
    case 'PUT api/players/:id':
      return putPlayer(env.DB, me.id, id!, body.name);
    case 'DELETE api/players/:id':
      return changed(env.DB, me.id, [
        env.DB.prepare(`UPDATE players SET deleted = 1, name = '', linked = NULL, seq = ${SEQ} WHERE account_id = ?1 AND id = ?2`).bind(me.id, id),
      ]);
    case 'PUT api/matches/:id':
      return putMatch(env.DB, me, id!, body);
    default:
      return deleteMatch(env.DB, me.id, id!);
  }
}

const ROUTES = new Set([
  'POST auth/logout',
  'GET api/account',
  'PUT api/account',
  'DELETE api/account',
  'GET api/sync',
  'PUT api/matches/:id',
  'DELETE api/matches/:id',
  'PUT api/players/:id',
  'DELETE api/players/:id',
  'GET api/people',
  'GET api/presence',
  'PUT api/people/:id',
  'DELETE api/people/:id',
  'POST api/codes',
  'POST api/codes/:id',
]);

interface Me {
  id: string;
  email: string;
  name: string | null;
  player_id: string | null;
  colour: number | null;
  hidden: number;
  bytes: number;
}

const signedOut = () => {
  const response = Response.json({});
  response.headers.append('set-cookie', cookie(SESSION, '', 0));
  return response;
};

/** The body as an object, or null: too big, or not one. */
async function read(request: Request): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get('content-length')) > MAX_MATCH_BODY + 100_000) return null;
  try {
    const body: unknown = await request.json();
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The account's newest number, inside a batch that has just raised it. */
const SEQ = '(SELECT seq FROM accounts WHERE id = ?1)';
/** Still in someone's history. */
const KEPT = 'EXISTS (SELECT 1 FROM history WHERE match_id = ?2 AND deleted = 0)';

/** One change of an account: its number goes up and the statements use it, all or nothing. */
async function changed(db: Db, account: string, statements: ReturnType<Db['prepare']>[]): Promise<Response> {
  const [first] = await db.batch<{ seq: number }>([db.prepare('UPDATE accounts SET seq = seq + 1 WHERE id = ?1 RETURNING seq').bind(account), ...statements]);
  return Response.json({ seq: first!.results[0]!.seq });
}

async function putPlayer(db: Db, account: string, id: string, name: unknown): Promise<Response> {
  if (!text(name, 200)) return refuse(400, 'bad_request');
  const count = await db.prepare('SELECT COUNT(*) AS n FROM players WHERE account_id = ?1 AND id <> ?2 AND deleted = 0').bind(account, id).first<{ n: number }>();
  if (count!.n >= LIMITS.players) return refuse(413, 'full');
  return changed(db, account, [
    db
      .prepare(`INSERT INTO players (account_id, id, name, seq) VALUES (?1, ?2, ?3, ${SEQ}) ON CONFLICT DO UPDATE SET name = ?3, deleted = 0, seq = excluded.seq`)
      .bind(account, id, name),
  ]);
}

const isUpload = (value: Partial<MatchUpload>): value is MatchUpload =>
  Number.isSafeInteger(value.updatedAt) &&
  text(value.body, MAX_MATCH_BODY) &&
  Array.isArray(value.names) &&
  value.names.length <= LIMITS.names &&
  value.names.every((one: unknown) => typeof one === 'object' && one !== null && text((one as { id: unknown }).id, 100) && text((one as { name: unknown }).name, 200));

async function putMatch(db: Db, me: Me, id: string, body: Partial<MatchUpload>): Promise<Response> {
  if (!isUpload(body)) return refuse(400, 'bad_request');
  const { results, meta } = await db
    .prepare(
      `SELECT scored_by, updated_at, size, EXISTS (SELECT 1 FROM history WHERE account_id = ?1 AND match_id = ?2 AND deleted = 0) AS mine
       FROM matches WHERE id = ?2`,
    )
    .bind(me.id, id)
    .all<{ scored_by: string | null; updated_at: number; size: number; mine: number }>();
  const stored = results[0];
  // Its scorer deleted their account. Who has it on a device gets it back in their history, as it is.
  if (stored && !stored.scored_by && !stored.mine) {
    return changed(db, me.id, [db.prepare(`INSERT INTO history (account_id, match_id, seq) VALUES (?1, ?2, ${SEQ}) ON CONFLICT DO UPDATE SET seq = excluded.seq, deleted = 0`).bind(me.id, id)]);
  }
  if (stored && stored.scored_by !== me.id) return refuse(403, 'not_yours');
  if (stored?.mine && stored.updated_at >= body.updatedAt) return Response.json({}); // there already, as new or newer
  if (meta.size_after >= LIMITS.allBytes) return refuse(503, 'later');
  const size = body.body.length;
  if (me.bytes - (stored?.size ?? 0) + size > LIMITS.accountBytes) return refuse(413, 'full');
  return changed(db, me.id, [
    db.prepare('UPDATE accounts SET bytes = bytes + ?3 - COALESCE((SELECT size FROM matches WHERE id = ?2), 0) WHERE id = ?1').bind(me.id, id, size),
    // Asked again here: another account may have taken this id since the check.
    db
      .prepare(
        `INSERT INTO matches (id, scored_by, updated_at, size, body) VALUES (?2, ?1, ?3, ?4, ?5)
         ON CONFLICT (id) DO UPDATE SET updated_at = ?3, size = ?4, body = ?5 WHERE scored_by = ?1`,
      )
      .bind(me.id, id, body.updatedAt, size, body.body),
    db
      .prepare(
        // Whose seat it is, is settled the first time: linking a friend later does not send them the past.
        `INSERT INTO seats (match_id, id, name, account_id, state)
         SELECT ?2, value ->> 'id', value ->> 'name', linked, CASE WHEN linked IS NOT NULL THEN ${STATE} END
         FROM json_each(?3)
         LEFT JOIN players ON players.account_id = ?1 AND players.id = value ->> 'id' AND deleted = 0
         LEFT JOIN contacts AS contact ON contact.account_id = linked AND contact.other_id = ?1
         WHERE EXISTS (SELECT 1 FROM matches WHERE id = ?2 AND scored_by = ?1)
         ON CONFLICT DO UPDATE SET name = excluded.name WHERE name <> excluded.name AND name <> 'Deleted player'`,
      )
      .bind(me.id, id, JSON.stringify(body.names)),
    db
      .prepare(
        `INSERT INTO history (account_id, match_id, seq)
         SELECT ?1, ?2, ${SEQ} WHERE EXISTS (SELECT 1 FROM matches WHERE id = ?2 AND scored_by = ?1)
         ON CONFLICT DO UPDATE SET seq = excluded.seq, deleted = 0`,
      )
      .bind(me.id, id),
    ...spread(db, JSON.stringify([id]), me.id),
  ]);
}

/** Out of this account's history; erased when it was the last. */
function deleteMatch(db: Db, account: string, id: string): Promise<Response> {
  return changed(db, account, [
    db.prepare(`UPDATE history SET deleted = 1, seq = ${SEQ} WHERE account_id = ?1 AND match_id = ?2 AND deleted = 0`).bind(account, id),
    db
      .prepare(`UPDATE accounts SET bytes = bytes - (SELECT size FROM matches WHERE id = ?2) WHERE id = (SELECT scored_by FROM matches WHERE id = ?2) AND NOT ${KEPT} AND ?1 = ?1`)
      .bind(account, id),
    db.prepare(`DELETE FROM seats WHERE match_id = ?2 AND NOT ${KEPT} AND ?1 = ?1`).bind(account, id),
    db.prepare(`DELETE FROM matches WHERE id = ?2 AND NOT ${KEPT} AND ?1 = ?1`).bind(account, id),
  ]);
}

/** What changed in the account after `since`, a page at a time. */
async function changes(db: Db, account: string, since: number): Promise<SyncPage> {
  // One batch, so nothing slips in between the number and what it counts.
  const [now, players, rows] = await db.batch<Record<string, unknown>>([
    db.prepare('SELECT seq FROM accounts WHERE id = ?1').bind(account),
    db.prepare('SELECT id, name, deleted FROM players WHERE account_id = ?1 AND seq > ?2').bind(account, since),
    db
      .prepare(
        `SELECT match_id AS id, seq, deleted, size FROM history LEFT JOIN matches ON matches.id = match_id
         WHERE account_id = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3`,
      )
      .bind(account, since, LIMITS.pageMatches),
  ]);
  const all = rows!.results as { id: string; seq: number; deleted: number; size: number | null }[];
  let bytes = 0;
  const page = all.filter(({ size }, i) => (bytes += size ?? 0) <= LIMITS.pageBytes || i === 0);
  const more = page.length < all.length || all.length === LIMITS.pageMatches;
  const wanted = JSON.stringify(page.filter(({ deleted }) => !deleted).map(({ id }) => id));
  const [bodies, names] = await db.batch<Record<string, unknown>>([
    db.prepare('SELECT id, scored_by, updated_at, body FROM matches WHERE id IN (SELECT value FROM json_each(?1))').bind(wanted),
    db.prepare('SELECT match_id, id, name, account_id FROM seats WHERE match_id IN (SELECT value FROM json_each(?1))').bind(wanted),
  ]);
  const matches = page.flatMap(({ id }): SyncPage['matches'] => {
    const match = (bodies!.results as { id: string; scored_by: string | null; updated_at: number; body: string }[]).find((one) => one.id === id);
    if (!match) return [{ id, deleted: true }];
    const seats = (names!.results as { match_id: string; id: string; name: string; account_id: string | null }[]).filter((one) => one.match_id === id);
    const seat = match.scored_by === account ? undefined : seats.find((one) => one.account_id === account)?.id;
    return [{ id, deleted: false, ...(seat ? { seat } : {}), updatedAt: match.updated_at, body: match.body, names: seats.map((one) => ({ id: one.id, name: one.name })) }];
  });
  return {
    seq: more ? page.at(-1)!.seq : (now!.results[0]!.seq as number),
    more,
    players: (players!.results as { id: string; name: string; deleted: number }[]).map((one) => ({ ...one, deleted: one.deleted === 1 })),
    matches,
  };
}

/** The account and all that is only its own, at once. */
async function erase(db: Db, account: string): Promise<void> {
  const alone = '(SELECT match_id FROM history AS h WHERE h.account_id = ?1 AND NOT EXISTS (SELECT 1 FROM history AS o WHERE o.match_id = h.match_id AND o.account_id <> ?1 AND o.deleted = 0))';
  await db.batch([
    db
      .prepare(
        `UPDATE accounts SET bytes = bytes - (SELECT SUM(size) FROM matches WHERE scored_by = accounts.id AND id IN ${alone})
         WHERE id IN (SELECT scored_by FROM matches WHERE id IN ${alone})`,
      )
      .bind(account),
    db.prepare(`DELETE FROM seats WHERE match_id IN ${alone}`).bind(account),
    db.prepare(`DELETE FROM matches WHERE id IN ${alone}`).bind(account),
    ...leaveOthers(db, account),
    db.prepare('UPDATE matches SET scored_by = NULL WHERE scored_by = ?1').bind(account),
    ...['history', 'players', 'sessions'].map((table) => db.prepare(`DELETE FROM ${table} WHERE account_id = ?1`).bind(account)),
    db.prepare('DELETE FROM accounts WHERE id = ?1').bind(account),
  ]);
}
