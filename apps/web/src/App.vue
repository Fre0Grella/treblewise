<!--
  The app is its router: the stores are filled before it mounts (main.ts).
  Around every page, the same few things: friends, the account and fullscreen in
  the top right corner (issue #35), the footer under it all (issue #25), and word of a new version
  (issue #13).
-->
<script setup lang="ts">
import { computed, watch } from 'vue';
import { useRoute } from 'vue-router';

import AppFooter from './components/AppFooter.vue';
import Corner from './components/Corner.vue';
import InviteCard from './components/InviteCard.vue';
import UpdatePrompt from './components/UpdatePrompt.vue';
import FullscreenButton from './components/ui/FullscreenButton.vue';
import { isPhone } from './lib/device.js';
import type { RouteName } from './router/paths.js';
import { useMatchesStore, useOnlineStore, usePresenceStore } from './store/stores.js';

/** Friends and account stay out of a match, of the first page, and of the screens that a camera fills. */
const BARE: readonly RouteName[] = ['landing', 'game', 'camera', 'takePhotos', 'pairLaptop', 'pairPhone'];
const route = useRoute();
const corner = computed(() => route.name && !BARE.includes(route.name as RouteName));

/** What my friends see me doing: an online match is one from the moment both are in the room, and until it is over. */
const presence = usePresenceStore();
const playing = computed(() => (route.name === 'game' && useMatchesStore().match?.finished === false) || useOnlineStore().match?.finished === false || useOnlineStore().friend?.here === true);
watch(() => (playing.value ? 'match' : isPhone() ? 'phone' : 'online'), presence.setHere, { immediate: true });
</script>

<template>
  <div class="app">
    <main class="app-page">
      <!-- Play beside another friend, on the setup screen itself: a new game to set up. -->
      <RouterView :key="String(route.query.with ?? '')" />
    </main>
    <Corner v-if="corner" />
    <InviteCard v-if="!isPhone()" />
    <FullscreenButton class="app-fullscreen" />
    <AppFooter />
    <UpdatePrompt />
  </div>
</template>
