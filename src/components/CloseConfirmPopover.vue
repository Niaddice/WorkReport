<script setup lang="ts">
defineProps<{
  open: boolean
  anchor: 'header' | 'footer'
  placement: 'top' | 'bottom'
  idPrefix: string
  title: string
  description: string
  cancelLabel: string
  confirmLabel: string
  danger?: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  cancel: []
  confirm: []
}>()
</script>

<template>
  <Transition name="select-popover">
    <div
      v-if="open"
      class="summary-close-popover"
      :data-anchor="anchor"
      :data-placement="placement"
      role="alertdialog"
      :aria-labelledby="`${idPrefix}-title`"
      :aria-describedby="`${idPrefix}-description`"
    >
      <strong :id="`${idPrefix}-title`" class="summary-close-popover-title">{{ title }}</strong>
      <p :id="`${idPrefix}-description`" class="summary-close-popover-desc">{{ description }}</p>
      <div class="summary-close-popover-actions">
        <button
          type="button"
          class="summary-close-popover-btn summary-close-confirm-cancel"
          :disabled="disabled"
          @click="emit('cancel')"
        >
          {{ cancelLabel }}
        </button>
        <slot name="extra-action" />
        <button
          type="button"
          class="summary-close-popover-btn is-primary summary-close-confirm-ok"
          :class="{ 'is-danger': danger }"
          data-window-close
          :disabled="disabled"
          @click="emit('confirm')"
        >
          {{ confirmLabel }}
        </button>
      </div>
    </div>
  </Transition>
</template>
