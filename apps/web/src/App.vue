<!--
  The app is its router: the stores are filled before it mounts (main.ts).
  Around every page, the same few things: friends, the account and fullscreen in
  the top right corner (issue #35), the footer under it all (issue #25), and word of a new version
  (issue #13).
-->
<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

import AppFooter from './components/AppFooter.vue';
import Corner from './components/Corner.vue';
import UpdatePrompt from './components/UpdatePrompt.vue';
import FullscreenButton from './components/ui/FullscreenButton.vue';
import type { RouteName } from './router/paths.js';

/** Friends and account stay out of a match, of the first page, and of the screens that a camera fills. */
const BARE: readonly RouteName[] = ['landing', 'game', 'camera', 'takePhotos', 'pairLaptop', 'pairPhone'];
const route = useRoute();
const corner = computed(() => route.name && !BARE.includes(route.name as RouteName));
</script>

<template>
  <div class="app">
    <main class="app-page">
      <RouterView />
    </main>
    <Corner v-if="corner" />
    <FullscreenButton class="app-fullscreen" />
    <AppFooter />
    <UpdatePrompt />
  </div>
</template>
