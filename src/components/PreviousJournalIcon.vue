<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 15 })
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M5 8V3.5A1.5 1.5 0 0 1 6.5 2H15l6 6v12.5a1.5 1.5 0 0 1-1.5 1.5H15M15 2v6h6" />
    <path d="M2 12v3.5h3.5M2 15.5a5.5 5.5 0 1 1 1 4.3M7.5 14v2.5l2 1.25" />
  </svg>
</template>
