<!--
  Playing online with one friend (docs/design/remote-matches.md): open a room
  and send its link, or come in with one. The host lets the friend in and
  picks the game; then both go to the match, and back here from its menu. A
  bull-off for who starts is in the host's setup, and here for the guest.
-->
<script setup lang="ts">
import { readRoomCode, showRoomCode } from '@treblewise/core';
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import OnlineVideo from '../components/online/OnlineVideo.vue';
import BullOff from '../components/order/BullOff.vue';
import ScreenShell from '../components/ui/ScreenShell.vue';
import { gameName } from '../game/modeView.js';
import { fill, useStrings } from '../i18n/index.js';
import { friendId } from '../online/copy.js';
import { PATHS } from '../router/paths.js';
import { useLobbyStore, useMatchesStore, useOnlineStore, usePlayersStore, useVideoStore } from '../store/stores.js';

const t = useStrings();
const router = useRouter();
const route = useRoute();
const online = useOnlineStore();
const players = usePlayersStore();
const matches = useMatchesStore();
const lobby = useLobbyStore();
const video = useVideoStore();

/** Only the new address has the rooms, and a phone alone cannot show the board and the player. */
const oldAddress = location.hostname === 'fre0grella.github.io';
const onPhone = matchMedia?.('(pointer: coarse) and (max-width: 900px)').matches ?? false;
const invite = computed(() => readRoomCode(route.hash));

const who = ref(players.profiles[0]?.id ?? '');
const newName = ref('');
const typed = ref(invite.value ? showRoomCode(invite.value) : '');
const badCode = ref(false);
const busy = ref(false);
const copied = ref(false);
const confirmLeave = ref(false);

const code = computed(() => (online.room ? showRoomCode(online.room.code) : ''));
const link = computed(() => `${location.origin}${router.resolve(PATHS.online).href}#${code.value}`);
const inside = computed(() => online.room?.seat != null && online.friend !== null);
/** The two in a bull-off the host has opened. */
const bullPlayers = computed(() => {
  const { room, friend, bull, ready } = online;
  return bull && ready && room?.seat === 'guest' && friend ? [room.me, { id: friendId(friend.name), name: friend.name, temporary: true }] : null;
});
const unfinished = computed(() => online.match !== null && !online.match.finished);

/** Who I am here: a player of this device, made now if there is none by that name. */
async function me() {
  const profile = players.profiles.find((one) => one.id === who.value) ?? (await players.createProfile(newName.value));
  who.value = profile.id;
  return { id: profile.id, name: profile.name };
}

async function host() {
  busy.value = true;
  await online.host(await me());
  busy.value = false;
}

async function join() {
  const read = readRoomCode(typed.value);
  badCode.value = !read;
  if (read) online.join(read, await me());
}

async function copy() {
  try {
    await navigator.clipboard.writeText(link.value);
    copied.value = true;
    setTimeout(() => (copied.value = false), 2000);
  } catch {
    // Not allowed: the link is on the screen, to select by hand.
  }
}

function openMatch() {
  if (!online.match) return;
  matches.show(online.match);
  void router.push(PATHS.game);
}

function leave() {
  confirmLeave.value = false;
  online.leave();
}

// A game starts while this screen is open: both go to it.
watch(
  () => online.match?.id,
  (id) => id && unfinished.value && openMatch(),
);

// A camera turned on only to look goes off with the screen.
onUnmounted(() => online.room || video.end());
</script>

<template>
  <ScreenShell name="online" :title="t.online.title" :lead="t.online.lead" :back-label="lobby.session ? t.lobby.back : undefined">
    <p v-if="oldAddress" class="panel">
      <span>{{ t.online.oldAddress }} <a :href="`https://treblewise.pages.dev/online${route.hash}`">treblewise.pages.dev/online</a></span>
    </p>
    <p v-else-if="onPhone && !online.room" class="panel">{{ t.online.onPhone }}</p>

    <template v-else-if="!online.room">
      <p v-if="online.refused" class="warning" role="alert">{{ t.online.refusals[online.refused] }}</p>
      <section class="panel" :aria-label="t.online.you">
        <h2>{{ t.online.you }}</h2>
        <div class="bench">
          <button
            v-for="profile in players.profiles"
            :key="profile.id"
            type="button"
            :class="['btn-sm', { 'btn-primary': who === profile.id }]"
            :aria-pressed="who === profile.id"
            @click="who = profile.id"
          >
            {{ profile.name }}
          </button>
          <button v-if="players.profiles.length" type="button" :class="['btn-sm', { 'btn-primary': who === '' }]" :aria-pressed="who === ''" @click="who = ''">
            {{ t.setup.newProfile }}
          </button>
        </div>
        <input v-if="who === ''" v-model="newName" :aria-label="t.online.yourName" :placeholder="t.online.yourName" maxlength="40" />
        <p class="hint">{{ t.online.privacy }}</p>
      </section>

      <div class="online-ways">
        <section class="panel" :aria-label="t.online.hostTitle">
          <h2>{{ t.online.hostTitle }}</h2>
          <p class="hint">{{ t.online.hostBody }}</p>
          <button type="button" :class="{ 'btn-primary': !invite }" :disabled="busy || (who === '' && !newName.trim())" @click="host">{{ t.online.host }}</button>
        </section>
        <section class="panel" :aria-label="t.online.joinTitle">
          <h2>{{ t.online.joinTitle }}</h2>
          <p class="hint">{{ t.online.joinBody }}</p>
          <form class="field-row" @submit.prevent="join">
            <input v-model="typed" :aria-label="t.online.code" placeholder="K7M-4QX" autocomplete="off" spellcheck="false" />
            <button type="submit" :class="{ 'btn-primary': invite }" :disabled="!typed.trim() || (who === '' && !newName.trim())">{{ t.online.join }}</button>
          </form>
          <p v-if="badCode" class="warning" role="alert">{{ t.online.badCode }}</p>
        </section>
      </div>
    </template>

    <section v-else class="panel" aria-live="polite">
      <p v-if="invite && invite !== online.room.code" class="warning">{{ t.online.otherInvite }}</p>
      <template v-if="online.refused === 'elsewhere'">
        <p>{{ t.online.elsewhere }}</p>
        <button type="button" @click="online.use()">{{ t.online.useHere }}</button>
      </template>

      <template v-else-if="inside">
        <h2>{{ fill(online.friend!.here ? t.online.with : t.online.away, { name: online.friend!.name }) }}</h2>
        <p v-if="!online.connected" class="hint">{{ t.online.reconnecting }}</p>
        <template v-if="unfinished">
          <p class="hint">{{ gameName(online.match!.config) }}</p>
          <button type="button" class="btn-primary btn-lg" @click="openMatch">{{ t.online.toMatch }}</button>
        </template>
        <button v-else-if="online.room.seat === 'host'" type="button" class="btn-primary btn-lg" :disabled="!online.ready" @click="router.push(PATHS.setup)">
          {{ t.online.chooseGame }}
        </button>
        <p v-else-if="bullPlayers">{{ t.setup.order.bull.body }}</p>
        <p v-else>{{ fill(t.online.hostChooses, { name: online.friend!.name }) }}</p>
        <p v-if="!lobby.pairing" class="hint">
          {{ t.online.phoneHint }} <RouterLink :to="PATHS.pairLaptop">{{ t.online.pairPhone }}</RouterLink>
        </p>
      </template>

      <template v-else-if="online.room.seat === 'host'">
        <template v-if="online.asking">
          <h2>{{ fill(t.online.wants, { name: online.asking }) }}</h2>
          <div class="controls">
            <button type="button" class="btn-primary btn-lg" @click="online.admit(true)">{{ t.online.letIn }}</button>
            <button type="button" class="btn-quiet" @click="online.admit(false)">{{ t.online.decline }}</button>
          </div>
        </template>
        <template v-else>
          <h2>{{ t.online.sendThis }}</h2>
          <p class="online-code num">{{ code }}</p>
          <p class="online-link">{{ link }}</p>
          <button type="button" class="btn-primary" @click="copy">{{ copied ? t.online.copied : t.online.copy }}</button>
          <p class="hint">{{ online.connected ? t.online.waiting : t.online.reconnecting }}</p>
        </template>
      </template>

      <p v-else>{{ online.connected ? fill(t.online.asking, { name: online.friend?.name ?? '' }) : t.online.reconnecting }}</p>

      <!-- Not from here when the match is in another tab: this copy may be behind. -->
      <template v-if="online.refused !== 'elsewhere'">
        <div v-if="confirmLeave" class="controls" role="alertdialog" :aria-label="t.online.leave">
          <p>{{ t.online.leaveConfirm }}</p>
          <button type="button" class="btn-quiet" @click="confirmLeave = false">{{ t.online.stay }}</button>
          <button type="button" class="btn-danger-solid" @click="leave">{{ t.online.leave }}</button>
        </div>
        <button v-else type="button" class="btn-quiet btn-sm" @click="unfinished ? (confirmLeave = true) : leave()">{{ inside ? t.online.leave : t.online.cancel }}</button>
      </template>
    </section>

    <BullOff v-if="bullPlayers" :order="null" :players="bullPlayers" online />

    <section v-if="!oldAddress && (online.room || !onPhone) && online.refused !== 'elsewhere'" class="panel">
      <h2>{{ t.online.video.title }}</h2>
      <p class="hint">{{ t.online.video.hint }}</p>
      <OnlineVideo />
    </section>
  </ScreenShell>
</template>
