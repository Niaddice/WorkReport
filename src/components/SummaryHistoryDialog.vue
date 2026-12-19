<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { PhClockCounterClockwise, PhTrash, PhX } from '@phosphor-icons/vue'
import CloseConfirmPopover from './CloseConfirmPopover.vue'
import { createDialogMotion } from '../lib/dialogMotion'
import {
  formatSummaryModeLabel,
  formatSummaryRange,
  formatSummaryTimestamp,
  summaryContentSnippet,
  type SummaryRecord,
} from '../lib/summary'

const props = defineProps<{
  visible: boolean
  date: string
  rangeLabel?: string
  records: SummaryRecord[]
  currentRecordId: string | null
  loading: boolean
  replacing: boolean
  deletingId?: string | null
}>()

const emit = defineEmits<{
  close: []
  replace: [record: SummaryRecord]
  delete: [record: SummaryRecord]
}>()

const dialog = ref<HTMLDialogElement>()
const motion = createDialogMotion(() => dialog.value)
const selectedId = ref<string | null>(null)
const deletePopoverOpen = ref(false)
const deleteAnchor = ref<HTMLElement>()

const formattedDate = computed(() => (props.date.length === 8 ? dayjs(props.date).format('YYYY年M月D日') : props.date))
const headerBadgeLabel = computed(() => props.rangeLabel?.trim() || formattedDate.value)

const selectedRecord = computed(() => props.records.find((item) => item.id === selectedId.value) ?? null)
const isSelectedCurrent = computed(() =>
  Boolean(selectedRecord.value && selectedRecord.value.id === props.currentRecordId),
)
const busy = computed(() => props.replacing || Boolean(props.deletingId))

const formatRange = formatSummaryRange
const formatModeLabel = formatSummaryModeLabel
const formatTimestamp = formatSummaryTimestamp
const snippetOf = summaryContentSnippet

watch(
  () => props.visible,
  (visible) => {
    deletePopoverOpen.value = false
    if (visible) {
      motion.open()
      const preferred = props.records.find((item) => item.id !== props.currentRecordId) ?? props.records[0] ?? null
      selectedId.value = preferred?.id ?? null
    } else {
      void motion.close()
    }
  },
)

watch(
  () => props.records,
  (records) => {
    deletePopoverOpen.value = false
    if (!props.visible) return
    if (selectedId.value && records.some((item) => item.id === selectedId.value)) return
    const preferred = records.find((item) => item.id !== props.currentRecordId) ?? records[0] ?? null
    selectedId.value = preferred?.id ?? null
  },
)

watch(selectedId, () => {
  deletePopoverOpen.value = false
})

function confirmReplace() {
  if (!selectedRecord.value || isSelectedCurrent.value || busy.value || props.loading) return
  emit('replace', selectedRecord.value)
}

function toggleDeletePopover() {
  if (!selectedRecord.value || busy.value || props.loading) return
  deletePopoverOpen.value = !deletePopoverOpen.value
}

function confirmDelete() {
  if (!selectedRecord.value || busy.value || props.loading) return
  deletePopoverOpen.value = false
  emit('delete', selectedRecord.value)
}

function onDialogCancel() {
  if (deletePopoverOpen.value) {
    deletePopoverOpen.value = false
    return
  }
  if (!busy.value) emit('close')
}

function onOutsidePointer(event: PointerEvent) {
  if (!deletePopoverOpen.value) return
  const target = event.target as Node | null
  if (!target) return
  if (!deleteAnchor.value?.contains(target)) deletePopoverOpen.value = false
}

onMounted(() => document.addEventListener('pointerdown', onOutsidePointer))
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutsidePointer)
  motion.dispose()
})
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      tabindex="-1"
      role="dialog"
      aria-modal="true"
      class="summary-history-dialog"
      aria-labelledby="summary-history-title"
      @cancel.prevent="onDialogCancel"
    >
      <header class="summary-history-header">
        <div class="summary-history-heading">
          <PhClockCounterClockwise :size="18" aria-hidden="true" />
          <h2 id="summary-history-title">总结历史</h2>
          <span class="summary-history-date-badge">{{ headerBadgeLabel }}</span>
        </div>
        <button
          type="button"
          class="summary-history-close"
          data-window-close="default"
          aria-label="关闭总结历史"
          :disabled="busy"
          @click="emit('close')"
        >
          <PhX :size="16" aria-hidden="true" />
        </button>
      </header>

      <div class="summary-history-body" :aria-busy="loading">
        <aside class="summary-history-list" aria-label="历史总结列表">
          <p v-if="loading && !records.length" class="summary-history-empty">正在读取总结历史…</p>
          <p v-else-if="!records.length" class="summary-history-empty">
            暂无包含 {{ headerBadgeLabel }} 的历史总结记录。
          </p>
          <button
            v-for="item in records"
            :key="item.id"
            type="button"
            class="summary-history-item"
            :class="{ 'is-selected': selectedId === item.id }"
            @click="selectedId = item.id"
          >
            <div class="summary-history-item-top">
              <span class="summary-history-item-range">{{ formatRange(item) }}</span>
              <div class="summary-history-item-badges">
                <span v-if="item.id === currentRecordId" class="summary-history-current-badge">当前</span>
                <span class="summary-history-mode-badge">{{ formatModeLabel(item) }}</span>
              </div>
            </div>
            <p class="summary-history-item-snippet">{{ snippetOf(item.content) }}</p>
            <time class="summary-history-item-time">{{ formatTimestamp(item.updatedAt || item.createdAt) }}</time>
          </button>
        </aside>

        <section class="summary-history-content" aria-label="总结历史内容预览">
          <div v-if="!selectedRecord" class="summary-history-content-empty">
            {{ records.length ? '点击左侧历史记录查看总结内容' : '选择或生成 AI 总结后，历史记录将保存在这里' }}
          </div>
          <template v-else>
            <div class="summary-history-content-meta">
              <span>范围：{{ formatRange(selectedRecord) }}</span>
              <span>·</span>
              <span>{{ formatModeLabel(selectedRecord) }}</span>
              <span>·</span>
              <span>{{ formatTimestamp(selectedRecord.updatedAt || selectedRecord.createdAt) }}</span>
              <div ref="deleteAnchor" class="summary-close-anchor summary-history-delete-anchor">
                <button
                  type="button"
                  class="summary-history-delete-btn"
                  :disabled="busy || loading"
                  :aria-expanded="deletePopoverOpen"
                  aria-haspopup="dialog"
                  aria-label="删除此历史版本"
                  title="删除此历史版本"
                  @click="toggleDeletePopover"
                >
                  <PhTrash :size="13" aria-hidden="true" />
                  <span>{{ deletingId === selectedRecord.id ? '删除中…' : '删除' }}</span>
                </button>
                <CloseConfirmPopover
                  :open="deletePopoverOpen"
                  anchor="header"
                  placement="bottom"
                  id-prefix="summary-history-delete-confirm"
                  title="确认删除此条历史总结？"
                  description="删除后无法恢复，其他历史版本不受影响。"
                  cancel-label="取消"
                  confirm-label="确认删除"
                  :danger="true"
                  :disabled="busy"
                  @cancel="deletePopoverOpen = false"
                  @confirm="confirmDelete"
                />
              </div>
            </div>
            <details v-if="selectedRecord.prompt.trim()" class="summary-history-prompt">
              <summary>查看本次提示词</summary>
              <p>{{ selectedRecord.prompt }}</p>
            </details>
            <div class="summary-history-preview-scroll">
              <pre class="summary-plain">{{ selectedRecord.content }}</pre>
            </div>
          </template>
        </section>
      </div>

      <footer class="summary-history-footer dialog-actions">
        <md-text-button
          class="dialog-button dialog-button-secondary"
          data-window-close="default"
          :disabled="busy"
          @click="emit('close')"
          >取消</md-text-button
        >
        <md-filled-button
          class="dialog-button dialog-button-primary summary-history-replace-btn"
          :disabled="!selectedRecord || isSelectedCurrent || busy || loading"
          @click="confirmReplace"
          >{{ replacing ? '正在替换…' : isSelectedCurrent ? '已是当前版本' : '替换当前' }}</md-filled-button
        >
      </footer>
    </dialog>
  </Teleport>
</template>
