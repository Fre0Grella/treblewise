<!--
  The lobby: where you are between everything else once a way of playing is
  chosen.

  Before it existed every screen had its own idea of "back", and going back
  from the camera setup after pairing dropped you on the landing page with the
  phone still connected and no way to reach it. Choosing two devices again
  paired a second time. Now choosing a mode (and, for two devices, connecting
  the phone) opens the lobby, every screen comes back here, and the pairing
  only ends when you leave the lobby and say so.

  Laid out like a console game's lobby (issues #7 and #20): the menu on the
  left in big rows, the selected one solid beige; on the right the entry you
  are on named large, with a line on what it does (and, for a match to resume,
  where it stands) over its picture, faint. On a phone the menu takes the
  whole screen and the picture sits behind it. One entry is always the
  selected one (by pointer, focus or the arrow keys), and the menu is a list of
  real buttons, so a screen reader and a keyboard get the same menu.

  An entry with a › opens a shorter menu in its place: its name is in the
  address (?menu=camera), so the browser's Back closes it.
-->
<script lang="ts">
/** The alert's ✕ hides it until the app is opened again. */
const alertHidden = ref(false);
</script>

<script setup lang="ts">
import { reduceGame, sides } from '@treblewise/core';
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import LobbyArt, { type LobbyArtKind } from '../components/art/LobbyArt.vue';
import InstallEntry from '../components/InstallEntry.vue';
import Wordmark from '../components/Wordmark.vue';
import { shownBattery } from '../components/batteryLevel.js';
import Icon from '../components/ui/Icon.vue';
import ScreenShell from '../components/ui/ScreenShell.vue';
import { gameName } from '../game/modeView.js';
import { fill, useStrings } from '../i18n/index.js';
import { isPhone } from '../lib/device.js';
import { PATHS } from '../router/paths.js';
import { useLobbyStore, useMatchesStore, useOnlineStore, useSettingsStore } from '../store/stores.js';

interface Entry {
  id: string;
  label: string;
  description: string;
  art: LobbyArtKind;
  run: () => void;
  /** The menu it opens in place of this one. */
  menu?: Entry[];
  /** Cannot be done here: pressing it says why. */
  off?: boolean;
}

const t = useStrings();
const route = useRoute();
const router = useRouter();
const lobby = useLobbyStore();
const matches = useMatchesStore();
const settings = useSettingsStore();
const online = useOnlineStore();

const confirmLeave = ref(false);
const confirmOnline = ref(false);
const selectedId = ref<string | null>(null);
const buttons: (HTMLButtonElement | null)[] = [];

const go = (path: string) => void router.push(path);

const phone = isPhone();
const mark = `${import.meta.env.BASE_URL}favicon.svg`;

function pairWithComputer() {
  lobby.setMode('paired');
  go(PATHS.pair);
}

function leaveLobby() {
  lobby.leave();
  go(PATHS.start);
}

const paired = computed(() => lobby.session === 'paired');
const phoneLive = computed(
  () =>
    paired.value &&
    lobby.pairing !== null &&
    (lobby.pairState === 'connected' || lobby.pairState === 'connecting'),
);
/** Which devices, for the icon beside the logo; green when they can play online. */
const devices = computed(() => (paired.value ? 'paired' : phone ? 'phone' : 'computer'));
/** The past matches are as stored: resumed from an older copy, a match would lose its last darts. */
const read = ref(false);
onMounted(async () => {
  await matches.refreshHistory();
  read.value = true;
});
/** The match to resume: the one in play, or else the last one left unfinished. */
const inProgress = computed(() => {
  if (matches.match && !matches.match.finished) return matches.match;
  return (read.value && matches.history.find((match) => !match.finished && match.events.length > 0)) || null;
});
function resume() {
  const match = inProgress.value!;
  if (match !== matches.match) matches.resume(match.id);
  go(PATHS.game);
}

/** The match to resume, as it stands: who has what left, and who throws. */
const standing = computed(() => {
  const match = inProgress.value;
  const snapshot = match && (match === matches.match ? matches.snapshot : reduceGame(match.config, match.events));
  if (!snapshot?.current) return null;
  const leg = snapshot.legs.at(-1);
  return {
    players: sides(snapshot.config).map((player) => ({
      id: player.id,
      name: player.name,
      left: snapshot.current!.playerId === player.id ? snapshot.current!.remaining : (leg?.remaining[player.id] ?? snapshot.current!.remaining),
      throwing: snapshot.current!.playerId === player.id,
    })),
    legs: sides(snapshot.config).map((player) => snapshot.legsWon[player.id] ?? 0).join('–'),
    game: gameName(snapshot.config),
  };
});
const battery = computed(() => shownBattery(lobby.phone));

const entry = (id: keyof typeof t.lobby.describe, art: LobbyArtKind, label: string, path: string): Entry => ({
  id,
  art,
  label,
  description: t.lobby.describe[id],
  run: () => go(path),
});
/** A group: pressing it opens its entries. */
const group = (id: keyof typeof t.lobby.describe, art: LobbyArtKind, label: string, menu: Entry[]): Entry => ({
  ...entry(id, art, label, ''),
  menu,
  run: () => void router.push({ query: { menu: id } }),
});

const onlineEntry = computed<Entry>(() => ({
  ...entry('online', 'online', online.room ? t.lobby.onlineBack : t.lobby.online, PATHS.online),
  // A room that is already open can still be looked at, and left.
  ...(phone && !paired.value && !online.room ? { off: true, run: () => (confirmOnline.value = true) } : {}),
}));

// The menu, first entry first: whatever matters most right now leads.
const root = computed<Entry[]>(() => [
  ...(paired.value && !phoneLive.value
    ? [
        {
          ...entry('pairAgain', 'pairAgain', t.lobby.pairAgain, PATHS.pairLaptop),
          run: () => {
            lobby.clearPairing();
            go(PATHS.pairLaptop);
          },
        },
      ]
    : []),
  ...(inProgress.value ? [{ ...entry('resume', 'resume', t.lobby.resume, PATHS.game), run: resume }] : []),
  // Up with the match to resume while there is a room to go back to.
  ...(online.room ? [onlineEntry.value] : []),
  group('new', 'newGame', t.lobby.newGame, [
    entry('local', 'newGame', t.lobby.local, PATHS.setup),
    onlineEntry.value,
  ]),
  group('matches', 'stats', t.lobby.matches, [
    entry('history', 'history', t.lobby.history, PATHS.history),
    entry('stats', 'stats', t.lobby.stats, PATHS.stats),
  ]),
  group('camera', 'camera', t.lobby.cameraGroup, [
    entry('calibrate', 'camera', t.lobby.camera, PATHS.camera),
    entry('takePhotos', 'camera', t.lobby.takePhotos, PATHS.takePhotos),
    entry('review', 'review', t.lobby.review, PATHS.review),
    entry('contribute', 'review', t.lobby.contribute, PATHS.contribute),
  ]),
  entry('settings', 'settings', t.settings.title, PATHS.settings),
  {
    id: 'leave',
    art: 'leave',
    label: t.lobby.leave,
    description: paired.value && lobby.pairing ? t.lobby.describe.leavePaired : t.lobby.describe.leave,
    // Leaving solo costs nothing; leaving two devices ends the pairing, which
    // is the one thing this screen exists to protect.
    run: () => {
      if (paired.value && lobby.pairing) confirmLeave.value = true;
      else leaveLobby();
    },
  },
]);

const open = computed(() => root.value.find((one) => one.menu && one.id === route.query.menu));
const closeMenu = () => void (router.options.history.state.back === PATHS.lobby ? router.back() : router.replace(PATHS.lobby));
const entries = computed<Entry[]>(() => (open.value ? [{ ...open.value, id: 'back', run: closeMenu }, ...open.value.menu!] : root.value));

// Into a menu, on its first entry; out of it, on the one that opened it.
watch(open, async (now, before) => {
  if (now?.id === before?.id) return;
  selectedId.value = now ? now.menu![0]!.id : before!.id;
  confirmOnline.value = false;
  await nextTick();
  buttons[entries.value.findIndex((one) => one.id === selectedId.value)]?.focus();
});
const selected = computed(() => entries.value.find((one) => one.id === selectedId.value) ?? entries.value[open.value ? 1 : 0]!);

/** Up and down move through the menu, wrapping; Home and End jump to its ends. */
function onKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) return closeMenu();
  const list = entries.value;
  const at = list.findIndex((one) => one.id === selected.value.id);
  const to =
    event.key === 'ArrowDown'
      ? (at + 1) % list.length
      : event.key === 'ArrowUp'
        ? (at - 1 + list.length) % list.length
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? list.length - 1
            : -1;
  if (to < 0) return;
  event.preventDefault();
  selectedId.value = list[to]!.id;
  buttons[to]?.focus();
}

const keep = (index: number) => (element: unknown) => {
  buttons[index] = element as HTMLButtonElement | null;
};
</script>

<template>
  <!-- An address that points here with no session behind it (a bookmark, a new
       tab): there is nothing to show until a mode is chosen. -->
  <ScreenShell v-if="!lobby.session" name="lobby" :title="t.lobby.title" :lead="t.lobby.noSession">
    <template #actions>
      <button type="button" class="btn-primary" @click="go(PATHS.start)">{{ t.lobby.chooseMode }}</button>
    </template>
  </ScreenShell>

  <div v-else class="lobby">
    <!-- The selected entry's picture; keyed so a new one fades in. -->
    <div class="lobby-art" aria-hidden="true">
      <div :key="selected.art" :class="`lobby-art-frame lobby-art-${selected.art}`">
        <LobbyArt :kind="selected.art" />
      </div>
    </div>

    <div class="lobby-content">
      <header class="lobby-head">
        <h1 class="lobby-logo">
          <Wordmark />
          <img :src="mark" :alt="t.app.name" />
          <span :class="['lobby-devices', { 'lobby-devices-online': devices !== 'phone' }]" role="img" :aria-label="t.lobby.devices[devices]" :title="t.lobby.devices[devices]">
            <Icon :name="devices" :size="24" />
          </span>
        </h1>

        <span v-if="paired" :class="['status', phoneLive ? 'status-ok' : 'status-bad']" role="status">
          <span class="status-dot" aria-hidden="true" />
          {{
            phoneLive
              ? lobby.pairState === 'connecting'
                ? t.lobby.phoneReconnecting
                : t.lobby.phoneConnected
              : lobby.pairing
                ? t.lobby.phoneLost
                : t.lobby.phoneGoneAfterReload
          }}
          <template v-if="phoneLive && lobby.phone">
            <template v-if="battery !== undefined">
              · {{ fill(t.lobby.battery, { n: battery, charging: lobby.phone.charging ? t.lobby.charging : '' }) }}
            </template>
            {{ lobby.phone.width && lobby.phone.height ? ` · ${lobby.phone.width}×${lobby.phone.height}` : '' }}
          </template>
        </span>
      </header>

      <div v-if="!settings.settings.calibration && !alertHidden" class="lobby-alert" role="alert">
        <span class="lobby-alert-sign"><Icon name="warning" :size="26" /></span>
        <span class="lobby-alert-text">{{ t.lobby.boardLost }}</span>
        <button type="button" class="btn-sm" @click="go(`${PATHS.camera}?find=1`)">{{ t.lobby.calibrate }}</button>
        <button type="button" class="btn-quiet btn-icon" :aria-label="t.lobby.hideAlert" :title="t.lobby.hideAlert" @click="alertHidden = true">
          <Icon name="close" />
        </button>
      </div>

      <!-- The entry you are on, named large, and what it does. -->
      <div class="lobby-pick">
        <p class="lobby-title" aria-hidden="true">{{ selected.label }}</p>
        <p id="lobby-desc" class="lobby-desc">{{ selected.description }}</p>
        <div v-if="selected.id === 'resume' && standing" class="lobby-standing">
          <span v-for="player in standing.players" :key="player.id" class="lobby-standing-player">
            <span class="lobby-standing-name">{{ player.name }}</span>
            <span :class="['num', 'lobby-standing-left', { 'lobby-standing-throwing': player.throwing }]">{{ player.left }}</span>
          </span>
          <span class="lobby-standing-meta">{{ standing.game }} · {{ t.game.legs }} {{ standing.legs }}</span>
        </div>
      </div>

      <div v-if="confirmLeave" class="lobby-confirm" role="alertdialog" :aria-label="t.lobby.leaveTitle">
        <p>{{ t.lobby.leavePaired }}</p>
        <div class="controls">
          <button type="button" class="btn-quiet" @click="confirmLeave = false">{{ t.lobby.stay }}</button>
          <button type="button" class="btn-danger-solid" @click="leaveLobby">{{ t.lobby.leaveConfirm }}</button>
        </div>
      </div>

      <div v-if="confirmOnline" class="lobby-confirm" role="alertdialog" :aria-label="t.lobby.onlineNeeds">
        <p><b>{{ t.lobby.onlineNeeds }}</b></p>
        <p>{{ t.lobby.onlineReason }}</p>
        <div class="controls">
          <button type="button" class="btn-quiet" @click="confirmOnline = false">{{ t.lobby.ok }}</button>
          <button type="button" class="btn-primary" @click="pairWithComputer">{{ t.lobby.onlinePair }}</button>
        </div>
      </div>

      <nav class="lobby-menu" :aria-label="open?.label ?? t.lobby.title">
        <ul @keydown="onKeyDown">
          <li v-for="(entry, index) in entries" :key="`${open?.id}-${entry.id}`">
            <!-- Selected on a move, not on entering: an entry can slide under a
                 still pointer, and that is not the person choosing it. -->
            <button
              :ref="keep(index)"
              type="button"
              :class="['lobby-item', { 'lobby-item-on': entry.id === selected.id, 'lobby-item-leave': entry.id === 'leave', 'lobby-item-off': entry.off }]"
              :aria-label="entry.id === 'back' ? fill(t.lobby.closeMenu, { name: entry.label }) : undefined"
              :aria-current="entry.id === selected.id ? 'true' : undefined"
              :aria-describedby="entry.id === selected.id ? 'lobby-desc' : undefined"
              @pointermove="selectedId = entry.id"
              @focus="selectedId = entry.id"
              @click="entry.run"
            >
              <Icon v-if="entry.id === 'back'" name="back" :size="24" />
              {{ entry.label }}
              <Icon v-if="entry.menu && entry.id !== 'back'" class="lobby-item-more" name="chevron-right" :size="26" />
              <span v-if="entry.off" class="lobby-item-more lobby-item-why">{{ t.lobby.onlineWhy }}</span>
            </button>
          </li>
        </ul>
      </nav>
      <div class="lobby-install"><InstallEntry /></div>
    </div>
  </div>
</template>
