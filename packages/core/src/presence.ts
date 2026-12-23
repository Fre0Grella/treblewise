/**
 * What the app and the presence hub (apps/api) say to each other: which
 * friends have the app open, and asking one to play
 * (docs/design/remote-matches.md, "Friends").
 */

/** What someone with the app open is doing. Whoever has it closed is nothing: null. */
export type Here = 'online' | 'match' | 'phone';

/** How long someone has to answer an invite. */
export const INVITE_MS = 60_000;
/** The longest line about the game in an invite. */
export const MAX_INVITE_GAME = 120;

export type ToPresence =
  /** The first message, and at every change. Answered with `friends`. */
  | { type: 'here'; here: Here }
  /** Come and play in this room: `game` says what, in words. */
  | { type: 'invite'; to: string; code: string; game: string }
  /** Not asking any more. */
  | { type: 'cancel'; to: string; code: string }
  | { type: 'answer'; to: string; code: string; yes: boolean };

export type FromPresence =
  /** Every friend who has the app open. */
  | { type: 'friends'; here: Record<string, Here> }
  | { type: 'friend'; id: string; here: Here | null }
  | { type: 'invite'; from: string; code: string; game: string }
  | { type: 'cancelled'; from: string; code: string }
  /** I answered it, on this device or another. */
  | { type: 'answered'; from: string; code: string }
  /** They said no, or cannot be asked. A yes is seen in the room. */
  | { type: 'declined'; from: string; code: string };
