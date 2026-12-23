import type { FromPresence, ToPresence } from '@treblewise/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPresence, NOBODY, type PresenceState } from '@/account/presence.js';
import type { LinkEvents } from '@/online/socket.js';

let state: PresenceState;
let events: LinkEvents<FromPresence>;
let sent: ToPresence[];
let news: number;
let left: number;
let room: { code: string } | 'busy';

function start() {
  const slice = { get: () => state, set: (patch: Partial<PresenceState>) => void (state = { ...state, ...patch }) };
  const presence = createPresence(slice, {
    connect: (given) => ((events = given), { send: (message) => void sent.push(message), close: () => undefined }),
    onNews: () => void (news += 1),
    openRoom: async () => room,
    leaveRoom: () => void (left += 1),
  });
  presence.refresh(['luca']);
  presence.open();
  events.onOpen();
  sent = [];
  return presence;
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 23, 21, 40) });
  localStorage.clear();
  [state, sent, news, left, room] = [NOBODY, [], 0, 0, { code: 'K7M4QX' }];
});
afterEach(() => vi.useRealTimers());

const invite: FromPresence = { type: 'invite', from: 'luca', code: 'AAAAAA', game: '501' };

describe('friends with the app open', () => {
  it('come and go, and one I do not know is news', () => {
    start();
    events.onMessage({ type: 'friends', here: { luca: 'online' } });
    events.onMessage({ type: 'friend', id: 'luca', here: 'match' });
    expect([state.friends, news]).toEqual([{ luca: 'match' }, 0]);
    events.onMessage({ type: 'friend', id: 'nico', here: 'online' });
    events.onMessage({ type: 'friend', id: 'luca', here: null });
    expect([state.friends, news]).toEqual([{ nico: 'online' }, 1]);
    events.onDrop();
    expect(state).toMatchObject({ connected: false, friends: {} });
  });
});

describe('being asked', () => {
  it('lasts a minute, then stays as missed for the day', () => {
    start();
    events.onMessage(invite);
    expect(state.invites).toHaveLength(1);
    vi.advanceTimersByTime(60_000);
    expect(state.invites).toEqual([]);
    expect(state.missed).toMatchObject([{ from: 'luca' }]);
    start();
    expect(state.missed).toHaveLength(1);
    vi.setSystemTime(new Date(2026, 11, 24, 9));
    start();
    expect(state.missed).toEqual([]);
  });

  it('is not missed once answered, here or on another device', () => {
    const presence = start();
    events.onMessage(invite);
    presence.answer(state.invites[0]!, false);
    expect(sent).toEqual([{ type: 'answer', to: 'luca', code: 'AAAAAA', yes: false }]);
    events.onMessage(invite);
    events.onMessage({ type: 'answered', from: 'luca', code: 'AAAAAA' });
    vi.advanceTimersByTime(60_000);
    expect(state).toMatchObject({ invites: [], missed: [] });
  });

  it('goes away when a match begins, and never comes up in one', () => {
    const presence = start();
    events.onMessage(invite);
    presence.setHere('match');
    expect(state).toMatchObject({ invites: [], missed: [{ from: 'luca' }] });
    events.onMessage(invite);
    expect(state).toMatchObject({ invites: [], missed: [{ from: 'luca' }] });
    expect(sent.at(-1)).toMatchObject({ type: 'answer', yes: false });
  });
});

it('leaves an invite on a phone for the computer to answer', () => {
  const presence = start();
  presence.setHere('phone');
  sent = [];
  events.onMessage(invite);
  expect([state.invites.length, sent]).toEqual([1, []]);
});

describe('asking', () => {
  it('opens a room and sends its code; a no closes it', async () => {
    const presence = start();
    await presence.ask('luca', '501');
    expect(sent).toEqual([{ type: 'invite', to: 'luca', code: 'K7M4QX', game: '501' }]);
    events.onMessage({ type: 'declined', from: 'luca', code: 'K7M4QX' });
    expect([state.asking, state.failed, left]).toEqual([null, 'declined', 1]);
  });

  it('gives up after a minute, but not on who came', async () => {
    const presence = start();
    await presence.ask('luca', '501');
    vi.advanceTimersByTime(60_000);
    expect([state.failed, left, sent.at(-1)]).toEqual(['silent', 1, { type: 'cancel', to: 'luca', code: 'K7M4QX' }]);
    await presence.ask('luca', '501');
    presence.accepted();
    vi.advanceTimersByTime(60_000);
    expect([state.failed, left]).toEqual([null, 1]);
  });

  it('closes a room that opens after all was called off, and says when there is none', async () => {
    const presence = start();
    const asked = presence.ask('luca', '501');
    presence.stopAsking();
    await asked;
    expect([state.asking, left, sent]).toEqual([null, 1, []]);
    room = 'busy';
    await presence.ask('luca', '501');
    expect(state).toMatchObject({ asking: null, failed: 'busy' });
  });
});
