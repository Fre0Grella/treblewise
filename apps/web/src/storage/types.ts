/**
 * The shapes that live in IndexedDB. Kept in their own module so the database
 * and the code that fills it can both refer to them without importing each
 * other.
 */

import type { GameConfig, Hit, Matrix3, Point, MatchEvent, People, Seat } from '@treblewise/core';

export interface StoredMatch {
  id: string;
  createdAt: number;
  updatedAt: number;
  /** The game and how it is set up; a match stored before there were other games is X01. */
  config: GameConfig;
  /** The append-only log. The match state is derived from it, never stored. */
  events: MatchEvent[];
  finished: boolean;
  /** Played online (online/copy.ts): which player is on this computer, and how many changes this copy has had. */
  online?: OnlineTag;
}

export interface OnlineTag {
  me: string;
  friend: string;
  seat: Seat;
  n: number;
}

export interface Calibration {
  /** The four landmarks as tapped, in image pixels. */
  imagePoints: Point[];
  /** Board millimetres → image pixels. */
  toImage: Matrix3;
  /** Image pixels → board millimetres. */
  toBoard: Matrix3;
  /** RMS reprojection error in pixels: how well the four taps agree. */
  error: number;
  /** The resolution it was made at; it is only valid for that resolution. */
  width: number;
  height: number;
  ts: number;
  deviceId?: string;
  /**
   * The 64×64 board crop as it looked at calibration time. Comparing against it
   * is how the app notices the camera has been knocked, which is the difference
   * between "a dart landed" and "this calibration is now a lie".
   */
  reference?: number[];
  /** How `reference` was made (vision/camera.ts THUMB_VERSION); missing on the first kind. */
  referenceVersion?: number;
  /**
   * The board finder's own fit when this calibration was made, before any
   * marker was dragged: what following the board compares a new fit with
   * (vision/boardDrift.ts). Missing when the board was placed by hand.
   */
  found?: Matrix3;
}

export interface LabelledDart {
  /** Tip position in image pixels. */
  img: Point;
  /** The same point in board millimetres. */
  board: Point;
  hit: Hit;
  /**
   * Who put the mark there. `model` means the autoscorer proposed it and a
   * person looked and let it stand; it never goes in a test set, which would
   * then be the model marking its own homework. Absent means a person.
   */
  by?: 'person' | 'model';
}

export interface CapturedFrame {
  id: string;
  ts: number;
  source: 'lab' | 'game';
  matchId?: string;
  width: number;
  height: number;
  jpeg: Blob;
  calibration: Omit<Calibration, 'ts' | 'deviceId'>;
  darts: LabelledDart[];
  /** False until someone has confirmed where every dart in it landed. */
  labelled: boolean;
  /**
   * What the app believed at the time — the reading being reported as wrong,
   * with the ids of the dart events it refers to, so an exported frame can be
   * joined back to the match's correction history. That pairing of "what was
   * read" against "what was true" is the measurement shadow mode is built on.
   */
  reported?: { hits: string[]; dartIds: string[]; source: string };
  /** The model that proposed marks on this frame, if any did. */
  model?: string;
  /**
   * Where the model proposed a dart that a person said was not there ("No new
   * dart"). The marks left in `darts` are the whole truth; these are the
   * model's mistakes on it, kept for finding hard negatives.
   */
  rejected?: { img: Point; board: Point }[];
  /**
   * A person opened this frame afterwards, looked at every mark and said it is
   * right. The strongest label there is: checked twice, the second time with
   * nothing else going on.
   */
  reviewed?: boolean;
  note?: string;
}

export interface Profile {
  /** Derived from the name when the profile is made, and then never changed —
   *  renaming a profile keeps its history. */
  id: string;
  name: string;
  createdAt: number;
  lastPlayedAt: number | null;
  /** Of their dart flight, once picked. Stays on this device. */
  colour?: number;
}

export interface Settings {
  callerEnabled: boolean;
  /** How loud, from 0 to 1. */
  callerVolume: number;
  /**
   * Whether the caller says the players' names. A name is said by the
   * browser's own voice, not the caller's (caller/caller.ts), and some would
   * rather not hear the change.
   */
  callNames: boolean;
  /** The dart going in and the turn passing, as sounds (caller/sounds.ts). */
  soundsEnabled: boolean;
  entryMode: 'board' | 'keypad';
  locale: string;
  /** Keep camera frames during a game, so a wrong score can be reported. */
  keepFrames: boolean;
  /**
   * Whether labelled photographs are saved at all (issue #32): a report in a
   * game, a save in the capture lab. Off for players, who should not fill
   * their device with them; a report still corrects the score. On for anyone
   * who already had photographs when it arrived (storage/db.ts).
   */
  keepPhotos: boolean;
  /**
   * In a game, the autoscorer enters every dart it reads (source 'auto'),
   * and the player corrects what it gets wrong. Off until someone turns it
   * on: no model has passed the accuracy gate for games yet (docs/design/autoscorer.md).
   */
  autoscoreGames: boolean;
  /** The last calibration, so a session survives a reload. */
  calibration: Calibration | null;
  /**
   * The camera's exposure compensation (vision/exposure.ts), for the camera
   * that films: in paired mode the phone's, sent to it. Null leaves the
   * camera's own automatic exposure alone.
   */
  exposure: number | null;
  /**
   * Whether the profile list has been seeded from matches played before
   * profiles existed. It is a one-shot: without it, deleting every profile on
   * purpose would bring them all back on the next load. The data migration in
   * storage/db.ts sets it when the database opens; nothing else reads it.
   */
  profilesSeeded: boolean;
  /** Contributions sent from this device, newest last: their IDs are what a withdrawal quotes. */
  contributions: { id: string; at: string; photos: number }[];
  /** The account this device is signed in to, and what of it is here (account/sync.ts). */
  account: AccountRecord | null;
  /** The player ids replaced at the first sign-in, old to new: a backup made before still names the old ones. */
  replacedIds: Record<string, string>;
}

export interface AccountRecord {
  id: string;
  email: string;
  name: string;
  /** Which player of the list is them. */
  playerId: string;
  /** The last of the account's changes seen here. */
  since: number;
  /** What the server has, as far as this device knows: each match's `updatedAt`, each player's name. */
  matches: Record<string, number>;
  players: Record<string, string>;
  /** Deleted here, still to be said to the server. */
  gone: { matches: string[]; players: string[] };
  /** Of their dart flight. Missing until the first sync since flights exist, as `people` is. */
  colour?: number | null;
  /** Friends do not see them online. */
  hidden?: boolean;
  /** Friends and what waits, as last read: shown offline too. */
  people?: People;
}

export const DEFAULT_SETTINGS: Settings = {
  callerEnabled: true,
  callerVolume: 1,
  callNames: true,
  soundsEnabled: true,
  entryMode: 'board',
  locale: 'en',
  keepFrames: false,
  keepPhotos: false,
  autoscoreGames: false,
  calibration: null,
  exposure: null,
  profilesSeeded: false,
  contributions: [],
  account: null,
  replacedIds: {},
};
