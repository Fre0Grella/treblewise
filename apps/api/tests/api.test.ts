import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import type { FromRoom, ToRoom } from '@treblewise/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ROOMS_PER_DAY } from '../src/budget.js';
import worker, { type Env } from '../src/index.js';
import { LASTS, Room, SILENT_MS, type RoomSocket, type RoomState } from '../src/room.js';

const migration = readFileSync(new URL('../migrations/0001_spent.sql', import.meta.url), 'utf8');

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
  const room = () => new Room(state);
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

  beforeEach(() => (state = new FakeState()));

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
    for (let n = 0; n < 201; n += 1) await awake.webSocketMessage(host, '{"type":"over","over":false}');
    expect(host.readyState).toBe(3);
  });
});

describe('the API', () => {
  let env: Env;
  let allowed: boolean;
  const call = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://x${path}`, init), env);

  beforeEach(() => {
    allowed = true;
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(migration);
    const rooms = new Map<string, Room>();
    const namespace: Env['ROOMS'] = {
      jurisdiction: () => namespace,
      idFromName: (name) => name,
      get: (id) => {
        const room = rooms.get(id as string) ?? new Room(new FakeState());
        rooms.set(id as string, room);
        return room;
      },
    };
    env = {
      ROOMS: namespace,
      CALLS: { limit: async () => ({ success: allowed }) },
      DB: {
        prepare(sql) {
          let values: unknown[] = [];
          const statement = {
            bind: (...bound: unknown[]) => ((values = bound), statement),
            first: async <T>() => (sqlite.prepare(sql).get(...(values as never[])) as T) ?? null,
          };
          return statement;
        },
      },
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
