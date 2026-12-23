/**
 * What the two computers of an online match and their room say to each other
 * (docs/design/remote-matches.md). The room (apps/api) reads `ToRoom`; what is
 * inside a `pass` it hands on unread.
 */

import type { Point } from './board/geometry.js';
import type { GameConfig } from './game/modes.js';
import type { MatchEvent } from './game/x01.js';

export type Seat = 'host' | 'guest';

/** No 0/O, 1/I/L: a code is read out loud. */
const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE = new RegExp(`^[${LETTERS}]{6}$`);

/** A code from random bytes; `K7M4QX`. */
export const newRoomCode = (random: Uint8Array): string => [...random.subarray(0, 6)].map((byte) => LETTERS[byte % LETTERS.length]).join('');

/** The code in what someone typed or pasted, or null: `k7m-4qx`, or the whole link. */
export function readRoomCode(text: string): string | null {
  const code = (text.split('#').at(-1) ?? '').toUpperCase().replace(/[\s-]/g, '');
  return CODE.test(code) ? code : null;
}

/** As it is shown: `K7M-4QX`. */
export const showRoomCode = (code: string): string => `${code.slice(0, 3)}-${code.slice(3)}`;

/** The longest message the room takes, in characters: a match of some 4,000 darts. */
export const MAX_ROOM_MESSAGE = 1_000_000;

export type ToRoom =
  /** The first message. Without a token it asks to come in. */
  | { type: 'hello'; token?: string; name: string }
  /** The host's answer to whoever is asking. */
  | { type: 'admit'; yes: boolean }
  /** The match is over, or on again: how long the room waits before it erases itself. */
  | { type: 'over'; over: boolean }
  /** There is no direct path for the video, or the relay's hour is almost over. */
  | { type: 'relay' }
  /** Done with this room, for both. */
  | { type: 'leave' }
  | { type: 'pass'; message: Passed };

export interface SeatState {
  name: string;
  here: boolean;
}

export type Refusal =
  /** No such room, or erased. */
  | 'gone'
  /** The other player left for good. */
  | 'ended'
  | 'full'
  | 'declined'
  /** The same seat was taken in another tab. */
  | 'elsewhere';

export type FromRoom =
  /** You are in; the token brings you back. */
  | { type: 'seat'; seat: Seat; token: string }
  | {
      type: 'seats';
      host: SeatState;
      guest: SeatState | null;
      /** Who is asking to come in. The host answers. */
      asking: string | null;
      /** New each time both are here: the round in which they compare their copies. Null when one is away. */
      sync: string | null;
    }
  | { type: 'refused'; reason: Refusal }
  /** Access to the relay, as `RTCIceServer`s; null when the budget is spent. */
  | { type: 'relay'; access: { iceServers: { urls: string | string[]; username?: string; credential?: string }[]; until: number } | null }
  | { type: 'passed'; from: Seat; message: Passed };

/**
 * Handed to both players in the same order, the sender included, and never
 * stored. In a config that travels, the two players' ids are their seats: each
 * computer puts its own ids in.
 */
export type Passed =
  | { type: 'events'; events: MatchEvent[] }
  | { type: 'undo'; eventId: string }
  /** "Is this dart right?" Its owner decides. */
  | { type: 'askCorrection'; dartId: string }
  /** The host opens a bull-off, new each time it is thrown from the start; null when it is called off. */
  | { type: 'bull'; id: string | null }
  /** My dart at the bull in that round, counted from 1; null takes it back. */
  | { type: 'bullDart'; id: string; round: number; pos: Point | null }
  /** Starts and follows the video (apps/web/src/online/video.ts). */
  | { type: 'signal'; signal: unknown }
  /** My copy counts `n` changes. */
  | { type: 'have'; sync: string; n: number }
  /** A whole match: a new one, or the newer copy after a drop (then with its `sync`). */
  | { type: 'match'; sync?: string; n: number; id: string; config: GameConfig; events: MatchEvent[] };
