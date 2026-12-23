<!--
  Throwing for the bull: one dart each, in turn, read by the camera or tapped
  onto the board where it landed; the closest throws first
  (game/throwOrder.ts). A tie (two darts in the same bull) is thrown again by
  the tied players only.

  The darts stay in the board until it is decided, as in any bull-off; after
  a tie they come out, and the tied players throw again.

  It is shown as the match's dart card is, close up (BullView.vue): each
  player's card beside it, numbered as their dart is on the board, with how
  far from the middle of the bull it landed.

  It sounds as a match does, with the same switches: each dart is heard going
  in, and the caller calls each player up, names a dart in the bull, and once
  it is decided calls up whoever throws first (caller/announce.ts).

  The camera is the way it is thrown for: on to begin with whenever the board
  has been found, and shown switched off, saying why, until it has. It reads
  each dart beside the ones already in (game/bullReader.ts); a tap puts a
  misread right.

  Online, the two throw at the same time, each at their own board, and this
  shows the darts the room handed back (online/session.ts). The friend's stays
  hidden until mine is in.
-->
<script setup lang="ts">
import { formatHit, type Hit, type PlayerConfig, type Point } from '@treblewise/core';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { announceBull } from '../../caller/announce.js';
import { unlockCaller } from '../../caller/caller.js';
import { hookUpCaller } from '../../caller/hookup.js';
import { loadSounds, playThud, unlockSounds } from '../../caller/sounds.js';

import { raw } from '../../composables/external.js';
import { createBullReader } from '../../game/bullReader.js';
import { bullOff, type BullThrow } from '../../game/throwOrder.js';
import { fill, useStrings } from '../../i18n/index.js';
import { useLobbyStore, useOnlineStore, useSettingsStore } from '../../store/stores.js';
import { createBoardWatcher } from '../../vision/boardWatcher.js';
import { cameraSupported } from '../../vision/camera.js';
import Icon from '../ui/Icon.vue';
import Switch from '../ui/Switch.vue';
import BullCamera from './BullCamera.vue';
import BullView, { type ViewDart } from './BullView.vue';

const props = defineProps<{
  players: PlayerConfig[];
  /** With the friend in the room. */
  online?: boolean;
}>();
/** Everyone in order once it is decided, the closest first; null until then. */
const order = defineModel<PlayerConfig[] | null>('order', { required: true });

const t = useStrings();
const list = new Intl.ListFormat('en', { type: 'conjunction' });

const online = useOnlineStore();
const hosting = props.online && online.room?.seat === 'host';
if (hosting) online.openBull();
/** Online: which of the two is at this board. */
const me = props.online ? online.room?.me.id : undefined;
const friend = props.players.find((player) => player.id !== me);
const myDart = (round: readonly BullThrow[] | undefined) => round?.find((thrown) => thrown.id === online.room?.seat);

/** The darts thrown here, in a local bull-off. */
const local = ref<BullThrow[][]>([[]]);
/** Each round's darts; the last round is the one being thrown. */
const rounds = computed<BullThrow[][]>(() =>
  props.online
    ? (online.bull?.rounds ?? [[]]).map((round) =>
        myDart(round) ? round.map((thrown) => ({ ...thrown, id: thrown.id === online.room?.seat ? me! : friend!.id })) : [],
      )
    : local.value,
);
const current = computed(() => rounds.value[rounds.value.length - 1]!);

/** Who throws in the round being thrown, in the order they were picked. */
const throwers = computed<PlayerConfig[]>(() => {
  if (rounds.value.length === 1) return props.players;
  const before = bullOff(rounds.value.slice(0, -1));
  return before.kind === 'tie' ? props.players.filter((player) => before.tied.includes(player.id)) : [];
});
const result = computed(() => (current.value.length === throwers.value.length ? bullOff(rounds.value) : null));
const decided = computed(() => (result.value?.kind === 'decided' ? result.value.order : null));
const next = computed(() => {
  const left = throwers.value.filter((player) => !current.value.some((thrown) => thrown.id === player.id));
  return left.find((player) => player.id === me) ?? left[0] ?? null;
});
/** No dart is taken now: it is decided or, online, mine is in or someone is away. */
const closed = computed(() => decided.value !== null || (props.online && (!online.ready || next.value?.id !== me)));
const retrying = computed(() => rounds.value.length > 1);

const nameOf = (id: string) => props.players.find((player) => player.id === id)?.name ?? '';
const distance = (thrown: BullThrow) => (thrown.hit.ring === 'miss' ? Infinity : Math.hypot(thrown.pos.x, thrown.pos.y));

/** Closest first: once decided, the order; until then, whoever is closest in this round. */
const leader = computed(() => {
  if (decided.value) return decided.value[0]!;
  const best = [...current.value].sort((a, b) => distance(a) - distance(b))[0];
  return best && distance(best) < Infinity ? best.id : null;
});

const darts = computed<ViewDart[]>(() =>
  current.value.map((thrown) => ({
    id: thrown.id,
    number: props.players.findIndex((player) => player.id === thrown.id) + 1,
    hit: thrown.hit,
    pos: thrown.pos,
    leader: thrown.id === leader.value,
  })),
);

/** Whose turn it is, after a tie saying who is in it. */
const say = computed(() => {
  const again = retrying.value ? fill(t.setup.order.bullAgain, { names: list.format(throwers.value.map((p) => p.name)) }) : '';
  const { bullWaitFriend, bullTurnCamera, bullTurn } = t.setup.order;
  const line = props.online && next.value?.id !== me ? bullWaitFriend : watching.value ? bullTurnCamera : bullTurn;
  const turn = next.value ? fill(line, { name: next.value.name }) : '';
  return [again, turn].filter(Boolean).join(' ');
});

/** Where a dart went in, as a word: the bull by name, any other bed in notation. */
const bedOf = (hit: Hit) =>
  hit.ring === 'bull' ? t.setup.order.bullInBull : hit.ring === 'outerBull' ? t.setup.order.bullInOuter : formatHit(hit);

/** A card per player, in the order they were picked: their dart, or what they are waiting for. */
const cards = computed(() =>
  props.players.map((player, index) => {
    const throwing = throwers.value.some((thrower) => thrower.id === player.id);
    const mine = (round: BullThrow[]) => round.find((thrown) => thrown.id === player.id);
    // Left out of a tie, a player's dart is the one from the round they threw in.
    const thrown = throwing ? mine(current.value) : [...rounds.value].reverse().map(mine).find(Boolean);
    const place = decided.value ? decided.value.indexOf(player.id) : -1;
    let note: string;
    if (thrown) note = thrown.hit.ring === 'miss' ? t.setup.order.bullOff : bedOf(thrown.hit);
    else note = next.value?.id === player.id ? t.setup.order.bullNow : t.setup.order.bullWaiting;
    if (!throwing && !decided.value && thrown) note = t.setup.order.bullOut;
    if (props.online && !thrown && player.id !== me && online.bull?.rounds.at(-1)?.length) note = t.setup.order.bullThrown;
    return {
      player,
      number: index + 1,
      mm: thrown && thrown.hit.ring !== 'miss' ? Math.round(distance(thrown)) : null,
      missed: thrown?.hit.ring === 'miss',
      note,
      place: place === 0 ? t.setup.order.throwsFirst : place > 0 ? t.setup.order.bullPlace(place + 1) : null,
      leader: player.id === leader.value,
      now: !decided.value && next.value?.id === player.id,
      out: !decided.value && !throwing,
    };
  }),
);

/** After a change of darts: the camera is told what is in this board, or that it comes out to throw again. */
function settle(again: boolean) {
  reader.holds(current.value.filter((thrown) => !me || thrown.id === me).map((thrown) => thrown.pos));
  if (again) reader.roundOver();
  order.value = decided.value ? decided.value.map((id) => props.players.find((player) => player.id === id)!) : null;
}

/** A dart, read by the camera or tapped onto the board. */
function record(hit: Hit, pos: Point) {
  const thrower = next.value;
  if (!thrower || closed.value) return;
  unlockCaller();
  unlockSounds();
  if (settings.settings.soundsEnabled) playThud();
  if (props.online) return online.bullDart(pos);
  local.value = [...rounds.value.slice(0, -1), [...current.value, { id: thrower.id, hit, pos }]];
  const tie = result.value?.kind === 'tie';
  if (tie) local.value = [...rounds.value, []];
  settle(tie);
  call(hit);
}

// Online, what changes is what the room hands back.
watch(
  () => online.bull,
  (now, was) => {
    // Gone: the match begins, or the friend left.
    if (!props.online || !now) return;
    const mine = myDart(now.rounds.at(-1));
    const had = myDart(was?.rounds.at(-1));
    const again = now.id === was?.id ? now.rounds.length > was.rounds.length : had !== undefined;
    settle(again);
    if (again || decided.value || mine !== had) call(mine && !had ? mine.hit : null);
  },
);

// ---- the caller and the sounds, as in a match ----------------------------------

const voice = hookUpCaller(() => settings.settings.callerEnabled);
/** Who is up after a dart: the next to throw, or who throws first once it is decided. */
function call(hit: Hit | null) {
  const up = decided.value ? nameOf(decided.value[0]!) : closed.value ? null : (next.value?.name ?? null);
  voice.heard(announceBull(hit, up, { names: settings.settings.callNames }));
}
// The press that opened the bull-off still counts as a gesture: the first
// player is called at once, and the dart's sound is ready for their dart.
onMounted(() => {
  unlockCaller();
  void loadSounds();
  call(null);
});
onBeforeUnmount(() => {
  voice.hush();
  if (hosting) online.closeBull();
});

// ---- the camera -------------------------------------------------------------

const settings = useSettingsStore();
const lobby = useLobbyStore();
const calibration = computed(() => settings.settings.calibration);
/** Only on a board that has been found: without it, nothing can be read. */
const cameraPossible = computed(
  () => calibration.value !== null && (cameraSupported() || (lobby.mode === 'paired' && lobby.remoteStream !== null)),
);
const watching = ref(cameraPossible.value);

// A dart per player can be in the board at once: a visit as long as the lineup.
const reader = raw(createBullReader(raw(createBoardWatcher(undefined, { dartsPerVisit: props.online ? 1 : props.players.length })), record));
watch(calibration, (now) => reader.setCalibration(now), { immediate: true });
watch(watching, (on) => void reader.switchModel(on), { immediate: true });
watch(closed, (now) => reader.setActive(!now), { immediate: true });

/** Takes back the last dart, out of the round before if this one has none yet. */
function undo() {
  if (props.online) return online.bullDart(null);
  const kept = current.value.length > 0 ? rounds.value : rounds.value.slice(0, -1);
  const last = kept[kept.length - 1];
  if (!last || last.length === 0) return;
  local.value = [...kept.slice(0, -1), last.slice(0, -1)];
  order.value = null;
  reader.holds(current.value.map((thrown) => thrown.pos));
  // What was said is no longer true: the one to throw again is called.
  voice.hush();
  call(null);
}

// Online only while the friend has not seen it.
const canUndo = computed(() => (props.online ? online.ready && current.value.length === 1 : rounds.value.some((round) => round.length > 0)));
</script>

<template>
  <div class="bull-off">
    <div class="bull-off-side">
      <ol class="bull-players">
        <li
          v-for="card in cards"
          :key="card.player.id"
          :class="['bull-player', { 'bull-player-leader': card.leader, 'bull-player-now': card.now, 'bull-player-out': card.out }]"
        >
          <span class="bull-player-number" aria-hidden="true">{{ card.number }}</span>
          <span class="bull-player-who">
            <span class="bull-player-name">{{ card.player.name }}</span>
            <span class="bull-player-note">{{ card.note }}</span>
          </span>
          <span class="bull-player-end">
            <span v-if="card.place" class="tag tag-on">{{ card.place }}</span>
            <span v-if="card.mm !== null" class="num bull-player-mm">{{ card.mm }}<small> mm</small></span>
            <span v-else-if="card.missed" class="num bull-player-mm">{{ t.setup.order.bullMissShort }}</span>
            <span v-else class="num bull-player-mm bull-player-mm-none" aria-hidden="true">—</span>
          </span>
        </li>
      </ol>

      <Switch
        v-model="watching"
        :label="t.setup.order.cameraSwitch"
        :note="cameraPossible ? t.setup.order.cameraNote : undefined"
        :disabled="!cameraPossible"
      />
      <!-- Outside the switch, which fades when it is off limits: this has to be read. -->
      <p v-if="!cameraPossible" class="hint bull-off-needs">{{ t.setup.order.cameraNeedsBoard }}</p>
      <BullCamera v-if="watching" :reader="reader" />

      <div class="controls">
        <button v-if="hosting && decided" type="button" class="btn-sm" :disabled="!online.ready" @click="online.openBull()">
          {{ t.setup.order.bullRestart }}
        </button>
        <button v-else type="button" class="btn-sm" :disabled="!canUndo" @click="undo">
          <Icon name="undo" :size="18" />{{ t.setup.order.bullUndo }}
        </button>
      </div>
    </div>

    <BullView class="bull-off-view" :darts="darts" :disabled="closed" @hit="record">
      <p v-if="decided" class="bull-off-say" role="status">
        {{ fill(t.setup.order.bullDone, { name: nameOf(decided[0]!) }) }}
        <span class="bull-off-hint">{{ t.setup.order.pullBeforeStart }}</span>
        <span v-if="props.online && !hosting" class="bull-off-hint">{{ fill(t.setup.order.bullHostStarts, { name: friend!.name }) }}</span>
      </p>
      <p v-else class="bull-off-say" role="status">{{ say }}</p>
    </BullView>
  </div>
</template>
