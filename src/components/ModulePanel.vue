<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  provide,
  ref,
  shallowRef,
  useId,
  watch,
  type Component,
  type ComputedRef,
  type CSSProperties,
} from 'vue'
import {
  PhCaretCircleDown,
  PhCheck,
  PhCircleNotch,
  PhCornersIn,
  PhCornersOut,
  PhGearSix,
  PhQuestion,
  PhX,
} from '@phosphor-icons/vue'
import ModuleHelpPopover from './ModuleHelpPopover.vue'
import { selectMenuPosition } from '../lib/select'
import type { ModuleToolsMode } from '../lib/useAppearance'
import {
  MODULE_PANEL_HEADER_ACTIONS,
  MODULE_PANEL_TOOLS,
  type PanelHeaderActionItem,
  type PanelToolItem,
} from '../modules/panelTools'
import type { ModuleId } from '../modules/types'

const props = withDefaults(
  defineProps<{
    id: ModuleId
    title: string
    icon: Component
    /** 是否显示关闭模块按钮。 */
    canRemove: boolean
    dragging: boolean
    /** 当前正在操作的模块。 */
    active?: boolean
    /** 当前是否以浮层最大化显示。 */
    maximized?: boolean
    /** 模块是否有自己的设置面板；存在时标题栏显示设置按钮。 */
    hasSettings?: boolean
    /** 使用说明，标题栏的帮助按钮据此展示。 */
    help?: readonly string[]
    /** 悬浮功能按钮显示方式。 */
    moduleToolsMode?: ModuleToolsMode
  }>(),
  { active: false, maximized: false, hasSettings: false, help: () => [], moduleToolsMode: 'header' },
)
const emit = defineEmits<{
  activate: []
  'drag-start': [event: PointerEvent]
  remove: []
  settings: []
  'toggle-maximize': []
}>()

const helpPopover = ref<InstanceType<typeof ModuleHelpPopover>>()
const helpButton = ref<HTMLButtonElement>()

const toolEntries = shallowRef<{ key: symbol; tools: ComputedRef<PanelToolItem[]> }[]>([])
provide(MODULE_PANEL_TOOLS, (key, tools) => {
  toolEntries.value = [...toolEntries.value, { key, tools }]
  return () => {
    toolEntries.value = toolEntries.value.filter((entry) => entry.key !== key)
  }
})
const registeredTools = computed(() => toolEntries.value.at(-1)?.tools.value ?? [])
const showToolsButton = computed(() => props.moduleToolsMode === 'header' && registeredTools.value.length > 0)

const headerActionEntries = shallowRef<{ key: symbol; actions: ComputedRef<PanelHeaderActionItem[]> }[]>([])
provide(MODULE_PANEL_HEADER_ACTIONS, (key, actions) => {
  headerActionEntries.value = [...headerActionEntries.value, { key, actions }]
  return () => {
    headerActionEntries.value = headerActionEntries.value.filter((entry) => entry.key !== key)
  }
})
const registeredHeaderActions = computed(() => headerActionEntries.value.at(-1)?.actions.value ?? [])
const leftHeaderActions = computed(() => registeredHeaderActions.value.filter((action) => action.placement === 'left'))
const rightHeaderActions = computed(() => registeredHeaderActions.value.filter((action) => action.placement !== 'left'))

const toolsOpened = ref(false)
const toolsButton = ref<HTMLButtonElement>()
const toolsMenu = ref<HTMLDivElement>()
const toolsMenuId = useId()
const toolsPlacement = ref('bottom')
const toolsMenuStyle = ref<CSSProperties>({ position: 'fixed', visibility: 'hidden' })

function closeToolsMenu(restoreFocus = false) {
  toolsOpened.value = false
  if (restoreFocus) toolsButton.value?.focus({ preventScroll: true })
}

function positionToolsMenu() {
  if (!toolsOpened.value || !toolsButton.value || !toolsMenu.value) return
  const rect = toolsButton.value.getBoundingClientRect()
  const viewport = { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight }
  const desiredWidth = 220
  const anchor = { top: rect.top, bottom: rect.bottom, left: rect.right - desiredWidth, width: desiredWidth }
  toolsMenu.value.style.width = `${selectMenuPosition(anchor, viewport, 0).width}px`
  const result = selectMenuPosition(anchor, viewport, toolsMenu.value.scrollHeight)
  toolsPlacement.value = result.placement
  toolsMenuStyle.value = {
    position: 'fixed',
    visibility: 'visible',
    left: `${result.left}px`,
    top: `${result.top}px`,
    width: `${result.width}px`,
    maxHeight: `${result.maxHeight}px`,
  }
}

async function openToolsMenu(last = false) {
  if (!showToolsButton.value) return
  toolsMenuStyle.value = { position: 'fixed', visibility: 'hidden' }
  toolsOpened.value = true
  await nextTick()
  if (!toolsOpened.value || !toolsMenu.value) return
  positionToolsMenu()
  await nextTick()
  if (!toolsOpened.value || !toolsMenu.value) return
  const items = Array.from(toolsMenu.value.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
  items[last ? items.length - 1 : 0]?.focus({ preventScroll: true })
}

function toggleToolsMenu() {
  if (toolsOpened.value) closeToolsMenu()
  else void openToolsMenu()
}

function runTool(item: PanelToolItem) {
  if (item.disabled) return
  const anchor = toolsButton.value
  closeToolsMenu()
  item.onClick(anchor)
}

function onToolsTriggerKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    void openToolsMenu(event.key === 'ArrowUp')
  }
}

function onToolsMenuKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeToolsMenu(true)
    return
  }
  if (event.key === 'Tab') {
    closeToolsMenu()
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const items = Array.from(toolsMenu.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
  if (!items.length) return
  const current = items.indexOf(document.activeElement as HTMLButtonElement)
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
  items[next]?.focus({ preventScroll: true })
}

function onOutsideTools(event: Event) {
  const target = event.target
  if (target instanceof Node && !toolsButton.value?.contains(target) && !toolsMenu.value?.contains(target)) {
    closeToolsMenu()
  }
}

function onScrollTools(event: Event) {
  if (!(event.target instanceof Node && toolsMenu.value?.contains(event.target))) {
    closeToolsMenu()
  }
}

watch(toolsOpened, (opened, _prev, onCleanup) => {
  if (!opened) return
  document.addEventListener('pointerdown', onOutsideTools, true)
  document.addEventListener('focusin', onOutsideTools, true)
  window.addEventListener('resize', positionToolsMenu)
  window.addEventListener('scroll', onScrollTools, true)
  onCleanup(() => {
    document.removeEventListener('pointerdown', onOutsideTools, true)
    document.removeEventListener('focusin', onOutsideTools, true)
    window.removeEventListener('resize', positionToolsMenu)
    window.removeEventListener('scroll', onScrollTools, true)
  })
})

watch(showToolsButton, (visible) => {
  if (!visible && toolsOpened.value) closeToolsMenu()
})

onBeforeUnmount(() => {
  closeToolsMenu()
})

function activateFromPointer(event: Event) {
  const panel = event.currentTarget as HTMLElement
  const focused = document.activeElement
  // WebKit 点击按钮或留白不一定转移焦点，不能让旧模块的输入框继续接收打字。
  if (focused instanceof HTMLElement && focused.closest('.module-panel') && !panel.contains(focused)) focused.blur()
  emit('activate')
}
function onPointerDown(event: PointerEvent) {
  if (props.maximized || event.button !== 0 || event.defaultPrevented) return
  const target = event.target
  if (
    !(target instanceof Element) ||
    target.closest(
      '.module-panel-title, .module-panel-subtitle, button, a, input, select, textarea, label, [role="button"], [contenteditable]:not([contenteditable="false"])',
    )
  )
    return
  emit('drag-start', event)
}
function openHelp() {
  helpPopover.value?.toggle()
}
</script>

<template>
  <section
    class="module-panel"
    :class="{ 'is-active': active, 'is-dragging': dragging, 'is-maximized': maximized }"
    :data-module-id="id"
    :role="maximized ? 'dialog' : undefined"
    :aria-modal="maximized ? 'true' : undefined"
    :aria-label="title"
    tabindex="-1"
    @pointerdown.capture="activateFromPointer"
    @click.capture="activateFromPointer"
    @focusin="emit('activate')"
  >
    <header class="module-panel-header" @pointerdown="onPointerDown">
      <div v-if="leftHeaderActions.length" class="module-panel-left-actions">
        <button
          v-for="action in leftHeaderActions"
          :key="action.id"
          type="button"
          class="module-panel-action module-header-custom-action"
          :class="{ 'is-active': action.active, 'is-highlight': action.highlight }"
          :data-header-action-id="action.id"
          :aria-label="action.label"
          :title="action.label"
          :aria-haspopup="action.hasPopup"
          :aria-expanded="action.hasPopup ? !!action.active : undefined"
          :disabled="action.disabled"
          @click="action.onClick($event.currentTarget as HTMLElement)"
        >
          <component :is="action.icon" :size="15" aria-hidden="true" />
        </button>
      </div>
      <div class="module-panel-tab">
        <component :is="icon" class="module-panel-icon" :size="15" aria-hidden="true" />
        <h2 class="module-panel-title">{{ title }}</h2>
        <slot name="subtitle" />
      </div>
      <div class="module-panel-actions">
        <button
          v-for="action in rightHeaderActions"
          :key="action.id"
          type="button"
          class="module-panel-action module-header-custom-action"
          :class="{ 'is-active': action.active, 'is-highlight': action.highlight }"
          :data-header-action-id="action.id"
          :aria-label="action.label"
          :title="action.label"
          :aria-haspopup="action.hasPopup"
          :aria-expanded="action.hasPopup ? !!action.active : undefined"
          :disabled="action.disabled"
          @click="action.onClick($event.currentTarget as HTMLElement)"
        >
          <component :is="action.icon" :size="15" aria-hidden="true" />
        </button>
        <button
          v-if="showToolsButton"
          ref="toolsButton"
          type="button"
          class="module-panel-action module-tools-button"
          :class="{ 'is-active': toolsOpened }"
          :aria-label="`打开「${title}」功能菜单`"
          :title="toolsOpened ? undefined : '功能菜单'"
          aria-haspopup="menu"
          :aria-expanded="toolsOpened"
          :aria-controls="toolsOpened ? toolsMenuId : undefined"
          @click="toggleToolsMenu"
          @keydown="onToolsTriggerKeydown"
        >
          <PhCaretCircleDown :size="15" aria-hidden="true" />
        </button>
        <button
          v-if="hasSettings"
          type="button"
          class="module-panel-action module-settings-button"
          :aria-label="`打开「${title}」设置`"
          title="模块设置"
          @click="emit('settings')"
        >
          <PhGearSix :size="15" aria-hidden="true" />
        </button>
        <button
          v-if="help.length"
          ref="helpButton"
          type="button"
          class="module-panel-action module-help-button"
          :aria-label="`查看「${title}」使用说明`"
          :title="helpPopover?.opened ? undefined : '使用说明'"
          aria-haspopup="dialog"
          :aria-expanded="helpPopover?.opened ?? false"
          :aria-controls="helpPopover?.opened ? helpPopover.id : undefined"
          @click="openHelp"
        >
          <PhQuestion :size="15" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="module-panel-action module-maximize-button"
          :aria-label="maximized ? `还原「${title}」模块大小` : `放大「${title}」模块`"
          :title="maximized ? '还原模块大小（Esc）' : '放大到整个窗口（Esc 退出）'"
          @click="emit('toggle-maximize')"
        >
          <PhCornersIn v-if="maximized" :size="15" aria-hidden="true" />
          <PhCornersOut v-else :size="15" aria-hidden="true" />
        </button>
        <button
          v-if="canRemove"
          type="button"
          class="module-panel-action module-panel-remove"
          :aria-label="`从首页移除「${title}」模块`"
          title="移除模块"
          @click="emit('remove')"
        >
          <PhX :size="15" aria-hidden="true" />
        </button>
      </div>
    </header>
    <div class="module-panel-body">
      <slot />
    </div>
    <ModuleHelpPopover ref="helpPopover" :title="title" :help="help" :anchor="helpButton" />
    <Teleport to="body">
      <Transition name="select-popover">
        <div
          v-if="toolsOpened && showToolsButton"
          :id="toolsMenuId"
          ref="toolsMenu"
          class="module-tools-menu"
          role="menu"
          :aria-label="`「${title}」功能菜单`"
          :data-placement="toolsPlacement"
          :style="toolsMenuStyle"
          @keydown="onToolsMenuKeydown"
        >
          <template v-for="item in registeredTools" :key="item.id">
            <hr v-if="item.separatorBefore" class="module-tools-separator" />
            <button
              type="button"
              class="module-tools-option"
              :class="{ 'is-active': item.active, 'is-loading': item.loading }"
              role="menuitem"
              :aria-haspopup="item.hasPopup"
              :disabled="item.disabled"
              @click="runTool(item)"
            >
              <PhCircleNotch v-if="item.loading" class="spin" :size="15" aria-hidden="true" />
              <component :is="item.icon" v-else :size="15" aria-hidden="true" />
              <span class="module-tools-option-label">{{ item.label }}</span>
              <span v-if="item.badge" class="module-tools-option-badge">{{ item.badge }}</span>
              <PhCheck v-else-if="item.active" class="module-tools-option-check" :size="14" aria-hidden="true" />
            </button>
          </template>
        </div>
      </Transition>
    </Teleport>
  </section>
</template>
