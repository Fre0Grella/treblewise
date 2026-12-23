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
import { isPhone } from '../lib/device.js';
import { useAccountStore, usePresenceStore } from '../store/stores.js';
import FlightPicker from './FlightPicker.vue';
import FriendsPanel from './FriendsPanel.vue';
import Flight from './ui/Flight.vue';
import Icon from './ui/Icon.vue';
import Switch from './ui/Switch.vue';

const t = useStrings();
const route = useRoute();
const router = useRouter();
const account = useAccountStore();

const presence = usePresenceStore();
const me = computed(() => account.account);
const waiting = computed(() => account.waiting + presence.inviting.length);
/** Friends with the app open: a few faces, the rest as a number. */
const around = computed(() => presence.friends.filter(({ id }) => presence.here[id]));
const faces = isPhone() ? 2 : 3;
const more = computed(() => around.value.length - faces);
const mine = computed(() => (presence.connected && !me.value?.hidden ? presence.mine : 'offline'));
const seen = computed({ get: () => !me.value?.hidden, set: (on) => void hide(!on) });
const hide = async (hidden: boolean) => void (notDone.value = !(await account.change({ hidden })));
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

const status = computed(() => (account.trouble ? t.account.trouble[account.trouble] : account.syncing ? t.account.syncing : t.friends.synced));
const notDone = ref(false);
const pick = async (colour: number) => void (notDone.value = !(await account.change({ colour })));
async function signOut() {
  notDone.value = !(await account.signOut());
  if (!notDone.value) open.value = null;
}
</script>

<template>
  <div class="corner" @keydown.esc="open = null">
    <button
      type="button"
      :class="['corner-btn', { 'corner-waiting': waiting }]"
      :aria-label="waiting ? fill(t.friends.openWaiting, { n: waiting }) : around.length ? fill(t.friends.openOnline, { n: around.length }) : t.friends.title"
      :title="t.friends.title"
      @click="open = 'friends'"
    >
      <Icon name="people" :size="22" /><span v-if="waiting">{{ waiting }}</span>
      <span v-if="around.length" class="corner-faces">
        <Flight v-for="one in around.slice(0, faces)" :key="one.id" :name="one.name" :colour="one.colour" :size="26" :dot="presence.here[one.id]" />
        <span v-if="more > 0">+{{ more }}</span>
      </span>
    </button>
    <button v-if="me" type="button" class="corner-btn" :aria-label="fill(t.friends.me, { name: me.name })" :aria-expanded="open === 'account'" @click="open = open ? null : 'account'">
      <Flight :name="me.name" :colour="me.colour" :dot="mine" />
      <span class="corner-name">{{ me.name }}</span>
    </button>
    <button v-else type="button" class="corner-btn corner-waiting" @click="router.push(PATHS.account)">{{ t.friends.signIn }}</button>

    <template v-if="open === 'account' && me">
      <div class="popover-scrim" @click="open = null" />
      <div class="popover corner-account" role="dialog" :aria-label="t.account.title">
        <div class="friend-row">
          <Flight :name="me.name" :colour="me.colour" :size="56" />
          <span class="friend-who"><b>{{ me.name }}</b><span role="status">{{ notDone ? t.account.trouble.offline : status }}</span></span>
        </div>
        <FlightPicker :name="me.name" :colour="me.colour" @pick="pick" />
        <Switch v-model="seen" :label="t.friends.seen" />
        <div class="controls">
          <button type="button" class="btn-sm" @click="open = null; router.push(PATHS.account)">{{ t.friends.details }}</button>
          <button type="button" class="btn-sm btn-quiet" @click="signOut">{{ t.account.signOut }}</button>
        </div>
      </div>
    </template>
    <FriendsPanel v-if="open === 'friends'" :code="code" @close="closeFriends" />
  </div>
</template>
