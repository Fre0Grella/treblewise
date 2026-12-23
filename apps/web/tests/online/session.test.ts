import { hit, MISS, reduceGame, type FromRoom, type GameConfig, type Hit, type Passed, type Seat, type ToRoom } from '@treblewise/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createOnline, OFF, type OnlineDeps, type OnlineState } from '@/online/session.js';
import type { RoomLinkEvents } from '@/online/socket.js';
import type { StoredMatch } from '@/storage/types.js';

/**
 * Two sessions and a stand-in for the room (the real one has its own tests in
 * apps/api): it queues what it is sent, and hands it on one by one with
 * `settle`, so a test can cut a connection between a dart and its echo.
 */
function world() {
  const queue: { from: Seat; message: Passed }[] = [];
  const links: Partial<Record<Seat, RoomLinkEvents>> = {};
  const ids: Record<Seat, string> = { host: 'ann', guest: 'bob' };
  let round = 0;
  const erased: Seat[] = [];

  const tell = (message: FromRoom) => (['host', 'guest'] as const).forEach((seat) => links[seat]?.onMessage(structuredClone(message)));
  const seats = () =>
    tell({
      type: 'seats',
      host: { name: 'Ann', here: !!links.host },
      guest: { name: 'Bob', here: !!links.guest },
      asking: null,
      sync: links.host && links.guest ? `round-${++round}` : null,
    });

  function player(seat: Seat) {
    const saved = new Map<string, StoredMatch>();
    let state: OnlineState = OFF;
    let storage: string | null = null;
    const deps: OnlineDeps = {
      connect(_code, events) {
        queueMicrotask(() => events.onOpen());
        return {
          send(message: ToRoom) {
            if (message.type === 'hello') {
              links[seat] = events;
              events.onMessage({ type: 'seat', seat, token: `token-${seat}` });
              seats();
            } else if (links[seat] !== events) return;
            else if (message.type === 'pass') queue.push({ from: seat, message: structuredClone(message.message) });
            else if (message.type === 'leave') {
              erased.push(seat);
              links[seat === 'host' ? 'guest' : 'host']?.onMessage({ type: 'refused', reason: 'ended' });
            }
          },
          close: () => links[seat] === events && delete links[seat],
        };
      },
      openRoom: async () => ({ code: 'K7M4QX', token: 'token-host' }),
      save: async (match) => saved.set(match.id, structuredClone(match)),
      load: async (id) => saved.get(id),
      video: { meet: () => undefined, hear: () => undefined, onRelay: () => undefined, end: () => undefined },
      known: (id) => id === 'someone-elses-match',
      onChange: vi.fn(),
    };
    const slice = { get: () => state, set: (patch: Partial<OnlineState>) => void (state = { ...state, ...patch }) };
    const make = () => createOnline(slice, deps);
    let session = make();
    const me = { id: ids[seat], name: seat === 'host' ? 'Ann' : 'Bob' };
    return {
      get it() {
        return session;
      },
      get state() {
        return state;
      },
      me,
      saved,
      deps,
      /** The connection goes, as with the Wi-Fi off. */
      cut() {
        const events = links[seat]!;
        delete links[seat];
        events.onDrop();
        seats();
        return () => {
          events.onOpen(); // the socket connects again by itself, and says hello
        };
      },
      /** A reload: memory gone, storage kept. */
      async reload() {
        storage = JSON.stringify(state.room); // the two share this test's localStorage
        const had = links[seat];
        delete links[seat];
        if (had) seats();
        state = OFF;
        session = make();
        localStorage.setItem('treblewise.online', storage!);
        await session.recall();
      },
      throwDart: (value: Hit) => session.throwDart({ hit: value, source: 'manual' }),
      events: () => state.match?.events.map((event) => event.id) ?? [],
      left: () => {
        const { legs, current } = reduceGame(state.match!.config, state.match!.events);
        return { left: Object.values(legs.at(-1)?.remaining ?? {}), next: current?.playerId };
      },
    };
  }

  const ann = player('host');
  const bob = player('guest');
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  async function settle(count = Infinity) {
    for (let n = 0; n < count; n += 1) {
      await flush();
      const next = queue.shift();
      if (!next) return;
      tell({ type: 'passed', ...next });
    }
  }
  return { ann, bob, settle, queue, erased, flush };
}

const T20 = hit(20, 'treble');
const x01 = (first: 'ann' | 'friend' = 'ann'): GameConfig => {
  const players = [{ id: 'ann', name: 'Ann' }, { id: 'online:bob', name: 'Bob', temporary: true }];
  return { startScore: 501, inRule: 'straight', outRule: 'double', legsPerSet: 1, setsToWin: 1, players: first === 'ann' ? players : players.reverse() };
};

async function playing(config = x01()) {
  const w = world();
  await w.ann.it.host(w.ann.me);
  w.bob.it.join('K7M4QX', w.bob.me);
  await w.settle();
  w.ann.it.start(config);
  await w.settle();
  return w;
}
/** Both copies hold the same darts and the same count. */
function equal({ ann, bob }: ReturnType<typeof world>) {
  expect(ann.events()).toEqual(bob.events());
  expect(ann.state.match!.online.n).toBe(bob.state.match!.online.n);
  expect(ann.left().left).toEqual(bob.left().left);
}

describe('an online match', () => {
  beforeEach(() => localStorage.clear());

  it('starts on both, each with their own player and the friend as a guest', async () => {
    const { ann, bob } = await playing();
    expect(ann.state.match!.id).toBe(bob.state.match!.id);
    expect(ann.state.match!.config.players).toEqual([{ id: 'ann', name: 'Ann' }, { id: 'online:bob', name: 'Bob', temporary: true }]);
    expect(bob.state.match!.config.players).toEqual([{ id: 'online:ann', name: 'Ann', temporary: true }, { id: 'bob', name: 'Bob' }]);
  });

  it('takes darts from whoever is to throw, and only from them', async () => {
    const w = await playing();
    w.bob.throwDart(T20); // not his turn
    await w.settle();
    expect(w.ann.events()).toHaveLength(0);
    // Four quick taps: the fourth is Bob's to throw.
    for (let n = 0; n < 4; n += 1) w.ann.throwDart(T20);
    await w.settle();
    expect(w.ann.events()).toHaveLength(3);
    expect(w.ann.left().next).toBe('online:bob');
    expect(w.bob.left().next).toBe('bob');
    w.bob.throwDart(T20);
    await w.settle();
    equal(w);
  });

  it('refuses a dart the app would never send', async () => {
    const w = await playing();
    const dart = { type: 'dart.thrown', id: 'x', ts: 1, hit: T20, source: 'manual' } as const;
    const from = (seat: Seat, ...events: unknown[]) => w.queue.push({ from: seat, message: { type: 'events', events: events as never } });
    from('guest', dart);
    from('host', { ...dart, hit: { ring: 'single', sector: 5, value: 500 } }, null, 7, { ...dart, extra: 'x'.repeat(2000) });
    await w.settle();
    expect(w.ann.events()).toEqual([]);
    from('host', dart, dart);
    await w.settle();
    expect(w.bob.events()).toEqual(['x']);
    equal(w);
  });

  it('lets a player correct and take back their own darts only', async () => {
    const w = await playing();
    w.ann.throwDart(T20);
    await w.settle();
    const [id] = w.ann.events();
    w.bob.it.undo();
    w.bob.it.correctDart(id!, MISS);
    await w.settle();
    expect(w.ann.left().left).toContain(441);
    w.bob.it.askCorrection(id!);
    await w.settle();
    expect(w.ann.state.asked).toBe(id);
    w.ann.it.correctDart(id!, hit(5, 'treble'));
    await w.settle();
    expect(w.ann.state.asked).toBeNull();
    expect(w.bob.left().left).toContain(486);
    w.ann.it.undo();
    w.ann.it.undo(); // one at a time: the second waits for the first
    await w.settle();
    expect(w.bob.left().left).toContain(441);
    equal(w);
  });

  it('keeps a dart and a correction made at the same moment', async () => {
    const w = await playing();
    for (let n = 0; n < 3; n += 1) w.ann.throwDart(T20);
    await w.settle();
    w.ann.it.correctDart(w.ann.events()[0]!, MISS);
    w.bob.throwDart(T20);
    await w.settle();
    expect(w.ann.events()).toHaveLength(5);
    equal(w);
  });

  it('waits while someone is away, and brings them up to date', async () => {
    const w = await playing();
    w.ann.throwDart(T20);
    await w.settle();
    const back = w.bob.cut();
    w.ann.throwDart(T20);
    await w.settle();
    expect(w.ann.state.ready).toBe(false);
    expect(w.ann.events()).toHaveLength(1);
    back();
    await w.settle();
    expect(w.ann.state.ready && w.bob.state.ready).toBe(true);
    equal(w);
  });

  it('sends again a dart lost with the connection, once', async () => {
    const w = await playing();
    w.ann.throwDart(T20);
    await w.flush();
    w.queue.length = 0; // it never reached the room
    w.ann.cut()();
    await w.settle();
    expect(w.bob.events()).toHaveLength(1);
    equal(w);
  });

  it('does not double a dart whose echo was lost', async () => {
    const w = await playing();
    w.ann.throwDart(T20);
    await w.flush();
    const back = w.ann.cut();
    await w.settle(); // Bob gets it, or not at all: the room was already waiting
    back();
    await w.settle();
    expect(w.ann.events()).toHaveLength(1);
    equal(w);
  });

  it('gives the match back to someone who reloads, and to both at once', async () => {
    const w = await playing();
    w.ann.throwDart(T20);
    w.ann.throwDart(T20);
    await w.settle();
    const [one] = w.ann.events();
    await w.ann.reload();
    await w.settle();
    expect(w.ann.state.ready).toBe(true);
    equal(w);
    // Bob's last save did not make it: he has one change less.
    const stored = w.bob.saved.get(w.bob.state.match!.id)!;
    w.bob.saved.set(stored.id, { ...stored, events: stored.events.slice(0, 1), online: { ...stored.online!, n: stored.online!.n - 1 } });
    await w.bob.reload();
    await w.settle();
    expect(w.bob.events()).toHaveLength(2);
    expect(w.bob.events()[0]).toBe(one);
    equal(w);
  });

  it('never overwrites another match of this device', async () => {
    const w = world();
    await w.ann.it.host(w.ann.me);
    w.bob.it.join('K7M4QX', w.bob.me);
    await w.settle();
    const players = [{ id: 'host', name: 'Ann' }, { id: 'guest', name: 'Bob' }];
    w.queue.push({ from: 'host', message: { type: 'match', n: 1, id: 'someone-elses-match', config: { ...x01(), players } as GameConfig, events: [] } });
    await w.settle();
    expect(w.bob.state.match).toBeNull();
  });

  it('ends, and starts another; two at once start one', async () => {
    const w = await playing();
    w.ann.throwDart(T20);
    await w.settle();
    w.ann.it.start(x01()); // not while one is on
    await w.settle();
    expect(w.ann.events()).toHaveLength(1);
    w.bob.it.endMatch();
    await w.settle();
    const first = w.ann.state.match!.id;
    expect(w.ann.state.match!.finished && w.bob.state.match!.finished).toBe(true);
    w.ann.it.start(x01('friend'));
    w.bob.it.start({ ...x01(), players: [{ id: 'bob', name: 'Bob' }, { id: 'online:ann', name: 'Ann' }] } as GameConfig);
    await w.settle();
    expect(w.ann.state.match!.id).not.toBe(first);
    expect(w.ann.state.match!.id).toBe(w.bob.state.match!.id);
    expect(w.ann.left().next).toBe('online:bob');
  });

  it('leaves for both, and both keep the match', async () => {
    const w = await playing();
    w.ann.throwDart(T20);
    await w.settle();
    const { id } = w.ann.state.match!;
    w.bob.it.leave();
    await w.flush();
    expect(w.ann.state).toMatchObject({ room: null, refused: 'ended' });
    for (const player of [w.ann, w.bob]) expect(player.saved.get(id)).toMatchObject({ finished: true, events: [{ type: 'dart.thrown' }, { type: 'match.ended' }] });
    expect(localStorage.getItem('treblewise.online')).toBeNull();
  });

  const shared = { players: x01().players, legsToWin: 1 };
  it.each<[string, GameConfig]>([
    ['cricket', { ...shared, mode: 'cricket', scoring: 'standard' }],
    ['around the clock', { ...shared, mode: 'aroundTheClock', ring: 'any', order: 'up', bull: false, hitsPerTarget: 1, multiples: false }],
    ['Shanghai', { ...shared, mode: 'shanghai', rounds: 3, shanghaiWins: true }],
    ['Killer', { ...shared, mode: 'killer', lives: 3, ring: 'double', hitsToKill: 1, selfHit: true, numbers: 'drawn', assigned: { ann: 20, 'online:bob': 5 } }],
    ['Bob’s 27', { ...shared, mode: 'bobs27', bull: false, playOn: true }],
    ['Halve-it', { ...shared, mode: 'halveIt', preset: 'classic' }],
    ['Count-up', { ...shared, mode: 'countUp', rounds: 5 }],
  ])('plays %s as it is played at one board', async (_name, config) => {
    const w = await playing(config);
    const throws = [hit(20, 'double'), hit(5, 'double'), hit(1, 'single'), hit(20, 'treble'), MISS, hit(2, 'single')];
    for (let n = 0; n < 18; n += 1) {
      const thrower = w.ann.left().next;
      if (!thrower) break;
      (thrower === 'ann' ? w.ann : w.bob).throwDart(throws[n % throws.length]!);
      await w.settle();
    }
    expect(w.ann.events().length).toBeGreaterThan(5);
    equal(w);
    const alone = reduceGame(config, w.ann.state.match!.events);
    expect(reduceGame(w.ann.state.match!.config, w.ann.state.match!.events).legs).toEqual(alone.legs);
  });
});

describe('an online bull-off', () => {
  beforeEach(() => localStorage.clear());

  async function thrownFor() {
    const w = world();
    await w.ann.it.host(w.ann.me);
    w.bob.it.join('K7M4QX', w.bob.me);
    await w.settle();
    w.ann.it.openBull();
    await w.settle();
    return w;
  }
  type World = Awaited<ReturnType<typeof thrownFor>>;
  const seats = ({ state }: World['ann']) => state.bull?.rounds.map((round) => round.map(({ id }) => id));
  const same = ({ ann, bob }: World) => expect(ann.state.bull).toEqual(bob.state.bull);
  const near = { x: 0, y: 20 };
  const far = { x: 30, y: 0 };

  it('takes one dart from each, thrown at once, and both have the same result', async () => {
    const w = await thrownFor();
    w.bob.it.bullDart(near);
    w.ann.it.bullDart(far);
    w.ann.it.bullDart(near); // a second tap before the first came back
    await w.settle();
    expect(seats(w.ann)).toEqual([['guest', 'host']]);
    expect(w.ann.state.bull!.rounds[0]![1]!.pos).toEqual(far);
    same(w);
    w.ann.it.bullDart(null); // too late: Bob has seen it
    await w.settle();
    expect(seats(w.ann)).toEqual([['guest', 'host']]);
    w.ann.it.start(x01('friend'));
    await w.settle();
    expect(w.ann.left().next).toBe('online:bob');
    expect(w.bob.left().next).toBe('bob');
    expect([w.ann.state.bull, w.bob.state.bull]).toEqual([null, null]);
  });

  it('throws a tie again, without the second tap of the tied round', async () => {
    const w = await thrownFor();
    w.bob.it.bullDart({ x: 1, y: 1 });
    w.ann.it.bullDart({ x: 0, y: 0 });
    w.ann.it.bullDart({ x: 0, y: 0 });
    await w.settle();
    expect(seats(w.ann)).toEqual([['guest', 'host'], []]);
    same(w);
  });

  it('lets a player take back their own dart before the friend throws', async () => {
    const w = await thrownFor();
    w.ann.it.bullDart(far);
    await w.settle();
    w.bob.it.bullDart(null);
    await w.settle();
    expect(seats(w.bob)).toEqual([['host']]);
    w.ann.it.bullDart(null);
    await w.settle();
    expect(seats(w.bob)).toEqual([[]]);
  });

  it('starts over after a drop, and an old dart does not count', async () => {
    const w = await thrownFor();
    const { id } = w.ann.state.bull!;
    w.ann.it.bullDart(near);
    await w.settle();
    for (const player of [w.bob, w.ann]) {
      player.cut()();
      await w.settle();
      expect(seats(w.bob)).toEqual([[]]);
      expect(w.bob.state.bull!.id).not.toBe(id);
      same(w);
    }
    w.queue.push({ from: 'host', message: { type: 'bullDart', id, round: 1, pos: near } });
    await w.settle();
    expect(seats(w.bob)).toEqual([[]]);
  });

  it('starts over when the guest reloads, and is off when the host does', async () => {
    const w = await thrownFor();
    w.bob.it.bullDart(near);
    await w.settle();
    await w.bob.reload();
    await w.settle();
    expect(seats(w.bob)).toEqual([[]]);
    same(w);
    await w.ann.reload();
    await w.settle();
    expect([w.ann.state.bull, w.bob.state.bull]).toEqual([null, null]);
    w.ann.it.start(x01());
    await w.settle();
    expect(w.bob.state.match).not.toBeNull();
  });

  it('keeps a result the host has, when the guest drops', async () => {
    const w = await thrownFor();
    w.bob.it.bullDart(near);
    w.ann.it.bullDart(far);
    await w.settle();
    w.bob.cut()();
    await w.settle();
    expect(seats(w.ann)).toEqual([['guest', 'host']]);
    w.ann.it.openBull();
    await w.settle();
    expect(seats(w.bob)).toEqual([[]]);
  });

  it('is called off by the host, or by either leaving', async () => {
    const w = await thrownFor();
    w.ann.it.closeBull();
    await w.settle();
    expect(w.bob.state.bull).toBeNull();
    w.ann.it.openBull();
    await w.settle();
    w.bob.it.leave();
    await w.flush();
    expect(w.ann.state).toMatchObject({ bull: null, refused: 'ended' });
  });

  it('refuses what the app would never send, and a bull-off during a match', async () => {
    const w = await thrownFor();
    const { id } = w.ann.state.bull!;
    const from = (seat: Seat, message: unknown) => w.queue.push({ from: seat, message: message as Passed });
    for (const pos of [undefined, 'x', {}, { x: '1', y: 0 }, { x: null, y: 0 }, { x: 1e9, y: 0 }]) from('guest', { type: 'bullDart', id, round: 1, pos });
    from('guest', { type: 'bullDart', id, round: 2, pos: near });
    from('guest', { type: 'bull', id: 'the-guests-own' });
    from('host', { type: 'bull', id: 7 });
    await w.settle();
    expect(w.bob.state.bull).toEqual({ id, rounds: [[]] });
    same(w);
    w.ann.it.start(x01());
    await w.settle();
    w.ann.it.openBull();
    from('host', { type: 'bull', id: 'late' });
    await w.settle();
    expect([w.ann.state.bull, w.bob.state.bull]).toEqual([null, null]);
  });
});
