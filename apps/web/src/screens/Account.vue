<!--
  The account (docs/design/accounts-and-sync.md): sign in, say who is who on
  this device, see that the matches are safe, sign out, erase it all. Nothing
  else in the app needs it.
-->
<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

import AccountPeople from '../components/AccountPeople.vue';
import ScreenShell from '../components/ui/ScreenShell.vue';
import { fill, useStrings } from '../i18n/index.js';
import { PATHS } from '../router/paths.js';
import { useAccountStore, useOnlineStore, usePlayersStore } from '../store/stores.js';

const t = useStrings();
const route = useRoute();
const account = useAccountStore();
const players = usePlayersStore();
const online = useOnlineStore();

/** Accounts live at the new address only. */
const oldAddress = location.hostname === 'fre0grella.github.io';
const loading = ref(true);
onMounted(async () => {
  if (!oldAddress) await account.open();
  loading.value = false;
});

/** Away to Google, by way of the server, and back here. */
const signIn = () => location.assign('/auth/google');

const failed = computed(() => (route.query.signin === 'full' ? t.account.noRoom : route.query.signin ? t.account.failed : null));

/* Who is who, once per device. */
const NEW = '';
/** Nobody until chosen: a wrong guess would be easy to miss. */
const me = ref<string | null>(null);
const newName = ref('');
/** The twins that are not the same person, by their id here. */
const different = ref<string[]>([]);
/** The players to be one of: this device's, and the account's it does not have. */
const people = computed(() => {
  const { twins = [], players: remote = [] } = account.setup ?? {};
  const merged = twins.filter(({ local }) => !different.value.includes(local.id)).map((twin) => twin.remote.id);
  return [...players.profiles, ...remote.filter(({ id }) => !merged.includes(id) && !players.profiles.some((profile) => profile.id === id))];
});
watch(
  () => account.setup,
  (setup) => {
    if (!setup) return;
    const known = setup.account.playerId;
    me.value = setup.twins.find(({ remote }) => remote.id === known)?.local.id ?? people.value.find(({ id }) => id === known)?.id ?? (people.value.length ? null : NEW);
  },
  { immediate: true },
);
const busy = ref(false);
async function finish() {
  if (me.value === null) return;
  busy.value = true;
  const same = (account.setup?.twins ?? []).map(({ local }) => local.id).filter((id) => !different.value.includes(id));
  await account.finish(me.value === NEW ? { name: newName.value } : { id: me.value }, same);
  busy.value = false;
}

const status = computed(() => {
  if (account.syncing) return t.account.syncing;
  if (account.trouble) return t.account.trouble[account.trouble];
  return account.lastSync ? fill(t.account.synced, { time: new Date(account.lastSync).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) }) : '';
});

const confirmErase = ref(false);
/** Signing out or deleting could not be asked of the server. */
const notDone = ref(false);
const signOut = async () => void (notDone.value = !(await account.signOut()));
async function erase() {
  notDone.value = !(await account.erase());
  confirmErase.value = false;
}
</script>

<template>
  <ScreenShell name="account" :title="t.account.title" :lead="t.account.lead">
    <p v-if="oldAddress" class="panel">
      <span>{{ t.account.oldAddress }} <a href="https://treblewise.pages.dev/account">treblewise.pages.dev/account</a></span>
    </p>
    <p v-else-if="loading && !account.account" class="hint" role="status">{{ t.account.loading }}</p>

    <section v-else-if="account.setup" class="panel" :aria-label="t.account.who">
      <p v-if="online.room" class="warning">{{ t.account.onlineFirst }}</p>
      <template v-else>
        <p class="hint">{{ fill(t.account.as, { email: account.setup.account.email }) }}</p>
        <fieldset v-for="{ local, remote } in account.setup.twins" :key="local.id" class="account-twin">
          <legend>{{ fill(t.account.twin, { name: local.name }) }}</legend>
          <button type="button" :class="['btn-sm', { 'btn-primary': !different.includes(local.id) }]" :aria-pressed="!different.includes(local.id)" @click="different = different.filter((id) => id !== local.id)">
            {{ t.account.same }}
          </button>
          <button type="button" :class="['btn-sm', { 'btn-primary': different.includes(local.id) }]" :aria-pressed="different.includes(local.id)" @click="different = [...different, local.id]">{{ fill(t.account.different, { name: remote.name }) }}</button>
        </fieldset>
        <h2>{{ t.account.who }}</h2>
        <div class="bench">
          <button v-for="one in people" :key="one.id" type="button" :class="['btn-sm', { 'btn-primary': me === one.id }]" :aria-pressed="me === one.id" @click="me = one.id">{{ one.name }}</button>
          <button v-if="people.length" type="button" :class="['btn-sm', { 'btn-primary': me === NEW }]" :aria-pressed="me === NEW" @click="me = NEW">{{ t.account.someoneElse }}</button>
        </div>
        <input v-if="me === NEW" v-model="newName" :aria-label="t.online.yourName" :placeholder="t.online.yourName" maxlength="40" />
        <p class="hint">{{ t.account.uploads }}</p>
        <div class="controls">
          <button type="button" class="btn-primary" :disabled="busy || me === null || (me === NEW && !newName.trim())" @click="finish">{{ busy ? t.account.syncing : t.account.start }}</button>
          <button type="button" class="btn-quiet" :disabled="busy" @click="signOut">{{ t.account.signOut }}</button>
        </div>
        <p v-if="account.trouble || notDone" class="warning" role="alert">{{ t.account.trouble[account.trouble ?? 'offline'] }}</p>
      </template>
    </section>

    <section v-else-if="account.account && account.trouble !== 'signed_out'" class="panel" :aria-label="t.account.title">
      <h2>{{ account.account.name }}</h2>
      <p class="hint">{{ account.account.email }}</p>
      <p role="status">{{ status }}</p>
      <div class="controls">
        <button type="button" :disabled="account.syncing" @click="account.sync()">{{ t.account.syncNow }}</button>
        <button type="button" class="btn-quiet" @click="signOut">{{ t.account.signOut }}</button>
        <button type="button" class="btn-quiet" @click="confirmErase = true">{{ t.account.erase }}</button>
      </div>
      <div v-if="confirmErase" class="controls" role="alertdialog" :aria-label="t.account.erase">
        <p>{{ t.account.eraseConfirm }}</p>
        <button type="button" class="btn-quiet" @click="confirmErase = false">{{ t.account.keep }}</button>
        <button type="button" class="btn-danger-solid" @click="erase">{{ t.account.erase }}</button>
      </div>
      <p v-if="notDone" class="warning" role="alert">{{ t.account.trouble.offline }}</p>
    </section>

    <section v-else class="panel" :aria-label="t.account.signIn">
      <p v-if="failed" class="warning" role="alert">{{ failed }}</p>
      <p v-else-if="account.trouble" class="warning" role="alert">{{ t.account.trouble[account.trouble] }}</p>
      <ul>
        <li v-for="line in t.account.what" :key="line">{{ line }}</li>
      </ul>
      <button type="button" class="btn-primary btn-lg" @click="signIn">{{ t.account.signIn }}</button>
      <p class="hint">
        {{ t.account.stored }} <RouterLink :to="PATHS.privacy">{{ t.privacy.title }}</RouterLink>
      </p>
    </section>

    <AccountPeople v-if="account.account && account.trouble !== 'signed_out' && !account.setup && !loading" />
  </ScreenShell>
</template>
