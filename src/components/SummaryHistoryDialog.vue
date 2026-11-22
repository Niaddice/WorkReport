<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { PhBroom, PhClockCounterClockwise, PhWarning, PhX } from '@phosphor-icons/vue'
import { createDialogMotion } from '../lib/dialogMotion'
import { formatHistoryLimitBytes, formatStorageBytes } from '../lib/database'
import {
  formatSummaryModeLabel,
  formatSummaryRange,
  formatSummaryTimestamp,
  summaryContentSnippet,
  type SummaryRecord,
  type SummaryStorageStats,
} from '../lib/summary'

const props = defineProps<{
  visible: boolean
  date: string
  records: SummaryRecord[]
  currentRecordId: string | null
  loading: boolean
  replacing: boolean
  storageStats: SummaryStorageStats | null
  cleaning: boolean
}>()

const emit = defineEmits<{
  close: []
  replace: [record: SummaryRecord]
  cleanup: []
  openStorageSettings: []
}>()

const dialog = ref<HTMLDialogElement>()
const motion = createDialogMotion(() => dialog.value)
const selectedId = ref<string | null>(null)

const formattedDate = computed(() => (props.date.length === 8 ? dayjs(props.date).format('YYYY年M月D日') : props.date))

const selectedRecord = computed(() => props.records.find((item) => item.id === selectedId.value) ?? null)

const renderedMarkdown = computed(() => {
  const record = selectedRecord.value
  if (!record || record.mode === 'direct') return ''
  return DOMPurify.sanitize(marked.parse(record.content, { async: false }) as string, {
    FORBID_TAGS: ['img', 'style', 'input', 'a'],
    FORBID_ATTR: ['style'],
  })
})

const usagePercent = computed(() => {
  const stats = props.storageStats
  if (!stats || !stats.limitBytes) return 0
  return Math.min(100, Math.round((stats.usedBytes / stats.limitBytes) * 100))
})

const formatRange = formatSummaryRange
const formatModeLabel = formatSummaryModeLabel
const formatTimestamp = formatSummaryTimestamp
const snippetOf = summaryContentSnippet

watch(
  () => props.visible,
  (visible) => {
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
    if (!props.visible) return
    if (selectedId.value && records.some((item) => item.id === selectedId.value)) return
    const preferred = records.find((item) => item.id !== props.currentRecordId) ?? records[0] ?? null
    selectedId.value = preferred?.id ?? null
  },
)

function confirmReplace() {
  if (!selectedRecord.value || props.replacing || props.loading) return
  emit('replace', selectedRecord.value)
}

onBeforeUnmount(() => motion.dispose())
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
      @cancel.prevent="!replacing && emit('close')"
    >
      <header class="summary-history-header">
        <div class="summary-history-heading">
          <PhClockCounterClockwise :size="18" aria-hidden="true" />
          <h2 id="summary-history-title">总结历史</h2>
          <span class="summary-history-date-badge">{{ formattedDate }}</span>
        </div>
        <button
          type="button"
          class="summary-history-close"
          data-window-close="default"
          aria-label="关闭总结历史"
          :disabled="replacing"
          @click="emit('close')"
        >
          <PhX :size="16" aria-hidden="true" />
        </button>
      </header>

      <div v-if="storageStats?.nearLimit" class="summary-history-warning" role="alert">
        <div class="summary-history-warning-text">
          <PhWarning :size="15" aria-hidden="true" />
          <span>
            历史总结存储已使用 {{ usagePercent }}%（{{ formatStorageBytes(storageStats.usedBytes) }} /
            {{ formatHistoryLimitBytes(storageStats.limitBytes) }}），建议清理最久的历史总结或增加存储上限。
          </span>
        </div>
        <div class="summary-history-warning-actions">
          <button type="button" class="text-action" :disabled="cleaning || replacing" @click="emit('cleanup')">
            <PhBroom :size="14" aria-hidden="true" />
            <span>{{ cleaning ? '清理中…' : '清理最久历史' }}</span>
          </button>
          <button type="button" class="text-action" :disabled="replacing" @click="emit('openStorageSettings')">
            增加上限
          </button>
        </div>
      </div>

      <div class="summary-history-body" :aria-busy="loading">
        <aside class="summary-history-list" aria-label="历史总结列表">
          <p v-if="loading && !records.length" class="summary-history-empty">正在读取总结历史…</p>
          <p v-else-if="!records.length" class="summary-history-empty">暂无包含 {{ formattedDate }} 的历史总结记录。</p>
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
            </div>
            <details v-if="selectedRecord.prompt.trim()" class="summary-history-prompt">
              <summary>查看本次提示词</summary>
              <p>{{ selectedRecord.prompt }}</p>
            </details>
            <div class="summary-history-preview-scroll">
              <pre v-if="selectedRecord.mode === 'direct'" class="summary-plain">{{ selectedRecord.content }}</pre>
              <!-- eslint-disable-next-line vue/no-v-html -- 已由 DOMPurify 清洗 -->
              <div v-else class="summary-markdown" v-html="renderedMarkdown"></div>
            </div>
          </template>
        </section>
      </div>

      <footer class="summary-history-footer dialog-actions">
        <md-text-button
          class="dialog-button dialog-button-secondary"
          data-window-close="default"
          :disabled="replacing"
          @click="emit('close')"
          >取消</md-text-button
        >
        <md-filled-button
          class="dialog-button dialog-button-primary summary-history-replace-btn"
          :disabled="!selectedRecord || replacing || loading"
          @click="confirmReplace"
          >{{ replacing ? '正在替换…' : '替换当前' }}</md-filled-button
        >
      </footer>
    </dialog>
  </Teleport>
</template>
