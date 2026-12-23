/**
 * The app's Pinia stores: one per module beside this file (the match, the
 * players, the settings, the lobby session). Each holds its module's state and
 * hands the module a slice of it; the logic stays in the module.
 *
 * Nothing here navigates: which screen comes next is the router's, and the
 * screens ask it.
 */

import { reduceGame, type GameConfig, type Here, type Hit, type Point } from '@treblewise/core';
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';

import { createAccount, NO_ACCOUNT, type AccountState } from '../account/sync.js';
import { setCallerVolume } from '../caller/caller.js';
import { hookUpCaller } from '../caller/hookup.js';
import { playBust } from '../caller/sounds.js';
import { withFriend } from '../online/copy.js';
import { createOnline, OFF, openRoom, type OnlineState } from '../online/session.js';
import { openPresenceLink, openRoomLink } from '../online/socket.js';
import { createVideo, NO_VIDEO, type VideoState } from '../online/video.js';
import type { PairingConnection } from '../pairing/session.js';
import { DEFAULT_SETTINGS, getMatch, keepData, listProfiles, loadSettings, putMatch, type Settings, type StoredMatch } from '../storage/db.js';
import { createLobbySession, recallLobbySession, type LobbySessionState, type PlayMode } from './lobbySession.js';
import { createMatches, loadMatches, type MatchesState, type ThrowOptions } from './matches.js';
import { createPresence, NOBODY, type Invite, type PresenceState } from '../account/presence.js';
import { createPlayers, type PlayersState } from './players.js';
import { refSlice, refsOf } from './refSlice.js';
import { createSettings, type SettingsState } from './settings.js';

export type { PhoneStatus, PlayMode } from './lobbySession.js';
export type { ThrowOptions } from './matches.js';

export const useSettingsStore = defineStore('settings', () => {
  const state = refsOf<SettingsState>({ settings: DEFAULT_SETTINGS });
  const settings = createSettings(refSlice(state));
  watch(() => state.settings.value.callerVolume, setCallerVolume, { immediate: true });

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
  const players = createPlayers(refSlice(state), () => useAccountStore().account !== null || Object.keys(useSettingsStore().settings.replacedIds).length > 0);
  return {
    ...state,
    ...players,
    async removeProfile(id: string) {
      await players.removeProfile(id);
      void useAccountStore().forgetPlayer(id);
    },
  };
});

export const useMatchesStore = defineStore('matches', () => {
  const state = refsOf<MatchesState>({ match: null, snapshot: null, history: [] });
  const matches = createMatches(refSlice(state), { names: () => useSettingsStore().settings.callNames });
  // The match says what to announce; the caller, if it is on, says it.
  const voice = hookUpCaller(() => useSettingsStore().settings.callerEnabled);
  /** The online store while the match in play is the one played there: it is changed through the room. */
  const online = () => {
    const store = useOnlineStore();
    return store.playing ? store : null;
  };

  return {
    ...state,
    start(config: GameConfig) {
      void keepData();
      usePlayersStore().played(config.players);
      const store = useOnlineStore();
      if (store.ready && withFriend(config)) store.start(config);
      else matches.start(config);
    },
    resume(id: string) {
      const live = useOnlineStore().match;
      if (live?.id !== id) return matches.resume(id);
      matches.show(live);
      return true;
    },
    /** Shows an online match's copy as it is now, and says what is new in it. */
    show(match: StoredMatch) {
      const heard = matches.show(match);
      voice.heard(heard.calls);
      if (heard.busted && useSettingsStore().settings.soundsEnabled) playBust();
    },
    async remove(id: string) {
      const match = await getMatch(id);
      await matches.remove(id);
      if (match) void useAccountStore().forgetMatch(match);
    },
    refreshHistory: matches.refreshHistory,
    /** Whether the dart bust its visit, for the game to play the bust; null when there was no throw. */
    throwDart(hit: Hit, options?: ThrowOptions): { busted: boolean } | null {
      const store = online();
      if (store) {
        const { pos, source = 'manual', confidence } = options ?? {};
        store.throwDart({ hit, source, ...(pos ? { pos } : {}), ...(confidence !== undefined ? { confidence } : {}) });
        return null;
      }
      const appended = matches.throwDart(hit, options);
      if (!appended) return null;
      voice.heard(appended.calls);
      return { busted: appended.busted ?? false };
    },
    correctDart(dartId: string, hit: Hit, pos?: Point) {
      const store = online();
      if (store) return store.correctDart(dartId, hit, pos);
      const appended = matches.correctDart(dartId, hit, pos);
      if (appended) voice.heard(appended.calls);
    },
    endMatch() {
      const store = online();
      if (store) store.endMatch();
      else if (matches.endMatch()) voice.hush();
    },
    undo() {
      const store = online();
      if (store) store.undo();
      else if (matches.undo()) voice.hush();
    },
    hush: () => voice.hush(),
  };
});

export const useAccountStore = defineStore('account', () => {
  const state = refsOf<AccountState>(NO_ACCOUNT);
  const account = createAccount(refSlice(state), {
    fetch: (path, init) => fetch(path, init),
    async changed() {
      await rereadStores();
      // The match in play may have got new player ids: the next dart is added to that copy.
      const matches = useMatchesStore();
      const now = matches.match && (await getMatch(matches.match.id));
      if (!now || !matches.match || now.updatedAt < matches.match.updatedAt) return;
      matches.match = now;
      matches.snapshot = reduceGame(now.config, now.events);
    },
  });
  // A match that ends, one corrected afterwards, a player added or renamed: sent at once, or later when offline.
  watch(
    () => {
      const { match } = useMatchesStore();
      return `${match?.finished ? match.updatedAt : ''} ${usePlayersStore().profiles.map(({ id, name }) => id + name).join()}`;
    },
    () => state.account.value && void account.sync(),
  );
  /** How many things wait for my answer: people who want to be friends, and those who scored matches with me. */
  const waiting = computed(() => {
    const people = state.account.value?.people;
    return people ? people.contacts.filter(({ rule }) => rule === 'asked').length + people.waiting.length : 0;
  });
  return { ...state, waiting, ...account };
});

export const useOnlineStore = defineStore('online', () => {
  const state = refsOf<OnlineState>(OFF);
  const online = createOnline(refSlice(state), {
    connect: openRoomLink,
    openRoom,
    save: putMatch,
    load: getMatch,
    video: {
      meet: (seat) => useVideoStore().meet(seat),
      hear: (signal) => useVideoStore().hear(signal),
      onRelay: (access) => useVideoStore().onRelay(access),
      end: () => useVideoStore().end(),
    },
    known: (id) => useMatchesStore().history.some((match) => match.id === id),
    onChange(match) {
      const matches = useMatchesStore();
      const other = matches.match;
      // A match on this device alone, still going, is not taken off the screen.
      if (!other || other.id === match.id || other.finished || other.events.length === 0) matches.show(match);
    },
  });
  /** The match in play, when it is the online one. */
  const playing = computed(() => {
    const match = state.match.value;
    return state.room.value && match && useMatchesStore().match?.id === match.id ? match : null;
  });
  return { ...state, playing, ...online };
});

export const usePresenceStore = defineStore('presence', () => {
  const state = refsOf<PresenceState>(NOBODY);
  const me = () => useAccountStore().account;
  const presence = createPresence(refSlice(state), {
    connect: openPresenceLink,
    onNews: () => void useAccountStore().sync(),
    async openRoom() {
      const online = useOnlineStore();
      const { playerId: id, name } = me()!;
      await online.host({ id, name });
      return online.room ?? (online.refused === 'busy' ? 'busy' : 'offline');
    },
    leaveRoom: () => useOnlineStore().leave(),
  });
  watch(() => me()?.id, (id) => (presence.close(), id && presence.open()), { immediate: true });
  const mine = ref<Here>('online');
  /** Friends once both said yes. */
  const friends = computed(() => (me()?.people?.contacts ?? []).filter(({ rule, pending }) => rule !== 'asked' && !pending));
  watch(() => `${me()?.hidden} ${friends.value.map(({ id }) => id).join()}`, () => presence.refresh(friends.value.map(({ id }) => id)), { immediate: true });
  // The code went to nobody else: whoever comes with it is let in.
  watch(
    () => [useOnlineStore().asking, useOnlineStore().friend] as const,
    ([asking, friend]) => {
      const online = useOnlineStore();
      if (!state.asking.value?.code || state.asking.value.code !== online.room?.code) return;
      if (asking) online.admit(true);
      else if (friend) presence.accepted();
    },
  );
  return {
    ...state,
    ...presence,
    /** Who my friends are, and what those with the app open are doing. */
    friends,
    here: state.friends,
    mine,
    setHere(now: Here) {
      mine.value = now;
      presence.setHere(now);
    },
    /** The invites, with who sent them. */
    inviting: computed(() => state.invites.value.flatMap((invite) => friends.value.filter(({ id }) => id === invite.from).map((friend) => ({ invite, friend })))),
    accept(invite: Invite) {
      presence.stopAsking();
      presence.answer(invite, true);
      // A room where I was waiting alone: nobody must find it open.
      if (useOnlineStore().room) useOnlineStore().leave();
      const { playerId: id, name } = me()!;
      useOnlineStore().join(invite.code, { id, name });
    },
  };
});

export const useVideoStore = defineStore('video', () => {
  const state = refsOf<VideoState>(NO_VIDEO);
  const video = createVideo(refSlice(state), {
    signal: (signal) => useOnlineStore().signal(signal),
    askRelay: () => useOnlineStore().askRelay(),
  });
  // The board is the phone's video, as long as there is one and a friend to show it to.
  watch(
    () => (useOnlineStore().friend ? useLobbyStore().remoteStream : null),
    (stream) => void video.setBoard(stream),
    { immediate: true },
  );
  return { ...state, ...video };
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
  void useOnlineStore().recall();
  void useAccountStore().recall();
  addEventListener('online', () => void useAccountStore().sync());
}
