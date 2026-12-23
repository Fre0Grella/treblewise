<!-- The account, signed in: who I am, that the matches are safe, and the way out. The account's page, once signed in. -->
<script setup lang="ts">
import { computed, ref } from 'vue';

import { fill, useStrings } from '../i18n/index.js';
import { PATHS } from '../router/paths.js';
import { useAccountStore, usePlayersStore } from '../store/stores.js';
import FlightPicker from './FlightPicker.vue';
import Flight from './ui/Flight.vue';
import Switch from './ui/Switch.vue';

const t = useStrings();
const account = useAccountStore();
const players = usePlayersStore();
const me = computed(() => account.account!);

const status = computed(() => {
  if (account.syncing) return t.account.syncing;
  if (account.trouble) return t.account.trouble[account.trouble];
  return account.lastSync ? fill(t.account.synced, { time: new Date(account.lastSync).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) }) : '';
});

const confirmErase = ref(false);
/** The server could not be asked. */
const notDone = ref(false);
const ask = async (done: Promise<boolean>) => !(notDone.value = !(await done));

const seen = computed({ get: () => !me.value.hidden, set: (on) => void ask(account.change({ hidden: !on })) });

async function rename(field: HTMLInputElement) {
  const name = field.value.trim();
  if (name && (await ask(account.change({ name })))) await players.renameProfile(me.value.playerId, name);
  else field.value = me.value.name;
}
</script>

<template>
  <div class="account-details">
    <div class="account-column">
      <div class="friend-row">
        <Flight :name="me.name" :colour="me.colour" :size="84" />
        <span class="friend-who"><h2>{{ me.name }}</h2><span>{{ me.email }}</span></span>
      </div>
      <p v-if="notDone" class="warning" role="alert">{{ t.friends.failed }}</p>

      <FlightPicker :name="me.name" :colour="me.colour" @pick="ask(account.change({ colour: $event }))" />
      <label class="friend-name">
        {{ t.friends.name }}
        <input :value="me.name" maxlength="40" @change="rename($event.target as HTMLInputElement)" />
      </label>
      <Switch v-model="seen" :label="t.friends.seen" :note="t.friends.seenNote" />
    </div>

    <div class="account-column">
      <section class="friend-card" :aria-label="t.account.sync">
        <h3>{{ t.account.sync }}</h3>
        <p role="status">{{ status }}</p>
        <p class="hint">{{ fill(t.account.holds, { matches: Object.keys(me.matches).length, players: Object.keys(me.players).length }) }}</p>
        <button type="button" :disabled="account.syncing" @click="account.sync()">{{ t.account.syncNow }}</button>
      </section>

      <button type="button" @click="ask(account.signOut())">{{ t.account.signOut }}</button>
      <button v-if="!confirmErase" type="button" class="btn-danger" @click="confirmErase = true">{{ t.account.erase }}</button>
      <div v-else role="alertdialog" :aria-label="t.account.erase">
        <p>{{ t.account.eraseConfirm }}</p>
        <div class="controls">
          <button type="button" class="btn-quiet" @click="confirmErase = false">{{ t.account.keep }}</button>
          <button type="button" class="btn-danger-solid" @click="ask(account.erase())">{{ t.account.erase }}</button>
        </div>
      </div>
      <p class="hint"><RouterLink :to="PATHS.privacy">{{ t.privacy.title }}</RouterLink></p>
    </div>
  </div>
</template>
