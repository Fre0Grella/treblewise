/**
 * Is this really a match? For matches that come from outside the app: a backup
 * file, the other player's computer, the server. What passes can be folded.
 */

import { BULL, hit, MISS, OUTER_BULL, type Hit, type Point } from '../board/geometry.js';
import { GAME_MODES, reduceGame, type GameConfig, type GameMode } from './modes.js';
import type { MatchEvent, PlayerConfig } from './x01.js';

/** A long match is about 2,000 darts. */
export const MAX_EVENTS = 20_000;

type Fields = Record<string, unknown>;
type Check = (value: unknown) => boolean;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (max: number) => (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isBoolean = (value: unknown) => typeof value === 'boolean';
const whole = (min: number, max: number): Check => (value) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const oneOf = (...options: string[]): Check => (value) => options.includes(value as string);
const optional = (check: Check): Check => (value) => value === undefined || check(value);

const isId = isText(100);
export const isPoint = (value: unknown): value is Point => isObject(value) && isNumber(value.x) && isNumber(value.y);

export function isHit(value: unknown): value is Hit {
  if (!isObject(value)) return false;
  const { ring, sector } = value;
  const real =
    ring === 'bull' ? BULL
    : ring === 'outerBull' ? OUTER_BULL
    : ring === 'miss' ? MISS
    : (ring === 'single' || ring === 'double' || ring === 'treble') && whole(1, 20)(sector) ? hit(sector as number, ring)
    : null;
  return real !== null && sector === real.sector && value.value === real.value;
}

export function isMatchEvent(value: unknown): value is MatchEvent {
  if (!isObject(value) || !isId(value.id) || !isNumber(value.ts)) return false;
  switch (value.type) {
    case 'match.ended':
      return true;
    case 'dart.corrected':
      return isId(value.target) && isHit(value.hit) && optional(isPoint)(value.pos);
    case 'dart.thrown':
      return (
        isHit(value.hit) &&
        optional(isPoint)(value.pos) &&
        oneOf('manual', 'voice', 'auto')(value.source) &&
        optional(isNumber)(value.confidence) &&
        optional(isId)(value.frameRef)
      );
    default:
      return false;
  }
}

const rule = oneOf('straight', 'double', 'treble', 'master');
const count = whole(1, 1000);

/** What each game adds to the line-up. */
const SETUP: Record<GameMode, Record<string, Check>> = {
  x01: { startScore: whole(2, 100_000), inRule: rule, outRule: rule, legsPerSet: count, setsToWin: count },
  cricket: { legsToWin: count, scoring: oneOf('standard', 'cutThroat', 'noScore') },
  aroundTheClock: {
    legsToWin: count,
    ring: oneOf('any', 'single', 'double', 'treble'),
    order: oneOf('up', 'down', 'board'),
    bull: isBoolean,
    hitsPerTarget: count,
    multiples: isBoolean,
  },
  shanghai: { legsToWin: count, rounds: whole(1, 20), shanghaiWins: isBoolean },
  killer: {
    legsToWin: count,
    lives: count,
    ring: oneOf('double', 'any'),
    hitsToKill: count,
    selfHit: isBoolean,
    numbers: oneOf('drawn', 'thrown'),
    assigned: optional((value) => isObject(value) && Object.values(value).every(whole(1, 20))),
  },
  bobs27: { legsToWin: count, bull: isBoolean, playOn: isBoolean },
  halveIt: { legsToWin: count, preset: oneOf('classic', 'long') },
  countUp: { legsToWin: count, rounds: whole(1, 1000) },
};

const isPlayer = (value: unknown): value is PlayerConfig =>
  isObject(value) && isId(value.id) && isText(200)(value.name) && optional(isBoolean)(value.temporary);

export function isGameConfig(value: unknown): value is GameConfig {
  if (!isObject(value)) return false;
  const mode = (value.mode ?? 'x01') as GameMode;
  if (!GAME_MODES.includes(mode)) return false;
  const { players, teams, startingPlayerIndex } = value;
  if (!Array.isArray(players) || players.length < 1 || players.length > 50 || !players.every(isPlayer)) return false;
  const ids = new Set(players.map((player) => player.id));
  if (ids.size !== players.length) return false;
  const isTeam = (team: unknown) =>
    isObject(team) &&
    isId(team.id) &&
    isText(200)(team.name) &&
    Array.isArray(team.members) &&
    team.members.length > 0 &&
    team.members.every((id) => ids.has(id as string));
  if (teams !== undefined && !(Array.isArray(teams) && teams.length <= 50 && teams.every(isTeam))) return false;
  if (!optional(whole(0, 50))(startingPlayerIndex)) return false;
  return Object.entries(SETUP[mode]).every(([name, check]) => check(value[name]));
}

/** A setup and a log that belong together: every piece is right, and the engine can fold them. */
export function isPlayable(config: unknown, events: unknown): boolean {
  if (!isGameConfig(config) || !Array.isArray(events) || events.length > MAX_EVENTS || !events.every(isMatchEvent)) return false;
  try {
    reduceGame(config, events);
    return true;
  } catch {
    return false;
  }
}
