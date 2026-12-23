/**
 * The API at treblewise.pages.dev/api and /auth, reached only through the
 * Pages site (apps/web/functions). It opens rooms for online matches and passes
 * each socket to its room (room.ts), and keeps the accounts (accounts.ts).
 *
 * It must never bill: new rooms are counted per day, well under the free
 * tier, which other projects of the account share.
 */

import { newRoomCode, readRoomCode } from '@treblewise/core';

import { accountRoute, signIn, type AccountsEnv } from './accounts.js';
import { ROOMS_PER_DAY, spend } from './budget.js';
import { checkRelay, type RelayEnv } from './relay.js';

export { Room } from './room.js';

/** Just what is used of the rate limiter and Durable Objects, so tests can stand in for them. */
interface RoomNamespace {
  jurisdiction(name: 'eu'): RoomNamespace;
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}
export interface Env extends RelayEnv, AccountsEnv {
  ROOMS: RoomNamespace;
  /** Set by `npm run dev` only: the local runtime has no jurisdictions, and Google sends people back to localhost. */
  LOCAL?: string;
  CALLS: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

const fail = (status: number, error: string) => Response.json({ error }, { status });
const roomOf = (env: Env, code: string) => {
  const rooms = env.LOCAL ? env.ROOMS : env.ROOMS.jurisdiction('eu');
  return rooms.get(rooms.idFromName(code));
};

export default {
  /** Every minute (wrangler.jsonc). */
  scheduled: (_event: unknown, env: Env) => checkRelay(env),

  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const account = await accountRoute(request, env);
    if (account) return account;
    const socket = /^\/api\/rooms\/([^/]+)\/socket$/.exec(pathname);
    if (pathname !== '/api/rooms' && pathname !== '/auth/google' && !socket) return fail(404, 'not_found');
    if (!(await env.CALLS.limit({ key: request.headers.get('cf-connecting-ip') ?? 'unknown' })).success) return fail(429, 'rate_limited');
    if (pathname === '/auth/google') return signIn(request, env);

    if (socket) {
      const code = readRoomCode(socket[1]!);
      if (!code) return fail(400, 'bad_code');
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return fail(426, 'websocket');
      return roomOf(env, code).fetch(request);
    }

    if (request.method !== 'POST') return fail(405, 'method');
    if (!(await spend(env.DB, 'rooms', ROOMS_PER_DAY))) return fail(503, 'budget');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const code = newRoomCode(crypto.getRandomValues(new Uint8Array(6)));
      const opened = await roomOf(env, code).fetch(new Request('https://room/', { method: 'POST' }));
      if (opened.ok) return Response.json({ code, ...((await opened.json()) as { token: string }) }, { status: 201 });
    }
    return fail(503, 'no_code');
  },
};
