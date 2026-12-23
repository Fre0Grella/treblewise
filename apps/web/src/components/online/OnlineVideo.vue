<!--
  The friend's camera, their board and my own camera, with the buttons for my
  camera and microphone. Under the scores in a match, and on the online screen
  to see yourself before joining. The match never waits for any of it.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import { fill, useStrings } from '../../i18n/index.js';
import { useLobbyStore, useOnlineStore, useVideoStore } from '../../store/stores.js';
import Icon from '../ui/Icon.vue';
import Segmented from '../ui/Segmented.vue';

const t = useStrings();
const online = useOnlineStore();
const video = useVideoStore();

/** With a phone at the board, the webcam is for the player. */
const phone = computed(() => useLobbyStore().remoteStream !== null);
const webcam = computed({ get: () => video.webcam, set: (shows) => void video.setWebcam(shows) });
const webcamOptions = (['face', 'board'] as const).map((value) => ({ value, label: t.online.webcamShows[value] }));
const name = computed(() => online.friend?.name ?? '');
/** Nothing arrives without a path: an empty view would only look broken. */
const through = computed(() => video.path === 'direct' || video.path === 'relay');
const views = computed(() =>
  [
    { id: 'camera', stream: video.friend.camera, label: fill(t.online.video.friend, { name: name.value }) },
    { id: 'board', stream: video.friend.board, label: fill(t.online.video.board, { name: name.value }) },
    { id: 'me', stream: video.camera, label: webcam.value === 'board' && !phone.value ? t.online.myBoard : t.online.video.me },
  ].filter((view) => view.stream && (view.id === 'me' || through.value)),
);
/** The large one: whichever was clicked, the friend's camera to begin with. */
const picked = ref('camera');
const large = computed(() => (views.value.find((view) => view.id === picked.value) ?? views.value[0])?.id);
const note = computed(() => {
  if (video.refused) return t.online.video.refused[video.refused];
  if (!online.friend?.here) return null;
  return video.path === 'connecting' || video.path === 'lost' || video.path === 'spent' ? t.online.video[video.path] : null;
});
</script>

<template>
  <section class="online-video" :aria-label="t.online.video.title">
    <div v-if="views.length" class="online-video-views">
      <button
        v-for="view in views"
        :key="view.id"
        type="button"
        :class="['online-video-view', `online-video-${view.id}`, { 'online-video-large': view.id === large }]"
        :aria-label="fill(t.online.video.enlarge, { name: view.label })"
        :aria-pressed="view.id === large"
        @click="picked = view.id"
      >
        <video :srcObject.prop="view.stream" autoplay playsinline muted />
        <span>{{ view.label }}</span>
      </button>
    </div>
    <audio v-if="video.friend.voice" :srcObject.prop="video.friend.voice" autoplay />
    <div class="online-video-tools">
      <button type="button" class="btn-sm" :aria-pressed="video.camera !== null" @click="video.toggleCamera()">
        <Icon name="camera" :size="16" />
        {{ video.camera ? t.online.video.cameraOff : t.online.video.cameraOn }}
      </button>
      <button type="button" class="btn-sm" :aria-pressed="video.mic !== null" @click="video.toggleMic()">
        {{ video.mic ? t.online.video.micOff : t.online.video.micOn }}
      </button>
      <Segmented v-if="video.camera && !phone" v-model="webcam" :label="t.online.webcam" :options="webcamOptions" />
      <span v-if="note" role="status">{{ note }}</span>
    </div>
  </section>
</template>
