<!--
  The match in play (issue #15), after DartCounter's Omni screen: the players
  on the left, the visit in the middle (who throws, three dart cards, the
  board or the keypad to enter them), the leg visit by visit on the right.
  The top bar has the way out, the camera's state, what is being played,
  and the screen's tools.

  Which visit's darts are in the board, and where it stands (throwing, open,
  held or closed), is the game visit's (game/gameVisit.ts); so is what the
  camera sees of it. The screen shows it, plays its sounds, and owns whether a
  report is open.
-->
<script setup lang="ts">
import { formatHit, isX01Snapshot, matchStats, sides, type Dart, type Hit, type Point, type Visit } from '@treblewise/core';
import { computed, nextTick, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';

import { unlockCaller } from '../caller/caller.js';
import { loadSounds, playBust, playThud, playTurn, unlockSounds } from '../caller/sounds.js';
import DartCard, { type CardDart } from '../components/DartCard.vue';
import type { LeadPoint } from '../components/charts/LeadChart.vue';
import type { RaceLane } from '../components/charts/RaceLanes.vue';
import Dartboard, { type BoardDart } from '../components/Dartboard.vue';
import GameCamera from '../components/GameCamera.vue';
import type { HeadToHeadRow } from '../components/HeadToHead.vue';
import Keypad from '../components/Keypad.vue';
import ModeRules from '../components/ModeRules.vue';
import PlayerCard, { type VisitBar } from '../components/PlayerCard.vue';
import ResultCard, { type ScoreBand } from '../components/ResultCard.vue';
import VisitSheet, { type SheetVisit } from '../components/VisitSheet.vue';
import OnlineBar from '../components/online/OnlineBar.vue';
import OnlineVideo from '../components/online/OnlineVideo.vue';
import Icon from '../components/ui/Icon.vue';
import Switch from '../components/ui/Switch.vue';
import { useGameVisit } from '../composables/useGameVisit.js';
import { useOnlineGame } from '../composables/useOnlineGame.js';
import { atOche, personName, teamMembers } from '../game/sides.js';
import { rematchConfig } from '../game/throwOrder.js';
import { averageColour, difference, usualAverages } from '../game/usualAverage.js';
import { fill, useStrings } from '../i18n/index.js';
import { PATHS } from '../router/paths.js';
import { useLobbyStore, useMatchesStore, useOnlineStore, useSettingsStore } from '../store/stores.js';
import type { GrabbedFrame } from '../vision/camera.js';

const t = useStrings();
const router = useRouter();
const matches = useMatchesStore();
const settings = useSettingsStore();
const lobby = useLobbyStore();
const onlineStore = useOnlineStore();

/** id of the dart being corrected, if any: any dart of the leg. */
const correcting = ref<string | null>(null);
/** The photograph the game visit's report is open on: the game decides when, the camera shows it. */
const reportOn = shallowRef<GrabbedFrame | null>(null);
/** The top bar's open popover. */
const menu = ref<'sound' | 'more' | null>(null);
/** The game's rules, open from the menu. */
const rulesOn = ref(false);
const openRules = () => {
  menu.value = null;
  rulesOn.value = true;
};
/** The visits column, or a two-column screen without it. */
const sheetOn = ref(true);

const autoscoring = computed(() => settings.settings.keepFrames && settings.settings.autoscoreGames);
const { gameVisit, state: visitState } = useGameVisit({
  snapshot: () => matches.snapshot,
  autoscoring,
  calibration: () => settings.settings.calibration,
  me: () => onlineStore.playing?.online.me ?? null,
});
const online = useOnlineGame(() => matches.snapshot, visitState);

// The game visit says when the autoscorer entered a dart and when the turn
// passes; the sounds are the game's. Decoded now, so the first dart is heard.
onMounted(() => void loadSounds());
onScopeDispose(
  gameVisit.listen((signal) => {
    if (!settings.settings.soundsEnabled) return;
    if (signal === 'turn-passed') {
      playTurn();
      return;
    }
    playThud();
    if (signal === 'dart-bust') playBust();
  }),
);

// X01: the other games have their own screen (ModeGame.vue).
const snapshot = computed(() => (matches.snapshot && isX01Snapshot(matches.snapshot) ? matches.snapshot : null));
const current = computed(() => snapshot.value?.current ?? null);
// Won, or ended early with or without a winner (issue #18).
const finished = computed(() => snapshot.value != null && (snapshot.value.winnerId !== null || snapshot.value.endedEarly));
/** Who takes turns: the players, or the teams (game/teams.ts). */
const players = computed(() => (snapshot.value ? sides(snapshot.value.config) : []));

// The visit being thrown, or between visits the one just thrown, so its darts
// stay on the board until the next player throws.
const { visit, position } = online;
const visitIsCurrent = computed(() => position.value === 'throwing');
// Held, with the autoscorer scoring: the screen stays on the player who just
// threw until the darts come out. The score itself has moved on; only what is
// shown waits.
const held = computed(() => position.value === 'held');
const holder = computed(() => (held.value && visit.value ? visit.value.playerId : null));

const nameOf = (id: string) => players.value.find((p) => p.id === id)?.name ?? '';
/** The person at the oche: whoever holds the board with their darts in it, or is to throw. */
const ocheThrower = computed(() => (holder.value ? (visit.value?.throwerId ?? null) : (current.value?.throwerId ?? null)));
const personOf = (id: string) => (snapshot.value ? personName(snapshot.value.config, id) : '');

const canReport = computed(() => settings.settings.keepFrames && visitState.value.reportable && !online.away.value);
function openReport() {
  correcting.value = null;
  if (canReport.value && !reportOn.value && visitState.value.photo) reportOn.value = visitState.value.photo;
}

const pick = (id: string) => {
  if (online.mayCorrect(id)) correcting.value = correcting.value === id ? null : id;
};

function record(hit: Hit, pos?: Point) {
  unlockCaller();
  unlockSounds();
  if (correcting.value) {
    matches.correctDart(correcting.value, hit, pos);
    correcting.value = null;
    return;
  }
  if (online.blocked.value) return;
  const thrown = matches.throwDart(hit, pos ? { pos } : {});
  if (settings.settings.soundsEnabled) {
    playThud();
    if (thrown?.busted) playBust();
  }
}

const callerOn = computed({ get: () => settings.settings.callerEnabled, set: () => settings.toggleCaller() });
const namesOn = computed({ get: () => settings.settings.callNames, set: () => settings.toggleNames() });
const soundsOn = computed({
  get: () => settings.settings.soundsEnabled,
  set: () => {
    unlockSounds();
    settings.toggleSounds();
  },
});
const keypad = computed(() => settings.settings.entryMode === 'keypad');
const toggleEntry = () => settings.setEntryMode(keypad.value ? 'board' : 'keypad');
const toggleMenu = (which: 'sound' | 'more') => (menu.value = menu.value === which ? null : which);
const go = (path: string) => {
  menu.value = null;
  void router.push(path);
};

const scored = (v: Visit) => (v.busted ? 0 : v.darts.reduce((sum, dart) => sum + dart.scored, 0));

/** "501 · First to 3 legs · 1–1". */
const title = computed(() => {
  const s = snapshot.value;
  if (!s) return '';
  const sets = s.config.setsToWin > 1;
  const target = sets
    ? fill(t.game.firstToSets, { n: s.config.setsToWin })
    : s.config.legsPerSet === 1
      ? t.game.firstToLeg
      : fill(t.game.firstToLegs, { n: s.config.legsPerSet });
  const score = players.value.map((p) => (sets ? s.setsWon[p.id] : s.legsWon[p.id]) ?? 0).join('–');
  return `${s.config.startScore} · ${target} · ${score}`;
});

const leg = computed(() => snapshot.value?.legs.at(-1) ?? null);
// Once a leg is won, every card shows the next leg's start score: the won
// leg's zero (and the loser's remainder) belongs to the history.
const legOver = computed(() => leg.value?.winnerId != null);

/** Each player's usual average, from the matches before this one (issue #28). */
// It replays the whole history, so it follows the match's id and setup, which a dart does not change.
const matchId = computed(() => matches.match?.id ?? null);
const config = computed(() => matches.match?.config);
const usual = computed(() => (config.value ? usualAverages(sides(config.value), matches.history, matchId.value) : {}));

function againstUsual(average: number | null, usualAverage: number | null) {
  if (average === null || usualAverage === null) return { color: null, note: null };
  const d = difference(average, usualAverage);
  return {
    color: averageColour(average, usualAverage),
    note: d === null ? t.game.nearUsual : fill(d > 0 ? t.game.aboveUsual : t.game.belowUsual, { n: Math.abs(d).toFixed(1) }),
  };
}

const cards = computed(() => {
  const s = snapshot.value;
  if (!s) return [];
  return players.value.map((player) => {
    const isNext = !holder.value && s.current?.playerId === player.id;
    const visits = legOver.value ? [] : (leg.value?.visits ?? []).filter((v) => v.playerId === player.id);
    const darts = visits.reduce((sum, v) => sum + v.darts.length, 0);
    const points = visits.reduce((sum, v) => sum + scored(v), 0);
    const legAverage = darts > 0 ? (points / darts) * 3 : null;
    const usualAverage = usual.value[player.id] ?? null;
    const against = againstUsual(legAverage, usualAverage);
    return {
      id: player.id,
      name: player.name,
      members: teamMembers(s.config, player.id, holder.value ? (holder.value === player.id ? ocheThrower.value : null) : isNext ? ocheThrower.value : null),
      remaining: isNext
        ? s.current!.remaining
        : legOver.value
          ? s.config.startScore
          : (leg.value?.remaining[player.id] ?? s.config.startScore),
      legsWon: s.legsWon[player.id] ?? 0,
      setsWon: s.config.setsToWin > 1 ? (s.setsWon[player.id] ?? 0) : null,
      starts: !legOver.value && leg.value?.startingPlayerId === player.id,
      current: holder.value ? holder.value === player.id : s.current?.playerId === player.id,
      legAverage,
      averageColor: against.color,
      averageNote: against.note,
      usual: usualAverage,
      visits: visits.map<VisitBar>((v) => ({ score: scored(v), bust: v.busted, live: !v.complete })),
    };
  });
});

/** More players than two: compact cards, in a column that scrolls when they still don't fit. */
const many = computed(() => cards.value.length > 2);
/** From four players on, the cards drop their bars: too many to read at a glance. */
const crowded = computed(() => cards.value.length > 3);
const playersList = ref<HTMLElement | null>(null);
// The column scrolls (eight players on a laptop): keep the one at the oche in sight.
watch(
  () => cards.value.find((card) => card.current)?.id,
  async () => {
    await nextTick();
    const list = playersList.value;
    const card = list?.querySelector('.player-card-on');
    if (!list || !card || list.scrollHeight <= list.clientHeight) return;
    const box = list.getBoundingClientRect();
    const at = card.getBoundingClientRect();
    const by = at.top < box.top ? at.top - box.top : at.bottom > box.bottom ? at.bottom - box.bottom : 0;
    if (by !== 0) list.scrollBy({ top: by, behavior: 'smooth' });
  },
);

/** The darts the cards show: the visit being thrown, or the one held in the board. */
const shownDarts = computed<Dart[]>(() => (visitIsCurrent.value || held.value ? (visit.value?.darts ?? []) : []));
const slots = computed(() =>
  [0, 1, 2].map((index) => {
    const dart = shownDarts.value[index];
    if (dart) {
      const card: CardDart = {
        id: dart.id,
        hit: dart.hit,
        ...(dart.pos ? { pos: dart.pos } : {}),
        source: dart.source,
        corrected: dart.original !== undefined,
        bust: visit.value?.busted === true && index === (visit.value?.darts.length ?? 0) - 1,
      };
      return { index, dart: card, aim: null, waiting: false };
    }
    const thrown = shownDarts.value.length;
    const route = !held.value && !correcting.value ? current.value?.checkout : null;
    return {
      index,
      dart: null,
      aim: route?.[index - thrown] ?? null,
      waiting: visitIsCurrent.value || position.value === 'open' || position.value === 'closed',
    };
  }),
);
const waitingText = computed(() => (visitState.value.reading ? t.game.reading : t.game.waiting));

const target = computed(() =>
  held.value || correcting.value ? null : (current.value?.checkout?.[visitIsCurrent.value ? (visit.value?.darts.length ?? 0) : 0] ?? null),
);
const boardDarts = computed<BoardDart[]>(() =>
  shownDarts.value.map((dart) => ({ id: dart.id, hit: dart.hit, ...(dart.pos ? { pos: dart.pos } : {}) })),
);

const heading = computed(() => {
  if (correcting.value) return keypad.value ? t.game.correctingPress : t.game.correctingTap;
  if (holder.value) return fill(t.game.pullOutName, { name: personOf(ocheThrower.value ?? holder.value) });
  const now = current.value;
  if (!now) return '';
  return now.checkout
    ? fill(t.game.require, { name: atOche(snapshot.value!.config, now.playerId, now.throwerId), n: now.remaining })
    : fill(t.game.toThrowName, { name: atOche(snapshot.value!.config, now.playerId, now.throwerId) });
});

/** The leg visit by visit, newest first. */
const sheet = computed<SheetVisit[]>(() => {
  const visits = [...(leg.value?.visits ?? [])].reverse();
  const reportVisit = visitState.value.visit;
  let lastSeen = false;
  return visits.map((v, index) => {
    const live = !v.complete && !legOver.value;
    const last = !live && !lastSeen;
    if (last) lastSeen = true;
    const name = personOf(v.throwerId);
    const total = scored(v);
    return {
      key: `${v.setIndex}-${v.legIndex}-${visits.length - index}`,
      player: players.value.findIndex((p) => p.id === v.playerId),
      name: live ? fill(t.game.now, { name }) : name,
      total: v.busted ? t.game.busted : `= ${total}`,
      left: live ? '' : fill(t.game.left, { n: v.scoreAfter }),
      darts: v.darts.map((dart) => ({
        id: dart.id,
        label: formatHit(dart.hit),
        hand: autoscoring.value && dart.source !== 'auto',
        was: dart.original ? formatHit(dart.original.hit) : null,
      })),
      live,
      last,
      bust: v.busted,
      markable: reportVisit !== null && v.darts[0]?.id === reportVisit.darts[0]?.id,
    };
  });
});

const nextName = computed(() => (current.value ? personOf(current.value.throwerId) : ''));

// ---------- the leg or the match just won (issue #18) ----------

/** The dart that won the leg on show: Next leg puts its card away; undone and thrown again, it is a new dart and a new card. */
const winningDart = computed(() => (legOver.value ? (leg.value?.visits.at(-1)?.darts.at(-1)?.id ?? null) : null));
const putAway = ref<string | null>(null);
const legCardOn = computed(() => !finished.value && winningDart.value !== null && putAway.value !== winningDart.value);

function nextLeg() {
  putAway.value = winningDart.value;
  // With the autoscorer holding the darts in the board, they come out too.
  if (held.value) gameVisit.dartsOut();
}

/** Who leads, on sets then legs, with the score that way round: "Ann leads 2–1", "Level at 1–1". */
const standing = computed(() => {
  const s = snapshot.value;
  if (!s || players.value.length < 2) return '';
  const sets = (id: string) => s.setsWon[id] ?? 0;
  const legs = (id: string) => s.legsWon[id] ?? 0;
  const order = [...players.value].sort((a, b) => sets(b.id) - sets(a.id) || legs(b.id) - legs(a.id));
  const legScore = order.map((p) => legs(p.id)).join('–');
  const score =
    s.config.setsToWin > 1 ? fill(t.game.setsAndLegs, { sets: order.map((p) => sets(p.id)).join('–'), legs: legScore }) : legScore;
  const [first, second] = [order[0]!, order[1]!];
  const level = sets(first.id) === sets(second.id) && legs(first.id) === legs(second.id);
  return level ? fill(t.game.levelAt, { score }) : fill(t.game.leads, { name: first.name, score });
});

/** "132 out on D18, in 18 darts". */
const howWon = computed(() => {
  const l = leg.value;
  const last = l?.winnerId ? l.visits.at(-1) : undefined;
  const dart = last?.darts.at(-1);
  if (!l?.winnerId || !last || !dart) return '';
  const darts = l.dartsThrown[l.winnerId] ?? 0;
  return fill(t.game.wonHow, { n: last.scoreBefore, dart: formatHit(dart.hit), darts: darts === 1 ? t.game.oneDart : fill(t.game.nDarts, { n: darts }) });
});

const BANDS: readonly (readonly [string | null, number, number])[] = [
  ['180', 180, 181],
  ['140+', 140, 180],
  ['100+', 100, 140],
  ['60+', 60, 100],
  ['40+', 40, 60],
  [null, 0, 40],
];

/** The won leg's numbers side by side, its visits by score, and who was ahead through it. */
const result = computed(() => {
  const s = snapshot.value;
  const l = leg.value;
  if (!s || !l) return null;
  const ids = players.value.map((p) => p.id);
  const ofLeg = matchStats({ ...s, legs: [l] }, 'side');
  const ofMatch = matchStats(s, 'side');
  const one = (n: number) => n.toFixed(1);

  const legAverage = ids.map((id) => (ofLeg[id]!.dartsThrown > 0 ? ofLeg[id]!.average : null));
  const checkout = (id: string) => {
    const st = ofLeg[id]!;
    return st.checkoutPercent === null ? '–' : `${Math.round(st.checkoutPercent)}% · ${st.checkoutHits}/${st.checkoutAttempts}`;
  };
  const rows: HeadToHeadRow[] = [
    {
      label: t.game.legAverageRow,
      values: legAverage,
      texts: legAverage.map((a) => (a === null ? '–' : one(a))),
      higherIsBetter: true,
      colors: ids.map((id, i) => againstUsual(legAverage[i] ?? null, usual.value[id] ?? null).color),
    },
    {
      label: t.game.matchAverage,
      values: ids.map((id) => ofMatch[id]!.average),
      texts: ids.map((id) => one(ofMatch[id]!.average)),
      higherIsBetter: true,
    },
    {
      label: t.game.first9,
      values: ids.map((id) => ofLeg[id]!.first9Average),
      texts: ids.map((id) => one(ofLeg[id]!.first9Average)),
      higherIsBetter: true,
    },
    { label: t.game.checkout, values: ids.map((id) => ofLeg[id]!.checkoutPercent), texts: ids.map(checkout), higherIsBetter: true },
    {
      label: t.game.highestVisit,
      values: ids.map((id) => ofLeg[id]!.bestVisit),
      texts: ids.map((id) => String(ofLeg[id]!.bestVisit)),
      higherIsBetter: true,
    },
  ];

  const bands: ScoreBand[] = BANDS.map(([label, from, to]) => ({
    label: label ?? t.game.under40,
    counts: ids.map((id) => l.visits.filter((v) => v.playerId === id && !v.busted && scored(v) >= from && scored(v) < to).length),
  }));

  // The gap between what the two have left, after every visit.
  let lead: { points: LeadPoint[]; won: boolean } | null = null;
  if (ids.length === 2) {
    const [a, b] = [ids[0]!, ids[1]!];
    const left: Record<string, number> = { [a]: s.config.startScore, [b]: s.config.startScore };
    const points = l.visits.map((v) => {
      left[v.playerId] = v.scoreAfter;
      return { player: ids.indexOf(v.playerId), lead: left[b]! - left[a]! };
    });
    lead = { points, won: l.winnerId !== null };
  }

  // More than two: the leg as a race, a lane each, the winner's lit (or, in
  // a leg ended early, whoever had least left).
  let race: { start: number; lanes: RaceLane[]; lit: number } | null = null;
  if (ids.length > 2) {
    const lanes = players.value.map((p) => {
      const own = l.visits.filter((v) => v.playerId === p.id);
      return {
        name: p.name,
        visits: own.map((v) => ({ score: scored(v), bust: v.busted })),
        left: own.at(-1)?.scoreAfter ?? s.config.startScore,
      };
    });
    const lit = l.winnerId ? ids.indexOf(l.winnerId) : lanes.reduce((best, lane, k) => (lane.left < lanes[best]!.left ? k : best), 0);
    race = { start: s.config.startScore, lanes, lit };
  }
  return { rows, bands, lead, race };
});

const legTitle = computed(() => {
  const l = leg.value;
  if (!l?.winnerId) return '';
  // The leg that took a set is the set's.
  const setDone = snapshot.value!.config.setsToWin > 1 && current.value !== null && current.value.setIndex !== l.setIndex;
  return fill(setDone ? t.game.setWon : t.game.legWon, { name: nameOf(l.winnerId) });
});
const legSub = computed(() => [standing.value, howWon.value].filter(Boolean).join(' · '));

const matchTitle = computed(() => {
  const s = snapshot.value;
  if (!s) return '';
  if (s.winnerId === null) return standing.value;
  const name = nameOf(s.winnerId);
  if (players.value.length < 2) return fill(t.game.matchWon, { name });
  const sets = s.config.setsToWin > 1;
  const score = players.value
    .map((p) => (sets ? s.setsWon[p.id] : s.legsWon[p.id]) ?? 0)
    .sort((x, y) => y - x)
    .join('–');
  return fill(t.game.matchWonScore, { name, score });
});
const matchSub = computed(() => {
  const s = snapshot.value;
  if (!s) return '';
  const legs = s.legs.filter((l) => l.winnerId !== null).length;
  const ended = s.endedEarly ? (legs === 1 ? t.game.endedAfterOne : fill(t.game.endedAfter, { n: legs })) : '';
  return [ended, howWon.value].filter(Boolean).join(' · ');
});

/** The same match again, the first throw passing to the next player. */
function rematch() {
  const config = matches.match?.config;
  if (config) matches.start(rematchConfig(config));
}

/** Back to the lobby; with no session behind it, to the choice of how to play. */
const toLobby = () => go(lobby.session ? PATHS.lobby : PATHS.start);
</script>

<template>
  <div v-if="snapshot" class="game">
    <header class="game-top">
      <div class="game-top-side">
        <button
          type="button"
          class="btn-quiet btn-icon"
          :aria-label="t.game.leave"
          @click="go(lobby.session ? PATHS.lobby : PATHS.setup)"
        >
          <Icon name="back" />
        </button>
        <div id="game-camera-badge" class="game-camera-slot" />
      </div>
      <p class="game-title">{{ title }}</p>
      <div class="game-top-side game-top-tools">
        <!-- One button: it shows what pressing it switches to. -->
        <button type="button" class="btn-quiet btn-icon" :aria-label="keypad ? t.game.toBoard : t.game.toKeypad" :title="keypad ? t.game.toBoard : t.game.toKeypad" @click="toggleEntry">
          <Icon :name="keypad ? 'board' : 'keypad'" />
        </button>
        <button type="button" class="btn-quiet btn-icon" :aria-label="t.game.soundMenu" :aria-expanded="menu === 'sound'" @click="toggleMenu('sound')">
          <Icon :name="callerOn ? 'speaker' : 'speaker-off'" />
        </button>
        <button type="button" class="btn-quiet btn-icon" :aria-label="t.game.menu" :aria-expanded="menu === 'more'" @click="toggleMenu('more')">
          <Icon name="menu" />
        </button>
      </div>
    </header>
    <OnlineBar v-if="online.online.value || onlineStore.refused === 'ended'" @correct="(id) => (correcting = id)" />

    <div :class="['game-body', { 'game-body-wide': !sheetOn }]">
      <section ref="playersList" :class="['game-players', { 'game-players-many': many }]" :aria-label="t.setup.players">
        <PlayerCard
          v-for="card in cards"
          :key="card.id"
          :name="card.name"
          :members="card.members"
          :remaining="card.remaining"
          :legs-won="card.legsWon"
          :legs-to-win="snapshot.config.legsPerSet"
          :sets-won="card.setsWon"
          :starts="card.starts"
          :current="card.current"
          :leg-average="card.legAverage"
          :average-color="card.averageColor"
          :average-note="card.averageNote"
          :usual="card.usual"
          :visits="card.visits"
          :compact="many || online.online.value"
          :show-bars="!crowded"
        />
        <OnlineVideo v-if="online.online.value" />
      </section>

      <section class="game-visit" :aria-label="t.game.visit">
        <div class="game-visit-head">
          <h1 :class="['game-heading', { 'game-heading-held': holder, 'game-heading-fix': correcting }]">{{ heading }}</h1>
          <div class="game-visit-tools">
            <button v-if="correcting" type="button" class="btn-quiet" @click="correcting = null">{{ t.game.cancel }}</button>
            <button type="button" :disabled="!online.canUndo.value" @click="matches.undo()">{{ t.game.undo }}</button>
          </div>
        </div>

        <div class="dart-slots">
          <DartCard
            v-for="slot in slots"
            :key="slot.index"
            :dart="slot.dart"
            :index="slot.index"
            :picked="slot.dart !== null && correcting === slot.dart.id"
            :aim="slot.aim"
            :waiting="slot.waiting && !finished"
            :waiting-text="waitingText"
            @pick="slot.dart && pick(slot.dart.id)"
          />
        </div>

        <div v-if="held && current && !correcting" class="held-row">
          <button type="button" class="btn-primary btn-xl darts-out" @click="gameVisit.dartsOut()">
            {{ fill(t.game.dartsOutNext, { name: nextName }) }}
          </button>
          <button v-if="!sheetOn && canReport" type="button" class="held-mark" @click="openReport">{{ t.game.markPhoto }}</button>
        </div>

        <div v-if="online.mineIn.value" class="held-row">
          <button type="button" class="held-mark" @click="gameVisit.dartsOut()">{{ t.online.dartsOut }}</button>
        </div>

        <div class="game-entry">
          <Keypad v-if="keypad" :disabled="finished || (online.blocked.value && !correcting)" :aim="target" @hit="(hit) => record(hit)" />
          <Dartboard v-else interactive :darts="boardDarts" :target="target" :disabled="finished || (online.blocked.value && !correcting)" @hit="record" />
        </div>
      </section>

      <VisitSheet
        v-if="sheetOn"
        :title="fill(t.game.visitsTitle, { n: snapshot.legs.length })"
        :visits="sheet"
        :picked="correcting"
        :can-mark="canReport"
        @pick="pick"
        @mark="openReport"
        @hide="sheetOn = false"
      />
    </div>

    <!-- The visits, hidden: a tab on the edge where the column was. -->
    <button v-if="!sheetOn" type="button" class="sheet-tab" :aria-label="t.game.showVisits" @click="sheetOn = true">
      <Icon name="back" :size="18" />
      <span>{{ t.game.visitsTab }}</span>
    </button>

    <!-- The top bar's popovers. -->
    <div v-if="menu" class="popover-scrim" @click="menu = null" />
    <div v-if="menu === 'sound'" class="popover popover-sound" role="dialog" :aria-label="t.game.soundMenu">
      <Switch v-model="callerOn" :label="t.game.callerSwitch" :note="t.game.callerNote" />
      <Switch v-if="callerOn" v-model="namesOn" :label="t.game.namesSwitch" :note="t.game.namesNote" />
      <Switch v-model="soundsOn" :label="t.game.soundsSwitch" :note="t.game.soundsNote" />
    </div>
    <div v-if="menu === 'more'" class="popover popover-menu" role="dialog" :aria-label="t.game.menu">
      <span class="label">{{ t.report.camera }}</span>
      <div id="game-menu-camera" />
      <span class="popover-rule" />
      <button type="button" class="popover-item" @click="openRules">{{ fill(t.modes.howToPlay, { name: t.modes.names['x01'] }) }}</button>
      <button type="button" class="popover-item" @click="go(PATHS.stats)">{{ t.stats.title }}</button>
      <button v-if="lobby.session" type="button" class="popover-item" @click="go(PATHS.lobby)">{{ t.lobby.back }}</button>
      <button v-if="online.online.value" type="button" class="popover-item" @click="go(PATHS.online)">{{ t.online.manage }}</button>
      <button v-else type="button" class="popover-item" @click="go(PATHS.setup)">{{ t.game.newMatch }}</button>
    </div>

    <ModeRules v-if="rulesOn" :mode="'x01'" @close="rulesOn = false" />

    <GameCamera
      v-if="matches.match"
      :match-id="matches.match.id"
      :game-visit="gameVisit"
      :can-throw="current !== null && !finished && !online.away.value"
      :report="reportOn"
      badge-target="#game-camera-badge"
      :settings-target="menu === 'more' ? '#game-menu-camera' : null"
      @report="openReport"
      @close-report="reportOn = null"
      @correct="(dartId, hit, pos) => matches.correctDart(dartId, hit, pos)"
    />

    <ResultCard
      v-if="result && (legCardOn || finished)"
      :title="finished ? matchTitle : legTitle"
      :sub="finished ? matchSub : legSub"
      :players="players"
      :rows="result.rows"
      :caption="fill(t.game.legCaption, { n: snapshot.legs.length })"
      :bands="result.bands"
      :lead="result.lead"
      :race="result.race"
    >
      <template v-if="finished">
        <div class="result-row">
          <button type="button" class="btn-primary btn-lg result-grow" :disabled="online.away.value" @click="router.push(PATHS.setup)">{{ t.game.newMatch }}</button>
          <button type="button" class="btn-lg" :disabled="online.away.value" @click="rematch">{{ t.game.rematch }}</button>
          <button type="button" class="btn-quiet btn-lg" @click="go(PATHS.stats)">{{ t.stats.title }}</button>
          <button type="button" class="btn-quiet btn-lg" @click="toLobby">{{ t.lobby.back }}</button>
        </div>
        <button type="button" class="btn-quiet btn-sm result-back" :disabled="!online.canUndo.value" @click="matches.undo()">
          {{ snapshot.endedEarly ? t.game.playOn : t.game.undoLast }}
        </button>
      </template>
      <template v-else>
        <button type="button" class="btn-primary btn-xl" @click="nextLeg">{{ fill(t.game.nextLeg, { name: nextName }) }}</button>
        <div class="result-row">
          <button type="button" class="result-grow" :disabled="online.away.value" @click="matches.endMatch()">{{ t.game.endHere }}</button>
          <button type="button" class="btn-quiet" :disabled="!online.canUndo.value" @click="matches.undo()">{{ t.game.undoLast }}</button>
        </div>
      </template>
    </ResultCard>
  </div>
</template>
