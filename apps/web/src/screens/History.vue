<!--
  The matches played on this device, newest first, and each one at its own
  address (/history/:id) so it can be linked and reloaded into.

  On a wide screen the list stays on the left and the match it names opens
  beside it (issue #20); on a phone the list and the match take turns.
-->
<script setup lang="ts">
import { TRAINING_MODES, isX01Snapshot, matchStats, reduceGame, sides, type GameSnapshot } from '@treblewise/core';
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import HeadToHead, { type HeadToHeadRow } from '../components/HeadToHead.vue';
import ScreenShell from '../components/ui/ScreenShell.vue';
import Segmented from '../components/ui/Segmented.vue';
import { download } from '../lib/download.js';
import { gameName, modeRows } from '../game/modeView.js';
import { lineupLabel } from '../game/sides.js';
import { fill, useStrings } from '../i18n/index.js';
import { PATHS } from '../router/paths.js';
import { loadBackup, makeBackup } from '../storage/backup.js';
import type { StoredMatch } from '../storage/db.js';
import { rereadStores, useMatchesStore } from '../store/stores.js';

type Filter = 'all' | 'live' | 'finished';

const t = useStrings();
const route = useRoute();
const router = useRouter();
const matches = useMatchesStore();

onMounted(() => void matches.refreshHistory());

/** The one match the address names, if it names one. */
const id = computed(() => (typeof route.params.id === 'string' ? route.params.id : null));
const filter = ref<Filter>('all');
const filterOptions = [
  { value: 'all' as const, label: t.history.all },
  { value: 'live' as const, label: t.history.inProgressFilter },
  { value: 'finished' as const, label: t.history.finishedFilter },
];
/** The match whose deletion is being confirmed. */
const confirming = ref<string | null>(null);

const DAY = 24 * 60 * 60 * 1000;
function dayLabel(time: number): string {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (time >= start.getTime()) return t.history.today;
  if (time >= start.getTime() - DAY) return t.history.yesterday;
  const date = new Date(time);
  const year = date.getFullYear() === start.getFullYear() ? undefined : 'numeric';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year });
}

const timeOf = (time: number) => new Date(time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const gameOf = (match: StoredMatch) => `${gameName(match.config)} · ${lineupLabel(match.config)}`;
/** Sets or legs won; in a game played once for points (a drill), the points. */
function scoreOf(snapshot: GameSnapshot): string {
  const players = sides(snapshot.config);
  if (isX01Snapshot(snapshot)) {
    return players.map((player) => (snapshot.config.setsToWin > 1 ? snapshot.setsWon[player.id] : snapshot.legsWon[player.id]) ?? 0).join('–');
  }
  if (!TRAINING_MODES.includes(snapshot.config.mode)) return players.map((player) => snapshot.legsWon[player.id] ?? 0).join('–');
  const leg = snapshot.legs.at(-1);
  return players.map((player) => leg?.remaining[player.id] ?? 0).join('–');
}

const PAGE = 50;
const shown = ref(PAGE);
const filtered = computed(() =>
  matches.history.filter((match) => filter.value === 'all' || match.finished === (filter.value === 'finished')),
);

/** The list, grouped by day. */
const groups = computed(() => {
  const out: { label: string; rows: { match: StoredMatch; score: string }[] }[] = [];
  for (const match of filtered.value.slice(0, shown.value)) {
    const label = dayLabel(match.createdAt);
    let group = out.find((candidate) => candidate.label === label);
    if (!group) out.push((group = { label, rows: [] }));
    group.rows.push({ match, score: scoreOf(reduceGame(match.config, match.events)) });
  }
  return out;
});

/** The match the address names, folded, with what the panel shows of it. */
const open = computed(() => {
  if (!id.value) return null;
  const match = matches.history.find((candidate) => candidate.id === id.value);
  if (!match) return null;
  const snapshot = reduceGame(match.config, match.events);
  const players = sides(snapshot.config);
  const winner = players.find((player) => player.id === snapshot.winnerId);
  const score = scoreOf(snapshot);
  const each = (pick: (id: string) => number | null, text: (value: number | null) => string) => {
    const values = players.map((player) => pick(player.id));
    return { values, texts: values.map(text) };
  };
  const one = (value: number | null) => (value === null ? '–' : value.toFixed(1));
  const whole = (value: number | null) => (value === null || value === 0 ? '–' : String(value));
  let rows: HeadToHeadRow[] = [];
  if (!isX01Snapshot(snapshot)) rows = modeRows(snapshot, snapshot.legs);
  else {
    const stats = matchStats(snapshot, 'side');
    rows = [
    { label: t.headToHead.average, higherIsBetter: true, ...each((p) => (stats[p]!.dartsThrown ? stats[p]!.average : null), one) },
    { label: t.headToHead.first9, higherIsBetter: true, ...each((p) => (stats[p]!.dartsThrown ? stats[p]!.first9Average : null), one) },
    {
      label: t.headToHead.checkout,
      higherIsBetter: true,
      ...each(
        (p) => stats[p]!.checkoutPercent,
        (value) => (value === null ? '–' : `${Math.round(value)}%`),
      ),
    },
    { label: t.headToHead.highestVisit, higherIsBetter: true, ...each((p) => stats[p]!.bestVisit, whole) },
    { label: t.headToHead.highestCheckout, higherIsBetter: true, ...each((p) => stats[p]!.highestCheckout, whole) },
    ];
  }
  return {
    match,
    players,
    title: match.finished
      ? winner
        ? fill(t.history.won, { name: winner.name, score })
        : fill(t.history.noWinner, { score })
      : `${lineupLabel(match.config)} · ${score}`,
    meta: `${gameName(match.config)} · ${dayLabel(match.createdAt)}, ${timeOf(match.createdAt)}${match.finished ? '' : ` · ${t.history.inProgress}`}`,
    legs: snapshot.legs.map((leg, index) => {
      const legWinner = players.find((player) => player.id === leg.winnerId);
      return {
        key: `${leg.setIndex}-${leg.legIndex}`,
        n: index + 1,
        winner: legWinner?.name ?? '',
        first: legWinner?.id === players[0]?.id,
        darts: legWinner ? fill(t.history.inDarts, { n: leg.dartsThrown[legWinner.id] ?? 0 }) : t.history.unfinishedLeg,
      };
    }),
    rows,
  };
});

function resume(matchId: string) {
  if (matches.resume(matchId)) void router.push(PATHS.game);
}

const backToList = () => void router.push(PATHS.history);

const picker = ref<HTMLInputElement | null>(null);
/** What came of loading a backup, said under the buttons. */
const loaded = ref('');

async function saveBackup() {
  const backup = await makeBackup();
  download(new Blob([JSON.stringify(backup)], { type: 'application/json' }), `treblewise-backup-${backup.savedAt.slice(0, 10)}.json`);
}

async function openBackup() {
  const file = picker.value?.files?.[0];
  if (!file) return;
  try {
    const result = await loadBackup(await file.text());
    await rereadStores();
    loaded.value = result
      ? [
          fill(t.history.loaded, { matches: result.matches, players: result.players }),
          result.known ? fill(t.history.known, { n: result.known }) : '',
          result.broken ? fill(t.history.broken, { n: result.broken }) : '',
        ]
          .filter(Boolean)
          .join(' ')
      : t.history.notBackup;
  } catch {
    loaded.value = t.history.loadFailed;
  }
  picker.value!.value = '';
}

async function remove(matchId: string) {
  confirming.value = null;
  await matches.remove(matchId);
  if (id.value) void router.push(PATHS.history);
}
</script>

<template>
  <ScreenShell
    name="history"
    :title="t.history.title"
    :back-label="id ? t.history.backToList : t.history.back"
    :on-back="id ? backToList : undefined"
  >
    <div :class="['history', { 'history-open': id }]">
      <!-- The list -->
      <section class="history-list" :aria-label="t.history.title">
        <Segmented v-model="filter" :options="filterOptions" :label="t.history.show" />
        <p v-if="matches.history.length === 0" class="empty-note">{{ t.history.empty }}</p>
        <div v-for="group in groups" :key="group.label" class="history-group">
          <span class="label">{{ group.label }}</span>
          <RouterLink
            v-for="{ match, score } in group.rows"
            :key="match.id"
            :to="`/history/${match.id}`"
            :class="['history-row', { 'history-row-on': match.id === id }]"
            :aria-current="match.id === id ? 'page' : undefined"
          >
            <span class="history-row-text">
              <span class="history-row-title">{{ gameOf(match) }}</span>
              <span class="history-row-meta">{{ timeOf(match.createdAt) }}</span>
            </span>
            <span v-if="!match.finished" class="tag tag-on">{{ t.history.inProgressTag }}</span>
            <span class="num history-row-score">{{ score }}</span>
          </RouterLink>
        </div>
        <button v-if="filtered.length > shown" type="button" class="btn-quiet" @click="shown += PAGE">{{ t.history.older }}</button>
        <div class="history-backup">
          <h2 class="history-subtitle">{{ t.history.backup }}</h2>
          <p class="hint">{{ t.history.backupHint }}</p>
          <div class="history-backup-actions">
            <button v-if="matches.history.length" type="button" class="btn-sm" @click="saveBackup">{{ t.history.save }}</button>
            <button type="button" class="btn-sm" @click="picker?.click()">{{ t.history.load }}</button>
            <input ref="picker" type="file" accept="application/json,.json" hidden :aria-label="t.history.load" @change="openBackup" />
          </div>
          <p class="hint" role="status">{{ loaded }}</p>
        </div>
      </section>

      <!-- The match -->
      <section class="history-match" :aria-label="t.history.match">
        <p v-if="id && !open" class="empty-note">{{ t.history.missing }}</p>
        <p v-else-if="!open" class="empty-note history-pick">{{ t.history.pick }}</p>
        <template v-else>
          <div class="history-match-head">
            <div class="history-match-title">
              <h2>{{ open.title }}</h2>
              <span class="history-match-meta">{{ open.meta }}</span>
            </div>
            <div class="history-match-actions">
              <button v-if="!open.match.finished" type="button" class="btn-primary" @click="resume(open.match.id)">
                {{ t.history.resume }}
              </button>
              <template v-if="confirming === open.match.id">
                <button type="button" class="btn-quiet" @click="confirming = null">{{ t.history.keep }}</button>
                <button type="button" class="btn-danger-solid" @click="remove(open.match.id)">{{ t.history.deleteConfirm }}</button>
              </template>
              <button v-else type="button" class="btn-danger" @click="confirming = open.match.id">{{ t.history.delete }}</button>
            </div>
          </div>

          <div class="history-match-body">
            <div class="panel">
              <h2 class="history-subtitle">{{ t.history.legByLeg }}</h2>
              <ol class="history-legs">
                <li v-for="leg in open.legs" :key="leg.key">
                  <span class="history-leg-n">{{ fill(t.history.leg, { n: leg.n }) }}</span>
                  <span :class="['history-leg-winner', { 'history-leg-first': leg.first }]">{{ leg.winner }}</span>
                  <span class="history-leg-darts">{{ leg.darts }}</span>
                </li>
              </ol>
            </div>
            <HeadToHead :players="open.players" :rows="open.rows" :caption="t.history.match" />
          </div>
        </template>
      </section>
    </div>
  </ScreenShell>
</template>
