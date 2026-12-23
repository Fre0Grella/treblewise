/**
 * Who has the app open, for their friends only, and the invites to play
 * (docs/design/remote-matches.md, "Friends"). One Durable Object for everyone,
 * with a socket for each open app. It stores nothing: who a socket is, is
 * attached to it, and who may see whom is read from D1 each time.
 *
 * shortcut: one object takes some thousands of open apps, split it by account past that.
 */

import { MAX_INVITE_GAME, readRoomCode, type FromPresence, type Here, type ToPresence } from '@treblewise/core';

import type { Db } from './budget.js';
import type { RoomSocket } from './room.js';

/** Just what is used of a Durable Object binding, so tests can stand in for it. */
export interface Objects {
  jurisdiction(name: 'eu'): Objects;
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}
export interface PresenceState {
  acceptWebSocket(socket: RoomSocket, tags: string[]): void;
  getWebSockets(tag?: string): RoomSocket[];
  setWebSocketAutoResponse(pair: unknown): void;
  getWebSocketAutoResponseTimestamp(socket: RoomSocket): Date | null;
}

declare const WebSocketPair: new () => { 0: RoomSocket; 1: RoomSocket };
declare const WebSocketRequestResponsePair: new (request: string, response: string) => unknown;

/** The app pings every 30 s, and a browser slows a hidden tab's timers to one a minute. */
export const GONE_MS = 150_000;
/** One account's open apps: past this the oldest goes. */
const MAX_SOCKETS = 10;
/** Of one account in ten minutes. */
const MAX_MESSAGES = 200;
const MAX_LENGTH = 1000;
const HERE: readonly Here[] = ['match', 'online', 'phone'];

/** `here`: null until it has said so. */
interface Who {
  id: string;
  here: Here | null;
  since: number;
}

export class Presence {
  /** Lost when the object sleeps, which is a pause anyway. */
  private sent = new Map<string, { until: number; count: number }>();

  constructor(
    private readonly ctx: PresenceState,
    private readonly env: { DB: Db },
  ) {
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** Only from our own Worker, which has checked the session and says whose it is. */
  async fetch(request: Request): Promise<Response> {
    const pair = new WebSocketPair();
    this.connect(pair[1], new URL(request.url).searchParams.get('id')!);
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }

  connect(socket: RoomSocket, id: string): void {
    const open = this.open(id).sort((a, b) => this.who(a).since - this.who(b).since);
    if (open.length >= MAX_SOCKETS) open[0]!.close(1008, 'too_many');
    this.ctx.acceptWebSocket(socket, [id]);
    socket.serializeAttachment({ id, here: null, since: Date.now() } satisfies Who);
  }

  async webSocketMessage(socket: RoomSocket, raw: string | ArrayBuffer): Promise<void> {
    const me = this.who(socket);
    if (typeof raw !== 'string' || raw.length > MAX_LENGTH || this.tooMany(me.id)) return socket.close(1008, 'refused');
    let message: ToPresence;
    try {
      message = JSON.parse(raw) as ToPresence;
    } catch {
      return;
    }
    if (message?.type === 'here') {
      if (!HERE.includes(message.here)) return;
      socket.serializeAttachment({ ...me, here: message.here } satisfies Who);
      await this.sweep();
      const friends = await this.tell(me.id);
      const here = friends.flatMap(({ id, hidden }) => (hidden ? [] : [[id, this.hereOf(id)] as const])).filter((one): one is [string, Here] => one[1] !== null);
      return this.say([socket], { type: 'friends', here: Object.fromEntries(here) });
    }

    const { to, code } = message ?? {};
    if (typeof to !== 'string' || typeof code !== 'string' || readRoomCode(code) !== code) return;
    const friend = (await this.friends(me.id)).find(({ id }) => id === to);
    switch (message.type) {
      case 'invite': {
        const game = typeof message.game === 'string' ? message.game.slice(0, MAX_INVITE_GAME) : '';
        if (friend && !friend.hidden && this.hereOf(to) === 'online') this.say(this.open(to), { type: 'invite', from: me.id, code, game });
        else this.say([socket], { type: 'declined', from: to, code });
        return;
      }
      case 'cancel':
        if (friend) this.say(this.open(to), { type: 'cancelled', from: me.id, code });
        return;
      case 'answer':
        this.say(this.open(me.id), { type: 'answered', from: to, code });
        if (friend && message.yes !== true) this.say(this.open(to), { type: 'declined', from: me.id, code });
        return;
    }
  }

  async webSocketClose(socket: RoomSocket): Promise<void> {
    const { id, here } = this.who(socket);
    if (here && this.hereOf(id, socket) !== here) await this.tell(id, socket);
  }

  webSocketError(socket: RoomSocket): Promise<void> {
    return this.webSocketClose(socket);
  }

  /** Tells an account's friends what it is doing now; the friends. */
  private async tell(id: string, leaving?: RoomSocket) {
    const friends = await this.friends(id);
    const here = friends[0]?.mine ? null : this.hereOf(id, leaving);
    for (const friend of friends) this.say(this.open(friend.id), { type: 'friend', id, here });
    return friends;
  }

  /** Friends once both said yes. `hidden`: they do not want to be seen online; `mine`: I do not. */
  private async friends(id: string): Promise<{ id: string; hidden: number; mine: number }[]> {
    const { results } = await this.env.DB
      .prepare(
        `SELECT other.id, other.hidden, me.hidden AS mine FROM contacts
         JOIN contacts AS back ON back.account_id = contacts.other_id AND back.other_id = ?1 AND back.rule <> 'asked'
         JOIN accounts AS other ON other.id = contacts.other_id
         JOIN accounts AS me ON me.id = ?1
         WHERE contacts.account_id = ?1 AND contacts.rule <> 'asked'`,
      )
      .bind(id)
      .all<{ id: string; hidden: number; mine: number }>();
    return results;
  }

  /** What an account is doing, over all its devices. */
  private hereOf(id: string, leaving?: RoomSocket): Here | null {
    const all = this.open(id).filter((socket) => socket !== leaving).map((socket) => this.who(socket).here);
    return HERE.find((one) => all.includes(one)) ?? null;
  }

  private who = (socket: RoomSocket) => socket.deserializeAttachment() as Who;

  private silent(socket: RoomSocket): boolean {
    return Date.now() - (this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? this.who(socket).since) > GONE_MS;
  }

  private open(id: string): RoomSocket[] {
    return this.ctx.getWebSockets(id).filter((socket) => socket.readyState === 1 && !this.silent(socket));
  }

  /** Lets go of whoever looks connected but stopped pinging: a laptop that was closed. */
  private async sweep(): Promise<void> {
    const gone = this.ctx.getWebSockets().filter((socket) => socket.readyState === 1 && this.silent(socket));
    for (const socket of gone) socket.close(1001, 'silent');
    for (const id of new Set(gone.map((socket) => this.who(socket).id))) await this.tell(id);
  }

  private tooMany(id: string): boolean {
    const now = Date.now();
    const sent = this.sent.get(id);
    if (!sent || now > sent.until) {
      for (const [one, { until }] of this.sent) if (now > until) this.sent.delete(one);
      this.sent.set(id, { until: now + 600_000, count: 1 });
      return false;
    }
    sent.count += 1;
    return sent.count > MAX_MESSAGES;
  }

  private say(sockets: readonly RoomSocket[], message: FromPresence): void {
    for (const socket of sockets) socket.send(JSON.stringify(message));
  }
}
