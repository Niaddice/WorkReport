<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { PhCaretDown, PhCaretUp, PhCircleNotch, PhStack, PhTrash } from '@phosphor-icons/vue'
import {
  formatScopeDatesLabel,
  formatSummaryModeLabel,
  formatSummaryRange,
  formatSummaryTimestamp,
  type SummaryRecord,
} from '../lib/summary'

const props = withDefaults(
  defineProps<{
    open: boolean
    scopeDates: string[]
    records: SummaryRecord[]
    currentRecordId: string | null
    loading: boolean
    deletingId?: string | null
    disabled?: boolean
    selectionDisabled?: boolean
  }>(),
  {
    deletingId: null,
    disabled: false,
    selectionDisabled: false,
  },
)

const emit = defineEmits<{
  open: []
  close: []
  toggle: []
  select: [record: SummaryRecord]
  delete: [record: SummaryRecord]
}>()

const dockElement = ref<HTMLElement>()
const barButton = ref<HTMLButtonElement>()
const drawerPanel = ref<HTMLElement>()
const confirmDeleteId = ref<string | null>(null)
const leaving = ref(false)
const animating = ref(false)
const resizing = ref(false)

const DRAWER_HEIGHT_STORAGE_KEY = 'workreport:summary-drawer-height'
const MIN_DRAWER_HEIGHT = 120
const MIN_TOP_PANEL_HEIGHT = 110
const DEFAULT_MAX_DRAWER_HEIGHT = 520

function loadSavedHeight(): number | null {
  try {
    const raw = globalThis.localStorage?.getItem(DRAWER_HEIGHT_STORAGE_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed >= MIN_DRAWER_HEIGHT ? Math.round(parsed) : null
  } catch {
    return null
  }
}

function saveDrawerHeight(height: number | null) {
  try {
    if (height === null) globalThis.localStorage?.removeItem(DRAWER_HEIGHT_STORAGE_KEY)
    else globalThis.localStorage?.setItem(DRAWER_HEIGHT_STORAGE_KEY, String(Math.round(height)))
  } catch {
    // ignore storage errors
  }
}

const customHeight = ref<number | null>(loadSavedHeight())

const OPEN_DURATION_MS = 260
const CLOSE_DURATION_MS = 220
const OPEN_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'
const CLOSE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

let activeMotion: { animations: Animation[]; timer?: ReturnType<typeof setTimeout> } | null = null
let motionRevision = 0
let capturedDockHeight: number | null = null
let cachedBarHeight = 44

function supportsMotion(element: Element | null | undefined): element is HTMLElement {
  if (!element || typeof (element as HTMLElement).animate !== 'function') return false
  return !element.ownerDocument?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
}

function measureHeight(element: Element | null | undefined): number {
  const height = element?.getBoundingClientRect?.().height
  return typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : 0
}

function clampDrawerHeight(rawHeight: number): number {
  const parentHeight = measureHeight(dockElement.value?.parentElement)
  const maxHeight =
    parentHeight > MIN_DRAWER_HEIGHT + MIN_TOP_PANEL_HEIGHT
      ? Math.max(MIN_DRAWER_HEIGHT, Math.round(parentHeight - MIN_TOP_PANEL_HEIGHT))
      : DEFAULT_MAX_DRAWER_HEIGHT
  return Math.min(maxHeight, Math.max(MIN_DRAWER_HEIGHT, Math.round(rawHeight)))
}

const dockStyle = computed(() => {
  if (!(props.open || leaving.value) || animating.value || customHeight.value === null) return undefined
  return { height: `${clampDrawerHeight(customHeight.value)}px` }
})

function cancelActiveMotion(preserveDockHeight: boolean) {
  motionRevision += 1
  if (preserveDockHeight && dockElement.value) {
    const current = measureHeight(dockElement.value)
    if (current > 0) capturedDockHeight = current
  }
  if (!activeMotion) return
  const current = activeMotion
  activeMotion = null
  clearTimeout(current.timer)
  current.animations.forEach((animation) => animation.cancel())
  animating.value = false
}

function runDrawerMotion(el: Element, opening: boolean, done: () => void) {
  const dock = dockElement.value
  const drawer = el as HTMLElement
  if (!dock || !supportsMotion(dock) || !supportsMotion(drawer)) {
    if (!opening) leaving.value = false
    capturedDockHeight = null
    animating.value = false
    done()
    return
  }

  cancelActiveMotion(false)
  const revision = motionRevision
  const fallbackBarHeight = measureHeight(barButton.value) || cachedBarHeight
  if (fallbackBarHeight > 0) cachedBarHeight = fallbackBarHeight

  let startHeight: number
  let endHeight: number
  if (opening) {
    startHeight = capturedDockHeight ?? cachedBarHeight
    endHeight = measureHeight(dock)
  } else {
    startHeight = capturedDockHeight ?? measureHeight(dock)
    endHeight = fallbackBarHeight
  }
  capturedDockHeight = null

  if (startHeight <= 0 || endHeight <= 0 || Math.abs(endHeight - startHeight) < 2) {
    if (!opening) leaving.value = false
    animating.value = false
    done()
    return
  }

  animating.value = true
  const duration = opening ? OPEN_DURATION_MS : CLOSE_DURATION_MS
  const easing = opening ? OPEN_EASING : CLOSE_EASING
  const state: NonNullable<typeof activeMotion> = { animations: [] }
  activeMotion = state

  const finish = () => {
    if (motionRevision !== revision || activeMotion !== state) return
    activeMotion = null
    clearTimeout(state.timer)
    if (!opening) leaving.value = false
    animating.value = false
    done()
    void nextTick(() => {
      if (motionRevision !== revision) return
      state.animations.forEach((animation) => animation.cancel())
    })
  }

  state.animations.push(
    dock.animate([{ height: `${startHeight}px` }, { height: `${endHeight}px` }], {
      duration,
      easing,
      fill: 'both',
    }),
  )
  state.animations.push(
    drawer.animate(
      opening
        ? [
            { transform: 'translate3d(0, 14px, 0)', opacity: 0.2 },
            { transform: 'translate3d(0, 0, 0)', opacity: 1 },
          ]
        : [
            { transform: 'translate3d(0, 0, 0)', opacity: 1 },
            { transform: 'translate3d(0, 14px, 0)', opacity: 0 },
          ],
      {
        duration: opening ? OPEN_DURATION_MS : 190,
        easing: opening ? OPEN_EASING : 'cubic-bezier(0.32, 0, 0.24, 1)',
        fill: 'both',
      },
    ),
  )

  state.timer = setTimeout(finish, duration + 60)
  void Promise.allSettled(state.animations.map((animation) => animation.finished)).then(finish)
}

function onDrawerEnter(el: Element, done: () => void) {
  runDrawerMotion(el, true, done)
}

function onDrawerLeave(el: Element, done: () => void) {
  runDrawerMotion(el, false, done)
}

const scopeLabel = computed(() => formatScopeDatesLabel(props.scopeDates))
const compactScopeLabel = computed(() => {
  let minDate = ''
  let maxDate = ''
  for (const d of props.scopeDates) {
    if (!/^\d{8}$/.test(d)) continue
    if (!minDate || d < minDate) minDate = d
    if (!maxDate || d > maxDate) maxDate = d
  }
  if (!minDate) return ''
  return formatSummaryRange({ startDate: minDate, endDate: maxDate })
})
const drawerItems = computed(() =>
  props.records.map((record) => ({
    record,
    rangeLabel: formatSummaryRange(record),
    daysCount: record.dates.length,
    modeLabel: formatSummaryModeLabel(record),
    timestampLabel: formatSummaryTimestamp(record.updatedAt || record.createdAt),
  })),
)

let dragState:
  | { mode: 'open'; startY: number; triggered: boolean }
  | { mode: 'resize'; startY: number; startHeight: number; moved: boolean }
  | null = null
let suppressClickTimer: ReturnType<typeof setTimeout> | undefined
let suppressNextClick = false

function clearDragListeners() {
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerCancel)
}

function finishDrag(persist = false) {
  const wasResize = dragState?.mode === 'resize'
  const moved = dragState?.mode === 'resize' && dragState.moved
  dragState = null
  resizing.value = false
  clearDragListeners()
  if (wasResize && moved && persist && customHeight.value !== null) {
    saveDrawerHeight(customHeight.value)
  }
}

function suppressClickOnce() {
  suppressNextClick = true
  clearTimeout(suppressClickTimer)
  suppressClickTimer = setTimeout(() => {
    suppressNextClick = false
  }, 50)
}

function onWindowPointerMove(event: PointerEvent) {
  if (!dragState) return
  if (dragState.mode === 'open') {
    if (dragState.triggered) return
    const deltaY = event.clientY - dragState.startY
    if (deltaY <= -18) {
      dragState.triggered = true
      suppressClickOnce()
      emit('open')
      finishDrag()
    }
    return
  }
  const deltaY = dragState.startY - event.clientY
  if (!dragState.moved && Math.abs(deltaY) < 2) return
  dragState.moved = true
  customHeight.value = clampDrawerHeight(dragState.startHeight + deltaY)
}

function onWindowPointerUp() {
  finishDrag(true)
}

function onWindowPointerCancel() {
  finishDrag(true)
}

function startBarOpenDrag(event: PointerEvent) {
  if (event.button !== 0 || props.disabled) return
  finishDrag()
  dragState = { mode: 'open', startY: event.clientY, triggered: false }
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerCancel)
}

function startResizeDrag(event: PointerEvent) {
  if (event.button !== 0 || props.disabled || !props.open) return
  event.preventDefault()
  cancelActiveMotion(false)
  finishDrag()
  const measured = measureHeight(dockElement.value)
  const startHeight = measured > 0 ? measured : clampDrawerHeight(customHeight.value ?? 240)
  resizing.value = true
  dragState = { mode: 'resize', startY: event.clientY, startHeight, moved: false }
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerCancel)
}

function resetDrawerHeight() {
  if (props.disabled) return
  customHeight.value = null
  saveDrawerHeight(null)
}

function onResizeKeydown(event: KeyboardEvent) {
  if (props.disabled || !props.open) return
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    const current = measureHeight(dockElement.value) || customHeight.value || 240
    const next = clampDrawerHeight(current + (event.key === 'ArrowUp' ? 20 : -20))
    customHeight.value = next
    saveDrawerHeight(next)
  } else if (event.key === 'Home' || event.key === 'Enter') {
    event.preventDefault()
    resetDrawerHeight()
  }
}

function onBarPointerDown(event: PointerEvent) {
  if (props.open) return
  startBarOpenDrag(event)
}

function onHeaderDoubleClick(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest('button')) return
  resetDrawerHeight()
}

function onDrawerHeaderPointerDown(event: PointerEvent) {
  if (event.target instanceof Element && event.target.closest('button')) return
  startResizeDrag(event)
}

function onBarClick() {
  if (suppressNextClick) {
    suppressNextClick = false
    return
  }
  if (props.disabled) return
  emit('toggle')
}

function closeFromEscape() {
  emit('close')
  void nextTick(() => barButton.value?.focus({ preventScroll: true }))
}

function selectRecord(record: SummaryRecord) {
  if (props.disabled || props.selectionDisabled) return
  confirmDeleteId.value = null
  emit('select', record)
}

function confirmDelete(record: SummaryRecord) {
  if (props.disabled || props.deletingId === record.id) return
  confirmDeleteId.value = null
  emit('delete', record)
}

watch(
  () => props.open,
  (open, prevOpen) => {
    if (prevOpen !== undefined && open !== prevOpen) {
      const dock = dockElement.value
      const currentDock = measureHeight(dock)
      if (!open) {
        if (currentDock > 0) capturedDockHeight = currentDock
        cancelActiveMotion(false)
        if (supportsMotion(dock)) leaving.value = true
      } else {
        const barHeight = measureHeight(barButton.value)
        if (barHeight > 0) cachedBarHeight = barHeight
        if (currentDock > 0) capturedDockHeight = currentDock
        cancelActiveMotion(false)
        leaving.value = false
      }
    }
    if (!open) {
      finishDrag(true)
      confirmDeleteId.value = null
      return
    }
    void nextTick(() => {
      drawerPanel.value?.focus({ preventScroll: true })
    })
  },
  { flush: 'pre' },
)

watch(
  () => props.scopeDates.join(','),
  () => {
    confirmDeleteId.value = null
  },
)

onBeforeUnmount(() => {
  cancelActiveMotion(false)
  finishDrag()
  clearTimeout(suppressClickTimer)
})
</script>

<template>
  <div
    ref="dockElement"
    class="summary-drawer-dock"
    :class="{
      'is-open': open || leaving,
      'has-custom-height': (open || leaving) && customHeight !== null,
      'is-animating': animating,
      'is-resizing': resizing,
    }"
    :style="dockStyle"
  >
    <button
      v-if="!open"
      ref="barButton"
      type="button"
      class="summary-drawer-bar"
      :class="{ 'is-leaving-underlay': leaving }"
      :aria-expanded="false"
      :aria-hidden="leaving ? 'true' : undefined"
      :tabindex="leaving ? -1 : undefined"
      aria-controls="summary-intersecting-drawer"
      title="上滑或点击展开与选择日有交集的总结"
      :disabled="disabled"
      @pointerdown="onBarPointerDown"
      @click="onBarClick"
    >
      <span class="summary-drawer-grip" aria-hidden="true"></span>
      <div class="summary-drawer-bar-row">
        <div class="summary-drawer-bar-left">
          <PhStack :size="14" aria-hidden="true" />
          <span class="summary-drawer-bar-title">选择日有交集的总结</span>
          <span class="summary-drawer-count" :class="{ 'is-empty': !records.length }">
            <PhCircleNotch v-if="loading" class="spin" :size="11" aria-hidden="true" />
            <template v-else>{{ records.length }}</template>
          </span>
        </div>
        <div class="summary-drawer-bar-right">
          <span v-if="compactScopeLabel" class="summary-drawer-scope-hint">{{ compactScopeLabel }}</span>
          <PhCaretUp class="summary-drawer-chevron" :size="14" aria-hidden="true" />
        </div>
      </div>
    </button>

    <Transition :css="false" @enter="onDrawerEnter" @leave="onDrawerLeave">
      <section
        v-if="open"
        id="summary-intersecting-drawer"
        ref="drawerPanel"
        class="summary-drawer"
        role="region"
        aria-label="选择日有交集的总结"
        tabindex="-1"
        @keydown.escape.stop="closeFromEscape"
      >
        <div
          class="summary-drawer-resize-handle"
          role="separator"
          aria-orientation="horizontal"
          aria-label="拖动调整总结抽屉高度"
          :aria-valuemin="MIN_DRAWER_HEIGHT"
          :aria-valuenow="customHeight ?? undefined"
          title="上下拖动调整高度，双击恢复默认高度"
          tabindex="0"
          @pointerdown="startResizeDrag"
          @dblclick="resetDrawerHeight"
          @keydown="onResizeKeydown"
        ></div>
        <header
          class="summary-drawer-header"
          title="上下拖动调整高度，双击恢复默认高度"
          @pointerdown="onDrawerHeaderPointerDown"
          @dblclick="onHeaderDoubleClick"
        >
          <span class="summary-drawer-grip" aria-hidden="true"></span>
          <div class="summary-drawer-header-row">
            <div class="summary-drawer-heading">
              <PhStack :size="15" aria-hidden="true" />
              <h3>选择日有交集的总结</h3>
              <span class="summary-drawer-count" :class="{ 'is-empty': !records.length }">{{ records.length }}</span>
              <span class="summary-drawer-scope-badge">{{ scopeLabel }}</span>
            </div>
            <button
              type="button"
              class="summary-drawer-close"
              aria-label="收起抽屉"
              title="收起抽屉"
              @click="emit('close')"
            >
              <PhCaretDown :size="15" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div class="summary-drawer-body" :aria-busy="loading">
          <p v-if="loading && !records.length" class="summary-drawer-state">
            <PhCircleNotch class="spin" :size="14" aria-hidden="true" />
            <span>正在查找有交集的总结…</span>
          </p>
          <div v-else-if="!records.length" class="summary-drawer-empty">
            <p class="summary-drawer-empty-title">暂无与 {{ scopeLabel }} 有交集的总结</p>
            <p class="summary-drawer-empty-hint">使用「AI 总结」或「直接总结」保存后，相关总结会展示在这里。</p>
          </div>
          <ul v-else class="summary-drawer-list">
            <li
              v-for="entry in drawerItems"
              :key="entry.record.id"
              class="summary-drawer-item"
              :class="{ 'is-active': entry.record.id === currentRecordId }"
            >
              <button
                type="button"
                class="summary-drawer-item-main"
                :disabled="disabled || selectionDisabled"
                :aria-current="entry.record.id === currentRecordId ? 'true' : undefined"
                @click="selectRecord(entry.record)"
              >
                <div class="summary-drawer-item-top">
                  <div class="summary-drawer-item-title">
                    <span class="summary-drawer-item-range">{{ entry.rangeLabel }}</span>
                    <span v-if="entry.daysCount" class="summary-drawer-item-days">{{ entry.daysCount }} 天</span>
                  </div>
                  <div class="summary-drawer-item-badges">
                    <span v-if="entry.record.id === currentRecordId" class="summary-drawer-badge is-current">当前</span>
                    <span class="summary-drawer-badge">{{ entry.modeLabel }}</span>
                  </div>
                </div>
                <div class="summary-drawer-item-meta">
                  <time>{{ entry.timestampLabel }}</time>
                </div>
              </button>
              <div class="summary-drawer-item-actions">
                <template v-if="confirmDeleteId === entry.record.id">
                  <button
                    type="button"
                    class="summary-drawer-delete-confirm"
                    :disabled="deletingId === entry.record.id || disabled"
                    @click.stop="confirmDelete(entry.record)"
                  >
                    {{ deletingId === entry.record.id ? '删除中…' : '确认' }}
                  </button>
                  <button
                    type="button"
                    class="summary-drawer-delete-cancel"
                    :disabled="deletingId === entry.record.id"
                    @click.stop="confirmDeleteId = null"
                  >
                    取消
                  </button>
                </template>
                <button
                  v-else
                  type="button"
                  class="summary-drawer-delete-btn"
                  :disabled="deletingId === entry.record.id || disabled"
                  :aria-label="`删除 ${entry.rangeLabel} 的总结`"
                  title="删除该总结"
                  @click.stop="confirmDeleteId = entry.record.id"
                >
                  <PhTrash :size="14" aria-hidden="true" />
                </button>
              </div>
            </li>
          </ul>
        </div>
      </section>
    </Transition>
  </div>
</template>
