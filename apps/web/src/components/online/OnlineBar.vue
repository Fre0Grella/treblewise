<!--
  Under the top bar of an online match: whether the friend is here, and what
  they ask. When someone drops the match waits; after a while the one still
  here can come back later, or end it.
-->
<script setup lang="ts">
import { formatHit, reduceGame } from '@treblewise/core';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { fill, useStrings } from '../../i18n/index.js';
import { PATHS } from '../../router/paths.js';
import { useOnlineStore } from '../../store/stores.js';

/** How long someone is waited for before the match can be ended without them. */
const PATIENCE_MS = 3 * 60_000;

const emit = defineEmits<{ correct: [dartId: string] }>();

const t = useStrings();
const router = useRouter();
const online = useOnlineStore();

// Still at the last match or in the setup when the host throws for the bull: the guest is brought to it.
watch(
  () => online.bull,
  (bull) => bull && online.room?.seat === 'guest' && void router.push(PATHS.online),
);

const name = computed(() => online.friend?.name ?? '');
const longWait = ref(false);
watch(
  () => online.ready,
  (ready, _, onCleanup) => {
    longWait.value = false;
    if (ready) return;
    const timer = setTimeout(() => (longWait.value = true), PATIENCE_MS);
    onCleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);

/** The dart as it counts now, corrections included. */
function dartNamed(id: string | null): string {
  const match = online.match;
  if (!id || !match) return '';
  const darts = reduceGame(match.config, match.events).legs.flatMap((leg) => leg.visits.flatMap((visit) => visit.darts));
  const dart = darts.find((one) => one.id === id);
  return dart ? formatHit(dart.hit) : '';
}
const asked = computed(() => dartNamed(online.asked));
const sent = computed(() => dartNamed(online.sent));

const text = computed(() => {
  if (online.refused === 'elsewhere') return t.online.elsewhere;
  if (!online.connected) return t.online.reconnecting;
  if (!online.friend?.here) return fill(t.online.away, { name: name.value });
  if (!online.ready) return t.online.catchingUp;
  if (asked.value) return fill(t.online.asked, { name: name.value, dart: asked.value });
  if (sent.value) return fill(t.online.sent, { name: name.value, dart: sent.value });
  return fill(t.online.with, { name: name.value });
});

function correct() {
  emit('correct', online.asked!);
  online.keepDart();
}
</script>

<template>
  <div v-if="online.refused === 'ended'" class="toast update-prompt" role="status">
    <span>{{ t.online.refusals.ended }}</span>
    <button type="button" class="btn-sm" @click="online.dismiss()">{{ t.online.ok }}</button>
  </div>
  <div v-else :class="['online-bar', { 'online-bar-wait': !online.ready, 'online-bar-ask': online.ready && asked }]" role="status">
    <span class="status-dot" aria-hidden="true" />
    <span>{{ text }}</span>
    <button v-if="online.refused === 'elsewhere'" type="button" class="btn-sm" @click="online.use()">{{ t.online.useHere }}</button>
    <template v-else-if="longWait">
      <button type="button" class="btn-sm" @click="router.push(PATHS.lobby)">{{ t.online.later }}</button>
      <button type="button" class="btn-sm btn-quiet" @click="online.leave()">{{ t.online.end }}</button>
    </template>
    <template v-else-if="online.ready && asked">
      <button type="button" class="btn-sm" @click="correct">{{ t.online.correct }}</button>
      <button type="button" class="btn-sm btn-quiet" @click="online.keepDart()">{{ t.online.isRight }}</button>
    </template>
  </div>
</template>
