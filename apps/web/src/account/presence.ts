/**
 * Which friends have the app open, and asking one to play
 * (docs/design/remote-matches.md, "Friends"). The room of the match is opened
 * and entered by the store (store/stores.ts); here is only the asking.
 */

import { INVITE_MS, type FromPresence, type Here, type ToPresence } from '@treblewise/core';

import type { Link, LinkEvents } from '../online/socket.js';
import type { Slice } from '../store/slice.js';

/** A friend who wants to play, for a minute. */
export interface Invite {
  from: string;
  code: string;
  game: string;
}
export interface Missed {
  from: string;
  at: number;
}

export interface PresenceState {
  /** Friends know what I am doing. */
  connected: boolean;
  friends: Record<string, Here>;
  invites: Invite[];
  /** Today's that I could not answer in time. */
  missed: Missed[];
  /** The friend I am asking; the code once there is a room. */
  asking: { to: string; code: string | null } | null;
  /** What came of asking. */
  failed: 'declined' | 'silent' | 'busy' | 'offline' | null;
}
export const NOBODY: PresenceState = { connected: false, friends: {}, invites: [], missed: [], asking: null, failed: null };

export interface PresenceDeps {
  connect(events: LinkEvents<FromPresence>): Link<ToPresence>;
  /** A friend I do not know of: they have just accepted. */
  onNews(): void;
  /** Opens the room to play in, as its host. */
  openRoom(): Promise<{ code: string } | 'busy' | 'offline'>;
  leaveRoom(): void;
}

const KEY = 'treblewise.missed';
const today = (list: Missed[]) => list.filter(({ at }) => new Date(at).toDateString() === new Date().toDateString());

function recall(): Missed[] {
  try {
    return today(JSON.parse(localStorage.getItem(KEY) ?? '[]') as Missed[]);
  } catch {
    return [];
  }
}

export function createPresence(state: Slice<PresenceState>, deps: PresenceDeps) {
  let link: Link<ToPresence> | null = null;
  let here: Here = 'online';
  let known: readonly string[] = [];
  let giveUp: ReturnType<typeof setTimeout> | undefined;

  const tell = () => link?.send({ type: 'here', here });

  function setMissed(missed: Missed[]) {
    state.set({ missed });
    try {
      localStorage.setItem(KEY, JSON.stringify(missed));
    } catch {
      // No storage: kept until the app closes.
    }
  }
  const forget = (from: string) => setMissed(state.get().missed.filter((one) => one.from !== from));

  /** The invite is over; whether it was there. */
  function drop(from: string, code: string): boolean {
    const { invites } = state.get();
    const left = invites.filter((one) => one.from !== from || one.code !== code);
    state.set({ invites: left });
    return left.length < invites.length;
  }
  const miss = (from: string) => setMissed([{ from, at: Date.now() }, ...today(state.get().missed).filter((one) => one.from !== from)]);

  /** In a match nobody is disturbed: they hear no, and I see it afterwards. */
  function refuse(from: string, code: string) {
    drop(from, code);
    miss(from);
    link?.send({ type: 'answer', to: from, code, yes: false });
  }

  function onMessage(message: FromPresence) {
    switch (message.type) {
      case 'friends':
        state.set({ friends: message.here });
        if (Object.keys(message.here).some((id) => !known.includes(id))) deps.onNews();
        return;
      case 'friend': {
        const { [message.id]: _, ...others } = state.get().friends;
        state.set({ friends: message.here ? { ...others, [message.id]: message.here } : others });
        if (!known.includes(message.id)) deps.onNews();
        return;
      }
      case 'invite': {
        const { from, code, game } = message;
        // A match began while it was on its way.
        if (here === 'match') return refuse(from, code);
        forget(from);
        state.set({ invites: [...state.get().invites.filter((one) => one.from !== from), { from, code, game }] });
        setTimeout(() => drop(from, code) && miss(from), INVITE_MS);
        return;
      }
      case 'cancelled':
        if (drop(message.from, message.code)) miss(message.from);
        return;
      case 'answered':
        drop(message.from, message.code);
        return;
      case 'declined':
        if (state.get().asking?.code === message.code) stop('declined');
        return;
    }
  }

  /** Asking is over, and nobody came. */
  function stop(failed: PresenceState['failed'] = null) {
    const { asking } = state.get();
    if (!asking) return;
    clearTimeout(giveUp);
    state.set({ asking: null, failed });
    if (!asking.code) return; // the room is still being opened: `ask` closes it
    if (failed !== 'declined') link?.send({ type: 'cancel', to: asking.to, code: asking.code });
    deps.leaveRoom();
  }

  return {
    open() {
      if (link) return;
      state.set({ ...NOBODY, missed: recall() });
      link = deps.connect({
        onOpen() {
          state.set({ connected: true });
          tell();
        },
        onDrop: () => state.set({ connected: false, friends: {} }),
        onMessage,
      });
    },
    close() {
      stop();
      link?.close();
      link = null;
      state.set(NOBODY);
    },
    /** What I am doing now. */
    setHere(now: Here) {
      if (now === here) return;
      here = now;
      tell();
      if (here === 'match') for (const { from, code } of state.get().invites) refuse(from, code);
    },
    /** My friends, or whether they may see me, changed. */
    refresh(friends: readonly string[]) {
      known = friends;
      tell();
    },

    /** Asks a friend to play `game`: they have a minute. */
    async ask(to: string, game: string) {
      if (state.get().asking) return;
      const asking = { to, code: null };
      state.set({ asking, failed: null });
      const room = await deps.openRoom();
      if (state.get().asking !== asking) return void (typeof room === 'object' && deps.leaveRoom());
      if (typeof room === 'string') return state.set({ asking: null, failed: room });
      state.set({ asking: { to, code: room.code } });
      link?.send({ type: 'invite', to, code: room.code, game });
      giveUp = setTimeout(() => stop('silent'), INVITE_MS);
    },
    stopAsking: () => stop(),
    /** They are in the room. */
    accepted() {
      clearTimeout(giveUp);
      state.set({ asking: null });
    },

    answer({ from, code }: Invite, yes: boolean) {
      drop(from, code);
      link?.send({ type: 'answer', to: from, code, yes });
    },
    forget,
  };
}
