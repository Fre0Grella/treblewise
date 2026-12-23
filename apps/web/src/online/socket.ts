/** A socket to the API, a room's or the presence hub's: it pings, and when it drops it connects again until told to stop. */

import type { FromPresence, FromRoom, ToPresence, ToRoom } from '@treblewise/core';

interface Pace {
  ping: number;
  retry: readonly number[];
}
const ROOM: Pace = { ping: 10_000, retry: [500, 1000, 2000, 4000, 8000, 15_000] };
/** Open as long as the app is, in every app: slower, to stay in the free tier. */
const PRESENCE: Pace = { ping: 30_000, retry: [1000, 5000, 30_000, 120_000, 300_000] };

export interface Link<Out> {
  send(message: Out): void;
  close(): void;
}

export interface LinkEvents<In> {
  onOpen(): void;
  onDrop(): void;
  onMessage(message: In): void;
}

export type RoomLink = Link<ToRoom>;
export type RoomLinkEvents = LinkEvents<FromRoom>;

export const openRoomLink = (code: string, events: RoomLinkEvents): RoomLink => openLink(`/api/rooms/${code}/socket`, ROOM, events);
export const openPresenceLink = (events: LinkEvents<FromPresence>): Link<ToPresence> => openLink('/api/presence', PRESENCE, events);

function openLink<Out, In>(path: string, pace: Pace, events: LinkEvents<In>): Link<Out> {
  let socket: WebSocket | null = null;
  let done = false;
  let tries = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** Something was heard since the last ping. */
  let heard = true;

  const drop = () => {
    const was = socket;
    socket = null;
    if (!was || done) return;
    was.close();
    events.onDrop();
    retry = setTimeout(connect, pace.retry[Math.min(tries++, pace.retry.length - 1)]);
  };

  function connect() {
    clearTimeout(retry);
    const opened = new WebSocket(`${location.origin.replace(/^http/, 'ws')}${path}`);
    socket = opened;
    heard = true;
    opened.onopen = () => socket === opened && events.onOpen();
    opened.onmessage = ({ data }) => {
      if (socket !== opened) return;
      heard = true;
      tries = 0;
      if (data !== 'pong') events.onMessage(JSON.parse(data as string) as In);
    };
    opened.onclose = opened.onerror = () => socket === opened && drop();
  }

  const beat = setInterval(() => {
    if (!socket) return;
    if (!heard) return drop();
    heard = false;
    if (socket.readyState === WebSocket.OPEN) socket.send('ping');
  }, pace.ping);
  /** Back on the network: now, not at the next try. */
  const online = () => !socket && !done && connect();
  window.addEventListener('online', online);
  connect();

  return {
    send(message) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    },
    close() {
      done = true;
      clearTimeout(retry);
      clearInterval(beat);
      window.removeEventListener('online', online);
      socket?.close();
      socket = null;
    },
  };
}
