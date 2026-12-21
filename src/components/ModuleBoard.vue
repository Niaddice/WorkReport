<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ModulePanel from './ModulePanel.vue'
import { createSurfaceMotion } from '../lib/surfaceMotion'
import type { WindowMotionRect } from '../lib/windowMotion'
import type { ModuleToolsMode } from '../lib/useAppearance'
import { moduleById } from '../modules/registry'
import {
  clampSplitRatio,
  dropPreviewRect,
  dropSideForPoint,
  findDropSlot,
  flattenLayout,
  layoutGeometry,
  resizeLayoutLocally,
} from '../modules/layout'
import type { DropSide, Layout, LayoutGutter, LayoutMetrics, LayoutSlot, ModuleId, Rect } from '../modules/types'

const props = defineProps<{
  layout: Layout
  moduleToolsMode?: ModuleToolsMode
}>()
const emit = defineEmits<{
  remove: [id: ModuleId]
  settings: [id: ModuleId]
  split: [dragged: ModuleId, target: ModuleId, side: DropSide]
  insert: [dragged: ModuleId, path: number[]]
  edge: [dragged: ModuleId, side: 'left' | 'right']
  resize: [path: number[], ratio: number, metrics: LayoutMetrics]
}>()

/** 挂载前使用默认 6px 的工具窗口间距，挂载后读取 CSS 实际像素间距。 */
const boardGap = ref(6)
/** 拖放到模块板最左 / 最右边缘的命中条带宽度。 */
const EDGE_BAND = 40
const board = ref<HTMLElement>()
const boardSize = ref({ width: 0, height: 0 })
const resizeMetrics = computed(() => ({ ...boardSize.value, gap: boardGap.value }))
/** 拖动分栏间隙时只在本组件内预览新布局，松手后才写回。 */
const previewLayout = ref<Layout | null>(null)
const activeLayout = computed(() => previewLayout.value ?? props.layout)
const items = computed(() => flattenLayout(activeLayout.value))
const geometry = computed(() =>
  layoutGeometry(activeLayout.value, boardSize.value.width, boardSize.value.height, boardGap.value),
)
const slots = computed(() => geometry.value.slots)
const gutters = computed(() => geometry.value.gutters)
const layoutSignature = computed(() => JSON.stringify(props.layout))
const announcement = ref('')
/** 当前操作的模块，仅记录本次工作空间会话，不写入布局设置。 */
const activeModule = ref<ModuleId | null>(null)

interface DragState {
  id: ModuleId
  pointerId: number
  title: string
}
type DropTarget =
  | { kind: 'module'; slot: LayoutSlot; side: DropSide }
  | { kind: 'gutter'; gutter: LayoutGutter }
  | { kind: 'edge'; side: 'left' | 'right' }
interface GutterDrag {
  pointerId: number
  path: number[]
  direction: 'row' | 'column'
  parent: Rect
  ratio: number
}
const drag = ref<DragState | null>(null)
const gutterDrag = ref<GutterDrag | null>(null)
/** 浮层最大化的模块 id；只影响当前视图，不写入工作空间布局。 */
const maximized = ref<ModuleId | null>(null)
const pointer = ref({ x: 0, y: 0 })
const dropTarget = ref<DropTarget | null>(null)
let pending: { id: ModuleId; pointerId: number; x: number; y: number } | null = null

const draggedTitle = computed(() => drag.value?.title ?? '')
const moduleDropTarget = computed(() => (dropTarget.value?.kind === 'module' ? dropTarget.value : null))
const gutterDropTarget = computed(() => (dropTarget.value?.kind === 'gutter' ? dropTarget.value : null))
const edgeDropTarget = computed(() => (dropTarget.value?.kind === 'edge' ? dropTarget.value : null))
const dropPreviewStyle = computed(() => {
  const target = moduleDropTarget.value
  if (!target) return { display: 'none' }
  const rect = dropPreviewRect(target.slot, target.side)
  return {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  }
})
const dropLabel = computed(() => {
  const side = moduleDropTarget.value?.side
  if (side === 'left') return '左侧分栏'
  if (side === 'right') return '右侧分栏'
  if (side === 'top') return '上方分栏'
  if (side === 'bottom') return '下方分栏'
  return ''
})
const insertPreviewStyle = computed(() => {
  const target = gutterDropTarget.value
  if (!target) return { display: 'none' }
  const gutter = target.gutter
  if (gutter.direction === 'row') {
    return {
      left: `${gutter.left + gutter.width / 2 - 9}px`,
      top: `${gutter.top}px`,
      width: '18px',
      height: `${gutter.height}px`,
    }
  }
  return {
    left: `${gutter.left}px`,
    top: `${gutter.top + gutter.height / 2 - 9}px`,
    width: `${gutter.width}px`,
    height: '18px',
  }
})
const edgePreviewStyle = computed(() => {
  const target = edgeDropTarget.value
  if (!target) return { display: 'none' }
  const width = boardSize.value.width
  const height = boardSize.value.height
  if (target.side === 'left') {
    return { left: '0px', top: '0px', width: `${EDGE_BAND}px`, height: `${height}px` }
  }
  return { left: `${width - EDGE_BAND}px`, top: '0px', width: `${EDGE_BAND}px`, height: `${height}px` }
})
const edgeDropLabel = computed(() => {
  const side = edgeDropTarget.value?.side
  return side === 'left' ? '放到最左' : side === 'right' ? '放到最右' : ''
})
const ghostStyle = computed(() => ({
  left: `${pointer.value.x + 16}px`,
  top: `${pointer.value.y + 12}px`,
}))

function panelElement(id: ModuleId): HTMLElement | null {
  return board.value?.querySelector<HTMLElement>(`[data-module-id="${id}"]`) ?? null
}
function backdropElement(): HTMLElement | null {
  return board.value?.querySelector<HTMLElement>('.module-maximize-backdrop') ?? null
}
function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}
function slotStyle(slot: LayoutSlot) {
  return {
    left: `${slot.left}px`,
    top: `${slot.top}px`,
    width: `${slot.width}px`,
    height: `${slot.height}px`,
  }
}
function gutterStyle(gutter: LayoutGutter) {
  return {
    left: `${gutter.left}px`,
    top: `${gutter.top}px`,
    width: `${gutter.width}px`,
    height: `${gutter.height}px`,
  }
}
function gutterLabel(gutter: LayoutGutter) {
  return gutter.direction === 'row' ? '左右拖动调整两侧模块宽度' : '上下拖动调整两侧模块高度'
}

const layoutAnimations = new Set<Animation>()
function capturePanelRects(): Map<ModuleId, DOMRect> {
  const rects = new Map<ModuleId, DOMRect>()
  for (const placement of items.value) {
    const panel = panelElement(placement.id)
    if (panel) rects.set(placement.id, panel.getBoundingClientRect())
  }
  return rects
}
function cancelLayoutAnimations() {
  for (const animation of layoutAnimations) animation.cancel()
  layoutAnimations.clear()
}
/** 布局树变化（分栏、增删、比例提交）后让模块从旧矩形平滑过渡到新矩形。 */
async function animateLayoutChange(previous: Map<ModuleId, DOMRect>, immediate = false, duration = 260) {
  if (!immediate) await nextTick()
  cancelLayoutAnimations()
  if (!previous.size || prefersReducedMotion()) return
  for (const [id, oldRect] of previous) {
    const panel = panelElement(id)
    if (!panel || typeof panel.animate !== 'function') continue
    const nextRect = panel.getBoundingClientRect()
    if (!oldRect.width || !oldRect.height || !nextRect.width || !nextRect.height) continue
    if (
      Math.abs(oldRect.width - nextRect.width) < 1 &&
      Math.abs(oldRect.height - nextRect.height) < 1 &&
      Math.abs(oldRect.left - nextRect.left) < 1 &&
      Math.abs(oldRect.top - nextRect.top) < 1
    )
      continue
    const animation = panel.animate(
      [
        {
          transformOrigin: 'top left',
          transform: `translate(${oldRect.left - nextRect.left}px, ${oldRect.top - nextRect.top}px) scale(${
            oldRect.width / nextRect.width
          }, ${oldRect.height / nextRect.height})`,
        },
        { transformOrigin: 'top left', transform: 'translate(0px, 0px) scale(1, 1)' },
      ],
      { duration, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'none' },
    )
    layoutAnimations.add(animation)
    animation.finished.catch(() => {}).finally(() => layoutAnimations.delete(animation))
  }
}
/** 右侧功能栏添加/定位模块时，聚焦模块外壳，不进入内容编辑。 */
function revealModule(id: ModuleId, options: { focus?: boolean } = {}) {
  if (maximized.value && maximized.value !== id) void restoreMaximized(true)
  if (options.focus === false) return
  activateModule(id)
  panelElement(id)?.focus({ preventScroll: true })
}
function activateModule(id: ModuleId) {
  if (maximized.value && maximized.value !== id) return
  if (items.value.some((item) => item.id === id)) activeModule.value = id
}
function resetActiveModule() {
  activeModule.value = items.value.find((item) => item.id === 'editor')?.id ?? items.value[0]?.id ?? null
}
function getModuleRect(id: ModuleId): DOMRect | null {
  const rect = panelElement(id)?.getBoundingClientRect()
  return rect && rect.width > 0 && rect.height > 0 ? rect : null
}
function getSettingsRect(id: ModuleId): DOMRect | null {
  return panelElement(id)?.querySelector('.module-settings-button')?.getBoundingClientRect() ?? null
}
defineExpose({ reveal: revealModule, getModuleRect, getSettingsRect })

/** 窗口尺寸变化时，从当前画面矩形平滑缩放到新的布局矩形。 */
function animateBoardResize(previous: Map<ModuleId, DOMRect>) {
  void animateLayoutChange(previous, false, 160)
}

watch(
  layoutSignature,
  () => {
    // 父级布局已经更新，结束拖动间隙时的本地预览，避免下一帧闪回旧布局。
    previewLayout.value = null
    // flush: 'pre' 时 DOM 仍是旧布局，先记录旧外框，再等新布局渲染后做 FLIP。
    void animateLayoutChange(capturePanelRects())
  },
  { flush: 'pre' },
)

// ===== 模块拖放：拖到其他模块上生成左右/上下分栏 =====
function beginDrag(id: ModuleId, event: PointerEvent) {
  const definition = moduleById(id)
  drag.value = { id, pointerId: event.pointerId, title: definition.title }
  pointer.value = { x: event.clientX, y: event.clientY }
  dropTarget.value = null
  document.body.classList.add('is-module-dragging')
  announcement.value = `正在移动「${definition.title}」模块，放到其他模块上可分栏，Esc 取消。`
}
function finishDrag() {
  drag.value = null
  pending = null
  dropTarget.value = null
  document.body.classList.remove('is-module-dragging')
}
function cancelDrag(event?: PointerEvent) {
  if (event && drag.value && event.pointerId !== drag.value.pointerId) return
  if (event && !drag.value && pending && event.pointerId !== pending.pointerId) return
  if (!drag.value) {
    pending = null
    return
  }
  const title = drag.value.title
  finishDrag()
  announcement.value = `已取消移动「${title}」模块。`
  if (gutterDrag.value) cancelGutterDrag()
}
function updateDropTarget(event: PointerEvent) {
  const state = drag.value
  const element = board.value
  if (!state || !element) return
  const rect = element.getBoundingClientRect()
  const x = event.clientX - rect.left
  const y = event.clientY - rect.top
  // 页面最左 / 最右边缘：把模块放到整行最左或最右一列。
  if (x <= EDGE_BAND) {
    dropTarget.value = { kind: 'edge', side: 'left' }
    return
  }
  if (x >= rect.width - EDGE_BAND) {
    dropTarget.value = { kind: 'edge', side: 'right' }
    return
  }
  // 插入模块时向间隙两侧各扩 3px，方便命中较窄的间隙。
  const gutter = gutters.value.find(
    (item) =>
      x >= item.left - 3 && x <= item.left + item.width + 3 && y >= item.top - 3 && y <= item.top + item.height + 3,
  )
  if (gutter) {
    dropTarget.value = { kind: 'gutter', gutter }
    return
  }
  const slot = findDropSlot(slots.value, x, y, state.id)
  dropTarget.value = slot ? { kind: 'module', slot, side: dropSideForPoint(slot, x, y) } : null
}
function onDragMove(event: PointerEvent) {
  if (gutterDrag.value) return
  if (pending) {
    if (event.pointerId !== pending.pointerId) return
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      pending = null
      return
    }
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < 4) return
    beginDrag(pending.id, event)
    if (!drag.value) {
      pending = null
      return
    }
    pending = null
  }
  const state = drag.value
  if (!state) return
  if (event.pointerId !== state.pointerId) return
  if (event.pointerType === 'mouse' && event.buttons === 0) {
    finishDrag()
    return
  }
  pointer.value = { x: event.clientX, y: event.clientY }
  updateDropTarget(event)
}
function onDragEnd(event?: PointerEvent) {
  if (gutterDrag.value) return
  if (pending) {
    if (!event || event.pointerId === pending.pointerId) pending = null
    return
  }
  const state = drag.value
  if (!state) return
  if (event && event.pointerId !== state.pointerId) return
  const element = board.value
  const rect = element?.getBoundingClientRect()
  const outside =
    !rect ||
    pointer.value.x < rect.left - 60 ||
    pointer.value.x > rect.right + 60 ||
    pointer.value.y < rect.top - 60 ||
    pointer.value.y > rect.bottom + 60
  const target = outside ? null : dropTarget.value
  finishDrag()
  if (outside) {
    announcement.value = `已取消移动「${state.title}」模块。`
    return
  }
  if (!target || (target.kind === 'module' && target.slot.id === state.id)) {
    announcement.value = '未放入其他模块，布局未改变。'
    return
  }
  if (target.kind === 'edge') {
    emit('edge', state.id, target.side)
    announcement.value =
      target.side === 'left' ? `已将「${state.title}」移到最左侧。` : `已将「${state.title}」移到最右侧。`
    return
  }
  if (target.kind === 'gutter') {
    emit('insert', state.id, [...target.gutter.path])
    announcement.value = `已将「${state.title}」插入到两个模块之间。`
    return
  }
  emit('split', state.id, target.slot.id, target.side)
  const targetTitle = moduleById(target.slot.id).title
  const label =
    target.side === 'left' ? '左侧' : target.side === 'right' ? '右侧' : target.side === 'top' ? '上方' : '下方'
  announcement.value = `已将「${state.title}」放到「${targetTitle}」${label}，形成分栏。`
}
function startDrag(id: ModuleId, event: PointerEvent) {
  if (drag.value || gutterDrag.value) return
  event.preventDefault()
  const target = event.currentTarget
  if (target instanceof HTMLElement && typeof target.setPointerCapture === 'function') {
    try {
      target.setPointerCapture(event.pointerId)
    } catch {
      /* 某些 WebView/测试环境不支持指针捕获，仍可依赖 window 事件。 */
    }
  }
  pending = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY }
}

// ===== 分栏间隙拖动：调整左右/上下比例 =====
function startGutterDrag(event: PointerEvent, gutter: LayoutGutter) {
  if (drag.value || gutterDrag.value) return
  event.preventDefault()
  event.stopPropagation()
  if (event.target instanceof HTMLElement) {
    try {
      event.target.setPointerCapture(event.pointerId)
    } catch {
      /* 忽略不支持指针捕获的环境 */
    }
  }
  previewLayout.value = null
  gutterDrag.value = {
    pointerId: event.pointerId,
    path: [...gutter.path],
    direction: gutter.direction,
    parent: { ...gutter.parent },
    ratio: gutter.ratio,
  }
  document.body.classList.add('is-module-resizing')
  announcement.value = gutter.direction === 'row' ? '正在调整左右分栏比例。' : '正在调整上下分栏比例。'
}
function onGutterMove(event: PointerEvent) {
  const state = gutterDrag.value
  const element = board.value
  if (!state || !element || event.pointerId !== state.pointerId) return
  if (event.pointerType === 'mouse' && event.buttons === 0) {
    finishGutterDrag()
    return
  }
  const rect = element.getBoundingClientRect()
  const clientPosition = state.direction === 'row' ? event.clientX - rect.left : event.clientY - rect.top
  const origin = state.direction === 'row' ? state.parent.left : state.parent.top
  const span = state.direction === 'row' ? state.parent.width - boardGap.value : state.parent.height - boardGap.value
  if (span <= 0) return
  const ratio = clampSplitRatio((clientPosition - origin) / span)
  if (Math.abs(ratio - state.ratio) < 1e-4) return
  state.ratio = ratio
  previewLayout.value = resizeLayoutLocally(props.layout, state.path, ratio, resizeMetrics.value)
}
function finishGutterDrag() {
  const state = gutterDrag.value
  if (!state) return
  gutterDrag.value = null
  document.body.classList.remove('is-module-resizing')
  emit('resize', [...state.path], state.ratio, resizeMetrics.value)
  // 等父级应用新布局后再清掉预览，避免中间帧回跳。
  void nextTick(() => {
    previewLayout.value = null
  })
  announcement.value = '已调整分栏比例。'
}
function cancelGutterDrag() {
  if (!gutterDrag.value) return
  gutterDrag.value = null
  previewLayout.value = null
  document.body.classList.remove('is-module-resizing')
  announcement.value = '已取消调整分栏比例。'
}
function onGutterKeydown(event: KeyboardEvent, gutter: LayoutGutter) {
  const decrease =
    (gutter.direction === 'row' && event.key === 'ArrowLeft') ||
    (gutter.direction === 'column' && event.key === 'ArrowUp')
  const increase =
    (gutter.direction === 'row' && event.key === 'ArrowRight') ||
    (gutter.direction === 'column' && event.key === 'ArrowDown')
  if (!decrease && !increase) return
  event.preventDefault()
  emit('resize', [...gutter.path], clampSplitRatio(gutter.ratio + (increase ? 0.03 : -0.03)), resizeMetrics.value)
}

// ===== 浮层最大化 =====
let restoring = false
let resolvePendingRestore: (() => void) | null = null
let maximizeSource: WindowMotionRect | null = null
let maximizeRevision = 0
const maximizeMotion = createSurfaceMotion({
  openingRect: () => maximizeSource,
  closingRect: () =>
    maximized.value ? panelElement(maximized.value)?.closest('.module-slot')?.getBoundingClientRect() : null,
  backdrop: backdropElement,
  fade: false,
})
function stopMaximizeAnimation() {
  maximizeRevision++
  restoring = false
  const finish = resolvePendingRestore
  resolvePendingRestore = null
  finish?.()
  maximizeMotion.cancel(false)
}
async function maximizeModule(id: ModuleId) {
  if (drag.value || gutterDrag.value || restoring) return
  maximizeSource = panelElement(id)?.getBoundingClientRect() ?? null
  cancelLayoutAnimations()
  stopMaximizeAnimation()
  const revision = maximizeRevision
  maximized.value = id
  activateModule(id)
  document.body.classList.add('is-module-maximized')
  announcement.value = `正在放大「${moduleById(id).title}」模块，按 Esc 或点击遮罩还原。`
  await nextTick()
  const panel = panelElement(id)
  if (panel && revision === maximizeRevision && maximized.value === id) maximizeMotion.enter(panel, () => {})
}
async function restoreMaximized(immediate = false) {
  const id = maximized.value
  if (!id || (restoring && !immediate)) return
  const title = moduleById(id).title
  const panel = panelElement(id)
  if (immediate || !panel) stopMaximizeAnimation()
  else {
    restoring = true
    const revision = ++maximizeRevision
    try {
      await new Promise<void>((done) => {
        resolvePendingRestore = done
        maximizeMotion.leave(panel, () => {
          if (resolvePendingRestore === done) resolvePendingRestore = null
          done()
        })
      })
      if (revision !== maximizeRevision || maximized.value !== id) return
    } finally {
      if (revision === maximizeRevision) restoring = false
    }
  }
  maximized.value = null
  restoring = false
  document.body.classList.remove('is-module-maximized')
  announcement.value = `已还原「${title}」模块大小。`
}

function toggleMaximize(id: ModuleId) {
  if (restoring) return
  if (maximized.value === id) void restoreMaximized()
  else void maximizeModule(id)
}
watch(
  () => items.value.map((placement) => placement.id),
  (ids) => {
    if (maximized.value && !ids.includes(maximized.value)) void restoreMaximized(true)
    if (!activeModule.value || !ids.includes(activeModule.value)) resetActiveModule()
  },
  { immediate: true },
)

function onWindowBlur() {
  cancelDrag()
  cancelGutterDrag()
}
function onVisibilityChange() {
  if (document.hidden) onWindowBlur()
}
function onWindowKeydown(event: KeyboardEvent) {
  if (board.value?.closest('[inert]')) return
  if (event.key !== 'Escape') return
  if (
    event.target instanceof Element &&
    event.target.closest(
      '.app-context-menu, .module-help-popover, .module-help-button[aria-expanded="true"], .module-tools-menu, .module-tools-button[aria-expanded="true"]',
    )
  )
    return
  if (maximized.value) {
    event.preventDefault()
    event.stopImmediatePropagation()
    void restoreMaximized()
    return
  }
  if (!drag.value && !gutterDrag.value) return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (gutterDrag.value) cancelGutterDrag()
  else cancelDrag()
}
function onPointerMove(event: PointerEvent) {
  if (gutterDrag.value) onGutterMove(event)
  else onDragMove(event)
}
function onPointerUp(event: PointerEvent) {
  if (gutterDrag.value) {
    if (event.pointerId === gutterDrag.value.pointerId) finishGutterDrag()
    return
  }
  onDragEnd(event)
}
function onPointerCancel(event: PointerEvent) {
  if (gutterDrag.value) {
    if (event.pointerId === gutterDrag.value.pointerId) cancelGutterDrag()
    return
  }
  cancelDrag(event)
}

let resizeObserver: ResizeObserver | undefined
let hasMeasuredBoard = false
function measureBoard() {
  const element = board.value
  const width = element?.clientWidth ?? 0
  const height = element?.clientHeight ?? 0
  // 设置页用 v-show 隐藏首页时尺寸为 0，保留上一次有效尺寸避免布局跳回默认。
  if (!element || !width || !height) return
  const cssGap = Number.parseFloat(getComputedStyle(element).columnGap)
  const gap = Number.isFinite(cssGap) && cssGap >= 0 ? cssGap : boardGap.value
  const previousSize = boardSize.value
  if (previousSize.width === width && previousSize.height === height && boardGap.value === gap) return
  // 绝对定位的模块不会随窗口自动重排，先记下当前屏幕矩形，再更新几何并做 FLIP，
  // 这样连续拖动窗口、最大化/还原时模块会平滑跟随缩放，而不是逐帧硬跳。
  const previous = hasMeasuredBoard ? capturePanelRects() : new Map<ModuleId, DOMRect>()
  hasMeasuredBoard = true
  boardGap.value = gap
  boardSize.value = { width, height }
  if (previous.size) animateBoardResize(previous)
}
onMounted(() => {
  measureBoard()
  if (typeof ResizeObserver !== 'undefined' && board.value) {
    resizeObserver = new ResizeObserver(measureBoard)
    resizeObserver.observe(board.value)
  }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerCancel)
  window.addEventListener('blur', onWindowBlur)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('keydown', onWindowKeydown, true)
})
onBeforeUnmount(() => {
  cancelLayoutAnimations()
  resizeObserver?.disconnect()
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerCancel)
  window.removeEventListener('blur', onWindowBlur)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('keydown', onWindowKeydown, true)
  stopMaximizeAnimation()
  maximizeMotion.dispose()
  document.body.classList.remove('is-module-dragging')
  document.body.classList.remove('is-module-resizing')
  document.body.classList.remove('is-module-maximized')
})
</script>

<template>
  <div
    ref="board"
    class="module-board"
    :class="{ 'is-dragging': !!drag, 'is-resizing': !!gutterDrag }"
    :data-module-count="items.length"
  >
    <p v-if="!items.length" class="module-board-empty" role="status">
      暂无打开的模块<span>点击侧边功能栏中的模块按钮即可打开。</span>
    </p>
    <div v-if="maximized" class="module-maximize-backdrop" aria-hidden="true" @click="restoreMaximized()"></div>
    <div
      v-for="slot in slots"
      :key="slot.id"
      class="module-slot"
      :inert="maximized !== null && maximized !== slot.id"
      :style="slotStyle(slot)"
    >
      <ModulePanel
        :id="slot.id"
        :title="moduleById(slot.id).title"
        :icon="moduleById(slot.id).icon"
        :help="moduleById(slot.id).help"
        :has-settings="!!moduleById(slot.id).settings"
        :can-remove="true"
        :dragging="drag?.id === slot.id"
        :active="activeModule === slot.id"
        :maximized="maximized === slot.id"
        :module-tools-mode="moduleToolsMode"
        @activate="activateModule(slot.id)"
        @drag-start="startDrag(slot.id, $event)"
        @remove="emit('remove', slot.id)"
        @settings="emit('settings', slot.id)"
        @toggle-maximize="toggleMaximize(slot.id)"
      >
        <template v-if="moduleById(slot.id).titleExtra" #subtitle>
          <component :is="moduleById(slot.id).titleExtra!" />
        </template>
        <component :is="moduleById(slot.id).component" />
      </ModulePanel>
    </div>
    <div
      v-for="gutter in gutters"
      :key="`gutter-${gutter.path.join('-')}`"
      class="module-gutter"
      :class="`is-${gutter.direction}`"
      :style="gutterStyle(gutter)"
      role="separator"
      :aria-orientation="gutter.direction === 'row' ? 'vertical' : 'horizontal'"
      :aria-label="gutterLabel(gutter)"
      aria-valuemin="12"
      aria-valuemax="88"
      :aria-valuenow="Math.round(gutter.ratio * 100)"
      :aria-valuetext="
        gutter.direction === 'row'
          ? '左侧模块占比 ' + Math.round(gutter.ratio * 100) + '%'
          : '上方模块占比 ' + Math.round(gutter.ratio * 100) + '%'
      "
      tabindex="0"
      @pointerdown="startGutterDrag($event, gutter)"
      @keydown="onGutterKeydown($event, gutter)"
    ></div>
    <div
      v-if="moduleDropTarget"
      class="module-drop-preview"
      :data-side="moduleDropTarget.side"
      :style="dropPreviewStyle"
    >
      <span>{{ dropLabel }}</span>
    </div>
    <div
      v-if="gutterDropTarget"
      class="module-insert-preview"
      :class="`is-${gutterDropTarget.gutter.direction}`"
      :style="insertPreviewStyle"
    >
      <span>插入此处</span>
    </div>
    <div v-if="edgeDropTarget" class="module-edge-preview" :data-side="edgeDropTarget.side" :style="edgePreviewStyle">
      <span>{{ edgeDropLabel }}</span>
    </div>
    <div v-if="drag" class="module-drag-ghost" :style="ghostStyle" aria-hidden="true">
      {{ draggedTitle }}
    </div>
    <p class="sr-only" role="status" aria-live="polite">{{ announcement }}</p>
  </div>
</template>
