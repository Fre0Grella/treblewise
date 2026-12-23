/**
 * What the app and the API (apps/api) say to each other about an account
 * (docs/design/accounts-and-sync.md). Types and limits only.
 */

/** A match's body in base64. */
export const MAX_MATCH_BODY = 1_000_000;

export interface Account {
  id: string;
  email: string;
  name: string | null;
  /** The player of the list who is them, once they said so. */
  playerId: string | null;
}

/** A player or a team of a match, with the name the body leaves out. */
export interface SeatName {
  id: string;
  name: string;
}

/** `seat` in a match someone else scored: which of its players is the reader. */
export interface MatchUpload {
  updatedAt: number;
  names: SeatName[];
  body: string;
}

export interface SyncPage {
  /** Ask for what comes after this next time. */
  seq: number;
  /** There is more right now. */
  more: boolean;
  players: { id: string; name: string; deleted: boolean }[];
  matches: ({ id: string; deleted: true } | ({ id: string; deleted: false; seat?: string } & MatchUpload))[];
  /** Matches that others scored, waiting for this player's answer. */
  waiting: number;
}

/** What to do with the matches someone else scores with me in them. */
export type Rule = 'ask' | 'always' | 'blocked';

export interface People {
  /** The accounts linked with this one. `playerId`: who they are in my list, if they are in it. */
  contacts: { id: string; name: string; rule: Rule; playerId: string | null }[];
  waiting: { id: string; at: number; by: string; names: string[] }[];
}

/** What a code was. Not `linked` yet: a friend's, and which of my players they are must be said. */
export interface CodeUsed {
  kind: 'claim' | 'friend';
  name: string;
  linked: boolean;
}

/** Why the server did not do it. */
export type AccountRefusal =
  /** Not signed in, or not any more. */
  | 'signed_out'
  /** The match belongs to another account. */
  | 'not_yours'
  /** This account's space is used up. */
  | 'full'
  /** The day's budget is spent, or too many requests: try later. */
  | 'later'
  /** The code is wrong, used or too old, or does not fit. */
  | 'bad_code'
  | 'bad_request';
