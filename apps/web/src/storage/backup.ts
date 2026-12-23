/**
 * The backup file: matches, players and preferences, as JSON. Photographs have
 * their own zip, and the calibration belongs to one camera on one device.
 *
 * Loading one only adds: a match or a player the device already has stays,
 * unless the file holds a newer copy of the match.
 */

import { isPlayable } from '@treblewise/core';

import { renamed } from '../online/copy.js';
import { listMatches, listProfiles, loadSettings, mergeIn, saveSetting } from './db.js';
import { DEFAULT_SETTINGS, type Profile, type Settings, type StoredMatch } from './types.js';

const PREFERENCES = ['callerEnabled', 'callNames', 'soundsEnabled', 'entryMode', 'keepFrames', 'keepPhotos', 'autoscoreGames'] as const;

export interface Backup {
  app: 'treblewise';
  version: 1;
  savedAt: string;
  matches: StoredMatch[];
  profiles: Profile[];
  settings: Partial<Settings>;
}

export async function makeBackup(): Promise<Backup> {
  const [matches, profiles, settings] = await Promise.all([listMatches(), listProfiles(), loadSettings()]);
  const kept = Object.fromEntries([...PREFERENCES, 'contributions' as const].map((key) => [key, settings[key]]));
  return { app: 'treblewise', version: 1, savedAt: new Date().toISOString(), matches, profiles, settings: kept };
}

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200;

export const isStoredMatch = (value: unknown): value is StoredMatch =>
  isObject(value) &&
  isText(value.id) &&
  isTime(value.createdAt) &&
  isTime(value.updatedAt) &&
  typeof value.finished === 'boolean' &&
  isPlayable(value.config, value.events);

const isProfile = (value: unknown): value is Profile =>
  isObject(value) &&
  isText(value.id) &&
  isText(value.name) &&
  isTime(value.createdAt) &&
  (value.lastPlayedAt === null || isTime(value.lastPlayedAt));

const isContribution = (value: unknown): value is Settings['contributions'][number] =>
  isObject(value) && isText(value.id) && isText(value.at) && isTime(value.photos);

export interface Loaded {
  /** Matches added, or replaced by a newer copy. */
  matches: number;
  players: number;
  /** Matches the device already had, as new or newer. */
  known: number;
  /** Matches in the file that could not be read. */
  broken: number;
}

/** Adds a backup's contents to this device; null when the text is not a backup. */
export async function loadBackup(text: string): Promise<Loaded | null> {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(file) || file.app !== 'treblewise' || file.version !== 1) return null;
  const all = Array.isArray(file.matches) ? file.matches : [];
  // Made before this device's players got new ids: the file still has the old ones.
  const { replacedIds } = await loadSettings();
  const idOf = (id: string) => (Object.hasOwn(replacedIds, id) ? replacedIds[id]! : id);
  const matches = all.filter(isStoredMatch).map((match) => ({
    ...match,
    config: renamed(match.config, (was) => (was.temporary ? was : { ...was, id: idOf(was.id) })),
    ...(match.online ? { online: { ...match.online, me: idOf(match.online.me) } } : {}),
  }));
  const profiles = Array.isArray(file.profiles) ? file.profiles.filter(isProfile).map((profile) => ({ ...profile, id: idOf(profile.id) })) : [];
  const added = await mergeIn(matches, profiles);

  const settings = isObject(file.settings) ? file.settings : {};
  for (const key of PREFERENCES) {
    const value = settings[key];
    const good = key === 'entryMode' ? value === 'board' || value === 'keypad' : typeof value === typeof DEFAULT_SETTINGS[key];
    if (good) await saveSetting(key, value as never);
  }
  if (Array.isArray(settings.contributions)) {
    const { contributions } = await loadSettings();
    const fresh = settings.contributions.filter(isContribution).filter((sent) => !contributions.some(({ id }) => id === sent.id));
    if (fresh.length) await saveSetting('contributions', [...fresh, ...contributions]);
  }
  return { ...added, known: matches.length - added.matches, broken: all.length - matches.length };
}
