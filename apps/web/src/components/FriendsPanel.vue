<!--
  Friends (people with an account) and guests (players of this device), and
  everything that waits for an answer. One person is one row: a guest whose
  account is connected moves to the friends, with the same matches
  (docs/design/accounts-and-sync.md, "Two ways to link a player").
-->
<script setup lang="ts">
import { readRoomCode, showRoomCode, type Rule } from '@treblewise/core';
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';

import { fill, useStrings } from '../i18n/index.js';
import { PATHS } from '../router/paths.js';
import { isPhone } from '../lib/device.js';
import { useAccountStore, useMatchesStore, useOnlineStore, usePlayersStore, usePresenceStore } from '../store/stores.js';
import FlightPicker from './FlightPicker.vue';
import QrCode from './QrCode.vue';
import Flight from './ui/Flight.vue';
import Icon from './ui/Icon.vue';

const props = defineProps<{ code: string | null }>();
const emit = defineEmits<{ close: [] }>();

type View = { on: 'list' | 'addFriend' | 'addGuest' } | { on: 'guest' | 'friend'; id: string } | { on: 'whoIs'; name: string; link: (playerId: string) => Promise<boolean> };

const RULES: Rule[] = ['ask', 'always', 'blocked'];

const t = useStrings();
const router = useRouter();
const account = useAccountStore();
const players = usePlayersStore();
const matches = useMatchesStore();
const presence = usePresenceStore();

const dialog = ref<HTMLDialogElement | null>(null);
onMounted(() => {
  dialog.value!.showModal();
  if (props.code) addFriend();
  void account.readPeople();
});

const view = ref<View>({ on: 'list' });
/** What came of the last thing asked. */
const said = ref('');
const link = ref<{ url: string; code: string } | null>(null);
const typed = ref(props.code ? showRoomCode(props.code) : '');
const name = ref('');
const removing = ref(false);
function show(next: View) {
  view.value = next;
  said.value = '';
  link.value = null;
  removing.value = false;
}
const list = () => show({ on: 'list' });

const signedIn = computed(() => account.account !== null);
const contacts = computed(() => account.account?.people?.contacts ?? []);
const asking = computed(() => contacts.value.filter(({ rule }) => rule === 'asked'));
const friends = computed(() => contacts.value.filter(({ rule }) => rule !== 'asked'));
const online = computed(() => friends.value.filter(({ id }) => presence.here[id]));
const offline = computed(() => friends.value.filter(({ id }) => !presence.here[id]));
const missed = computed(() => presence.missed.flatMap(({ from, at }) => friends.value.filter(({ id }) => id === from).map((one) => ({ ...one, at }))));
const timeOf = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
/** One online match at a time: a room already open is shown instead. */
const play = (id: string) => void router.push(useOnlineStore().room ? PATHS.online : { path: PATHS.setup, query: { with: id } });
function join(invite: (typeof presence.inviting)[number]['invite']) {
  presence.accept(invite);
  void router.push(PATHS.online);
}
const scored = computed(() => account.account?.people?.waiting ?? []);
const guests = computed(() => players.profiles.filter(({ id }) => id !== account.account?.playerId && !friends.value.some(({ playerId }) => playerId === id)));

const played = (id: string) => matches.history.filter(({ config }) => config.players.some((player) => player.id === id)).length;
const playedHere = (id: string) => fill(played(id) === 1 ? t.friends.oneMatch : t.friends.matches, { n: played(id) });

const guest = computed(() => (view.value.on === 'guest' ? guests.value.find(({ id }) => id === (view.value as { id: string }).id) : undefined));
const friend = computed(() => (view.value.on === 'friend' ? friends.value.find(({ id }) => id === (view.value as { id: string }).id) : undefined));
const title = computed(() => guest.value?.name ?? friend.value?.name ?? (view.value.on === 'addFriend' ? t.friends.addFriend : view.value.on === 'addGuest' ? t.friends.addGuest : t.friends.title));

/** An answer that did not reach the server must not look as if it had. */
async function tell(done: Promise<unknown>): Promise<boolean> {
  const ok = Boolean(await done);
  said.value = ok ? '' : t.friends.failed;
  return ok;
}

/** Links someone's account to a player of the list: a guest who is them, or a new one. */
async function linkTo(who: string, act: (playerId: string) => Promise<boolean>) {
  if (guests.value.length) return show({ on: 'whoIs', name: who, link: act });
  await asNew(who, act);
}
async function asNew(who: string, act: (playerId: string) => Promise<boolean>) {
  const { id } = await players.createProfile(who);
  await account.sync(); // the server must know the player first
  if (await tell(act(id))) list();
  else await players.removeProfile(id);
}
const isThem = async (id: string) => view.value.on === 'whoIs' && (await tell(view.value.link(id))) && list();

const accept = (id: string, who: string) => linkTo(who, async (playerId) => Boolean(await account.setRule(id, { rule: 'ask', playerId })));

const always = reactive<Record<string, boolean>>({});
const answer = (id: string, say: 'accept' | 'refuse') => tell(account.setRule(id, say === 'accept' && always[id] ? { rule: 'always' } : { rule: 'ask', say }));

async function changeRule(id: string, was: string, select: HTMLSelectElement) {
  if (!(await tell(account.setRule(id, { rule: select.value as Rule })))) select.value = was;
}

async function makeLink(playerId?: string) {
  const code = await account.makeCode(playerId);
  if (!(await tell(Promise.resolve(code)))) return;
  link.value = { code: showRoomCode(code!), url: `${location.origin}${router.resolve(PATHS.account).href}#${code}` };
}
function addFriend() {
  show({ on: 'addFriend' });
  if (!props.code) void makeLink();
}
async function copy() {
  await navigator.clipboard.writeText(link.value!.url).catch(() => undefined);
  said.value = t.friends.copied;
}
async function use() {
  const code = readRoomCode(typed.value);
  const used = code && (await account.useCode(code));
  if (!used) return void (said.value = t.friends.badCode);
  typed.value = '';
  if (!used.linked) return linkTo(used.name, async (playerId) => Boolean(await account.useCode(code, playerId)));
  list();
  said.value = fill(t.friends.claimed, { name: used.name });
}

async function addGuest() {
  if (!name.value.trim()) return;
  const { id } = await players.createProfile(name.value);
  name.value = '';
  show({ on: 'guest', id });
}
async function removeGuest(id: string) {
  await players.removeProfile(id);
  list();
}
const removeFriend = async (id: string) => void ((await tell(account.part(id))) && list());

function signIn() {
  emit('close');
  void router.push(PATHS.account);
}
</script>

<template>
  <dialog ref="dialog" class="friends" :aria-label="t.friends.title" @close="emit('close')" @click.self="emit('close')">
    <div class="friends-page">
      <header class="friends-head">
        <button v-if="view.on !== 'list'" type="button" class="screen-back" @click="list"><Icon name="back" /> {{ t.friends.title }}</button>
        <h2 v-else>{{ title }}</h2>
        <button type="button" class="btn-quiet btn-icon" :aria-label="t.friends.close" @click="emit('close')"><Icon name="close" /></button>
      </header>
      <p v-if="said" role="status">{{ said }}</p>

      <template v-if="view.on === 'list'">
        <section v-if="asking.length || scored.length || presence.inviting.length || missed.length" :aria-label="t.friends.waiting">
          <h3>{{ t.friends.waiting }}</h3>
          <div v-for="{ invite, friend: one } in presence.inviting" :key="`g-${one.id}`" class="friend-row">
            <Flight :name="one.name" :colour="one.colour" :size="42" :dot="presence.here[one.id]" />
            <span class="friend-who"><b>{{ one.name }}</b><span>{{ fill(t.friends.wantsGame, { game: invite.game }) }}</span></span>
            <div class="friend-answer">
              <p v-if="isPhone()" class="hint">{{ t.lobby.onlineReason }}</p>
              <button v-else type="button" class="btn-primary" @click="join(invite)">{{ t.friends.accept }}</button>
              <button type="button" @click="presence.answer(invite, false)">{{ t.friends.notNow }}</button>
            </div>
          </div>
          <div v-for="one in asking" :key="one.id" class="friend-row">
            <Flight :name="one.name" :colour="one.colour" :size="42" />
            <span class="friend-who"><b>{{ one.name }}</b><span>{{ t.friends.wantsFriends }}</span></span>
            <div class="friend-answer">
              <button type="button" class="btn-primary" @click="accept(one.id, one.name)">{{ t.friends.accept }}</button>
              <button type="button" @click="tell(account.part(one.id))">{{ t.friends.no }}</button>
            </div>
          </div>
          <div v-for="one in scored" :key="`m-${one.id}`" class="friend-row">
            <Flight :name="one.name" :colour="one.colour" :size="42" />
            <span class="friend-who">
              <b>{{ one.name }}</b><span>{{ fill(one.matches === 1 ? t.friends.scoredOne : t.friends.scored, { n: one.matches, name: one.name }) }}</span>
            </span>
            <div class="friend-answer">
              <label><input v-model="always[one.id]" type="checkbox" /> {{ fill(t.friends.always, { name: one.name }) }}</label>
              <button type="button" class="btn-primary" @click="answer(one.id, 'accept')">{{ t.friends.addToMine }}</button>
              <button type="button" @click="answer(one.id, 'refuse')">{{ t.friends.no }}</button>
            </div>
          </div>
          <div v-for="one in missed" :key="`w-${one.id}`" class="friend-row">
            <Flight :name="one.name" :colour="one.colour" :size="42" />
            <span class="friend-who"><b>{{ one.name }}</b><span>{{ fill(t.friends.wanted, { time: timeOf(one.at) }) }}</span></span>
            <button type="button" class="btn-quiet btn-icon" :aria-label="fill(t.friends.forget, { name: one.name })" @click="presence.forget(one.id)"><Icon name="close" /></button>
          </div>
        </section>

        <section :aria-label="t.friends.title">
          <h3>
            {{ t.friends.title }}
            <button v-if="signedIn" type="button" class="btn-sm btn-quiet" @click="addFriend"><Icon name="plus" :size="16" />{{ t.friends.addFriend }}</button>
          </h3>
          <template v-if="!signedIn">
            <p class="hint">{{ t.friends.needAccount }}</p>
            <button type="button" class="btn-primary" @click="signIn">{{ t.friends.signIn }}</button>
          </template>
          <p v-else-if="!friends.length" class="hint">{{ t.friends.nobody }}</p>
          <div v-for="one in online" :key="one.id" class="friend-line">
            <button type="button" class="friend-row" @click="show({ on: 'friend', id: one.id })">
              <Flight :name="one.name" :colour="one.colour" :size="42" :dot="presence.here[one.id]" />
              <span class="friend-who"><b>{{ one.name }}</b><span>{{ t.friends.here[presence.here[one.id]!] }}</span></span>
            </button>
            <button v-if="presence.here[one.id] === 'online' && !isPhone()" type="button" class="btn-primary" :aria-label="fill(t.friends.playWith, { name: one.name })" @click="play(one.id)">
              {{ t.friends.play }}
            </button>
          </div>
          <details v-if="offline.length" class="fold" :open="!online.length">
            <summary>{{ fill(t.friends.offline, { n: offline.length }) }}</summary>
            <button v-for="one in offline" :key="one.id" type="button" class="friend-row" @click="show({ on: 'friend', id: one.id })">
              <Flight :name="one.name" :colour="one.colour" :size="42" dot="offline" />
              <span class="friend-who"><b>{{ one.name }}</b><span>{{ one.pending ? t.friends.pending : one.playerId ? playedHere(one.playerId) : '' }}</span></span>
              <Icon name="chevron-right" />
            </button>
          </details>
        </section>

        <section :aria-label="t.friends.guests">
          <h3>
            {{ t.friends.guests }}
            <button type="button" class="btn-sm btn-quiet" @click="show({ on: 'addGuest' })"><Icon name="plus" :size="16" />{{ t.friends.addGuest }}</button>
          </h3>
          <p v-if="!guests.length" class="hint">{{ t.friends.noGuests }}</p>
          <button v-for="one in guests" :key="one.id" type="button" class="friend-row" @click="show({ on: 'guest', id: one.id })">
            <Flight :name="one.name" :colour="one.colour" :size="42" />
            <span class="friend-who"><b>{{ one.name }}</b><span>{{ playedHere(one.id) }}</span></span>
            <Icon name="chevron-right" />
          </button>
        </section>
      </template>

      <template v-else-if="guest">
        <div class="friend-row">
          <Flight :name="guest.name" :colour="guest.colour" :size="84" />
          <span class="friend-who"><h2>{{ guest.name }}</h2><span>{{ t.friends.guest }} · {{ playedHere(guest.id) }}</span></span>
        </div>
        <FlightPicker :name="guest.name" :colour="guest.colour" @pick="players.setColour(guest.id, $event)" />
        <section v-if="signedIn" class="friend-card" :aria-label="fill(t.friends.hasAccount, { name: guest.name })">
          <h3>{{ fill(t.friends.hasAccount, { name: guest.name }) }}</h3>
          <template v-if="link">
            <QrCode :text="link.url" :label="t.friends.qr" />
            <p>{{ fill(t.friends.connectHow, { name: guest.name, code: link.code }) }}</p>
            <button type="button" @click="copy">{{ t.friends.copy }}</button>
          </template>
          <template v-else>
            <p class="hint">{{ fill(t.friends.connectWhy, { name: guest.name }) }}</p>
            <button type="button" class="btn-primary" @click="makeLink(guest.id)">{{ fill(t.friends.connect, { name: guest.name }) }}</button>
          </template>
        </section>
        <label class="friend-name">
          {{ t.friends.name }}
          <input :value="guest.name" maxlength="40" @change="players.renameProfile(guest.id, ($event.target as HTMLInputElement).value)" />
        </label>
        <button v-if="!removing" type="button" class="btn-danger" @click="removing = true">{{ t.friends.remove }}</button>
        <div v-else role="alertdialog" :aria-label="t.friends.remove">
          <p>{{ fill(t.friends.removeGuest, { name: guest.name }) }}</p>
          <div class="controls">
            <button type="button" class="btn-quiet" @click="removing = false">{{ t.friends.keep }}</button>
            <button type="button" class="btn-danger-solid" @click="removeGuest(guest.id)">{{ t.friends.remove }}</button>
          </div>
        </div>
      </template>

      <template v-else-if="friend">
        <div class="friend-row">
          <Flight :name="friend.name" :colour="friend.colour" :size="84" />
          <span class="friend-who"><h2>{{ friend.name }}</h2><span>{{ friend.pending ? t.friends.pending : friend.playerId ? playedHere(friend.playerId) : '' }}</span></span>
        </div>
        <label class="friend-name">
          {{ fill(t.friends.rule, { name: friend.name }) }}
          <select :value="friend.rule" @change="changeRule(friend.id, friend.rule, $event.target as HTMLSelectElement)">
            <option v-for="one in RULES" :key="one" :value="one">{{ t.friends.rules[one] }}</option>
          </select>
        </label>
        <button v-if="!friend.playerId" type="button" @click="linkTo(friend.name, async (playerId) => Boolean(await account.setRule(friend!.id, { rule: friend!.rule as Rule, playerId })))">
          {{ t.friends.toPlayers }}
        </button>
        <button v-if="!removing" type="button" class="btn-danger" @click="removing = true">{{ t.friends.removeFriend }}</button>
        <div v-else role="alertdialog" :aria-label="t.friends.removeFriend">
          <p>{{ fill(t.friends.partFrom, { name: friend.name }) }}</p>
          <div class="controls">
            <button type="button" class="btn-quiet" @click="removing = false">{{ t.friends.keep }}</button>
            <button type="button" class="btn-danger-solid" @click="removeFriend(friend.id)">{{ t.friends.removeFriend }}</button>
          </div>
        </div>
      </template>

      <template v-else-if="view.on === 'whoIs'">
        <h2>{{ fill(t.friends.whoIs, { name: view.name }) }}</h2>
        <p class="hint">{{ t.friends.whoIsWhy }}</p>
        <button v-for="one in guests" :key="one.id" type="button" class="friend-row" @click="isThem(one.id)">
          <Flight :name="one.name" :colour="one.colour" :size="42" />
          <span class="friend-who"><b>{{ one.name }}</b><span>{{ playedHere(one.id) }}</span></span>
        </button>
        <button type="button" class="btn-primary" @click="asNew(view.name, view.link)">{{ fill(t.friends.newPlayer, { name: view.name }) }}</button>
      </template>

      <template v-else-if="view.on === 'addFriend'">
        <h2>{{ title }}</h2>
        <section v-if="link" class="friend-card" :aria-label="t.friends.yourLink">
          <QrCode :text="link.url" :label="t.friends.qr" />
          <p>{{ fill(t.friends.linkHow, { code: link.code }) }}</p>
          <button type="button" class="btn-primary" @click="copy">{{ t.friends.copy }}</button>
        </section>
        <form class="friend-name" @submit.prevent="use">
          <label>{{ t.friends.enter }}<input v-model="typed" placeholder="K7M-4QX" autocomplete="off" spellcheck="false" /></label>
          <button type="submit" class="btn-primary" :disabled="!typed.trim()">{{ t.friends.use }}</button>
        </form>
      </template>

      <form v-else-if="view.on === 'addGuest'" class="friend-name" @submit.prevent="addGuest">
        <h2>{{ title }}</h2>
        <p class="hint">{{ t.friends.guestWhat }}</p>
        <label>{{ t.friends.name }}<input v-model="name" maxlength="40" /></label>
        <button type="submit" class="btn-primary" :disabled="!name.trim()">{{ t.friends.add }}</button>
      </form>
    </div>
  </dialog>
</template>
