<!-- The caller, the names and the sounds: in a match's menu and in the settings. -->
<script setup lang="ts">
import { computed } from 'vue';

import { caller, unlockCaller } from '../caller/caller.js';
import { unlockSounds } from '../caller/sounds.js';
import { useStrings } from '../i18n/index.js';
import { useSettingsStore } from '../store/stores.js';
import Switch from './ui/Switch.vue';

const t = useStrings();
const settings = useSettingsStore();
const callerOn = computed({ get: () => settings.settings.callerEnabled, set: () => settings.toggleCaller() });
const namesOn = computed({ get: () => settings.settings.callNames, set: () => settings.toggleNames() });
const soundsOn = computed({
  get: () => settings.settings.soundsEnabled,
  set: () => {
    unlockSounds();
    settings.toggleSounds();
  },
});

/** Heard at once, to choose by ear. */
function tryVolume(event: Event) {
  settings.change('callerVolume', Number((event.target as HTMLInputElement).value));
  unlockCaller();
  caller().say([t.caller.visit(180)]);
}
</script>

<template>
  <Switch v-model="callerOn" :label="t.game.callerSwitch" :note="t.game.callerNote" />
  <label v-if="callerOn" class="volume">
    {{ t.game.callerVolume }}
    <input type="range" min="0.1" max="1" step="0.1" :value="settings.settings.callerVolume" :aria-valuetext="`${Math.round(settings.settings.callerVolume * 100)}%`" @change="tryVolume" />
  </label>
  <Switch v-if="callerOn" v-model="namesOn" :label="t.game.namesSwitch" :note="t.game.namesNote" />
  <Switch v-model="soundsOn" :label="t.game.soundsSwitch" :note="t.game.soundsNote" />
</template>
