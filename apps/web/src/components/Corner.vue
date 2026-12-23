<!--
  The top right of every page but a match and the camera's: friends, with how
  many things wait for an answer, and who is signed in.
-->
<script setup lang="ts">
import { readRoomCode } from '@treblewise/core';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { fill, useStrings } from '../i18n/index.js';
import { PATHS } from '../router/paths.js';
import { useAccountStore } from '../store/stores.js';
import AccountDetails from './AccountDetails.vue';
import FriendsPanel from './FriendsPanel.vue';
import Flight from './ui/Flight.vue';
import Icon from './ui/Icon.vue';
import SidePanel from './ui/SidePanel.vue';

const t = useStrings();
const route = useRoute();
const router = useRouter();
const account = useAccountStore();

const me = computed(() => account.account);
const open = ref<'friends' | 'account' | null>(null);
/** From a friend's link, which opens the account screen: used once they are signed in. */
const code = computed(() => (route.path === PATHS.account && me.value ? readRoomCode(route.hash) : null));
watch(
  () => route.path,
  () => (open.value = null),
);
// After the one above: a link that changes the page opens the panel.
watch(code, (now) => now && (open.value = 'friends'), { immediate: true });
function closeFriends() {
  open.value = null;
  if (code.value) void router.replace(PATHS.account);
}

/** The account's own page already shows all that the panel would. */
const openAccount = () => (open.value = route.path === PATHS.account ? null : 'account');
watch(me, (now) => !now && open.value === 'account' && (open.value = null));
</script>

<template>
  <div class="corner">
    <button
      type="button"
      :class="['corner-btn', { 'corner-waiting': account.waiting }]"
      :aria-label="account.waiting ? fill(t.friends.openWaiting, { n: account.waiting }) : t.friends.title"
      :title="t.friends.title"
      @click="open = 'friends'"
    >
      <Icon name="people" :size="22" /><span v-if="account.waiting">{{ account.waiting }}</span>
    </button>
    <button v-if="me" type="button" class="corner-btn" :aria-label="fill(t.friends.me, { name: me.name })" :title="t.account.title" @click="openAccount">
      <Flight :name="me.name" :colour="me.colour" :dot="account.trouble ? 'offline' : 'online'" />
      <span class="corner-name">{{ me.name }}</span>
    </button>
    <button v-else type="button" class="corner-btn corner-waiting" @click="router.push(PATHS.account)">{{ t.friends.signIn }}</button>

    <SidePanel v-if="open === 'account' && me" :title="t.account.title" @close="open = null"><AccountDetails /></SidePanel>
    <FriendsPanel v-if="open === 'friends'" :code="code" @close="closeFriends" />
  </div>
</template>
