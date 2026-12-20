<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ContextMenuItem } from '../lib/contextMenus'

const props = withDefaults(
  defineProps<{
    x: number
    y: number
    items: ContextMenuItem[]
    kind?: 'git' | 'text' | 'module' | 'directory' | 'history' | 'prompt'
    teleportTo?: HTMLElement | string
  }>(),
  { kind: 'text', teleportTo: 'body' },
)
const emit = defineEmits<{ close: [restoreFocus: boolean]; choose: [id: string] }>()
const panel = ref<HTMLElement>()
const left = ref(0)
const top = ref(0)
const ready = ref(false)
const menuLabels = {
  git: 'Git 操作',
  text: '文本操作',
  module: '模块操作',
  directory: '文件与目录操作',
  history: '历史版本操作',
  prompt: '风格操作',
}

watch(
  () => [props.x, props.y, props.items],
  async () => {
    ready.value = false
    left.value = 0
    top.value = 0
    await nextTick()
    const element = panel.value
    if (!element?.isConnected) return
    // 弹窗的 transform 会改变 fixed 的定位原点，先测量零点，再将鼠标坐标转换到菜单所在坐标系。
    const bounds = element.getBoundingClientRect()
    const dialog = element.closest('dialog[open]')?.getBoundingClientRect()
    const minX = Math.max(0, dialog?.left ?? 0) + 8
    const minY = Math.max(0, dialog?.top ?? 0) + 8
    const maxX = Math.min(window.innerWidth, dialog?.right ?? window.innerWidth) - bounds.width - 8
    const maxY = Math.min(window.innerHeight, dialog?.bottom ?? window.innerHeight) - bounds.height - 8
    left.value = Math.max(minX, Math.min(props.x, maxX)) - bounds.left
    top.value = Math.max(minY, Math.min(props.y, maxY)) - bounds.top
    ready.value = true
    await nextTick()
    if (panel.value !== element || !element.isConnected) return
    const focusTarget = element.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? element
    focusTarget.focus({ preventScroll: true })
  },
  { immediate: true, flush: 'post' },
)

function outside(event: Event) {
  if (panel.value && !event.composedPath().includes(panel.value)) emit('close', false)
}
function dismiss() {
  emit('close', false)
}
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
    }
    emit('close', true)
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  const buttons = [...(panel.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
  if (!buttons.length) return
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const index =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
  buttons[index]?.focus({ preventScroll: true })
}
onMounted(() => {
  window.addEventListener('pointerdown', outside, true)
  window.addEventListener('scroll', outside, true)
  window.addEventListener('resize', dismiss)
  window.addEventListener('blur', dismiss)
})
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('scroll', outside, true)
  window.removeEventListener('resize', dismiss)
  window.removeEventListener('blur', dismiss)
})
</script>

<template>
  <Teleport :to="teleportTo">
    <div
      ref="panel"
      class="app-context-menu"
      :class="[`${kind}-context-menu`, { 'is-ready': ready }]"
      role="menu"
      tabindex="-1"
      :aria-label="menuLabels[kind]"
      :style="{ left: `${left}px`, top: `${top}px`, visibility: ready ? 'visible' : 'hidden' }"
      @keydown="onKeydown"
      @contextmenu.prevent
    >
      <button
        v-for="item in items"
        :key="item.id"
        type="button"
        role="menuitem"
        :class="{ 'is-danger': item.danger }"
        :disabled="item.disabled"
        tabindex="-1"
        @click="emit('choose', item.id)"
      >
        {{ item.label }}
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.app-context-menu {
  position: fixed;
  z-index: 200;
  display: grid;
  min-width: 168px;
  max-width: calc(100vw - 16px);
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 5px;
  border: 1px solid var(--skin-border);
  border-radius: 10px;
  background: var(--skin-surface);
  box-shadow: 0 8px 28px var(--skin-shadow-color, #172b4d26);
  color: var(--skin-text);
  transform-origin: top left;
}
.app-context-menu.is-ready {
  animation: context-menu-enter var(--motion-fast, 140ms) var(--motion-ease-enter, cubic-bezier(0.16, 1, 0.3, 1)) both;
}
@keyframes context-menu-enter {
  from {
    opacity: 0;
    transform: translateY(-4px) scale(0.96);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .app-context-menu.is-ready {
    animation: none;
  }
}
.app-context-menu button {
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--text-body);
  padding: 9px 12px;
  text-align: left;
  cursor: pointer;
}
.app-context-menu button:hover:not(:disabled),
.app-context-menu button:focus-visible {
  outline: none;
  background: var(--skin-accent-soft);
  color: var(--skin-accent);
}
.app-context-menu button.is-danger {
  color: var(--skin-danger);
}
.app-context-menu button.is-danger:hover:not(:disabled),
.app-context-menu button.is-danger:focus-visible {
  color: var(--skin-danger);
  background: var(--skin-danger-soft);
}
.app-context-menu button:disabled {
  opacity: 0.45;
  cursor: default;
}
</style>
