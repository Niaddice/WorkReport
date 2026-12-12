<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { PhArrowCounterClockwise, PhArrowLeft, PhCopy, PhNotePencil, PhSparkle, PhStop } from '@phosphor-icons/vue'
import {
  selectedCommitInformation,
  selectedCommitReport,
  groupSelectedCommits,
  type SelectedGitCommit,
} from '../lib/gitCommitSelection'
import { api } from '../lib/workspace'
import { aiApi } from '../lib/ai'
import { DEFAULT_GIT_JOURNAL_PROMPT } from '../lib/useGitJournalDraft'
import { dismissMessage, pushMessage } from '../lib/messages'

const props = defineProps<{
  entries: SelectedGitCommit[]
  disabled: boolean
  appendDateLabel?: string
  appendReport?: (content: string) => Promise<boolean>
}>()
const emit = defineEmits<{ backToHistory: [] }>()
const mode = ref<'information' | 'report'>('information')
const information = computed(() => selectedCommitInformation(props.entries))
const originalReport = computed(() => selectedCommitReport(props.entries))
const report = ref(originalReport.value)
const reportEdited = computed(() => report.value !== originalReport.value)
const groups = computed(() => groupSelectedCommits(props.entries))
const copying = ref(false)
const appending = ref(false)
let revision = 0
let summaryToastId = 0

function clearSummaryToast() {
  if (!summaryToastId) return
  dismissMessage(summaryToastId)
  summaryToastId = 0
}

watch(
  () => props.entries,
  () => {
    revision++
    cancelAiSummary()
    report.value = originalReport.value
  },
)
onBeforeUnmount(() => {
  revision++
  cancelAiSummary()
})
async function copy() {
  if (props.disabled || copying.value) return
  const current = revision
  copying.value = true
  try {
    await api.copy(mode.value === 'information' ? information.value : report.value)
    if (current === revision) pushMessage({ tone: 'success', text: '已复制' })
  } catch (cause) {
    if (current === revision) pushMessage({ tone: 'error', text: `复制失败：${String(cause)}` })
  } finally {
    copying.value = false
  }
}
async function append() {
  if (!props.appendReport || !props.appendDateLabel || props.disabled || appending.value || !report.value.trim()) return
  const current = revision
  appending.value = true
  try {
    const saved = await props.appendReport(report.value)
    if (current === revision) {
      if (saved) pushMessage({ tone: 'success', text: '工作记录已追加到日报' })
      else pushMessage({ tone: 'error', text: '追加未完成，请检查日报保存状态或是否已包含相同内容。' })
    }
  } catch (cause) {
    if (current === revision) pushMessage({ tone: 'error', text: `追加失败：${String(cause)}` })
  } finally {
    appending.value = false
  }
}
const summarizing = ref(false)
let summaryRequestId = ''

function cancelAiSummary() {
  if (!summarizing.value) return
  const reqId = summaryRequestId
  summaryRequestId = ''
  summarizing.value = false
  clearSummaryToast()
  pushMessage({ tone: 'info', text: '已停止 AI 归纳' })
  if (reqId) void aiApi.cancel(reqId).catch(() => {})
}

function resetReportEdits() {
  report.value = originalReport.value
  pushMessage({ tone: 'info', text: '已恢复初始工作记录' })
}

async function appendAiSummary() {
  if (summarizing.value) {
    cancelAiSummary()
    return
  }
  if (!props.appendReport || !props.appendDateLabel || props.disabled || appending.value || !report.value.trim()) return
  const current = revision
  summarizing.value = true
  clearSummaryToast()
  summaryToastId = pushMessage({ tone: 'info', text: '正在 AI 归纳提交内容…', duration: 0 })
  const reqId = crypto.randomUUID()
  summaryRequestId = reqId
  try {
    const summary = await aiApi.summarize(report.value, reqId, DEFAULT_GIT_JOURNAL_PROMPT)
    if (current !== revision || summaryRequestId !== reqId) return
    if (!summary?.trim()) throw new Error('AI 未能返回归纳结果。')
    const formatted = `### 🤖 Git 提交智能归纳（${props.entries.length} 条提交）\n\n${summary.trim()}`
    const saved = await props.appendReport(formatted)
    if (current === revision && summaryRequestId === reqId) {
      clearSummaryToast()
      if (saved) pushMessage({ tone: 'success', text: 'AI 归纳已追加到日报' })
      else pushMessage({ tone: 'error', text: '追加未完成，请检查日报保存状态。' })
    }
  } catch (cause) {
    if (current === revision && summaryRequestId === reqId) {
      clearSummaryToast()
      pushMessage({ tone: 'error', text: `AI 归纳失败：${String(cause)}` })
    }
  } finally {
    if (summaryRequestId === reqId) {
      clearSummaryToast()
      summarizing.value = false
      summaryRequestId = ''
    }
  }
}
</script>

<template>
  <section class="git-collection" aria-label="已获取的提交信息" :aria-busy="appending || summarizing">
    <header class="collection-heading">
      <div>
        <strong>提交信息</strong><span>{{ entries.length }} 条提交 · {{ groups.length }} 个仓库</span>
      </div>
      <div class="collection-actions">
        <button type="button" :disabled="disabled || appending || summarizing" @click="emit('backToHistory')">
          <PhArrowLeft :size="15" aria-hidden="true" />返回列表
        </button>
        <button type="button" :disabled="disabled || copying || !entries.length" @click="copy">
          <PhCopy :size="16" />{{ copying ? '正在复制…' : '复制' }}
        </button>
        <button
          v-if="appendReport"
          type="button"
          :disabled="disabled || appending || summarizing || !appendDateLabel || !report.trim()"
          :title="appendDateLabel ? `将工作记录追加到 ${appendDateLabel} 的日报` : '在日历中选择单日后可追加到日报'"
          @click="append"
        >
          <PhNotePencil :size="16" />{{ appending ? '正在追加…' : '追加工作记录到日报' }}
        </button>
        <button
          v-if="appendReport"
          type="button"
          class="primary-action-btn"
          :class="{ 'is-cancelling': summarizing }"
          :disabled="summarizing ? false : disabled || appending || !appendDateLabel || !report.trim()"
          :title="
            summarizing
              ? '停止正在进行的 AI 归纳'
              : appendDateLabel
                ? `使用 AI 归纳这 ${entries.length} 条提交并追加到 ${appendDateLabel} 的日报`
                : '在日历中选择单日后可追加到日报'
          "
          @click="appendAiSummary"
        >
          <PhStop v-if="summarizing" :size="16" aria-hidden="true" />
          <PhSparkle v-else :size="16" aria-hidden="true" />{{ summarizing ? '停止归纳' : 'AI 归纳追加到日报' }}
        </button>
      </div>
    </header>
    <div class="collection-modes" role="group" aria-label="提交信息格式">
      <button type="button" :aria-pressed="mode === 'information'" @click="mode = 'information'">完整信息</button>
      <button type="button" :aria-pressed="mode === 'report'" @click="mode = 'report'">工作记录</button>
      <button
        v-if="mode === 'report' && reportEdited"
        type="button"
        class="collection-reset-btn"
        :disabled="disabled || appending || summarizing"
        @click="resetReportEdits"
      >
        <PhArrowCounterClockwise :size="14" aria-hidden="true" />恢复原始提取
      </button>
      <span>{{
        mode === 'information'
          ? '包含仓库、完整哈希、作者、时间及原始提交说明'
          : '可在复制或追加前编辑，保留原始工作内容'
      }}</span>
    </div>
    <textarea
      v-if="mode === 'information'"
      :value="information"
      readonly
      aria-label="完整提交信息"
      spellcheck="false"
    />
    <textarea
      v-else
      v-model="report"
      :disabled="appending || summarizing || disabled"
      aria-label="选中提交的工作记录"
      spellcheck="false"
    />
    <p class="collection-note">
      {{
        appendDateLabel
          ? `工作记录追加到 ${appendDateLabel}，保留已有内容。`
          : '当前未选定单日（如框选了多天），可先复制或切回单日后追加。'
      }}
      · {{ (mode === 'information' ? information : report).length }} 字
    </p>
  </section>
</template>

<style scoped>
.git-collection {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  padding: 16px;
  gap: 12px;
  overflow: auto;
}
.collection-heading,
.collection-actions,
.collection-modes {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.collection-heading {
  justify-content: space-between;
}
.collection-heading > div:first-child {
  display: grid;
  gap: 5px;
}
.collection-heading strong {
  font-size: var(--text-subtitle);
  font-weight: 500;
  color: var(--skin-text);
}
.collection-heading span,
.collection-note,
.collection-modes > span {
  color: var(--skin-text-muted);
  font-size: var(--text-small);
  line-height: 1.7;
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 9px;
  background: var(--skin-surface);
  border: 1px solid var(--skin-border);
  border-radius: 6px;
  color: var(--skin-text-body);
  font: inherit;
  cursor: pointer;
}
button:hover:not(:disabled),
button[aria-pressed='true'] {
  color: var(--skin-accent);
  background: var(--skin-accent-soft);
  border-color: var(--skin-accent-border);
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
button:focus-visible,
textarea:focus-visible {
  outline: 2px solid var(--skin-accent);
  outline-offset: 2px;
}
textarea {
  flex: 1;
  min-height: 180px;
  width: 100%;
  box-sizing: border-box;
  resize: none;
  padding: 14px;
  border: 1px solid var(--skin-border);
  border-radius: 7px;
  background: var(--skin-surface);
  color: var(--skin-text-body);
  font:
    var(--text-body) / 1.8 'SFMono-Regular',
    Consolas,
    'PingFang SC',
    monospace;
}
.collection-reset-btn {
  padding: 4px 8px;
  font-size: var(--text-small);
}
.collection-note {
  margin: 0;
}
.primary-action-btn {
  background: var(--skin-accent-fill);
  color: var(--skin-on-accent);
  border-color: var(--skin-accent-fill);
}
.primary-action-btn:hover:not(:disabled) {
  background: var(--skin-accent-fill-hover);
  border-color: var(--skin-accent-fill-hover);
  color: var(--skin-on-accent);
}
.primary-action-btn.is-cancelling {
  background: var(--skin-surface);
  color: var(--skin-danger);
  border-color: var(--skin-danger);
}
.spin {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>
