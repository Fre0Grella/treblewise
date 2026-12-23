/**
 * The contributions Worker: a mailbox in R2 for photographs players send, which
 * the home server empties (docs/design/photo-contributions.md).
 *
 * R2 has no spending cap of its own. This Worker is it: every operation R2
 * bills is spent from a daily budget in D1 first, and refused once the day's is
 * gone, so the bucket cannot leave the free tier whatever happens to traffic.
 * Copied from BottleCount's cover photos (its ADR 0007), whose budget shares
 * the account's free tier with this one: the two must add up under it.
 */

import { CONTRIBUTION_ID, MAX_CONTRIBUTION_BYTES } from '@treblewise/core';

export const CONTRIB_BUDGET = {
  /**
   * 5 of the account's free 10 GB; BottleCount keeps 4, so 1 GB is left for a
   * miscount or a race. Emptied whenever the home server collects.
   */
  storageBytes: 5_000_000_000,
  /** Uploads (Class A): 31 days is 3,100 of the free 1M. */
  writesPerDay: 100,
  /** Downloads by the home server (Class B): 31 days is 9,300 of the free 10M. */
  readsPerDay: 300,
} as const;

/** Just what is used of R2, D1 and the rate limiter, so tests can stand in for them. */
export interface Bucket {
  put(key: string, value: Uint8Array): Promise<unknown>;
  get(key: string): Promise<{ body: ReadableStream } | null>;
  delete(key: string): Promise<unknown>;
}
export interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
export interface Db {
  prepare(sql: string): Statement;
}
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  BUCKET: Bucket;
  DB: Db;
  UPLOADS: RateLimit;
  /** Held only by the home server (Wrangler secret). */
  ADMIN_TOKEN: string;
  TURNSTILE_SECRET: string;
  /** The app's origins, separated by spaces: the only ones CORS lets send. */
  ALLOWED_ORIGIN: string;
}

const keyOf = (id: string) => `contrib/${id}.zip`;
const fail = (status: number, error: string) => Response.json({ error }, { status });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === '/contributions') {
      const allowed = env.ALLOWED_ORIGIN.split(' ');
      const origin = request.headers.get('origin') ?? '';
      const cors = { 'access-control-allow-origin': allowed.includes(origin) ? origin : allowed[0]!, vary: 'origin' };
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            ...cors,
            'access-control-allow-methods': 'POST',
            'access-control-allow-headers': 'content-type, x-contribution-id, x-turnstile-token',
            'access-control-max-age': '86400',
          },
        });
      }
      if (request.method !== 'POST') return fail(405, 'method');
      const response = await receive(request, env);
      for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
      return response;
    }

    const admin = /^\/admin\/(?:pending|contributions\/(c_[0-9A-Z]{12}))$/.exec(pathname);
    if (!admin) return fail(404, 'not_found');
    if (!(await authorised(request, env.ADMIN_TOKEN))) return fail(401, 'unauthorised');
    const id = admin[1];

    if (!id && request.method === 'GET') {
      const { results } = await env.DB.prepare(
        'SELECT id, bytes, stored_at FROM contributions ORDER BY stored_at',
      ).all<{ id: string; bytes: number; stored_at: string }>();
      return Response.json({ pending: results });
    }
    if (id && request.method === 'GET') {
      if (!(await spend(env.DB, 'read', CONTRIB_BUDGET.readsPerDay))) return fail(503, 'budget');
      const object = await env.BUCKET.get(keyOf(id));
      if (!object) return fail(404, 'not_found');
      return new Response(object.body, { headers: { 'content-type': 'application/zip' } });
    }
    if (id && request.method === 'DELETE') {
      // Deletes are free in R2 and never refused. Object first, record after,
      // so the ledger never counts less than the bucket holds.
      await env.BUCKET.delete(keyOf(id));
      await env.DB.prepare('DELETE FROM contributions WHERE id = ?1').bind(id).run();
      return new Response(null, { status: 204 });
    }
    return fail(405, 'method');
  },
};

async function receive(request: Request, env: Env): Promise<Response> {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (!(await env.UPLOADS.limit({ key: ip })).success) return fail(429, 'rate_limited');

  const id = request.headers.get('x-contribution-id') ?? '';
  if (!CONTRIBUTION_ID.test(id)) return fail(400, 'bad_id');
  if (!(await human(request.headers.get('x-turnstile-token'), ip, env.TURNSTILE_SECRET))) {
    return fail(403, 'turnstile');
  }

  const bytes = await readCapped(request, MAX_CONTRIBUTION_BYTES);
  if (!bytes) return fail(413, 'too_big');
  // The zip is checked in full at home; unpacking it here would cost CPU time.
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
    return fail(415, 'not_zip');
  }

  try {
    const stored = await env.DB.prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM contributions').first<{
      total: number;
    }>();
    if (!stored) return fail(503, 'budget');
    if (stored.total + bytes.byteLength > CONTRIB_BUDGET.storageBytes) return fail(507, 'full');
    if (!(await spend(env.DB, 'write', CONTRIB_BUDGET.writesPerDay))) return fail(503, 'budget');
    // Recorded before the object exists, so the ledger never under-counts what
    // the bucket holds; a taken ID inserts nothing, so one upload can't overwrite another.
    const inserted = await env.DB.prepare(
      'INSERT INTO contributions (id, bytes, stored_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING RETURNING id',
    )
      .bind(id, bytes.byteLength, new Date().toISOString())
      .first();
    if (!inserted) return fail(409, 'exists');
  } catch {
    // A ledger that cannot answer is a budget that cannot be checked: refuse.
    return fail(503, 'budget');
  }

  try {
    await env.BUCKET.put(keyOf(id), bytes);
  } catch (error) {
    await env.DB.prepare('DELETE FROM contributions WHERE id = ?1').bind(id).run();
    throw error;
  }
  return Response.json({ id }, { status: 201 });
}

/** One operation from today's budget for `kind`; false when there is none. */
export async function spend(db: Db, kind: 'write' | 'read', limit: number, now = new Date()): Promise<boolean> {
  try {
    // One statement: the first of the day inserts 1, every later one adds 1
    // only while under the limit. Over it, the update matches nothing and
    // RETURNING yields no row, which is the answer "spent".
    const row = await db
      .prepare(
        `INSERT INTO r2_usage (day, kind, count) VALUES (?1, ?2, 1)
         ON CONFLICT (day, kind) DO UPDATE SET count = count + 1 WHERE count < ?3
         RETURNING count`,
      )
      .bind(now.toISOString().slice(0, 10), kind, limit)
      .first<{ count: number }>();
    return row !== null && row.count <= limit;
  } catch {
    return false;
  }
}

/** The body, read a chunk at a time so a false content-length can't get past `max`; null when over. */
async function readCapped(request: Request, max: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get('content-length')) > max) return null;
  if (!request.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

async function human(token: string | null, ip: string, secret: string): Promise<boolean> {
  if (!token) return false;
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  form.append('remoteip', ip);
  try {
    const answer = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
    });
    return ((await answer.json()) as { success?: boolean }).success === true;
  } catch {
    return false;
  }
}

/** Compares SHA-256 digests byte by byte, so the time taken says nothing about the token. */
async function authorised(request: Request, token: string): Promise<boolean> {
  if (!token) return false;
  const digest = async (text: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  const [given, expected] = await Promise.all([
    digest(request.headers.get('authorization') ?? ''),
    digest(`Bearer ${token}`),
  ]);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= given[i]! ^ expected[i]!;
  return difference === 0;
}
