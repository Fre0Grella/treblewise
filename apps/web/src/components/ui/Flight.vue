<!-- Someone, as a dart flight in their colour with their letter; the name is always written beside it. -->
<script setup lang="ts">
import type { Here } from '@treblewise/core';
import { computed } from 'vue';

import { FLIGHTS, flightOf } from '../../lib/flight.js';

const props = withDefaults(defineProps<{ name: string; colour?: number | null; size?: number; dot?: Here | 'offline' }>(), { size: 32 });
const halves = computed(() => FLIGHTS[flightOf(props.name, props.colour)]!);
const letter = computed(() => [...props.name.trim()][0]?.toUpperCase());
</script>

<template>
  <span class="flight" aria-hidden="true">
    <svg viewBox="0 0 100 104" :width="size" :height="size * 1.04">
      <path d="M50 98L12 66V20Q12 6 26 6H42L50 16Z" :fill="halves[0]" />
      <path d="M50 98L88 66V20Q88 6 74 6H58L50 16Z" :fill="halves[1]" />
      <text x="50" y="62" text-anchor="middle">{{ letter }}</text>
    </svg>
    <span v-if="dot" :class="['flight-dot', `flight-dot-${dot}`]" />
  </span>
</template>
