import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import worker, { CONTRIB_BUDGET, spend, type Bucket, type Db, type Env, type Statement } from '../src/index.js';

const migration = readFileSync(new URL('../migrations/0001_contributions.sql', import.meta.url), 'utf8');

/** D1 on Node's own SQLite, so the real SQL runs, the budget's upsert included. */
function sqliteD1(): Db & { sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migration);
  return {
    sqlite,
    prepare(sql) {
      let values: unknown[] = [];
      const statement: Statement = {
        bind: (...bound) => ((values = bound), statement),
        first: async <T>() => (sqlite.prepare(sql).get(...(values as never[])) as T) ?? null,
        all: async <T>() => ({ results: sqlite.prepare(sql).all(...(values as never[])) as T[] }),
        run: async () => sqlite.prepare(sql).run(...(values as never[])),
      };
      return statement;
    },
  };
}

function memoryBucket(): Bucket & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    put: async (key, value) => objects.set(key, value),
    get: async (key) => (objects.has(key) ? { body: new Response(objects.get(key)).body! } : null),
    delete: async (key) => objects.delete(key),
  };
}

const ID = 'c_7K2MQP4X9DNR';
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);

let env: Env & { DB: ReturnType<typeof sqliteD1>; BUCKET: ReturnType<typeof memoryBucket> };
let human: boolean;

beforeEach(() => {
  human = true;
  env = {
    DB: sqliteD1(),
    BUCKET: memoryBucket(),
    UPLOADS: { limit: async () => ({ success: true }) },
    ADMIN_TOKEN: 'secret',
    TURNSTILE_SECRET: 'turnstile',
    ALLOWED_ORIGIN: 'https://app.example',
  };
  vi.stubGlobal('fetch', async () => Response.json({ success: human }));
});
afterEach(() => vi.unstubAllGlobals());

function upload(body: Uint8Array | ReadableStream<Uint8Array> = ZIP, headers: Record<string, string> = {}) {
  return worker.fetch(
    new Request('https://w.example/contributions', {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { 'x-contribution-id': ID, 'x-turnstile-token': 'token', ...headers },
    } as RequestInit),
    env,
  );
}

function admin(path: string, method = 'GET', token = 'secret') {
  return worker.fetch(
    new Request(`https://w.example/admin/${path}`, { method, headers: { authorization: `Bearer ${token}` } }),
    env,
  );
}

describe('POST /contributions', () => {
  it('stores the zip under its ID, records it, and lets the app read the answer', async () => {
    const response = await upload();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: ID });
    expect(response.headers.get('access-control-allow-origin')).toBe('https://app.example');
    expect(env.BUCKET.objects.get(`contrib/${ID}.zip`)).toEqual(ZIP);
    expect(env.DB.sqlite.prepare('SELECT id, bytes FROM contributions').all()).toEqual([
      { id: ID, bytes: ZIP.byteLength },
    ]);
  });

  it('answers each of the app\'s addresses, and no other', async () => {
    env.ALLOWED_ORIGIN = 'https://new.example https://app.example';
    const allowed = async (origin: string) => (await upload(ZIP, { origin })).headers.get('access-control-allow-origin');
    expect(await allowed('https://app.example')).toBe('https://app.example');
    expect(await allowed('https://new.example')).toBe('https://new.example');
    expect(await allowed('https://evil.example')).toBe('https://new.example');
  });

  it('refuses, and stores nothing, when a check fails', async () => {
    const cases: [() => Promise<Response>, number][] = [
      [() => upload(ZIP, { 'x-contribution-id': 'c_lower' }), 400],
      [() => upload(new Uint8Array([1, 2, 3, 4])), 415],
      [() => upload(new Uint8Array(25_000_001)), 413],
      // A streamed body, with no length to trust, is still cut off at the limit.
      [() => upload(chunked(30_000_000)), 413],
    ];
    for (const [send, status] of cases) expect((await send()).status).toBe(status);

    human = false;
    expect((await upload()).status).toBe(403);
    env.UPLOADS = { limit: async () => ({ success: false }) };
    expect((await upload()).status).toBe(429);
    expect(env.BUCKET.objects.size).toBe(0);
  });

  it('never overwrites a stored contribution', async () => {
    expect((await upload()).status).toBe(201);
    expect((await upload(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9]))).status).toBe(409);
    expect(env.BUCKET.objects.get(`contrib/${ID}.zip`)).toEqual(ZIP);
  });

  it('refuses once the bucket would pass its storage cap', async () => {
    env.DB.sqlite.exec(`INSERT INTO contributions VALUES ('c_000000000000', ${CONTRIB_BUDGET.storageBytes - 3}, 'x')`);
    expect((await upload()).status).toBe(507);
  });

  it('refuses once the day is spent, and when the ledger cannot answer', async () => {
    const day = new Date().toISOString().slice(0, 10);
    env.DB.sqlite.exec(`INSERT INTO r2_usage VALUES ('${day}', 'write', ${CONTRIB_BUDGET.writesPerDay})`);
    expect((await upload()).status).toBe(503);

    env.DB = { ...env.DB, prepare: () => { throw new Error('D1 down'); } };
    expect((await upload()).status).toBe(503);
    expect(env.BUCKET.objects.size).toBe(0);
  });

  it('takes the record back out when the put fails', async () => {
    env.BUCKET.put = async () => { throw new Error('R2 down'); };
    await expect(upload()).rejects.toThrow('R2 down');
    expect(env.DB.sqlite.prepare('SELECT * FROM contributions').all()).toEqual([]);
  });

  it('answers the preflight for the app only', async () => {
    const response = await worker.fetch(new Request('https://w.example/contributions', { method: 'OPTIONS' }), env);
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://app.example');
    expect(response.headers.get('access-control-allow-headers')).toContain('x-turnstile-token');
  });
});

describe('spend', () => {
  it('counts up to the limit, refuses past it, and starts again the next day', async () => {
    const db = sqliteD1();
    const monday = new Date('2026-12-07T23:00:00Z');
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await spend(db, 'read', 3, monday));
    expect(results).toEqual([true, true, true, false]);
    expect(await spend(db, 'write', 3, monday)).toBe(true);
    expect(await spend(db, 'read', 3, new Date('2026-12-08T00:00:00Z'))).toBe(true);
  });
});

describe('/admin', () => {
  it('lists what is waiting from D1 alone, then streams and deletes it', async () => {
    await upload();
    const get = vi.spyOn(env.BUCKET, 'get');
    const pending = await (await admin('pending')).json();
    expect(pending).toEqual({ pending: [expect.objectContaining({ id: ID, bytes: ZIP.byteLength })] });
    expect(get).not.toHaveBeenCalled();

    const download = await admin(`contributions/${ID}`);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(ZIP);

    expect((await admin(`contributions/${ID}`, 'DELETE')).status).toBe(204);
    expect(env.BUCKET.objects.size).toBe(0);
    expect(await (await admin('pending')).json()).toEqual({ pending: [] });
  });

  it('spends a read per download and refuses once they are spent', async () => {
    await upload();
    const day = new Date().toISOString().slice(0, 10);
    env.DB.sqlite.exec(`INSERT INTO r2_usage VALUES ('${day}', 'read', ${CONTRIB_BUDGET.readsPerDay})`);
    expect((await admin(`contributions/${ID}`)).status).toBe(503);
  });

  it('wants the admin token', async () => {
    expect((await admin('pending', 'GET', 'wrong')).status).toBe(401);
    expect((await admin(`contributions/${ID}`, 'DELETE', '')).status).toBe(401);
  });
});

function chunked(size: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= size) return controller.close();
      const chunk = new Uint8Array(1_000_000);
      chunk.set([0x50, 0x4b, 0x03, 0x04]);
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
}
