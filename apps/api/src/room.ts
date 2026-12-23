/**
 * One online match's room, a Durable Object: it lets two players in and hands
 * every message to both in one order. It stores the two seats and nothing
 * else, no darts: the players' computers hold the match
 * (docs/design/remote-matches.md).
 *
 * It sleeps between messages (hibernation), so nothing may live in a field
 * that cannot be lost; who a socket is, is attached to the socket.
 */

import { MAX_ROOM_MESSAGE, type FromRoom, type Refusal, type Seat, type ToRoom } from '@treblewise/core';

import { giveRelay, type RelayAccess, type RelayEnv } from './relay.js';

const HOUR = 3_600_000;
/** How long an empty room lasts: nobody let in yet, a match to go on with, a match over. */
export const LASTS = { unused: 24 * HOUR, paused: 7 * 24 * HOUR, over: HOUR } as const;
/** The app pings every 10 s: this long without one, a player is away, whatever their connection says. */
export const SILENT_MS = 40_000;
/** Access with less than this left is given anew: the app asks five minutes before the end. */
const RENEW_MS = 6 * 60_000;
/** More than the two players, someone asking and a few reloads never need. */
const MAX_SOCKETS = 8;
/** Messages a player may send in ten minutes, over all their connections: far more than darts, so it stops only a runaway. */
const MAX_MESSAGES = 600;
/** Times "over" is written down: each is one of the day's writes, and undoing the last dart takes two. */
const MAX_OVERS = 20;

/** Just what is used of a hibernating socket and of the object's state, so tests can stand in for them. */
export interface RoomSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}
export interface RoomState {
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put(key: string, value: unknown): Promise<void>;
    deleteAll(): Promise<void>;
    setAlarm(time: number): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
  acceptWebSocket(socket: RoomSocket): void;
  getWebSockets(): RoomSocket[];
  setWebSocketAutoResponse(pair: unknown): void;
  getWebSocketAutoResponseTimestamp(socket: RoomSocket): Date | null;
}

declare const WebSocketPair: new () => { 0: RoomSocket; 1: RoomSocket };
declare const WebSocketRequestResponsePair: new (request: string, response: string) => unknown;

interface Stored {
  host: { token: string; name: string };
  guest: { token: string; name: string } | null;
  over: boolean;
  overs?: number;
  /** The relay access given to this pair, while it lasts. */
  relay?: RelayAccess;
}
/** Who a socket is: a player, or someone asking to come in. Nothing until it has said hello. */
type Who = { seat: Seat; since: number } | { asking: string; since: number };

const newToken = () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
const cleanName = (name: unknown) =>
  (typeof name === 'string' ? name : '').replace(/\p{C}/gu, '').trim().slice(0, 40) || 'Player';

export class Room {
  /** Messages per player, or per socket that is nobody yet. Lost when the room sleeps, which is a pause anyway. */
  private sent = new Map<Seat | RoomSocket, { until: number; count: number }>();

  /** Both players ask at once when their path fails: one access does. */
  private giving: Promise<RelayAccess | null> | null = null;

  constructor(
    private readonly ctx: RoomState,
    private readonly env: RelayEnv,
  ) {
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === 'POST') {
      const token = await this.open();
      return token ? Response.json({ token }) : new Response(null, { status: 409 });
    }
    const pair = new WebSocketPair();
    await this.connect(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }

  /** Opens the room; the host's token, or null when it is open already. */
  async open(): Promise<string | null> {
    if (await this.stored()) return null;
    const host = { token: newToken(), name: '' };
    await this.ctx.storage.put('room', { host, guest: null, over: false } satisfies Stored);
    await this.ctx.storage.setAlarm(Date.now() + LASTS.unused);
    return host.token;
  }

  async connect(socket: RoomSocket): Promise<void> {
    const here = this.ctx.getWebSockets();
    // Connections that never said who they are must not keep a player out.
    const nobody = here.length >= MAX_SOCKETS ? here.find((one) => !this.who(one)) : undefined;
    nobody?.close(1008, 'silent');
    this.ctx.acceptWebSocket(socket);
    if (here.length >= MAX_SOCKETS && !nobody) this.refuse(socket, 'full');
    else if (!(await this.stored())) this.refuse(socket, 'gone');
  }

  async webSocketMessage(socket: RoomSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > MAX_ROOM_MESSAGE || this.tooMany(socket)) {
      socket.close(1008, 'refused');
      return;
    }
    let message: ToRoom;
    try {
      message = JSON.parse(raw) as ToRoom;
    } catch {
      return;
    }
    const room = await this.stored();
    if (!room) return this.refuse(socket, 'gone');
    const who = this.who(socket);
    const seat = who && 'seat' in who ? who.seat : null;

    switch (message?.type) {
      case 'hello':
        if (!who) await this.hello(socket, room, message);
        return;
      case 'admit':
        if (seat === 'host') await this.admit(room, message.yes === true);
        return;
      case 'pass': {
        if (!seat || !room.guest) return;
        const silent = this.silent();
        for (const gone of silent) gone.close(1001, 'silent');
        const text = JSON.stringify({ type: 'passed', from: seat, message: message.message } satisfies FromRoom);
        for (const player of this.players()) if (!silent.includes(player)) player.send(text);
        if (silent.length) this.tellSeats(room, silent);
        return;
      }
      case 'relay':
        if (seat && this.bothHere()) await this.relay();
        return;
      case 'over':
        if (seat && room.over !== (message.over === true) && (room.overs ?? 0) < MAX_OVERS) {
          await this.ctx.storage.put('room', { ...room, over: message.over === true, overs: (room.overs ?? 0) + 1 } satisfies Stored);
        }
        return;
      case 'leave':
        if (seat) await this.erase('ended', socket);
        return;
    }
  }

  async webSocketClose(socket: RoomSocket): Promise<void> {
    this.sent.delete(socket);
    const room = await this.stored();
    if (!room || !this.who(socket)) return;
    this.tellSeats(room, [socket]);
    if (room.guest && this.players([socket]).length === 0) {
      await this.ctx.storage.setAlarm(Date.now() + (room.over ? LASTS.over : LASTS.paused));
    }
  }

  webSocketError(socket: RoomSocket): Promise<void> {
    return this.webSocketClose(socket);
  }

  async alarm(): Promise<void> {
    const room = await this.stored();
    if (!room) return;
    if (room.guest && this.players().length > 0) await this.ctx.storage.setAlarm(Date.now() + LASTS.over);
    else await this.erase('gone');
  }

  private async hello(socket: RoomSocket, room: Stored, { token, name }: { token?: unknown; name?: unknown }): Promise<void> {
    const called = cleanName(name);
    const since = Date.now();
    const seat = token === room.host.token ? 'host' : room.guest && token === room.guest.token ? 'guest' : null;
    if (seat) {
      for (const player of this.players()) if (this.seatOf(player) === seat) this.refuse(player, 'elsewhere');
      const now: Stored = { ...room, [seat]: { ...room[seat]!, name: called } };
      if (room[seat]!.name !== called) await this.ctx.storage.put('room', now);
      socket.serializeAttachment({ seat, since } satisfies Who);
      this.say(socket, { type: 'seat', seat, token: room[seat]!.token });
      this.tellSeats(now);
      return;
    }
    // A token that opens nothing is an old one: this room never was that player's.
    if (token !== undefined) return this.refuse(socket, 'gone');
    if (room.guest || this.asking()) return this.refuse(socket, 'full');
    socket.serializeAttachment({ asking: called, since } satisfies Who);
    this.tellSeats(room);
  }

  private async admit(room: Stored, yes: boolean): Promise<void> {
    const asking = this.asking();
    if (!asking || room.guest) return;
    if (!yes) {
      this.refuse(asking.socket, 'declined');
      this.tellSeats(room, [asking.socket]);
      return;
    }
    const now: Stored = { ...room, guest: { token: newToken(), name: asking.name } };
    await this.ctx.storage.put('room', now);
    await this.ctx.storage.setAlarm(Date.now() + LASTS.paused);
    asking.socket.serializeAttachment({ seat: 'guest', since: Date.now() } satisfies Who);
    this.say(asking.socket, { type: 'seat', seat: 'guest', token: now.guest!.token });
    this.tellSeats(now);
  }

  /** Hands both players the relay: what they have if it still lasts a while, another hour otherwise. */
  private async relay(): Promise<void> {
    if (this.giving) return;
    const room = (await this.stored())!;
    let access = room.relay && room.relay.until - Date.now() > RENEW_MS ? room.relay : null;
    if (!access) {
      this.giving = giveRelay(this.env);
      access = await this.giving;
      this.giving = null;
      const now = await this.stored(); // a message may have changed it meanwhile
      if (now && access) await this.ctx.storage.put('room', { ...now, relay: access } satisfies Stored);
    }
    for (const player of this.players()) this.say(player, { type: 'relay', access });
  }

  private bothHere(): boolean {
    const here = this.players().map((player) => this.seatOf(player));
    return here.includes('host') && here.includes('guest');
  }

  /** Tells everyone who is here. With both players here, a new round of comparing their copies starts. */
  private tellSeats(room: Stored, leaving: readonly RoomSocket[] = []): void {
    const here = this.players(leaving).map((player) => this.seatOf(player));
    const seats: FromRoom = {
      type: 'seats',
      host: { name: room.host.name, here: here.includes('host') },
      guest: room.guest && { name: room.guest.name, here: here.includes('guest') },
      asking: this.asking(leaving)?.name ?? null,
      sync: here.includes('host') && here.includes('guest') ? newToken() : null,
    };
    for (const socket of this.ctx.getWebSockets()) if (this.who(socket) && !leaving.includes(socket)) this.say(socket, seats);
  }

  private async erase(reason: Refusal, by?: RoomSocket): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === by) socket.close(1000, 'left');
      else this.refuse(socket, reason);
    }
  }

  private stored = () => this.ctx.storage.get<Stored>('room');

  private who(socket: RoomSocket): Who | null {
    return (socket.deserializeAttachment() as Who | null) ?? null;
  }

  private seatOf(socket: RoomSocket): Seat | null {
    const who = this.who(socket);
    return who && 'seat' in who ? who.seat : null;
  }

  private players(except: readonly RoomSocket[] = []): RoomSocket[] {
    return this.ctx.getWebSockets().filter((socket) => socket.readyState === 1 && this.seatOf(socket) && !except.includes(socket));
  }

  private asking(except: readonly RoomSocket[] = []): { socket: RoomSocket; name: string } | null {
    for (const socket of this.ctx.getWebSockets()) {
      const who = this.who(socket);
      if (socket.readyState === 1 && who && 'asking' in who && !except.includes(socket)) return { socket, name: who.asking };
    }
    return null;
  }

  /** The players whose connection looks open but has stopped pinging: a laptop that lost its Wi-Fi. */
  private silent(): RoomSocket[] {
    return this.players().filter((socket) => {
      const heard = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? this.who(socket)!.since;
      return Date.now() - heard > SILENT_MS;
    });
  }

  private tooMany(socket: RoomSocket): boolean {
    const now = Date.now();
    const who = this.seatOf(socket) ?? socket;
    const sent = this.sent.get(who);
    if (!sent || now > sent.until) {
      this.sent.set(who, { until: now + 600_000, count: 1 });
      return false;
    }
    sent.count += 1;
    return sent.count > MAX_MESSAGES;
  }

  private say(socket: RoomSocket, message: FromRoom): void {
    if (socket.readyState === 1) socket.send(JSON.stringify(message));
  }

  /** Says why and closes. The socket is nobody from here on. */
  private refuse(socket: RoomSocket, reason: Refusal): void {
    this.say(socket, { type: 'refused', reason });
    socket.serializeAttachment(null);
    socket.close(1000, reason);
  }
}
