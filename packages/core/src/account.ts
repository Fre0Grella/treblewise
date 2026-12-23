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
  /** Of their dart flight, 0 to FLIGHT_COLOURS - 1; null until they pick one. */
  colour: number | null;
  /** Friends do not see them online. */
  hidden: boolean;
}

export const FLIGHT_COLOURS = 6;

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
}

/** What to do with the matches someone else scores with me in them. */
export type Rule = 'ask' | 'always' | 'blocked';

export interface People {
  /** The accounts linked with this one. */
  contacts: Contact[];
  /** Who scored matches with me that wait for my answer, and how many. */
  waiting: { id: string; name: string; colour: number | null; matches: number }[];
}

export interface Contact {
  id: string;
  name: string;
  colour: number | null;
  /** `asked`: they want to be friends, and I have not answered. */
  rule: Rule | 'asked';
  /** They have not answered me yet. */
  pending: boolean;
  /** Who they are in my list, if they are in it. */
  playerId: string | null;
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
