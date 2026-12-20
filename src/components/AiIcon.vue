<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 15 })
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.15"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M1.5 12.5 5 3.5l3.5 9M2.67 9.5h4.66" />
    <path d="M10.5 3.5h4m-2 0v9m-2 0h4" />
  </svg>
</template>
