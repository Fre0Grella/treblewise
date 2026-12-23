/**
 * A match as the server keeps it (docs/design/accounts-and-sync.md): the names
 * apart, and the rest zipped, so the server neither reads it nor learns who a
 * guest was. Photographs stay on the device, and so do the links to them.
 */

import { isPlayable, type MatchUpload } from '@treblewise/core';

import { renamed } from '../online/copy.js';
import type { OnlineTag, StoredMatch } from '../storage/types.js';

/**
 * An online match is kept by both players, each in their own account. Both know
 * its id, so the account is part of it: neither can take the other's place.
 */
export const serverId = ({ id, online }: StoredMatch, account: string) => (online ? `${id}.${online.seat}.${account}` : id);
export const localId = (id: string) => id.replace(/\.(host|guest)(\..*)?$/, '');

async function through(stream: GenericTransformStream, bytes: Uint8Array): Promise<Uint8Array> {
  const piped = new Response(bytes as BodyInit).body!.pipeThrough(stream as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

export async function toWire(match: StoredMatch): Promise<MatchUpload> {
  // A guest's id can hold their name (online/copy.ts `friendId`).
  const guestIds = new Map(match.config.players.filter(({ temporary }) => temporary).map(({ id }, i) => [id, `guest-${i + 1}`]));
  const config = renamed(match.config, (was) => ({ ...was, id: guestIds.get(was.id) ?? was.id }));
  const names = [
    ...config.players.map(({ id, name, temporary }) => ({ id, name: temporary ? 'Guest' : name })),
    ...(config.teams ?? []).map(({ id, name }) => ({ id, name })),
  ];
  const nameless = <T extends { name: string }>(one: T): T => ({ ...one, name: '-' });
  const body = {
    createdAt: match.createdAt,
    config: { ...config, players: config.players.map(nameless), ...(config.teams ? { teams: config.teams.map(nameless) } : {}) },
    events: match.events.map((event) => (event.type === 'dart.thrown' ? { ...event, frameRef: undefined } : event)),
    ...(match.online ? { online: { ...match.online, friend: guestIds.get(match.online.friend) ?? 'guest-1' } } : {}),
  };
  const zipped = await through(new CompressionStream('gzip'), new TextEncoder().encode(JSON.stringify(body)));
  let text = '';
  for (let i = 0; i < zipped.length; i += 8192) text += String.fromCharCode(...zipped.subarray(i, i + 8192));
  return { updatedAt: match.updatedAt, names, body: btoa(text) };
}

const isTag = (tag: Partial<OnlineTag> | undefined): tag is OnlineTag =>
  typeof tag?.me === 'string' && typeof tag.friend === 'string' && (tag.seat === 'host' || tag.seat === 'guest') && Number.isInteger(tag.n);

/**
 * The match that arrived, or null when it is not one. `mine` is the copy this
 * device has: it keeps its guests' names and the links to its photographs,
 * which the server never had. In a match someone else scored, `seat` is me
 * under their id: it becomes `me`, or my statistics would miss it.
 */
export async function fromWire(id: string, { updatedAt, names, body, seat }: MatchUpload & { seat?: string }, me: string, mine?: StoredMatch): Promise<StoredMatch | null> {
  try {
    const zipped = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
    const read = JSON.parse(new TextDecoder().decode(await through(new DecompressionStream('gzip'), zipped))) as Pick<StoredMatch, 'createdAt' | 'config' | 'events' | 'online'>;
    const nameOf = new Map(names.map((one) => [one.id, one.name]));
    const named = <T extends { id: string; name: string }>(one: T): T => ({ ...one, name: nameOf.get(one.id) ?? '?' });
    const config =
      mine?.config ??
      renamed(
        { ...read.config, players: read.config.players.map(named), ...(read.config.teams ? { teams: read.config.teams.map(named) } : {}) },
        (was) => (was.id === seat ? { ...was, id: me } : was),
      );
    const photos = new Map(mine?.events.flatMap((event) => (event.type === 'dart.thrown' && event.frameRef ? [[event.id, event.frameRef] as const] : [])));
    const events = read.events.map((event) => (photos.has(event.id) ? { ...event, frameRef: photos.get(event.id)! } : event));
    if (!isPlayable(config, events) || !Number.isFinite(read.createdAt) || !Number.isFinite(updatedAt)) return null;
    const online = mine?.online ?? read.online;
    return { id: localId(id), createdAt: read.createdAt, updatedAt, config, events, finished: true, ...(isTag(online) ? { online } : {}) };
  } catch {
    return null;
  }
}
