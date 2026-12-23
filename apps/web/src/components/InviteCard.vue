<!-- A friend wants to play: a small card under the top right, for a minute (account/presence.ts). -->
<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';

import { fill, useStrings } from '../i18n/index.js';
import { PATHS } from '../router/paths.js';
import { usePresenceStore } from '../store/stores.js';
import Flight from './ui/Flight.vue';

const t = useStrings();
const router = useRouter();
const presence = usePresenceStore();
const one = computed(() => presence.inviting[0]);

function accept() {
  presence.accept(one.value!.invite);
  void router.push(PATHS.online);
}
</script>

<template>
  <section v-if="one" class="invite-card" role="alertdialog" :aria-label="fill(t.friends.invites, { name: one.friend.name })">
    <div class="friend-row">
      <Flight :name="one.friend.name" :colour="one.friend.colour" :size="48" />
      <span class="friend-who"><b>{{ fill(t.friends.invites, { name: one.friend.name }) }}</b><span>{{ one.invite.game }}</span></span>
    </div>
    <div class="friend-answer">
      <button type="button" class="btn-primary" @click="accept">{{ t.friends.accept }}</button>
      <button type="button" @click="presence.answer(one.invite, false)">{{ t.friends.notNow }}</button>
    </div>
  </section>
</template>
