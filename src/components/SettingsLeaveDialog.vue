<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { PhGearSix } from '@phosphor-icons/vue'
import { createDialogMotion } from '../lib/dialogMotion'
import { watchToast } from '../lib/messages'

const props = defineProps<{
  action: 'home' | 'workspace' | 'close' | 'module' | 'global' | null
  busy: boolean
  saving: boolean
  error: string
}>()
const emit = defineEmits<{ cancel: []; discard: []; save: [] }>()
const dialog = ref<HTMLDialogElement>()
const motion = createDialogMotion(() => dialog.value)
watchToast(
  () => props.error,
  (text) => ({ tone: 'error', text }),
  { immediate: true, dismissOnClear: true },
)
const TARGETS = {
  close: '关闭窗口',
  workspace: '切换工作空间',
  module: '关闭设置',
  global: '前往全局偏好设置',
  home: '返回首页',
} as const
const target = computed(() => TARGETS[props.action ?? 'home'])
/** 模块设置弹窗内的实例与全局设置页的实例分属不同作用域。 */
const scope = computed(() => (props.action === 'module' || props.action === 'global' ? 'module' : 'page'))
function open() {
  motion.open()
}
function close() {
  return motion.close()
}
function isOpen() {
  return !!dialog.value?.open
}
defineExpose({ open, close, isOpen })
onBeforeUnmount(() => motion.dispose())
</script>

<template>
  <dialog
    ref="dialog"
    tabindex="-1"
    role="alertdialog"
    aria-modal="true"
    class="confirmation-dialog"
    :class="scope === 'module' ? 'module-settings-leave-dialog' : 'settings-leave-dialog'"
    aria-labelledby="settings-leave-title"
    aria-describedby="settings-leave-description"
    @cancel.prevent="!busy && !saving && emit('cancel')"
  >
    <div class="dialog-icon"><PhGearSix :size="22" weight="duotone" /></div>
    <h2 id="settings-leave-title">保存设置修改？</h2>
    <p id="settings-leave-description">设置中有未保存的修改。保存后再{{ target }}，或放弃本次修改。</p>
    <div class="dialog-actions">
      <md-text-button
        class="dialog-button dialog-button-secondary dialog-button-cancel"
        data-window-close="default"
        :disabled="busy || saving"
        @click="emit('cancel')"
        >继续编辑</md-text-button
      >
      <md-text-button
        class="dialog-button dialog-button-secondary dialog-button-discard"
        data-window-close
        :disabled="busy || saving"
        @click="emit('discard')"
        >不保存</md-text-button
      >
      <md-filled-button
        class="dialog-button dialog-button-primary"
        data-window-close
        :disabled="busy || saving"
        @click="emit('save')"
        >{{ busy || saving ? '正在保存…' : '保存并继续' }}</md-filled-button
      >
    </div>
  </dialog>
</template>
