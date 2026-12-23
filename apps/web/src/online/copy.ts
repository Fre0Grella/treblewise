/**
 * This computer's copy of an online match, and what may change it.
 *
 * Both computers apply the same messages in the order the room gives them, and
 * both refuse the same ones, so the copies stay equal. Everything here is a
 * plain function of the copy and the message: a check that read a clock or a
 * setting could pass on one computer and fail on the other.
 */

import { isGameConfig, isMatchEvent, isPlayable, isPoint, reduceGame, scoreAt, type GameConfig, type GameSnapshot, type MatchEvent, type Passed, type PlayerConfig, type Seat } from '@treblewise/core';

import { bullOff, type BullThrow } from '../game/throwOrder.js';
import type { OnlineTag, StoredMatch } from '../storage/types.js';

export type OnlineMatch = StoredMatch & { online: OnlineTag };
export type MatchMessage = Extract<Passed, { type: 'match' }>;

/** A bull-off, each player at their own board. */
export interface OnlineBull {
  id: string;
  /** Each round's darts, by seat; the last round is the one being thrown. */
  rounds: BullThrow[][];
}

export const isOnline = (match: StoredMatch | null | undefined): match is OnlineMatch => match?.online !== undefined;
/** The friend's player id here. Named, so one friend's usual average is told from another's. */
export const friendId = (name: string) => `online:${name.toLowerCase()}`;
/** A game with a friend elsewhere, by its line-up. */
export const withFriend = (config: GameConfig) => config.players.some(({ id }) => id.startsWith('online:'));
export const otherSeat = (seat: Seat): Seat => (seat === 'host' ? 'guest' : 'host');
const playerAt = ({ online }: OnlineMatch, seat: Seat) => (seat === online.seat ? online.me : online.friend);

/** Who threw a dart, or null for one the match does not have. */
function throwerOf(snapshot: GameSnapshot, dartId: string): string | null {
  for (const leg of snapshot.legs) {
    for (const visit of leg.visits) if (visit.darts.some((dart) => dart.id === dartId)) return visit.playerId;
  }
  return null;
}

/** Whose change an event is. Ending the match is anyone's. */
function ownerOf(snapshot: GameSnapshot, event: MatchEvent): string | null {
  if (event.type === 'match.ended') return null;
  return throwerOf(snapshot, event.type === 'dart.corrected' ? event.target : event.id);
}

const changed = (match: OnlineMatch, events: MatchEvent[]): OnlineMatch => ({
  ...match,
  events,
  updatedAt: Date.now(),
  finished: reduceGame(match.config, events).current === null,
  online: { ...match.online, n: match.online.n + 1 },
});

/** The match with this event from that player, or null when it is not theirs to add. */
export function withEvent(match: OnlineMatch, from: Seat, event: unknown): OnlineMatch | null {
  if (!isMatchEvent(event) || JSON.stringify(event).length > 1000 || match.events.some(({ id }) => id === event.id)) return null;
  const snapshot = reduceGame(match.config, match.events);
  const player = playerAt(match, from);
  const allowed =
    event.type === 'dart.corrected' ? ownerOf(snapshot, event) === player
    : event.type === 'dart.thrown' ? snapshot.current?.playerId === player
    : snapshot.current !== null;
  return allowed ? changed(match, [...match.events, event]) : null;
}

/** Whether that player may take the last event back: their own, or the end of the match. */
export function mayUndo(match: OnlineMatch, from: Seat): boolean {
  const last = match.events.at(-1);
  if (!last) return false;
  const owner = ownerOf(reduceGame(match.config, match.events), last);
  return owner === null || owner === playerAt(match, from);
}

export function withUndo(match: OnlineMatch, from: Seat, eventId: unknown): OnlineMatch | null {
  return match.events.at(-1)?.id === eventId && mayUndo(match, from) ? changed(match, match.events.slice(0, -1)) : null;
}

/** Both have thrown in the last round, and it was no tie: a tie starts another. */
export const bullDecided = ({ rounds }: OnlineBull) => rounds.at(-1)!.length === 2;

/** The bull-off with that player's dart in, or taken back; null when it is not for the round being thrown. */
export function withBullDart(bull: OnlineBull, from: Seat, { id, round, pos }: Extract<Passed, { type: 'bullDart' }>): OnlineBull | null {
  if (id !== bull.id || round !== bull.rounds.length || bullDecided(bull)) return null;
  const now = bull.rounds.at(-1)!;
  const others = now.filter((thrown) => thrown.id !== from);
  const taken = others.length < now.length;
  const before = bull.rounds.slice(0, -1);
  if (pos === null) return taken ? { id, rounds: [...before, others] } : null;
  // Two metres off is no dart at a board.
  if (taken || !isPoint(pos) || Math.hypot(pos.x, pos.y) > 2000) return null;
  const rounds = [...before, [...others, { id: from, hit: scoreAt(pos), pos: { x: pos.x, y: pos.y } }]];
  const tie = others.length === 1 && bullOff(rounds).kind === 'tie';
  return { id, rounds: tie ? [...rounds, []] : rounds };
}

/** The config with the players' ids changed, in the line-up and wherever else they are named: the teams, a game's setup. */
export function renamed(config: GameConfig, player: (was: PlayerConfig) => PlayerConfig): GameConfig {
  const next = { ...config, players: config.players.map(player) } as GameConfig;
  if (config.teams) {
    const idOf = new Map(config.players.map((was, i) => [was.id, next.players[i]!.id]));
    next.teams = config.teams.map((team) => ({ ...team, members: team.members.map((id) => idOf.get(id) ?? id) }));
  }
  if (config.mode === 'killer' && config.assigned && next.mode === 'killer') {
    const { assigned } = config;
    next.assigned = Object.fromEntries(config.players.flatMap((was, i) => (assigned[was.id] ? [[next.players[i]!.id, assigned[was.id]!]] : [])));
  }
  return next;
}

/** A match with its players' ids changed. Guests keep theirs. */
export const withIds = <T extends StoredMatch>(match: T, idOf: (id: string) => string): T => ({
  ...match,
  config: renamed(match.config, (was) => (was.temporary ? was : { ...was, id: idOf(was.id) })),
  ...(match.online ? { online: { ...match.online, me: idOf(match.online.me) } } : {}),
});

/** This copy as it travels: the players named by their seats. */
export function toMessage(match: OnlineMatch, sync?: string): MatchMessage {
  const { me, seat, n } = match.online;
  const config = renamed(match.config, ({ id, name }) => ({ id: id === me ? seat : otherSeat(seat), name }));
  return { type: 'match', ...(sync ? { sync } : {}), n, id: match.id, config, events: match.events };
}

/** A match that arrived, as this computer keeps it; null when it is not one two seats can play. The friend is a guest here, and out of the statistics. */
export function fromMessage(message: MatchMessage, seat: Seat, me: PlayerConfig): OnlineMatch | null {
  const { id, n, config, events } = message;
  if (typeof id !== 'string' || !/^[\w-]{8,64}$/.test(id) || !Number.isInteger(n) || n < 1 || n > 1e6) return null;
  if (!isGameConfig(config) || config.teams || !isPlayable(config, events)) return null;
  if (config.players.length !== 2 || !(['host', 'guest'] as const).every((one) => config.players.some((player) => player.id === one))) return null;
  const friend = config.players.find((player) => player.id !== seat)!;
  const local = renamed(config, (player) => (player.id === seat ? { id: me.id, name: me.name } : { id: friendId(friend.name), name: friend.name, temporary: true }));
  return {
    id,
    createdAt: events[0]?.ts ?? Date.now(),
    updatedAt: Date.now(),
    config: local,
    events,
    finished: reduceGame(local, events).current === null,
    online: { me: me.id, friend: friendId(friend.name), seat, n },
  };
}
