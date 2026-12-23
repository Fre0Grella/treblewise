/**
 * Playing online: this browser's seat in a room, and its copy of the match
 * kept equal to the friend's (docs/design/remote-matches.md).
 *
 * A change made here is not applied here: it goes to the room, and is applied
 * when the room hands it back, in the same order on both computers. While
 * someone is away nothing is taken, so the two copies cannot grow apart. When
 * both are here again they say how many changes they have had (`have`), and
 * whoever has fewer is sent the match.
 */

import { readRoomCode, type FromRoom, type GameConfig, type MatchEvent, type Passed, type PlayerConfig, type Point, type Refusal, type Seat } from '@treblewise/core';

import type { StoredMatch } from '../storage/types.js';
import type { Slice } from '../store/slice.js';
import { bullDecided, fromMessage, mayUndo, toMessage, withBullDart, withEvent, withUndo, type OnlineBull, type OnlineMatch } from './copy.js';
import type { RoomLink, RoomLinkEvents } from './socket.js';

export interface OnlineRoom {
  code: string;
  /** What brings this browser back in; null until the host has let it in. */
  token: string | null;
  seat: Seat | null;
  me: PlayerConfig;
  /** The match being played here, once there is one. */
  matchId: string | null;
}

export interface OnlineState {
  room: OnlineRoom | null;
  /** The connection to the room is up. */
  connected: boolean;
  /** The other player: their name once they are in, and whether they are here. */
  friend: { name: string; here: boolean } | null;
  /** Who is asking the host to come in. */
  asking: string | null;
  /** Both are here with equal copies: darts can be thrown. */
  ready: boolean;
  /** Why the last room was left, or could not be entered. */
  refused: Refusal | 'busy' | 'offline' | null;
  /** The dart of mine the friend asks me to check. */
  asked: string | null;
  /** The friend's dart I asked them to check, until the match moves on. */
  sent: string | null;
  match: OnlineMatch | null;
  /** The bull-off for the next match, while it is on. */
  bull: OnlineBull | null;
}

export const OFF: OnlineState = {
  room: null,
  connected: false,
  friend: null,
  asking: null,
  ready: false,
  refused: null,
  asked: null,
  sent: null,
  match: null,
  bull: null,
};

export interface OnlineDeps {
  connect(code: string, events: RoomLinkEvents): RoomLink;
  /** Opens a room on the server. */
  openRoom(): Promise<{ code: string; token: string } | 'busy' | 'offline'>;
  save(match: StoredMatch): Promise<unknown>;
  load(id: string): Promise<StoredMatch | undefined>;
  /** Whether this device has a match of that id already: the friend's computer must not overwrite it. */
  known(id: string): boolean;
  /** The video's part (online/video.ts): both are here, what the friend's side says, the relay, the end. */
  video: {
    meet(seat: Seat): void;
    hear(signal: unknown): void;
    onRelay(access: Extract<FromRoom, { type: 'relay' }>['access']): unknown;
    end(): void;
  };
  /** This copy changed: by one event, or as a whole. */
  onChange(match: OnlineMatch): void;
}

/** What a dart may carry besides its hit: as `ThrowOptions`, without what stays on this device. */
type DartFields = Pick<Extract<MatchEvent, { type: 'dart.thrown' }>, 'hit' | 'pos' | 'source' | 'confidence'>;

const KEY = 'treblewise.online';

function remember(room: OnlineRoom | null): void {
  try {
    if (room?.token) localStorage.setItem(KEY, JSON.stringify(room));
    else if (!room) localStorage.removeItem(KEY);
  } catch {
    // No storage: a reload cannot come back, and the match waits.
  }
}

function recalled(): OnlineRoom | null {
  try {
    const room = JSON.parse(localStorage.getItem(KEY) ?? 'null') as OnlineRoom | null;
    return room && readRoomCode(room.code) && room.token && room.me?.id ? room : null;
  } catch {
    return null;
  }
}

export function createOnline(state: Slice<OnlineState>, deps: OnlineDeps) {
  let link: RoomLink | null = null;
  /** Sent and not yet back from the room, oldest first. */
  let pending: MatchEvent[] = [];
  /** Thrown since the last message, to go as one: a visit pulled out early is several misses at once. */
  let outbox: MatchEvent[] = [];
  /** The round of comparing copies, while it is on. */
  let round: { sync: string; host?: number; guest?: number } | null = null;

  const pass = (message: Passed) => link?.send({ type: 'pass', message });
  const setRoom = (room: OnlineRoom | null) => {
    state.set({ room });
    remember(room);
  };

  function apply(match: OnlineMatch) {
    const { match: was, room } = state.get();
    state.set({ match, sent: null, bull: null });
    if (room && room.matchId !== match.id) setRoom({ ...room, matchId: match.id });
    if ((was?.finished ?? false) !== match.finished) link?.send({ type: 'over', over: match.finished });
    void deps.save(match);
    deps.onChange(match);
  }

  function ready() {
    round = null;
    state.set({ ready: true });
    // What was on its way when someone dropped goes again, if it still fits.
    const again = pending;
    pending = [];
    again.forEach(add);
    // Darts may be lost, and the friend may have reloaded: thrown again, unless it was decided.
    const { bull } = state.get();
    if (bull && !bullDecided(bull)) openBull();
  }

  /** The host's: opens a bull-off, or throws the one that is on from the start. */
  function openBull() {
    const { room, match } = state.get();
    if (room?.seat !== 'host' || (match && !match.finished)) return;
    const id = crypto.randomUUID();
    state.set({ bull: { id, rounds: [[]] } });
    pass({ type: 'bull', id });
  }

  /** Sends an event, if with what is already on its way it is mine to add. */
  function add(event: MatchEvent) {
    const { match, room, ready: on } = state.get();
    if (!match || !room?.seat || !on) return;
    let then: OnlineMatch | null = match;
    for (const next of [...pending, event]) then = then && withEvent(then, room.seat, next);
    if (!then) return;
    pending.push(event);
    if (outbox.push(event) > 1) return;
    queueMicrotask(() => {
      pass({ type: 'events', events: outbox });
      outbox = [];
    });
  }

  function onPassed(from: Seat, message: Passed) {
    const { match, room, ready: on } = state.get();
    if (!room?.seat) return;
    const mine = from === room.seat;
    switch (message.type) {
      case 'have': {
        if (!round || message.sync !== round.sync || !Number.isInteger(message.n)) return;
        round[from] = message.n;
        const { host, guest } = round;
        if (host === undefined || guest === undefined) return;
        if (host === guest) ready();
        else if ((host > guest ? 'host' : 'guest') === room.seat && match) pass(toMessage(match, round.sync));
        return;
      }
      case 'match': {
        // After a drop: from whoever had more changes, as many as they said. Otherwise a new game, once the last is over.
        const newer = round && message.sync === round.sync && message.n === round[from] && message.n === Math.max(round.host ?? 0, round.guest ?? 0);
        const next = on && !message.sync && message.n === (match?.online.n ?? 0) + 1 && (!match || match.finished);
        if (!newer && !next) return;
        if (!(newer && mine)) {
          const arrived = fromMessage(message, room.seat, room.me);
          if (!arrived || (arrived.id !== match?.id && deps.known(arrived.id))) return;
          apply(arrived);
        }
        if (newer) ready();
        return;
      }
      case 'events': {
        if (!on || !Array.isArray(message.events)) return;
        const ids = new Set(message.events.map((event) => event?.id));
        if (mine) pending = pending.filter(({ id }) => !ids.has(id));
        for (const event of message.events) {
          const now = state.get().match;
          const changed = now && withEvent(now, from, event);
          if (!changed) continue;
          apply(changed);
          if (event.type === 'dart.corrected' && event.target === state.get().asked) state.set({ asked: null });
        }
        return;
      }
      case 'undo': {
        const changed = on && match && withUndo(match, from, message.eventId);
        if (changed) apply(changed);
        return;
      }
      case 'bull': {
        // The host has its own already.
        if (mine || from !== 'host' || !on || (match && !match.finished)) return;
        const { id } = message;
        if (id === null) state.set({ bull: null });
        else if (typeof id === 'string' && id.length <= 64) state.set({ bull: { id, rounds: [[]] } });
        return;
      }
      case 'bullDart': {
        const { bull } = state.get();
        const changed = on && bull && withBullDart(bull, from, message);
        if (changed) state.set({ bull: changed });
        return;
      }
      case 'signal':
        if (!mine) deps.video.hear(message.signal);
        return;
      case 'askCorrection':
        if (!mine && match?.events.some((event) => event.type === 'dart.thrown' && event.id === message.dartId)) state.set({ asked: message.dartId });
        return;
    }
  }

  /** The match stays, ended where it stands; one with no darts goes nowhere. */
  function letGo(refused: OnlineState['refused']) {
    deps.video.end();
    link?.close();
    link = null;
    round = null;
    pending = [];
    outbox = [];
    const { match } = state.get();
    setRoom(null);
    state.set({ ...OFF, refused });
    if (!match || match.finished) return;
    const ended: OnlineMatch = {
      ...match,
      finished: true,
      updatedAt: Date.now(),
      events: match.events.length ? [...match.events, { type: 'match.ended', id: crypto.randomUUID(), ts: Date.now() }] : [],
    };
    if (match.events.length) void deps.save(ended);
    deps.onChange(ended);
  }

  function onMessage(message: FromRoom) {
    const { room, match } = state.get();
    if (!room) return;
    switch (message.type) {
      case 'seat':
        setRoom({ ...room, seat: message.seat, token: message.token });
        return;
      case 'seats': {
        const friend = room.seat ? message[room.seat === 'host' ? 'guest' : 'host'] : message.host;
        round = message.sync ? { sync: message.sync } : null;
        // The host opens its bull-off again once both are here; a host that reloaded has none.
        state.set({ friend, asking: message.asking, ready: false, ...(room.seat === 'host' ? {} : { bull: null }) });
        if (!message.sync || !room.seat) return;
        pass({ type: 'have', sync: message.sync, n: match?.online.n ?? 0 });
        deps.video.meet(room.seat);
        return;
      }
      case 'relay':
        void deps.video.onRelay(message.access);
        return;
      case 'refused':
        if (message.reason === 'elsewhere') {
          // Still ours, in another tab. `use` takes it back.
          deps.video.end();
          link?.close();
          link = null;
          round = null;
          // No friend until the seat is back: the board is then shown to them again.
          state.set({ connected: false, ready: false, friend: null, refused: 'elsewhere' });
        } else letGo(message.reason);
        return;
      case 'passed':
        onPassed(message.from, message.message);
        return;
    }
  }

  function connect() {
    const { room } = state.get();
    if (!room) return;
    link?.close();
    state.set({ connected: false, ready: false, refused: null });
    link = deps.connect(room.code, {
      onOpen() {
        const now = state.get().room;
        state.set({ connected: true });
        if (now) link?.send({ type: 'hello', name: now.me.name, ...(now.token ? { token: now.token } : {}) });
      },
      onDrop() {
        round = null;
        state.set({ connected: false, ready: false });
      },
      onMessage,
    });
  }

  return {
    /** After a reload: back to the room this browser was in. */
    async recall() {
      const room = recalled();
      if (!room) return;
      const match = room.matchId ? await deps.load(room.matchId) : undefined;
      state.set({ ...OFF, room, match: match?.online ? (match as OnlineMatch) : null });
      connect();
    },

    /** Opens a room, as its host. */
    async host(me: PlayerConfig) {
      state.set({ refused: null });
      const opened = await deps.openRoom();
      if (typeof opened === 'string') return state.set({ refused: opened });
      state.set(OFF);
      setRoom({ ...opened, seat: 'host', me, matchId: null });
      connect();
    },

    /** Asks to come into a friend's room. */
    join(code: string, me: PlayerConfig) {
      state.set({ ...OFF, room: { code, token: null, seat: null, me, matchId: null } });
      connect();
    },

    /** Takes the seat back from another tab. */
    use: connect,

    signal: (signal: unknown) => pass({ type: 'signal', signal }),
    askRelay: () => link?.send({ type: 'relay' }),
    admit: (yes: boolean) => link?.send({ type: 'admit', yes }),

    /** Leaves for good, for both: the match ends where it stands. */
    leave() {
      if (state.get().room?.seat) link?.send({ type: 'leave' });
      letGo(null);
    },

    /** Starts a game between the two, in this order: `me`, and the friend under any other id. */
    start(config: GameConfig) {
      const { room, match, ready: on } = state.get();
      if (!room?.seat || !on || (match && !match.finished)) return;
      const online = { me: room.me.id, friend: '', seat: room.seat, n: (match?.online.n ?? 0) + 1 };
      const next: OnlineMatch = { id: crypto.randomUUID(), createdAt: 0, updatedAt: 0, config, events: [], finished: false, online };
      pass(toMessage(next));
    },

    throwDart(dart: DartFields) {
      add({ type: 'dart.thrown', id: crypto.randomUUID(), ts: Date.now(), ...dart });
    },
    correctDart(target: string, hit: DartFields['hit'], pos?: DartFields['pos']) {
      add({ type: 'dart.corrected', id: crypto.randomUUID(), ts: Date.now(), target, hit, source: 'manual', ...(pos ? { pos } : {}) });
    },
    endMatch() {
      add({ type: 'match.ended', id: crypto.randomUUID(), ts: Date.now() });
    },
    undo() {
      const { match, room, ready: on } = state.get();
      if (on && match && room?.seat && !pending.length && mayUndo(match, room.seat)) pass({ type: 'undo', eventId: match.events.at(-1)!.id });
    },
    openBull,
    closeBull() {
      if (!state.get().bull) return;
      state.set({ bull: null });
      pass({ type: 'bull', id: null });
    },
    /** My dart at the bull, or null to take it back. */
    bullDart(pos: Point | null) {
      const { bull, ready: on } = state.get();
      if (bull && on) pass({ type: 'bullDart', id: bull.id, round: bull.rounds.length, pos });
    },
    askCorrection(dartId: string) {
      state.set({ sent: dartId });
      pass({ type: 'askCorrection', dartId });
    },
    /** The reason a room was left has been read. */
    dismiss: () => state.set({ refused: null }),
    /** The dart asked about is right. */
    keepDart: () => state.set({ asked: null }),
  };
}

/** Opens a room on the server. */
export async function openRoom(): ReturnType<OnlineDeps['openRoom']> {
  try {
    const response = await fetch('/api/rooms', { method: 'POST' });
    if (response.status === 429 || response.status === 503) return 'busy';
    return response.ok ? ((await response.json()) as { code: string; token: string }) : 'offline';
  } catch {
    return 'offline';
  }
}
