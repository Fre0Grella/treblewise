import type { FromPresence, Here, ToPresence } from '@treblewise/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../src/budget.js';
import { GONE_MS, Presence, type PresenceState } from '../src/presence.js';
import type { RoomSocket } from '../src/room.js';
import { database } from './database.js';

class FakeSocket implements RoomSocket {
  readyState = 1;
  heard: FromPresence[] = [];
  pinged: Date | null = null;
  private attached: unknown = null;
  constructor(readonly id: string) {}
  send = (data: string) => void this.heard.push(JSON.parse(data) as FromPresence);
  close = () => void (this.readyState = 3);
  serializeAttachment = (value: unknown) => void (this.attached = structuredClone(value));
  deserializeAttachment = () => this.attached;
}

let db: Db;
let sockets: FakeSocket[];
const state: PresenceState = {
  acceptWebSocket: (socket) => void sockets.push(socket as FakeSocket),
  getWebSockets: (tag) => sockets.filter((socket) => socket.readyState === 1 && (!tag || socket.id === tag)),
  setWebSocketAutoResponse: () => undefined,
  getWebSocketAutoResponseTimestamp: (socket) => (socket as FakeSocket).pinged,
};
/** A new object each time, as after a sleep. */
const hub = () => new Presence(state, { DB: db });
const say = (socket: FakeSocket, message: ToPresence) => hub().webSocketMessage(socket, JSON.stringify(message));
async function enter(id: string, here: Here = 'online') {
  const socket = new FakeSocket(id);
  hub().connect(socket, id);
  await say(socket, { type: 'here', here });
  return socket;
}
async function leave(socket: FakeSocket) {
  socket.close();
  await hub().webSocketClose(socket);
}
const run = (sql: string) => db.prepare(sql).all();
const CODE = 'K7M4QX';

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.stubGlobal('WebSocketRequestResponsePair', class {});
  db = database();
  sockets = [];
  for (const id of ['ann', 'bob', 'eve']) await run(`INSERT INTO accounts (id, google_sub, email, created_at) VALUES ('${id}', '${id}', 'e', 1)`);
  // Ann and Bob are friends; Eve asked Ann, who has not answered.
  await run("INSERT INTO contacts (account_id, other_id, rule) VALUES ('ann', 'bob', 'ask'), ('bob', 'ann', 'always'), ('ann', 'eve', 'asked'), ('eve', 'ann', 'ask')");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('who is online', () => {
  it('is told to friends, and to nobody else', async () => {
    const eve = await enter('eve');
    const bob = await enter('bob');
    const ann = await enter('ann', 'match');
    expect(ann.heard).toEqual([{ type: 'friends', here: { bob: 'online' } }]);
    expect(bob.heard.at(-1)).toEqual({ type: 'friend', id: 'ann', here: 'match' });
    expect(eve.heard).toEqual([{ type: 'friends', here: {} }]);
    await leave(ann);
    expect(bob.heard.at(-1)).toEqual({ type: 'friend', id: 'ann', here: null });
    expect(eve.heard).toHaveLength(1);
  });

  it('is nothing for someone who does not want to be seen', async () => {
    await run("UPDATE accounts SET hidden = 1 WHERE id = 'ann'");
    const bob = await enter('bob');
    const ann = await enter('ann');
    expect(bob.heard.at(-1)).toEqual({ type: 'friend', id: 'ann', here: null });
    expect(ann.heard.at(-1)).toEqual({ type: 'friends', here: { bob: 'online' } });
    await say(bob, { type: 'here', here: 'online' });
    expect(bob.heard.at(-1)).toEqual({ type: 'friends', here: {} });
    await say(bob, { type: 'invite', to: 'ann', code: CODE, game: '501' });
    expect(bob.heard.at(-1)).toEqual({ type: 'declined', from: 'ann', code: CODE });
  });

  it('follows all of someone’s devices', async () => {
    const bob = await enter('bob');
    const phone = await enter('ann', 'phone');
    const laptop = await enter('ann');
    expect(bob.heard.at(-1)).toMatchObject({ here: 'online' });
    await leave(laptop);
    expect(bob.heard.at(-1)).toMatchObject({ here: 'phone' });
    const count = bob.heard.length;
    await enter('ann', 'phone');
    await leave(phone);
    expect(bob.heard.slice(count).every((one) => one.type === 'friend' && one.here === 'phone')).toBe(true);
  });

  it('lets go of whoever stopped pinging', async () => {
    const ann = await enter('ann');
    vi.advanceTimersByTime(GONE_MS + 1);
    const bob = await enter('bob');
    expect(ann.readyState).toBe(3);
    expect(bob.heard.at(-1)).toEqual({ type: 'friends', here: {} });
  });
});

describe('an invite', () => {
  it('reaches a friend on every device, and is over on all once answered', async () => {
    const ann = await enter('ann');
    const [bob, other] = [await enter('bob'), await enter('bob')];
    await say(ann, { type: 'invite', to: 'bob', code: CODE, game: '501' });
    for (const one of [bob, other]) expect(one.heard.at(-1)).toEqual({ type: 'invite', from: 'ann', code: CODE, game: '501' });
    await say(bob, { type: 'answer', to: 'ann', code: CODE, yes: false });
    expect(other.heard.at(-1)).toEqual({ type: 'answered', from: 'ann', code: CODE });
    expect(ann.heard.at(-1)).toEqual({ type: 'declined', from: 'bob', code: CODE });
  });

  it('does not reach a stranger, someone in a match, or anyone with a bad code', async () => {
    const eve = await enter('eve');
    const ann = await enter('ann');
    const bob = await enter('bob', 'match');
    const [a, b] = [ann.heard.length, bob.heard.length];
    await say(eve, { type: 'invite', to: 'ann', code: CODE, game: '501' });
    expect(eve.heard.at(-1)).toMatchObject({ type: 'declined' });
    await say(ann, { type: 'invite', to: 'bob', code: 'javascript:', game: '501' });
    expect(ann.heard).toHaveLength(a);
    await say(ann, { type: 'invite', to: 'bob', code: CODE, game: '501' });
    expect(ann.heard.at(-1)).toMatchObject({ type: 'declined', from: 'bob' });
    expect(bob.heard).toHaveLength(b);
  });
});

it('refuses what is no message, and an account that sends too many', async () => {
  const ann = await enter('ann');
  await hub().webSocketMessage(ann, 'null');
  await hub().webSocketMessage(ann, '{"type":"here","here":"rich"}');
  expect(ann.readyState).toBe(1);
  const one = hub();
  for (let i = 0; i <= 200; i += 1) await one.webSocketMessage(ann, 'null');
  expect(ann.readyState).toBe(3);
});
