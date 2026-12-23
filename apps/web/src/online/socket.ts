/** The socket to the room: it pings, and when it drops it connects again until told to stop. */

import type { FromRoom, ToRoom } from '@treblewise/core';

const PING_MS = 10_000;
const RETRY_MS = [500, 1000, 2000, 4000, 8000, 15_000];

export interface RoomLink {
  send(message: ToRoom): void;
  close(): void;
}

export interface RoomLinkEvents {
  onOpen(): void;
  onDrop(): void;
  onMessage(message: FromRoom): void;
}

export function openRoomLink(code: string, events: RoomLinkEvents): RoomLink {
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
    retry = setTimeout(connect, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
  };

  function connect() {
    clearTimeout(retry);
    const opened = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/rooms/${code}/socket`);
    socket = opened;
    heard = true;
    opened.onopen = () => socket === opened && events.onOpen();
    opened.onmessage = ({ data }) => {
      if (socket !== opened) return;
      heard = true;
      tries = 0;
      if (data !== 'pong') events.onMessage(JSON.parse(data as string) as FromRoom);
    };
    opened.onclose = opened.onerror = () => socket === opened && drop();
  }

  const beat = setInterval(() => {
    if (!socket) return;
    if (!heard) return drop();
    heard = false;
    if (socket.readyState === WebSocket.OPEN) socket.send('ping');
  }, PING_MS);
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
