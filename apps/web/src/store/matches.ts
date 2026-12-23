/**
 * The match in play, and the matches stored: an event log in, a folded
 * snapshot out.
 *
 * This module never computes a rule. It appends events, asks
 * `@treblewise/core` what the match looks like now, and saves it. That split
 * is why the rules have tests and the UI does not need them. Nor does it make
 * a sound: appending says what there is to announce, and whoever is listening
 * (caller/hookup.ts) decides whether anything is said.
 */

import {
  isX01Snapshot,
  reduceGame,
  type DartSource,
  type GameConfig,
  type GameSnapshot,
  type Hit,
  type MatchEvent,
  type Point,
} from '@treblewise/core';

import { announce, announceMode, bustedBy } from '../caller/announce.js';
import type { Call } from '../caller/call.js';
import { strings } from '../i18n/index.js';
import { deleteMatch, listMatches, putMatch, type StoredMatch } from '../storage/db.js';

import type { Slice } from './slice.js';

export interface MatchesState {
  /** The match in play, if any, and what its log folds to. */
  match: StoredMatch | null;
  snapshot: GameSnapshot | null;
  /** The stored matches, most recently played first. */
  history: StoredMatch[];
}

export interface ThrowOptions {
  pos?: Point;
  source?: DartSource;
  confidence?: number;
  frameRef?: string;
  /** Say this dart's score as it goes in: the autoscorer's darts are called one by one. */
  call?: boolean;
}

/** The match after a dart, a correction or an undo, and what to announce for it, in order. */
export interface Appended {
  match: StoredMatch;
  snapshot: GameSnapshot;
  calls: Call[];
  /** This dart bust its visit: the game plays the bust (caller/sounds.ts). */
  busted?: boolean;
}

export interface MatchesOptions {
  /** Whether the calls name the players: asked at each dart, as the setting may change. */
  names?: () => boolean;
}

export interface MatchesActions {
  /** Starts a match and saves it. */
  start(config: GameConfig): void;
  /** Puts a stored match back in play; false when there is no such match. */
  resume(id: string): boolean;
  /** Deletes a stored match, the one in play included. */
  remove(id: string): Promise<void>;
  refreshHistory(): Promise<void>;
  /** Puts an online match's copy in play, already saved; what to announce when it is one dart further. */
  show(match: StoredMatch): Pick<Appended, 'calls' | 'busted'>;
  /** Null when there is no match in play, or it is over. */
  throwDart(hit: Hit, options?: ThrowOptions): Appended | null;
  correctDart(dartId: string, hit: Hit, pos?: Point): Appended | null;
  /** Ends the match where it stands, won by whoever leads; undo takes it back. Null when it is over. */
  endMatch(): Appended | null;
  /** Takes the last event back; null when there is none. */
  undo(): Appended | null;
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `id-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

/** The stored matches, with the one left unfinished back in play. */
export async function loadMatches(): Promise<MatchesState> {
  const history = await listMatches();
  const unfinished = history.find((m) => !m.finished && m.events.length > 0);
  return {
    history,
    match: unfinished ?? null,
    snapshot: unfinished ? reduceGame(unfinished.config, unfinished.events) : null,
  };
}

export function createMatches(state: Slice<MatchesState>, options: MatchesOptions = {}): MatchesActions {
  const names = options.names ?? (() => true);
  /** Applies a new event list: folds it and saves it. Nothing to announce yet. */
  const commit = (current: StoredMatch, events: MatchEvent[]): Appended => {
    const snapshot = reduceGame(current.config, events);
    const match: StoredMatch = {
      ...current,
      events,
      updatedAt: Date.now(),
      // Won, ended early, or (a drill) drawn: nothing more can be thrown.
      finished: snapshot.current === null,
    };
    state.set({ match, snapshot });
    void putMatch(match);
    return { match, snapshot, calls: [] };
  };

  /** What a dart announces; `called` is said first, as the dart itself. */
  const heard = (before: GameSnapshot, after: GameSnapshot, called: Hit | null): Pick<Appended, 'calls' | 'busted'> => {
    const busted = bustedBy(before, after);
    const calls =
      isX01Snapshot(before) && isX01Snapshot(after)
        ? announce(before, after, { names: names() })
        : !isX01Snapshot(before) && !isX01Snapshot(after)
          ? announceMode(before, after, { names: names() })
          : [];
    // A dart that busts is heard as the bust, not as its score.
    return { calls: [...(called && !busted ? [[strings().caller.hit(called)]] : []), ...calls], busted };
  };

  const refreshHistory = async () => {
    state.set({ history: await listMatches() });
  };

  return {
    start(config) {
      const match: StoredMatch = {
        id: newId(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        config,
        events: [],
        finished: false,
      };
      state.set({ match, snapshot: reduceGame(config, []) });
      void putMatch(match);
    },

    resume(id) {
      const match = state.get().history.find((m) => m.id === id);
      if (!match) return false;
      state.set({ match, snapshot: reduceGame(match.config, match.events) });
      return true;
    },

    async remove(id) {
      await deleteMatch(id);
      if (state.get().match?.id === id) state.set({ match: null, snapshot: null });
      await refreshHistory();
    },

    refreshHistory,

    show(match) {
      const { match: was, snapshot: before } = state.get();
      const snapshot = reduceGame(match.config, match.events);
      state.set({ match, snapshot });
      const event = match.events.at(-1);
      const oneMore = was?.id === match.id && match.events.length === was.events.length + 1;
      return oneMore && before && event?.type === 'dart.thrown' ? heard(before, snapshot, event.source === 'auto' ? event.hit : null) : { calls: [] };
    },

    throwDart(hit, options = {}) {
      const { match, snapshot } = state.get();
      if (!match || !snapshot || snapshot.current === null) return null;

      const event: MatchEvent = {
        type: 'dart.thrown',
        id: newId(),
        ts: Date.now(),
        hit,
        source: options.source ?? 'manual',
        ...(options.pos ? { pos: options.pos } : {}),
        ...(options.confidence !== undefined ? { confidence: options.confidence } : {}),
        ...(options.frameRef ? { frameRef: options.frameRef } : {}),
      };

      const next = commit(match, [...match.events, event]);
      return { ...next, ...heard(snapshot, next.snapshot, options.call ? hit : null) };
    },

    // A correction and an undo announce nothing.
    correctDart(dartId, hit, pos) {
      const { match } = state.get();
      if (!match) return null;
      return commit(match, [
        ...match.events,
        {
          type: 'dart.corrected',
          id: newId(),
          ts: Date.now(),
          target: dartId,
          hit,
          source: 'manual',
          ...(pos ? { pos } : {}),
        },
      ]);
    },

    endMatch() {
      const { match, snapshot } = state.get();
      if (!match || !snapshot || snapshot.current === null) return null;
      return commit(match, [...match.events, { type: 'match.ended', id: newId(), ts: Date.now() }]);
    },

    undo() {
      const { match } = state.get();
      if (!match || match.events.length === 0) return null;
      return commit(match, match.events.slice(0, -1));
    },
  };
}
