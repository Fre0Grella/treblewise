/**
 * The app's Pinia stores: one per module beside this file (the match, the
 * players, the settings, the lobby session). Each holds its module's state and
 * hands the module a slice of it; the logic stays in the module.
 *
 * Nothing here navigates: which screen comes next is the router's, and the
 * screens ask it.
 */

import type { GameConfig, Hit, Point } from '@treblewise/core';
import { defineStore } from 'pinia';

import { hookUpCaller } from '../caller/hookup.js';
import type { PairingConnection } from '../pairing/session.js';
import { DEFAULT_SETTINGS, keepData, listProfiles, loadSettings, type Settings } from '../storage/db.js';
import { createLobbySession, recallLobbySession, type LobbySessionState, type PlayMode } from './lobbySession.js';
import { createMatches, loadMatches, type MatchesState, type ThrowOptions } from './matches.js';
import { createPlayers, type PlayersState } from './players.js';
import { refSlice, refsOf } from './refSlice.js';
import { createSettings, type SettingsState } from './settings.js';

export type { PhoneStatus, PlayMode } from './lobbySession.js';
export type { ThrowOptions } from './matches.js';

export const useSettingsStore = defineStore('settings', () => {
  const state = refsOf<SettingsState>({ settings: DEFAULT_SETTINGS });
  const settings = createSettings(refSlice(state));

  return {
    ...state,
    change: settings.change,
    toggleSounds: () => settings.change('soundsEnabled', !state.settings.value.soundsEnabled),
    toggleNames: () => settings.change('callNames', !state.settings.value.callNames),
    toggleCaller() {
      const on = !state.settings.value.callerEnabled;
      settings.change('callerEnabled', on);
      if (!on) useMatchesStore().hush();
    },
    setEntryMode: (mode: Settings['entryMode']) => settings.change('entryMode', mode),
    saveCalibration: (calibration: Settings['calibration']) => settings.change('calibration', calibration),
    /**
     * A new brightness makes the board look different from the photo taken
     * when it was found: a reflection that was blown out shows detail, and
     * the empty-board and moved-camera checks would see that as a change. So
     * that photo is no longer compared with until the board is found again
     * (imageStats `referenceOf`, and the coach asks for it).
     */
    setExposure(value: number) {
      const { exposure, calibration } = state.settings.value;
      if (value === exposure) return;
      settings.change('exposure', value);
      if (calibration?.referenceVersion !== undefined) settings.change('calibration', { ...calibration, referenceVersion: undefined });
    },
    setKeepFrames: (on: boolean) => settings.change('keepFrames', on),
    setKeepPhotos: (on: boolean) => settings.change('keepPhotos', on),
    setAutoscoreGames: (on: boolean) => settings.change('autoscoreGames', on),
  };
});

export const usePlayersStore = defineStore('players', () => {
  const state = refsOf<PlayersState>({ profiles: [], sessionGuests: [] });
  const players = createPlayers(refSlice(state));
  return { ...state, ...players };
});

export const useMatchesStore = defineStore('matches', () => {
  const state = refsOf<MatchesState>({ match: null, snapshot: null, history: [] });
  const matches = createMatches(refSlice(state), { names: () => useSettingsStore().settings.callNames });
  // The match says what to announce; the caller, if it is on, says it.
  const voice = hookUpCaller(() => useSettingsStore().settings.callerEnabled);

  return {
    ...state,
    start(config: GameConfig) {
      void keepData();
      usePlayersStore().played(config.players);
      matches.start(config);
    },
    resume: matches.resume,
    remove: matches.remove,
    refreshHistory: matches.refreshHistory,
    /** Whether the dart bust its visit, for the game to play the bust; null when there was no throw. */
    throwDart(hit: Hit, options?: ThrowOptions): { busted: boolean } | null {
      const appended = matches.throwDart(hit, options);
      if (!appended) return null;
      voice.heard(appended.calls);
      return { busted: appended.busted ?? false };
    },
    correctDart(dartId: string, hit: Hit, pos?: Point) {
      const appended = matches.correctDart(dartId, hit, pos);
      if (appended) voice.heard(appended.calls);
    },
    endMatch() {
      if (matches.endMatch()) voice.hush();
    },
    undo() {
      if (matches.undo()) voice.hush();
    },
    hush: () => voice.hush(),
  };
});

export const useLobbyStore = defineStore('lobby', () => {
  const state = refsOf<LobbySessionState>({
    mode: 'solo',
    session: null,
    pairing: null,
    remoteStream: null,
    pairState: null,
    phone: null,
    link: null,
  });
  const lobby = createLobbySession(refSlice(state));
  return {
    ...state,
    setMode: (mode: PlayMode) => lobby.setMode(mode),
    setPairing: (pairing: PairingConnection, stream: MediaStream) => lobby.setPairing(pairing, stream),
    clearPairing: lobby.clearPairing,
    enter: lobby.enter,
    leave: lobby.leave,
  };
});

/** Reads the settings, players and past matches again, after a backup was loaded. The match in play stays. */
export async function rereadStores(): Promise<void> {
  const [settings, profiles] = await Promise.all([loadSettings(), listProfiles(), useMatchesStore().refreshHistory()]);
  useSettingsStore().settings = settings;
  usePlayersStore().profiles = profiles;
}

/**
 * Fills the stores from storage, once, before the first screen shows. A match
 * left unfinished is resumed; the session this tab was in is recalled.
 */
export async function loadStores(): Promise<void> {
  const [settings, matches, profiles] = await Promise.all([loadSettings(), loadMatches(), listProfiles()]);
  useSettingsStore().settings = settings;
  usePlayersStore().profiles = profiles;
  const store = useMatchesStore();
  store.match = matches.match;
  store.snapshot = matches.snapshot;
  store.history = matches.history;
  const lobby = useLobbyStore();
  const recalled = recallLobbySession();
  lobby.session = recalled.session;
  lobby.mode = recalled.mode;
}
