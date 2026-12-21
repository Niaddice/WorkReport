<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { PhGearSix, PhX } from '@phosphor-icons/vue'
import { createSurfaceMotion } from '../lib/surfaceMotion'
import {
  activateDialogStackEntry,
  animateStackedDialogEnter,
  animateStackedDialogLeave,
  beginLeavingDialogStackEntry,
  createDialogStackId,
  finishLeavingDialogStackEntry,
  getDialogStackCount,
  isBlockedByOtherDialog,
  pushDialogStackEntry,
  removeDialogStackEntry,
} from '../lib/dialogStack'
import type { WindowMotionRect } from '../lib/windowMotion'

const props = withDefaults(
  defineProps<{
    visible: boolean
    busy: boolean
    confirming?: boolean
    buttonRect?: () => WindowMotionRect | null
    /** 兼容关闭路由；窗口动效统一收向实际关闭按钮。 */
    closeTarget?: 'settings' | 'close'
  }>(),
  { closeTarget: 'settings' },
)
const emit = defineEmits<{ close: [target: 'settings' | 'close']; cancelConfirm: [] }>()
const stackId = createDialogStackId('settings-dialog')
const layer = ref<HTMLElement>()
const panel = ref<HTMLElement>()
const backdrop = ref<HTMLElement>()
const closeButton = ref<HTMLButtonElement>()
const titleId = useId()
let returnFocus: HTMLElement | null = null
const motion = createSurfaceMotion({
  openingRect: () => props.buttonRect?.(),
  closingRect: () => closeButton.value?.getBoundingClientRect(),
  backdrop: () => backdrop.value,
})
function registerStack(): boolean {
  if (!layer.value || !panel.value) return false
  return pushDialogStackEntry({
    id: stackId,
    kind: 'layer',
    getElement: () => layer.value,
    getPanel: () => panel.value,
    getTitle: () => '设置',
    requestClose: () => requestClose('close'),
    onBackdropClick: () => requestClose(),
  })
}
function enter(_element: Element, done: () => void) {
  const stacked = registerStack()
  if (panel.value) {
    if (stacked) {
      motion.captureOpening(panel.value)
      if (!animateStackedDialogEnter(panel.value, done)) done()
    } else {
      motion.enter(panel.value, done)
    }
  } else {
    done()
  }
}
function leave(_element: Element, done: () => void) {
  beginLeavingDialogStackEntry(stackId)
  if (!panel.value) return done()
  if (!animateStackedDialogLeave(panel.value, done)) motion.leave(panel.value, done)
}
function afterLeave() {
  if (props.visible) return
  finishLeavingDialogStackEntry(stackId)
}
function onLeaveCancelled() {
  motion.cancel()
  if (!props.visible) afterLeave()
}

function requestClose(target: 'settings' | 'close' = 'settings') {
  if (!props.visible || props.busy) return
  if (props.confirming) emit('cancelConfirm')
  else emit('close', target)
}
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !props.visible || event.defaultPrevented || isBlockedByOtherDialog(stackId)) return
  event.preventDefault()
  event.stopPropagation()
  requestClose()
}
watch(
  () => props.visible,
  async (visible) => {
    if (visible) {
      const focused = document.activeElement
      if (focused instanceof HTMLElement && !panel.value?.contains(focused)) returnFocus = focused
      await nextTick()
      if (props.visible) registerStack()
      if (props.visible && !isBlockedByOtherDialog(stackId)) panel.value?.focus({ preventScroll: true })
    } else {
      beginLeavingDialogStackEntry(stackId)
      await nextTick()
      const focused = document.activeElement
      if (
        !props.visible &&
        getDialogStackCount() === 0 &&
        returnFocus?.isConnected &&
        (!focused ||
          focused === document.body ||
          focused === document.documentElement ||
          Boolean(panel.value?.contains(focused)))
      )
        returnFocus.focus({ preventScroll: true })
    }
  },
  { immediate: true, flush: 'post' },
)
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  removeDialogStackEntry(stackId)
  motion.dispose()
})
defineExpose({ activate: () => activateDialogStackEntry(stackId) })
</script>

<template>
  <Transition
    :css="false"
    appear
    @enter="enter"
    @leave="leave"
    @after-leave="afterLeave"
    @enter-cancelled="motion.cancel()"
    @leave-cancelled="onLeaveCancelled"
  >
    <div v-show="visible" ref="layer" class="settings-dialog-layer" :inert="!visible">
      <div ref="backdrop" class="settings-dialog-backdrop" aria-hidden="true" @click.self="requestClose()"></div>
      <section
        ref="panel"
        class="settings-dialog"
        role="dialog"
        aria-modal="false"
        :aria-labelledby="titleId"
        :inert="!visible"
        tabindex="-1"
      >
        <header class="settings-dialog-heading">
          <PhGearSix :size="18" aria-hidden="true" />
          <h2 :id="titleId">设置</h2>
          <button
            ref="closeButton"
            type="button"
            class="settings-dialog-close"
            :aria-expanded="confirming"
            data-window-close="default"
            aria-label="关闭设置"
            title="关闭设置（Esc）"
            :disabled="busy"
            @click="requestClose('close')"
          >
            <PhX :size="18" aria-hidden="true" />
          </button>
          <slot name="leave" />
        </header>
        <div class="settings-dialog-body"><slot /></div>
      </section>
    </div>
  </Transition>
</template>
