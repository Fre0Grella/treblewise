<!-- The caller, the names and the sounds: in a match's menu and in the settings. -->
<script setup lang="ts">
import { computed } from 'vue';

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
</script>

<template>
  <Switch v-model="callerOn" :label="t.game.callerSwitch" :note="t.game.callerNote" />
  <Switch v-if="callerOn" v-model="namesOn" :label="t.game.namesSwitch" :note="t.game.namesNote" />
  <Switch v-model="soundsOn" :label="t.game.soundsSwitch" :note="t.game.soundsNote" />
</template>
