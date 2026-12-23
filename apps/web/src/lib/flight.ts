import type { AccountRecord, Profile } from '../storage/types.js';

/** A dart flight's two halves, light and dark. FLIGHT_COLOURS of them (core's account.ts). */
export const FLIGHTS = [
  ['#eacf75', '#c9a63f'],
  ['#7fb7e6', '#4f8fc4'],
  ['#f0a06a', '#cf7a42'],
  ['#c9a2e8', '#a077c6'],
  ['#8fd0a5', '#5fae7a'],
  ['#9aa4b2', '#6f7a8a'],
] as const;

/** The colour picked, or one that the name always gives. */
export function flightOf(name: string, colour?: number | null): number {
  if (colour != null && FLIGHTS[colour]) return colour;
  return [...name].reduce((sum, letter) => sum + letter.codePointAt(0)!, 0) % FLIGHTS.length;
}

/** The colour of a player of the list: mine and a friend's come from the account. */
export function colourOf({ id, colour }: Pick<Profile, 'id' | 'colour'>, account: AccountRecord | null): number | null | undefined {
  if (account?.playerId === id) return account.colour;
  const friend = account?.people?.contacts.find(({ playerId }) => playerId === id);
  return friend ? friend.colour : colour;
}
