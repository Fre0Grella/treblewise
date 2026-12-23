
import type { FromRoom, ToRoom } from '@treblewise/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ROOMS_PER_DAY } from '../src/budget.js';
import worker, { type Env } from '../src/index.js';
import { checkRelay, giveRelay, RELAY, type RelayEnv } from '../src/relay.js';
import { database } from './database.js';
import { LASTS, Room, SILENT_MS, type RoomSocket, type RoomState } from '../src/room.js';

/** Cloudflare's side: gives numbered access, reports the usage it is told, and records what is taken back. */
function cloudflare() {
  const it = { given: 0, revoked: [] as string[], days: {} as Record<string, number>, users: {} as Record<string, number>, analytics: true, stuck: '' };
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/generate-ice-servers')) {
      it.given += 1;
      return Response.json({ iceServers: [{ urls: ['stun:x'] }, { urls: ['turn:x'], username: `user${it.given}`, credential: 'c' }] }, { status: 201 });
    }
    if (url.endsWith('/revoke')) {
      if (it.stuck && url.includes(it.stuck)) return new Response(null, { status: 500 });
      it.revoked.push(url.split('/').at(-2)!);
      return new Response(null, { status: 204 });
    }
    if (!it.analytics) return Response.json({ data: null, errors: [{ message: 'down' }] });
    const groups = (of: Record<string, number>, name: string) => Object.entries(of).map(([key, egressBytes]) => ({ dimensions: { [name]: key }, sum: { egressBytes } }));
    return Response.json({ data: { viewer: { accounts: [{ days: groups(it.days, 'date'), users: groups(it.users, 'username') }] } }, errors: null });
  });
  return it;
}
const relayEnv = (DB = database()): RelayEnv => ({ DB, TURN_KEY_ID: 'k', TURN_KEY_API_TOKEN: 't', CF_ANALYTICS_TOKEN: 'a', ACCOUNT_ID: 'i' });

class FakeSocket implements RoomSocket {
  readyState = 1;
  heard: FromRoom[] = [];
  pinged: Date | null = null;
  private attached: unknown = null;
  send = (data: string) => void this.heard.push(JSON.parse(data) as FromRoom);
  close = () => void (this.readyState = 3);
  serializeAttachment = (value: unknown) => void (this.attached = structuredClone(value));
  deserializeAttachment = () => this.attached;
  last = <T extends FromRoom['type']>(type: T) => this.heard.filter((m): m is Extract<FromRoom, { type: T }> => m.type === type).at(-1);
}

class FakeState implements RoomState {
  data = new Map<string, unknown>();
  alarm: number | null = null;
  sockets: FakeSocket[] = [];
  storage = {
    get: async <T>(key: string) => structuredClone(this.data.get(key)) as T | undefined,
    put: async (key: string, value: unknown) => void this.data.set(key, structuredClone(value)),
    deleteAll: async () => this.data.clear(),
    setAlarm: async (time: number) => void (this.alarm = time),
    deleteAlarm: async () => void (this.alarm = null),
  };
  acceptWebSocket = (socket: RoomSocket) => void this.sockets.push(socket as FakeSocket);
  getWebSockets = () => this.sockets.filter((socket) => socket.readyState === 1);
  setWebSocketAutoResponse = () => undefined;
  getWebSocketAutoResponseTimestamp = (socket: RoomSocket) => (socket as FakeSocket).pinged;
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.stubGlobal('WebSocketRequestResponsePair', class {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a room', () => {
  let state: FakeState;
  /** A new object each time, as after a sleep: nothing may depend on a field. */
  let env: RelayEnv;
  const room = () => new Room(state, env);
  const say = (socket: FakeSocket, message: ToRoom) => room().webSocketMessage(socket, JSON.stringify(message));
  async function enter(name: string, token?: string) {
    const socket = new FakeSocket();
    await room().connect(socket);
    await say(socket, { type: 'hello', name, ...(token ? { token } : {}) });
    return socket;
  }
  async function drop(socket: FakeSocket) {
    socket.close();
    await room().webSocketClose(socket);
  }
  async function two() {
    const token = (await room().open())!;
    const host = await enter('Ann', token);
    const guest = await enter('Bob');
    await say(host, { type: 'admit', yes: true });
    return { host, guest, token, guestToken: guest.last('seat')!.token };
  }

  beforeEach(() => {
    state = new FakeState();
    env = relayEnv();
  });

  it('lets in only whom the host says, and nobody after that', async () => {
    const token = (await room().open())!;
    const host = await enter('Ann', token);
    const nosy = await enter('Eve');
    expect(host.last('seats')!.asking).toBe('Eve');
    await say(nosy, { type: 'admit', yes: true }); // not hers to say
    expect(nosy.last('seat')).toBeUndefined();
    await say(host, { type: 'admit', yes: false });
    expect(nosy.last('refused')!.reason).toBe('declined');

    const guest = await enter('Bob');
    await say(host, { type: 'admit', yes: true });
    expect(guest.last('seat')!.seat).toBe('guest');
    expect(host.last('seats')).toMatchObject({ host: { name: 'Ann', here: true }, guest: { name: 'Bob', here: true }, asking: null });
    expect(host.last('seats')!.sync).toBe(guest.last('seats')!.sync);

    expect((await enter('Cid')).last('refused')!.reason).toBe('full');
    expect((await enter('Cid', 'f'.repeat(32))).last('refused')!.reason).toBe('gone');
    expect(await room().open()).toBeNull(); // the code is taken
  });

  it('hands each message to both in one order, and takes none from outside', async () => {
    const { host, guest } = await two();
    const outside = new FakeSocket();
    await room().connect(outside);
    const undo = (eventId: string): ToRoom => ({ type: 'pass', message: { type: 'undo', eventId } });
    await say(host, undo('1'));
    await say(guest, undo('2'));
    await say(outside, undo('3'));
    const passed = (socket: FakeSocket) => socket.heard.filter((m) => m.type === 'passed');
    expect(passed(host)).toEqual([
      { type: 'passed', from: 'host', message: { type: 'undo', eventId: '1' } },
      { type: 'passed', from: 'guest', message: { type: 'undo', eventId: '2' } },
    ]);
    expect(passed(guest)).toEqual(passed(host));
    expect(passed(outside)).toEqual([]);
  });

  it('says when someone drops, and lets them back with a new round', async () => {
    const { host, guest, guestToken } = await two();
    const first = host.last('seats')!.sync;
    await drop(guest);
    expect(host.last('seats')).toMatchObject({ guest: { here: false }, sync: null });
    const back = await enter('Bob', guestToken);
    expect(back.last('seat')!.seat).toBe('guest');
    expect(host.last('seats')!.sync).toBeTruthy();
    expect(host.last('seats')!.sync).not.toBe(first);
  });

  it('gives the relay to both, once an hour, and only while both are here', async () => {
    const cf = cloudflare();
    await checkRelay(env);
    const { host, guest } = await two();
    await say(guest, { type: 'relay' });
    await say(host, { type: 'relay' });
    expect(cf.given).toBe(1);
    expect(guest.last('relay')!.access!.iceServers[1]!.username).toBe('user1');
    expect(host.last('relay')).toEqual(guest.last('relay'));
    vi.advanceTimersByTime(55 * 60_000);
    host.pinged = guest.pinged = new Date();
    await checkRelay(env);
    await say(host, { type: 'relay' });
    expect(cf.given).toBe(2);
    await drop(guest);
    vi.advanceTimersByTime(3_600_000);
    await say(host, { type: 'relay' });
    expect(cf.given).toBe(2);
  });

  it('gives the seat to the newest tab', async () => {
    const { guest, guestToken } = await two();
    const again = await enter('Bob', guestToken);
    expect(guest.last('refused')!.reason).toBe('elsewhere');
    expect(again.last('seats')!.guest!.here).toBe(true);
  });

  it('notices a player who stopped answering', async () => {
    const { host, guest } = await two();
    vi.advanceTimersByTime(SILENT_MS + 1);
    host.pinged = new Date();
    await say(host, { type: 'pass', message: { type: 'undo', eventId: '1' } });
    expect(guest.readyState).toBe(3);
    expect(host.last('seats')!.guest!.here).toBe(false);
  });

  it('erases itself: unused, paused, over, or left', async () => {
    const token = (await room().open())!;
    expect(state.alarm).toBe(Date.now() + LASTS.unused);
    const waiting = await enter('Ann', token);
    await room().alarm();
    expect(waiting.last('refused')!.reason).toBe('gone');
    expect(state.data.size).toBe(0);

    let { host, guest } = await two();
    await room().alarm(); // someone is playing: not now
    expect(state.data.size).toBe(1);
    await drop(host);
    await drop(guest);
    expect(state.alarm).toBe(Date.now() + LASTS.paused);
    await room().alarm();
    expect(state.data.size).toBe(0);

    ({ host, guest } = await two());
    await say(host, { type: 'over', over: true });
    await drop(host);
    await drop(guest);
    expect(state.alarm).toBe(Date.now() + LASTS.over);

    state = new FakeState();
    ({ host, guest } = await two());
    await say(guest, { type: 'leave' });
    expect(host.last('refused')!.reason).toBe('ended');
    expect(state.data.size).toBe(0);
    expect(state.alarm).toBeNull();
  });

  it('cuts off a runaway, a message too long, and shrugs at rubbish', async () => {
    const { host, guest } = await two();
    await room().webSocketMessage(guest, '{nonsense');
    await room().webSocketMessage(guest, 'null');
    expect(guest.readyState).toBe(1);
    await room().webSocketMessage(guest, 'x'.repeat(1_000_001));
    expect(guest.readyState).toBe(3);
    const awake = room();
    for (let n = 0; n < 601; n += 1) await awake.webSocketMessage(host, '{"type":"over","over":false}');
    expect(host.readyState).toBe(3);
  });

  it('lets a player back in past connections that never said who they are', async () => {
    const { token } = await two();
    for (let n = 0; n < 12; n += 1) await room().connect(new FakeSocket());
    expect((await enter('Ann', token)).last('seat')!.seat).toBe('host');
  });

  it('writes "over" down only so many times', async () => {
    const { host } = await two();
    let writes = 0;
    const { put } = state.storage;
    state.storage.put = (key, value) => ((writes += 1), put(key, value));
    for (let n = 0; n < 100; n += 1) await say(host, { type: 'over', over: n % 2 === 0 });
    expect(writes).toBe(20);
  });
});

describe('the relay', () => {
  const HOUR = 3_600_000;
  const now = Date.parse('2027-01-20T12:00:00Z');

  it('gives an hour at a time, until the day’s hours are gone, then until the 31 days’ are', async () => {
    const env = relayEnv();
    const cf = cloudflare();
    let hours = 0;
    for (let day = 0; day < 31; day += 1) {
      const at = now + day * 24 * HOUR;
      await checkRelay(env, at);
      let today = 0;
      while (await giveRelay(env, at)) today += 1;
      expect(today).toBeLessThanOrEqual(60);
      hours += today;
    }
    expect(hours).toBe(Math.floor(RELAY.per31Days / RELAY.hourBytes));
    expect(cf.given).toBe(hours);
    // The first day has left the window.
    await checkRelay(env, now + 31 * 24 * HOUR);
    expect(await giveRelay(env, now + 31 * 24 * HOUR)).toMatchObject({ until: now + 31 * 24 * HOUR + HOUR });
  });

  it('gives nothing when the real usage is not known', async () => {
    const env = relayEnv();
    const cf = cloudflare();
    expect(await giveRelay(env, now)).toBeNull();
    await checkRelay(env, now);
    cf.analytics = false;
    await expect(checkRelay(env, now + HOUR)).rejects.toThrow(/unknown/);
    expect(await giveRelay(env, now + HOUR)).toBeNull();
    expect(cf.given).toBe(0);
  });

  it('believes the real usage when it is higher than our count', async () => {
    const env = relayEnv();
    const cf = cloudflare();
    cf.days = { '2027-01-19': RELAY.per31Days - RELAY.hourBytes };
    await checkRelay(env, now);
    expect(await giveRelay(env, now)).not.toBeNull();
    expect(await giveRelay(env, now)).toBeNull();
  });

  it('takes back the others when one cannot be, and tries that one again', async () => {
    const env = relayEnv();
    const cf = cloudflare();
    await checkRelay(env, now);
    await giveRelay(env, now);
    await giveRelay(env, now);
    cf.days = { '2027-01-20': RELAY.per31Days };
    cf.stuck = 'user1';
    await expect(checkRelay(env, now)).rejects.toThrow(/not taken back/);
    expect(cf.revoked).toEqual(['user2']);
    cf.stuck = '';
    await checkRelay(env, now);
    expect(cf.revoked).toEqual(['user2', 'user1']);
  });

  it('takes back the access of whoever uses it for more than video, and everyone’s past the cap', async () => {
    const env = relayEnv();
    const cf = cloudflare();
    await checkRelay(env, now);
    await giveRelay(env, now);
    await giveRelay(env, now);
    cf.users = { user1: 1e9, user2: RELAY.perAccess + 1 };
    await checkRelay(env, now);
    expect(cf.revoked).toEqual(['user2']);
    cf.days = { '2027-01-20': RELAY.per31Days };
    await checkRelay(env, now);
    expect(cf.revoked).toEqual(['user2', 'user1']);
    await giveRelay(env, now);
    await checkRelay(env, now + 2 * HOUR); // nothing left that is still valid
    expect(cf.revoked).toHaveLength(2);
  });
});

describe('the API', () => {
  let env: Env;
  let allowed: boolean;
  const call = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://x${path}`, init), env);

  beforeEach(() => {
    allowed = true;
    const rooms = new Map<string, Room>();
    const namespace: Env['ROOMS'] = {
      jurisdiction: () => namespace,
      idFromName: (name) => name,
      get: (id) => {
        const room = rooms.get(id as string) ?? new Room(new FakeState(), env);
        rooms.set(id as string, room);
        return room;
      },
    };
    env = {
      ROOMS: namespace,
      PRESENCE: namespace,
      CALLS: { limit: async () => ({ success: allowed }) },
      ...relayEnv(),
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      SYNC: { limit: async () => ({ success: true }) },
    };
  });

  it('opens a room with a code and a token', async () => {
    const response = await call('/api/rooms', { method: 'POST' });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ code: expect.stringMatching(/^[2-9A-Z]{6}$/), token: expect.stringMatching(/^[0-9a-f]{32}$/) });
  });

  it('stops at the day’s budget, at too many calls, and at anything else', async () => {
    const budget = env.DB.prepare(`INSERT INTO spent VALUES ('${new Date().toISOString().slice(0, 10)}', 'rooms', ${ROOMS_PER_DAY - 1})`);
    await budget.first();
    expect((await call('/api/rooms', { method: 'POST' })).status).toBe(201);
    expect((await call('/api/rooms', { method: 'POST' })).status).toBe(503);
    expect((await call('/api/rooms')).status).toBe(405);
    expect((await call('/api/other')).status).toBe(404);
    expect((await call('/api/rooms/nope/socket')).status).toBe(400);
    expect((await call('/api/rooms/K7M4QX/socket')).status).toBe(426);
    allowed = false;
    expect((await call('/api/rooms', { method: 'POST' })).status).toBe(429);
  });
});
