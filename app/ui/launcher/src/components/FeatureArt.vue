<script setup lang="ts">
/** A Feature's manifest icon on a quiet tile: in the catalog's rows and in the Feature page's header. */
import { computed } from "vue";
import type { CardFeature } from "../features";
import { featureIcon } from "../feature-icon";

const props = defineProps<{ feature: CardFeature; variant: "tile" | "head" }>();
const icon = computed(() => featureIcon(props.feature.icon));
</script>

<template>
  <span class="feature-art" :class="variant" aria-hidden="true"><component :is="icon" /></span>
</template>

<style scoped>
.feature-art { flex: none; display: grid; place-items: center; color: var(--text-soft); background: var(--control); }
.tile { width: 36px; height: 36px; border-radius: var(--radius-md); }
.head { width: 48px; height: 48px; border-radius: var(--radius-lg); }
.head svg { width: 24px; height: 24px; }
</style>
