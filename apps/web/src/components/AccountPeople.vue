<!--
  Other people, on the account screen: matches they scored that wait for my
  answer, and the codes that link a player to their own account
  (docs/design/accounts-and-sync.md, "Two ways to link a player").
-->
<script setup lang="ts">
import { readRoomCode, showRoomCode, type CodeUsed, type Rule } from '@treblewise/core';
import { computed, onMounted, ref } from 'vue';

import { fill, useStrings } from '../i18n/index.js';
import { useAccountStore, usePlayersStore } from '../store/stores.js';

const RULES: Rule[] = ['ask', 'always', 'blocked'];

const t = useStrings();
const account = useAccountStore();
const players = usePlayersStore();
onMounted(() => account.readPeople());

/** Players of the list who could be someone else's account. */
const free = computed(() => players.profiles.filter(({ id }) => id !== account.account?.playerId && !account.people?.contacts.some(({ playerId }) => playerId === id)));

const given = ref('');
const typed = ref('');
/** A friend's code, waiting for which player they are. */
const friend = ref<CodeUsed | null>(null);
const said = ref('');

async function give(playerId?: string) {
  const code = await account.makeCode(playerId);
  given.value = code ? fill(t.account.people.code, { code: showRoomCode(code) }) : t.account.people.failed;
}

async function use(playerId?: string) {
  const code = readRoomCode(typed.value);
  const used = code && (await account.useCode(code, playerId));
  friend.value = used && !used.linked ? used : null;
  if (friend.value) return void (said.value = '');
  said.value = used ? fill(used.kind === 'claim' ? t.account.people.claimed : t.account.people.linked, { name: used.name }) : t.account.people.failed;
  if (used) typed.value = '';
}

/** The server must know the player before it can link them. */
async function useAsNew(name: string) {
  const { id } = await players.createProfile(name);
  await account.sync();
  await use(id);
}

/** An answer or a rule that did not reach the server must not look as if it had. */
const notDone = ref(false);
const reply = async (match: string, say: 'accept' | 'always' | 'refuse') => void (notDone.value = !(await account.answer(match, say)));
async function setRule(id: string, was: Rule, select: HTMLSelectElement) {
  notDone.value = !(await account.setRule(id, select.value as Rule));
  if (notDone.value) select.value = was;
}

const dateOf = (time: number) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
</script>

<template>
  <section v-if="account.people?.waiting.length" class="panel" :aria-label="t.account.people.waiting">
    <h2>{{ t.account.people.waiting }}</h2>
    <div v-for="match in account.people.waiting" :key="match.id">
      <p>{{ fill(t.account.people.logged, { name: match.by, players: match.names.join(', '), date: dateOf(match.at) }) }}</p>
      <div class="bench">
        <button type="button" class="btn-sm btn-primary" @click="reply(match.id, 'accept')">{{ t.account.people.accept }}</button>
        <button type="button" class="btn-sm" @click="reply(match.id, 'always')">{{ fill(t.account.people.always, { name: match.by }) }}</button>
        <button type="button" class="btn-sm btn-quiet" @click="reply(match.id, 'refuse')">{{ t.account.people.refuse }}</button>
      </div>
    </div>
  </section>

  <section class="panel" :aria-label="t.account.people.title">
    <p v-if="notDone" class="warning" role="alert">{{ t.account.trouble.offline }}</p>
    <h2>{{ t.account.people.title }}</h2>
    <p class="hint">{{ t.account.people.hint }}</p>
    <label v-for="{ id, name, rule } in account.people?.contacts" :key="id" class="field-row">
      <span>{{ fill(t.account.people.rule, { name }) }}</span>
      <select :value="rule" @change="setRule(id, rule, $event.target as HTMLSelectElement)">
        <option v-for="one in RULES" :key="one" :value="one">{{ t.account.people.rules[one] }}</option>
      </select>
    </label>

    <h3>{{ t.account.people.enter }}</h3>
    <form class="field-row" @submit.prevent="use()">
      <input v-model="typed" :aria-label="t.account.people.enter" placeholder="K7M-4QX" autocomplete="off" spellcheck="false" @input="friend = null" />
      <button type="submit" :disabled="!typed.trim()">{{ t.account.people.use }}</button>
    </form>
    <template v-if="friend">
      <p>{{ fill(t.account.people.whichPlayer, { name: friend.name }) }}</p>
      <div class="bench">
        <button v-for="player in free" :key="player.id" type="button" class="btn-sm" @click="use(player.id)">{{ player.name }}</button>
        <button type="button" class="btn-sm" @click="useAsNew(friend.name)">{{ fill(t.account.people.newPlayer, { name: friend.name }) }}</button>
      </div>
    </template>
    <p v-if="said" role="status">{{ said }}</p>

    <h3>{{ t.account.people.give }}</h3>
    <p class="hint">{{ t.account.people.giveHint }}</p>
    <div class="bench">
      <button type="button" class="btn-sm" @click="give()">{{ t.account.people.mine }}</button>
      <button v-for="player in free" :key="player.id" type="button" class="btn-sm" @click="give(player.id)">{{ fill(t.account.people.theirs, { name: player.name }) }}</button>
    </div>
    <p v-if="given" role="status">{{ given }}</p>
  </section>
</template>
