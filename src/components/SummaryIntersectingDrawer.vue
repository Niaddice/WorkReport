<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { PhCaretDown, PhCaretUp, PhCircleNotch, PhStack, PhTrash } from '@phosphor-icons/vue'
import {
  formatScopeDatesLabel,
  formatSummaryModeLabel,
  formatSummaryRange,
  formatSummaryTimestamp,
  summaryContentSnippet,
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

const barButton = ref<HTMLButtonElement>()
const drawerPanel = ref<HTMLElement>()
const confirmDeleteId = ref<string | null>(null)

const scopeLabel = computed(() => formatScopeDatesLabel(props.scopeDates))
const compactScopeLabel = computed(() => {
  const valid = [...props.scopeDates].filter((d) => /^\d{8}$/.test(d)).sort()
  if (!valid.length) return ''
  return formatSummaryRange({ startDate: valid[0]!, endDate: valid[valid.length - 1]! })
})

let dragState: { mode: 'open' | 'close'; startY: number; triggered: boolean } | null = null
let suppressClickTimer: ReturnType<typeof setTimeout> | undefined
let suppressNextClick = false

function clearDragListeners() {
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerUp)
  window.removeEventListener('pointercancel', onWindowPointerCancel)
}

function finishDrag() {
  dragState = null
  clearDragListeners()
}

function suppressClickOnce() {
  suppressNextClick = true
  clearTimeout(suppressClickTimer)
  suppressClickTimer = setTimeout(() => {
    suppressNextClick = false
  }, 50)
}

function onWindowPointerMove(event: PointerEvent) {
  if (!dragState || dragState.triggered) return
  const deltaY = event.clientY - dragState.startY
  if (dragState.mode === 'open' && deltaY <= -18) {
    dragState.triggered = true
    suppressClickOnce()
    emit('open')
    finishDrag()
  } else if (dragState.mode === 'close' && deltaY >= 24) {
    dragState.triggered = true
    suppressClickOnce()
    emit('close')
    finishDrag()
  }
}

function onWindowPointerUp() {
  finishDrag()
}

function onWindowPointerCancel() {
  finishDrag()
}

function startDrag(mode: 'open' | 'close', event: PointerEvent) {
  if (event.button !== 0 || props.disabled) return
  finishDrag()
  dragState = { mode, startY: event.clientY, triggered: false }
  window.addEventListener('pointermove', onWindowPointerMove)
  window.addEventListener('pointerup', onWindowPointerUp)
  window.addEventListener('pointercancel', onWindowPointerCancel)
}

function onBarPointerDown(event: PointerEvent) {
  if (props.open) return
  startDrag('open', event)
}

function onDrawerHeaderPointerDown(event: PointerEvent) {
  if (event.target instanceof Element && event.target.closest('button')) return
  startDrag('close', event)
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
  (open) => {
    if (!open) {
      confirmDeleteId.value = null
      return
    }
    void nextTick(() => {
      drawerPanel.value?.focus({ preventScroll: true })
    })
  },
)

watch(
  () => props.scopeDates.join(','),
  () => {
    confirmDeleteId.value = null
  },
)

onBeforeUnmount(() => {
  finishDrag()
  clearTimeout(suppressClickTimer)
})
</script>

<template>
  <div class="summary-drawer-dock" :class="{ 'is-open': open }">
    <button
      v-if="!open"
      ref="barButton"
      type="button"
      class="summary-drawer-bar"
      :aria-expanded="false"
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

    <Transition name="summary-drawer">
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
        <header class="summary-drawer-header" @pointerdown="onDrawerHeaderPointerDown">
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
              v-for="item in records"
              :key="item.id"
              class="summary-drawer-item"
              :class="{ 'is-active': item.id === currentRecordId }"
            >
              <button
                type="button"
                class="summary-drawer-item-main"
                :disabled="disabled || selectionDisabled"
                :aria-current="item.id === currentRecordId ? 'true' : undefined"
                @click="selectRecord(item)"
              >
                <div class="summary-drawer-item-top">
                  <div class="summary-drawer-item-title">
                    <span class="summary-drawer-item-range">{{ formatSummaryRange(item) }}</span>
                    <span v-if="item.dates.length" class="summary-drawer-item-days">{{ item.dates.length }} 天</span>
                  </div>
                  <div class="summary-drawer-item-badges">
                    <span v-if="item.id === currentRecordId" class="summary-drawer-badge is-current">当前</span>
                    <span class="summary-drawer-badge">{{ formatSummaryModeLabel(item) }}</span>
                  </div>
                </div>
                <p class="summary-drawer-item-snippet">{{ summaryContentSnippet(item.content) }}</p>
                <div class="summary-drawer-item-meta">
                  <time>{{ formatSummaryTimestamp(item.updatedAt || item.createdAt) }}</time>
                  <span v-if="item.prompt.trim()" class="summary-drawer-item-prompt" :title="item.prompt">
                    · {{ item.prompt.trim() }}
                  </span>
                </div>
              </button>
              <div class="summary-drawer-item-actions">
                <template v-if="confirmDeleteId === item.id">
                  <button
                    type="button"
                    class="summary-drawer-delete-confirm"
                    :disabled="deletingId === item.id || disabled"
                    @click.stop="confirmDelete(item)"
                  >
                    {{ deletingId === item.id ? '删除中…' : '确认' }}
                  </button>
                  <button
                    type="button"
                    class="summary-drawer-delete-cancel"
                    :disabled="deletingId === item.id"
                    @click.stop="confirmDeleteId = null"
                  >
                    取消
                  </button>
                </template>
                <button
                  v-else
                  type="button"
                  class="summary-drawer-delete-btn"
                  :disabled="deletingId === item.id || disabled"
                  :aria-label="`删除 ${formatSummaryRange(item)} 的总结`"
                  title="删除该总结"
                  @click.stop="confirmDeleteId = item.id"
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
