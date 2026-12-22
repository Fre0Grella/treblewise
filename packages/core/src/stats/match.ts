/**
 * Match statistics, derived from a folded match. Tier 1 of
 * `docs/design/statistics.md`: everything here works from scores alone, so it is
 * available in a fully manual game.
 *
 * Definitions follow the conventional ones, which are written next to the
 * numbers in the UI:
 *
 *  - the three-dart average counts every dart thrown, including the darts of a
 *    busted visit, which score nothing;
 *  - checkout percentage is doubles hit ÷ darts thrown at a double, where a
 *    dart is "at a double" when one dart could have closed the leg from the
 *    score in front of it;
 *  - the first-nine average covers the first three visits of each leg.
 */

import { sideOf, sides } from '../game/teams.js';
import type { MatchSnapshot, Visit } from '../game/x01.js';

export interface PlayerStats {
  playerId: string;
  visits: number;
  dartsThrown: number;
  points: number;
  /** Points per three darts. 0 when no darts have been thrown. */
  average: number;
  /** Average over the first three visits of each leg. */
  first9Average: number;
  bestVisit: number;
  /** Visits of 100+, 140+ and exactly 180. */
  tons: number;
  oneForties: number;
  oneEighties: number;
  busts: number;
  checkoutAttempts: number;
  checkoutHits: number;
  /** 0–100, or null when no double has been thrown at. */
  checkoutPercent: number | null;
  highestCheckout: number;
  legsWon: number;
  /** Darts per leg won, or null when no leg has been won. */
  dartsPerLegWon: number | null;
  bestLegDarts: number | null;
}

function emptyStats(playerId: string): PlayerStats {
  return {
    playerId,
    visits: 0,
    dartsThrown: 0,
    points: 0,
    average: 0,
    first9Average: 0,
    bestVisit: 0,
    tons: 0,
    oneForties: 0,
    oneEighties: 0,
    busts: 0,
    checkoutAttempts: 0,
    checkoutHits: 0,
    checkoutPercent: null,
    highestCheckout: 0,
    legsWon: 0,
    dartsPerLegWon: null,
    bestLegDarts: null,
  };
}

export function visitTotal(visit: Visit): number {
  return visit.darts.reduce((sum, dart) => sum + dart.scored, 0);
}

/**
 * Each one's numbers in a match: each person's by default (who threw the
 * visit), or each side's, a team as one (`by: 'side'`), as the match screen
 * compares them. Without teams the two are the same.
 */
export function matchStats(snapshot: MatchSnapshot, by: 'person' | 'side' = 'person'): Record<string, PlayerStats> {
  const bySide = by === 'side';
  const who = bySide ? sides(snapshot.config) : snapshot.config.players;
  const keyOf = (visit: Visit) => (bySide ? visit.playerId : visit.throwerId);
  const stats: Record<string, PlayerStats> = Object.fromEntries(who.map((p) => [p.id, emptyStats(p.id)]));
  const first9 = Object.fromEntries(who.map((p) => [p.id, { points: 0, darts: 0 }])) as Record<string, { points: number; darts: number }>;
  const legDarts = Object.fromEntries(who.map((p) => [p.id, 0])) as Record<string, number>;

  for (const leg of snapshot.legs) {
    const visitIndex: Record<string, number> = {};

    for (const visit of leg.visits) {
      const key = keyOf(visit);
      const s = stats[key];
      if (!s) continue;

      const index = (visitIndex[key] = (visitIndex[key] ?? -1) + 1);
      const total = visitTotal(visit);

      s.visits += 1;
      s.dartsThrown += visit.darts.length;
      s.points += total;
      if (total > s.bestVisit) s.bestVisit = total;
      if (total >= 100) s.tons += 1;
      if (total >= 140) s.oneForties += 1;
      if (total === 180) s.oneEighties += 1;
      if (visit.busted) s.busts += 1;

      if (index < 3) {
        const f = first9[key]!;
        f.points += total;
        f.darts += visit.darts.length;
      }

      for (const dart of visit.darts) {
        if (dart.atFinish) s.checkoutAttempts += 1;
        if (dart.won) {
          s.checkoutHits += 1;
          if (visit.scoreBefore > s.highestCheckout) s.highestCheckout = visit.scoreBefore;
        }
      }
    }

    // Darts used in a leg, counted only for whoever won it: "darts per leg"
    // is a finishing statistic, and a leg you lost has no length. In a team,
    // the leg is the person's who checked out; its length is the team's.
    const winningVisit = leg.winnerId ? leg.visits.find((visit) => visit.won) : undefined;
    if (leg.winnerId && winningVisit) {
      const key = keyOf(winningVisit);
      const s = stats[key];
      if (s) {
        s.legsWon += 1;
        const darts = leg.dartsThrown[leg.winnerId] ?? 0;
        legDarts[key] = (legDarts[key] ?? 0) + darts;
        if (s.bestLegDarts === null || darts < s.bestLegDarts) s.bestLegDarts = darts;
      }
    }
  }

  for (const s of Object.values(stats)) {
    s.average = s.dartsThrown === 0 ? 0 : (s.points / s.dartsThrown) * 3;
    const f = first9[s.playerId]!;
    s.first9Average = f.darts === 0 ? 0 : (f.points / f.darts) * 3;
    s.checkoutPercent =
      s.checkoutAttempts === 0 ? null : (s.checkoutHits / s.checkoutAttempts) * 100;
    s.dartsPerLegWon = s.legsWon === 0 ? null : (legDarts[s.playerId] ?? 0) / s.legsWon;
  }

  return stats;
}

/** One player's numbers for one leg: the statistics page charts them leg by leg. */
export interface LegStat {
  setIndex: number;
  legIndex: number;
  /** When the player threw their last dart of the leg. */
  at: number;
  dartsThrown: number;
  points: number;
  /** Points per three darts. */
  average: number;
  checkoutAttempts: number;
  checkoutHits: number;
  /** 0–100, or null when no double was thrown at in the leg. */
  checkoutPercent: number | null;
  won: boolean;
}

/** Every leg a player threw in, in the order played; legs they threw no dart in are left out. Won means their side won it. */
export function legStats(snapshot: MatchSnapshot, playerId: string): LegStat[] {
  const legs: LegStat[] = [];
  for (const leg of snapshot.legs) {
    const darts = leg.visits.filter((visit) => visit.throwerId === playerId).flatMap((visit) => visit.darts);
    if (darts.length === 0) continue;
    const points = darts.reduce((sum, dart) => sum + dart.scored, 0);
    const checkoutAttempts = darts.filter((dart) => dart.atFinish).length;
    const checkoutHits = darts.filter((dart) => dart.won).length;
    legs.push({
      setIndex: leg.setIndex,
      legIndex: leg.legIndex,
      at: Math.max(...darts.map((dart) => dart.ts)),
      dartsThrown: darts.length,
      points,
      average: (points / darts.length) * 3,
      checkoutAttempts,
      checkoutHits,
      checkoutPercent: checkoutAttempts === 0 ? null : (checkoutHits / checkoutAttempts) * 100,
      won: leg.winnerId === sideOf(snapshot.config, playerId),
    });
  }
  return legs;
}
