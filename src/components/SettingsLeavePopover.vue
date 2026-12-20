<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'
import CloseConfirmPopover from './CloseConfirmPopover.vue'

const props = defineProps<{
  anchor: 'header' | 'footer'
  busy: boolean
  closingWindow?: boolean
}>()
const emit = defineEmits<{ cancel: []; discard: []; save: [] }>()
const root = ref<HTMLElement>()
const id = useId()
let trigger: HTMLButtonElement | null = null

function onOutsideClick(event: MouseEvent) {
  if (props.busy || !(event.target instanceof Element) || root.value?.contains(event.target)) return
  // 再次点击同一关闭按钮时只收起确认浮层。
  if (trigger?.contains(event.target)) event.stopPropagation()
  emit('cancel')
}
onMounted(() => {
  trigger =
    root.value?.parentElement?.querySelector<HTMLButtonElement>('[aria-expanded="true"][data-window-close]') ?? null
  root.value?.querySelector<HTMLButtonElement>('.summary-close-confirm-cancel')?.focus({ preventScroll: true })
  document.addEventListener('click', onOutsideClick, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onOutsideClick, true)
  if (root.value?.contains(document.activeElement)) trigger?.focus({ preventScroll: true })
})
</script>

<template>
  <div ref="root" class="settings-leave-popover" :data-anchor="anchor">
    <CloseConfirmPopover
      open
      :anchor="anchor"
      :placement="anchor === 'footer' ? 'top' : 'bottom'"
      :id-prefix="id"
      title="保存设置修改？"
      :description="closingWindow ? '关闭窗口前是否保存本次修改？' : '关闭设置前是否保存本次修改？'"
      cancel-label="继续编辑"
      :confirm-label="busy ? '正在保存…' : '保存并关闭'"
      :disabled="busy"
      @cancel="emit('cancel')"
      @confirm="emit('save')"
    >
      <template #extra-action>
        <button
          type="button"
          class="summary-close-popover-btn settings-leave-discard"
          :disabled="busy"
          @click="emit('discard')"
        >
          不保存
        </button>
      </template>
    </CloseConfirmPopover>
  </div>
</template>

<style scoped>
.settings-leave-popover {
  position: absolute;
  right: 10px;
  top: 100%;
  width: min(300px, calc(100% - 20px));
  z-index: 40;
}
.settings-leave-popover[data-anchor='footer'] {
  top: auto;
  bottom: 100%;
}
.settings-leave-popover :deep(.summary-close-popover) {
  width: 100%;
  box-shadow: var(--module-help-shadow);
}
.settings-leave-popover :deep(.summary-close-popover-actions) {
  flex-wrap: wrap;
  gap: 6px;
}
.settings-leave-discard {
  color: var(--skin-danger);
}
</style>
