<script setup lang="ts">
/** The mark of a state: each has its own shape, as in the dashboard, so the colour is never alone. */
defineProps<{ state: 'live' | 'look' | 'down' | 'none' }>()
</script>

<template>
  <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
    <circle v-if="state === 'live'" cx="5" cy="5" r="4" fill="var(--k-success)" />
    <path v-else-if="state === 'look'" d="M5 .8 9.6 9.2H.4Z" fill="var(--k-warning)" />
    <rect v-else-if="state === 'down'" x="1" y="1" width="8" height="8" fill="var(--k-danger)" />
    <circle v-else cx="5" cy="5" r="3.4" fill="none" stroke="currentColor" stroke-width="1.4" />
  </svg>
</template>

<style scoped>
svg {
  flex: none;
}
</style>
