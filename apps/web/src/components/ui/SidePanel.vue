<!-- A panel over the page: from the right on a computer, the whole screen on a phone. Esc, the ✕ or a press beside it closes it. -->
<script setup lang="ts">
import { onMounted, ref } from 'vue';

import { useStrings } from '../../i18n/index.js';
import Icon from './Icon.vue';

/** `back`: the panel shows a page of its own, and leads back to its first. */
defineProps<{ title: string; back?: boolean }>();
const emit = defineEmits<{ close: []; back: [] }>();

const t = useStrings();
const dialog = ref<HTMLDialogElement | null>(null);
onMounted(() => dialog.value!.showModal());
</script>

<template>
  <dialog ref="dialog" class="side-panel" :aria-label="title" @close="emit('close')" @click.self="emit('close')">
    <div class="side-panel-page">
      <header class="side-panel-head">
        <button v-if="back" type="button" class="screen-back" @click="emit('back')"><Icon name="back" /> {{ title }}</button>
        <h2 v-else>{{ title }}</h2>
        <button type="button" class="btn-quiet btn-icon" :aria-label="t.app.close" @click="emit('close')"><Icon name="close" /></button>
      </header>
      <slot />
    </div>
  </dialog>
</template>
