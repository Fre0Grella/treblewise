import { describe, expect, it } from 'vitest';

import { hit, isGameConfig, isHit, isMatchEvent, isPlayable, scoreAt } from '../../src/index.js';

const players = [{ id: 'ann', name: 'Ann' }, { id: 'bob', name: 'Bob', temporary: true }];
const x01 = { startScore: 501, inRule: 'straight', outRule: 'double', legsPerSet: 3, setsToWin: 1, players };
const dart = { type: 'dart.thrown', id: 'd1', ts: 1, hit: hit(20, 'treble'), source: 'auto', pos: { x: 1, y: 103 }, confidence: 0.9, frameRef: 'f' };

/** One good setup of every game. */
const setups = [
  x01,
  { ...x01, mode: 'x01', startingPlayerIndex: 1 },
  { mode: 'cricket', players, legsToWin: 1, scoring: 'cutThroat' },
  { mode: 'aroundTheClock', players, legsToWin: 1, ring: 'any', order: 'up', bull: true, hitsPerTarget: 1, multiples: false },
  { mode: 'shanghai', players, legsToWin: 1, rounds: 7, shanghaiWins: true },
  { mode: 'killer', players, legsToWin: 1, lives: 3, ring: 'double', hitsToKill: 1, selfHit: false, numbers: 'drawn', assigned: { ann: 3, bob: 9 } },
  { mode: 'bobs27', players, legsToWin: 1, bull: true, playOn: false },
  { mode: 'halveIt', players, legsToWin: 1, preset: 'classic' },
  { mode: 'countUp', players, legsToWin: 1, rounds: 8 },
];

describe('checking a match from outside', () => {
  it('accepts a good setup of every game, and folds it with a dart', () => {
    for (const setup of setups) expect(isPlayable(setup, [dart]), JSON.stringify(setup)).toBe(true);
  });

  it('accepts every hit the board can give, and none it cannot', () => {
    for (let x = -200; x <= 200; x += 5) for (let y = -200; y <= 200; y += 5) expect(isHit(scoreAt({ x, y }))).toBe(true);
    expect(isHit({ sector: 20, ring: 'treble', value: 180 })).toBe(false);
    expect(isHit({ sector: 21, ring: 'single', value: 21 })).toBe(false);
    expect(isHit({ sector: 1.5, ring: 'single', value: 1.5 })).toBe(false);
    expect(isHit(null)).toBe(false);
  });

  it('refuses a broken setup', () => {
    const broken = [
      null,
      {},
      { ...x01, players: [] },
      { ...x01, players: [players[0], players[0]] },
      { ...x01, legsPerSet: 0 },
      { ...x01, startScore: '501' },
      { ...x01, mode: 'toString' },
      { ...x01, teams: [{ id: 't', name: 'T', members: ['nobody'] }] },
    ];
    for (const setup of broken) expect(isGameConfig(setup), JSON.stringify(setup)).toBe(false);
  });

  it('refuses a broken event', () => {
    expect(isMatchEvent({ ...dart, ts: Number.NaN })).toBe(false);
    expect(isMatchEvent({ ...dart, pos: { x: 1 } })).toBe(false);
    expect(isMatchEvent({ ...dart, type: 'dart.moved' })).toBe(false);
    expect(isMatchEvent({ type: 'dart.corrected', id: 'c', ts: 2, target: 'd1', hit: hit(1, 'single'), source: 'manual' })).toBe(true);
    expect(isPlayable(x01, [dart, { id: 'x' }])).toBe(false);
  });
});
