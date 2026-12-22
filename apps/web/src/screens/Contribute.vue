<!--
  Contribute your photos (issue #33, docs/design/photo-contributions.md):
  the terms, what is sent, and Send. The only screen that talks to the
  contributions Worker; the rest of the app never needs it. When the Worker or
  Turnstile can't be reached, the photographs can be saved as a zip instead.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';

import ScreenShell from '../components/ui/ScreenShell.vue';
import { CONTRIBUTIONS_URL, TURNSTILE_SITE_KEY } from '../contribute/config.js';
import {
  contributionCrop,
  contributionParts,
  encodeWithCanvas,
  postPart,
  sendParts,
  type SendResult,
} from '../contribute/contribution.js';
import { mountTurnstile, type Widget } from '../contribute/turnstile.js';
import { fill, useStrings } from '../i18n/index.js';
import { deleteFrame, exportFrames, listFrames, type CapturedFrame } from '../storage/frames.js';
import { useSettingsStore } from '../store/stores.js';
import { cropFrameStyle } from '../vision/crop.js';
import { loadManifest } from '../vision/detector.js';

const t = useStrings();
const settings = useSettingsStore();

const frames = shallowRef<CapturedFrame[] | null>(null);
const urls = new Map<string, string>();
const agreed = ref(false);
const adult = ref(false);
const progress = ref<string | null>(null);
const result = shallowRef<SendResult | null>(null);
const box = ref<HTMLElement | null>(null);
let widget: Widget | null = null;

async function reload() {
  frames.value = (await listFrames(Number.MAX_SAFE_INTEGER)).filter((frame) => frame.labelled);
  for (const frame of frames.value) if (!urls.has(frame.id)) urls.set(frame.id, URL.createObjectURL(frame.jpeg));
}

onMounted(async () => {
  await reload();
  await nextTick();
  // A widget that can't load leaves Send to fail with "no answer", which offers the zip.
  if (box.value) widget = await mountTurnstile(box.value, TURNSTILE_SITE_KEY).catch(() => null);
});
onBeforeUnmount(() => {
  widget?.remove();
  for (const url of urls.values()) URL.revokeObjectURL(url);
});

const crops = computed(() =>
  (frames.value ?? []).flatMap((frame) => {
    const crop = contributionCrop(frame);
    return crop ? [{ frame, style: cropFrameStyle({ x: crop.x, y: crop.y, width: crop.side, height: crop.side }, frame) }] : [];
  }),
);

const stopMessage = computed(() => {
  const status = result.value?.stoppedBy;
  if (status === undefined) return null;
  if (status === 503 || status === 507) return t.contribute.stopped.full;
  if (status === 429) return t.contribute.stopped.busy;
  if (status === 403) return t.contribute.stopped.robot;
  if (status === 0) return t.contribute.stopped.offline;
  return fill(t.contribute.stopped.other, { status });
});

async function send() {
  if (!frames.value?.length || !agreed.value || !adult.value) return;
  result.value = null;
  progress.value = t.contribute.preparing;
  const model = (await loadManifest())?.name;
  let part = 0;
  const parts = contributionParts(frames.value, encodeWithCanvas, {
    agreedAt: new Date().toISOString(),
    ...(model ? { model } : {}),
  });
  try {
    result.value = await sendParts(parts, {
      token: () => (widget ? widget.token() : Promise.reject(new Error('no turnstile'))),
      post: (p, token) => {
        part += 1;
        progress.value = fill(t.contribute.sending, { part });
        return postPart(CONTRIBUTIONS_URL, p, token);
      },
      async arrived(p) {
        settings.change('contributions', [
          ...settings.settings.contributions,
          { id: p.id, at: new Date().toISOString(), photos: p.frames.length },
        ]);
        // Only now: the Worker has said it holds this part.
        for (const frame of p.frames) await deleteFrame(frame.id);
      },
    });
  } finally {
    progress.value = null;
    await reload();
  }
}

async function saveZip() {
  const blob = await exportFrames(frames.value ?? []);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `treblewise-captures-${new Date().toISOString().slice(0, 10)}.zip`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
</script>

<template>
  <ScreenShell name="contribute" :title="t.contribute.title" :lead="t.contribute.lead">
    <section v-if="result && !result.stoppedBy" class="panel" role="status">
      <p>{{ t.contribute.done }}</p>
    </section>
    <section v-else-if="result" class="panel" role="alert">
      <p v-if="result.sent.length">{{ fill(t.contribute.partly, { n: result.sent.length }) }}</p>
      <p>{{ stopMessage }}</p>
      <button v-if="frames?.length" type="button" class="btn-sm" @click="saveZip">{{ t.contribute.saveInstead }}</button>
    </section>

    <template v-if="frames && frames.length">
      <section class="legal-section">
        <h2>{{ t.contribute.previewTitle }}</h2>
        <p>{{ fill(t.contribute.count, { n: crops.length }) }} {{ t.contribute.previewHint }}</p>
        <ul class="contribute-grid" tabindex="0" :aria-label="t.contribute.previewTitle">
          <li v-for="{ frame, style } in crops" :key="frame.id">
            <img :src="urls.get(frame.id)" alt="" loading="lazy" :style="style" />
          </li>
        </ul>
      </section>

      <section class="legal-section">
        <h2>{{ t.contribute.termsTitle }}</h2>
        <ul>
          <li v-for="line in t.contribute.terms" :key="line">{{ line }}</li>
        </ul>
        <label class="contribute-check"><input v-model="agreed" type="checkbox" /> {{ t.contribute.agree }}</label>
        <label class="contribute-check"><input v-model="adult" type="checkbox" /> {{ t.contribute.adult }}</label>
      </section>

      <div ref="box" />
      <div class="controls">
        <button type="button" class="btn-primary btn-lg" :disabled="!agreed || !adult || progress !== null" @click="send">
          {{ progress ?? t.contribute.send }}
        </button>
      </div>
    </template>
    <p v-else-if="frames">{{ t.contribute.none }}</p>

    <section v-if="settings.settings.contributions.length" class="legal-section">
      <h2>{{ t.contribute.pastTitle }}</h2>
      <p>{{ t.contribute.pastHint }}</p>
      <ul>
        <li v-for="sent in settings.settings.contributions" :key="sent.id">
          {{ fill(t.contribute.pastLine, { id: sent.id, date: sent.at.slice(0, 10), photos: sent.photos }) }}
        </li>
      </ul>
    </section>
  </ScreenShell>
</template>

