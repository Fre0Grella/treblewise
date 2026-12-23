<!--
  What is set once and kept: the same switches as in a match's menu, to set
  before playing, and the backup.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import SoundSwitches from '../components/SoundSwitches.vue';
import ScreenShell from '../components/ui/ScreenShell.vue';
import Segmented from '../components/ui/Segmented.vue';
import Switch from '../components/ui/Switch.vue';
import { fill, useStrings } from '../i18n/index.js';
import { download } from '../lib/download.js';
import { loadBackup, makeBackup } from '../storage/backup.js';
import { rereadStores, useMatchesStore, useSettingsStore } from '../store/stores.js';

const t = useStrings();
const settings = useSettingsStore();
const matches = useMatchesStore();

const entry = computed({ get: () => settings.settings.entryMode, set: (mode) => settings.setEntryMode(mode) });
const entryOptions = [
  { value: 'board' as const, label: t.settings.board },
  { value: 'keypad' as const, label: t.settings.keypad },
];
const camera = computed({ get: () => settings.settings.keepFrames, set: (on) => settings.setKeepFrames(on) });
const autoscore = computed({ get: () => settings.settings.autoscoreGames, set: (on) => settings.setAutoscoreGames(on) });
const keepPhotos = computed({ get: () => settings.settings.keepPhotos, set: (on) => settings.setKeepPhotos(on) });

const picker = ref<HTMLInputElement | null>(null);
/** What came of loading a backup, said under the buttons. */
const loaded = ref('');

async function saveBackup() {
  const backup = await makeBackup();
  download(new Blob([JSON.stringify(backup)], { type: 'application/json' }), `treblewise-backup-${backup.savedAt.slice(0, 10)}.json`);
}

async function openBackup() {
  const file = picker.value?.files?.[0];
  if (!file) return;
  try {
    const result = await loadBackup(await file.text());
    await rereadStores();
    loaded.value = result
      ? [
          fill(t.settings.loaded, { matches: result.matches, players: result.players }),
          result.known ? fill(t.settings.known, { n: result.known }) : '',
          result.broken ? fill(t.settings.broken, { n: result.broken }) : '',
        ]
          .filter(Boolean)
          .join(' ')
      : t.settings.notBackup;
  } catch {
    loaded.value = t.settings.loadFailed;
  }
  picker.value!.value = '';
}
</script>

<template>
  <ScreenShell name="settings" :title="t.settings.title">
    <section class="panel" :aria-label="t.settings.sound">
      <h2>{{ t.settings.sound }}</h2>
      <SoundSwitches />
    </section>
    <section class="panel" :aria-label="t.settings.entry">
      <h2>{{ t.settings.entry }}</h2>
      <Segmented v-model="entry" :options="entryOptions" :label="t.settings.entry" />
    </section>
    <section class="panel" :aria-label="t.report.camera">
      <h2>{{ t.report.camera }}</h2>
      <Switch v-model="camera" :label="t.report.cameraSwitch" :note="t.report.cameraNote" />
      <Switch v-if="camera" v-model="autoscore" :label="t.report.autoscoreSwitch" :note="t.report.autoscoreNote" />
      <Switch v-if="camera" v-model="keepPhotos" :label="t.report.keepPhotosSwitch" :note="t.report.keepPhotosNote" />
    </section>
    <section class="panel" :aria-label="t.settings.backup">
      <h2>{{ t.settings.backup }}</h2>
      <p class="hint">{{ t.settings.backupHint }}</p>
      <div class="controls">
        <button v-if="matches.history.length" type="button" class="btn-sm" @click="saveBackup">{{ t.settings.save }}</button>
        <button type="button" class="btn-sm" @click="picker?.click()">{{ t.settings.load }}</button>
        <input ref="picker" type="file" accept="application/json,.json" hidden :aria-label="t.settings.load" @change="openBackup" />
      </div>
      <p class="hint" role="status">{{ loaded }}</p>
    </section>
  </ScreenShell>
</template>
