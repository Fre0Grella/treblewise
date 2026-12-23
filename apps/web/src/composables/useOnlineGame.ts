/**
 * What changes on a game screen when the match is online: the screen follows
 * whoever is throwing, while the game visit keeps to this board; only my own
 * darts can be changed. In a local match everything stays as it is.
 */

import type { Dart, GameSnapshot, Visit } from '@treblewise/core';
import { computed, type Ref } from 'vue';

import type { GameVisitState, VisitPosition } from '../game/gameVisit.js';
import { mayUndo } from '../online/copy.js';
import { useMatchesStore, useOnlineStore } from '../store/stores.js';

export function useOnlineGame(snapshot: () => GameSnapshot | null, visitState: Ref<GameVisitState>) {
  const matches = useMatchesStore();
  const online = useOnlineStore();
  const match = computed(() => online.playing);

  const live = computed<{ visit: Visit | null; position: VisitPosition } | null>(() => {
    if (!match.value) return null;
    const visit = snapshot()?.legs.at(-1)?.visits.at(-1) ?? null;
    const current = snapshot()?.current ?? null;
    const throwing = visit !== null && !visit.complete && visit.playerId === current?.playerId;
    return { visit, position: throwing ? 'throwing' : 'open' };
  });

  const isMine = (dartId: string) =>
    snapshot()?.legs.some((leg) => leg.visits.some((visit) => visit.playerId === match.value?.online.me && visit.darts.some((dart: Dart) => dart.id === dartId))) ?? false;

  return {
    online: computed(() => match.value !== null),
    visit: computed(() => (live.value ? live.value.visit : visitState.value.visit)),
    position: computed(() => (live.value ? live.value.position : visitState.value.position)),
    /** Online, my darts are still in my board: nothing waits for them, but the camera does. */
    mineIn: computed(() => match.value !== null && visitState.value.position === 'held'),
    /** Not my turn, or someone is away. */
    blocked: computed(() => match.value !== null && !(online.ready && snapshot()?.current?.playerId === match.value.online.me)),
    /** Someone is away: nothing can change. */
    away: computed(() => match.value !== null && !online.ready),
    canUndo: computed(() => !match.value || (online.ready && matches.match !== null && mayUndo(match.value, match.value.online.seat))),
    /** A dart was picked: true when it can be corrected here; the friend's is asked about instead. */
    mayCorrect(dartId: string): boolean {
      if (!match.value || isMine(dartId)) return true;
      if (online.ready) online.askCorrection(dartId);
      return false;
    },
  };
}
