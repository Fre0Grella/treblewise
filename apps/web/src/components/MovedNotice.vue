<!--
  At the old address only: where the app lives now, and how to take the matches
  along, as a browser keeps them per address (docs/design/accounts-and-sync.md).
  Not during a match or while the camera is being set up.
-->
<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

import { useStrings } from '../i18n/index.js';
import { PATHS } from '../router/paths.js';

const NEW_ADDRESS = 'https://treblewise.pages.dev/';

const t = useStrings();
const route = useRoute();
const shown = computed(
  () => location.hostname === 'fre0grella.github.io' && ([PATHS.landing, PATHS.start, PATHS.history] as string[]).includes(route.path),
);
</script>

<template>
  <aside v-if="shown" class="moved-notice">
    <span>
      {{ t.moved.before }} <a :href="NEW_ADDRESS">treblewise.pages.dev</a>.
      {{ t.moved.after }}
    </span>
    <RouterLink :to="PATHS.history">{{ t.moved.action }}</RouterLink>
  </aside>
</template>
