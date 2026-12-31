<script setup lang="ts">
/** A capture of the dashboard. A phone gets the one made on a phone, where the wide one would be too small to read. */
defineProps<{ wide: string; phone: string; alt: string; width: number; height: number; first?: boolean }>()
</script>

<template>
  <picture>
    <source media="(max-width: 600px)" :srcset="phone" width="780" height="1520" />
    <img :src="wide" :alt="alt" :width="width" :height="height" :loading="first ? 'eager' : 'lazy'" :fetchpriority="first ? 'high' : 'auto'" />
  </picture>
</template>

<style scoped>
img {
  width: 100%;
  height: auto;
  margin-top: 40px;
  border-radius: 5px;
  box-shadow: 0 0 0 1px var(--k-line-strong);
}
@media (max-width: 600px) {
  /* The top of the page is enough: it is where the states are. */
  img {
    height: 480px;
    object-fit: cover;
    object-position: 0 0;
  }
}
</style>
