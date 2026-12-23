<!-- The six colours of a dart flight. -->
<script setup lang="ts">
import { FLIGHT_COLOURS } from '@treblewise/core';

import { fill, useStrings } from '../i18n/index.js';
import { flightOf } from '../lib/flight.js';
import Flight from './ui/Flight.vue';

defineProps<{ name: string; colour?: number | null }>();
defineEmits<{ pick: [colour: number] }>();
const t = useStrings();
</script>

<template>
  <div class="flight-picker" role="group" :aria-label="t.friends.colour">
    <button
      v-for="(_, one) in FLIGHT_COLOURS"
      :key="one"
      type="button"
      :aria-label="fill(t.friends.colourN, { n: one + 1 })"
      :aria-pressed="flightOf(name, colour) === one"
      @click="$emit('pick', one)"
    >
      <Flight name="" :colour="one" />
    </button>
  </div>
</template>
