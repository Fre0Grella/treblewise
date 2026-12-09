/**
 * A contribution: labelled photographs a player sends to train the tip model
 * (docs/design/photo-contributions.md). The app makes the ID, the Worker
 * checks it, and it is the object's key, so nothing has to look it up.
 */

/** `c_` and 12 characters of 0-9A-Z: about 62 random bits. */
export const CONTRIBUTION_ID = /^c_[0-9A-Z]{12}$/;

/** The most one upload may carry; the app splits a send into parts below it. */
export const MAX_CONTRIBUTION_BYTES = 25_000_000;

/** The version of the terms on the consent screen; bump it when they change. */
export const CONTRIBUTION_TERMS = 'contrib-terms-v1';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function newContributionId(): string {
  let id = 'c_';
  while (id.length < 14) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      // 252 = 7 × 36: dropping the bytes above it keeps every character equally likely.
      if (byte < 252 && id.length < 14) id += ALPHABET[byte % 36];
    }
  }
  return id;
}

/** `consent.json` at the root of a contribution's zip. */
export interface ContributionConsent {
  id: string;
  terms: string;
  /** ISO time the box was ticked. */
  agreedAt: string;
  adult: true;
  /** The tip model the app was running, if any. */
  model?: string;
}
