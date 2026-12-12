<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { isTauri } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { PhCircleNotch, PhDownloadSimple, PhFileText } from '@phosphor-icons/vue'
import { api, type Document } from '../lib/workspace'
import { pushMessage, watchToast } from '../lib/messages'
import { useSplitPreviewScroll } from '../lib/useSplitPreviewScroll'
import { MODULE_CONTEXT } from '../modules/context'
import { useRegisterPanelTools } from '../modules/panelTools'

const props = defineProps<{
  dates: string[]
  documents: Document[]
  loading: boolean
  error: string
  scrollSourceKey?: string
}>()
const moduleContext = inject(MODULE_CONTEXT, null)
watchToast(
  () => props.error,
  (text) => ({ tone: 'error', text }),
  { immediate: true, dismissOnClear: true },
)
const moduleToolsMode = computed(() => moduleContext?.moduleToolsMode?.value ?? 'header')
type RangeRun = { start: string; end: string }
const sortedDocuments = computed(() => [...props.documents].sort((left, right) => right.date.localeCompare(left.date)))
const viewport = ref<HTMLElement>()
const previewViewport = ref<HTMLElement>()
const scrollSync = useSplitPreviewScroll({
  editor: viewport,
  preview: previewViewport,
  enabled: () => false,
  sourceKey: () => props.scrollSourceKey ?? [...props.dates].sort().join(','),
})
const resizeObserver = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(scrollSync.refresh)
watch(
  [viewport, previewViewport],
  (elements) => {
    resizeObserver?.disconnect()
    for (const element of elements) {
      if (!element) continue
      resizeObserver?.observe(element)
      if (element.firstElementChild) resizeObserver?.observe(element.firstElementChild)
    }
    scrollSync.refresh()
  },
  { flush: 'post' },
)
watch([() => props.documents, () => props.loading], scrollSync.refresh, { flush: 'post' })
onBeforeUnmount(() => resizeObserver?.disconnect())
const characterCount = computed(() =>
  props.documents.reduce((total, document) => total + document.content.replace(/\s/g, '').length, 0),
)
const rangeRuns = computed(() => {
  const runs: RangeRun[] = []
  for (const date of [...props.dates].sort()) {
    const last = runs[runs.length - 1]
    if (last && dayjs(date).diff(dayjs(last.end), 'day') === 1) last.end = date
    else runs.push({ start: date, end: date })
  }
  return runs
})
const crossesYears = computed(() => new Set(props.dates.map((date) => date.slice(0, 4))).size > 1)
function simpleRun(run: RangeRun) {
  const start = dayjs(run.start)
  const end = dayjs(run.end)
  if (run.start === run.end) return start.format('M 月 D 日')
  if (start.isSame(end, 'year') && start.isSame(end, 'month'))
    return `${start.format('M 月 D 日')} – ${end.format('D 日')}`
  if (start.isSame(end, 'year')) return `${start.format('M 月 D 日')} – ${end.format('M 月 D 日')}`
  return `${start.format('M 月 D 日')} – ${end.format('M 月 D 日')}`
}
function fullRun(run: RangeRun) {
  const start = dayjs(run.start)
  const end = dayjs(run.end)
  if (run.start === run.end) return start.format('YYYY 年 M 月 D 日')
  return `${start.format('YYYY 年 M 月 D 日')} – ${end.format('YYYY 年 M 月 D 日')}`
}
const rangeLabel = computed(() => {
  if (!rangeRuns.value.length) return ''
  const firstYear = dayjs(rangeRuns.value[0].start).year()
  const lastYear = dayjs(rangeRuns.value[rangeRuns.value.length - 1].end).year()
  const yearPrefix = crossesYears.value ? `${firstYear}–${lastYear} · ` : ''
  return `${yearPrefix}${rangeRuns.value.map(simpleRun).join('、')}`
})
const rangeTooltip = computed(() => {
  if (!rangeRuns.value.length) return ''
  const full = rangeRuns.value.map(fullRun).join('、')
  return props.dates.length > 1 ? `${full}（共 ${props.dates.length} 天）` : full
})
function dateLabel(date: string) {
  return dayjs(date).format('YYYY 年 M 月 D 日 dddd')
}
async function exportRange() {
  if (!sortedDocuments.value.length) return
  if (!isTauri()) {
    pushMessage({ tone: 'error', text: '请在桌面应用中导出日报。' })
    return
  }
  const ordered = [...sortedDocuments.value].reverse()
  const start = ordered[0]!.date
  const end = ordered[ordered.length - 1]!.date
  try {
    const targetPath = await save({
      title: '导出所选日期日报',
      defaultPath: start === end ? `${start}.txt` : `日报_${start}_${end}.txt`,
      filters: [{ name: '纯文本文件', extensions: ['txt'] }],
    })
    if (!targetPath) return
    const text = ordered.map((doc) => `${dateLabel(doc.date)}\n\n${doc.content.trim()}`).join('\n\n---\n\n')
    await api.exportFile(targetPath, text)
    pushMessage({ tone: 'success', text: `已导出 ${ordered.length} 篇日报到本地文件。` })
  } catch (cause) {
    pushMessage({ tone: 'error', text: `导出日报失败：${String(cause)}` })
  }
}

useRegisterPanelTools(() => [
  {
    id: 'range-export',
    label: '导出所选日报…',
    icon: PhDownloadSimple,
    disabled: props.loading || !sortedDocuments.value.length,
    onClick: () => void exportRange(),
  },
])
</script>

<template>
  <aside class="editor-panel range-overview" aria-label="框选日报合并预览" :aria-busy="loading">
    <header class="editor-heading range-heading">
      <h2 :title="rangeTooltip">{{ rangeLabel }}</h2>
      <div v-if="moduleToolsMode !== 'header'" class="editor-body-tools">
        <button
          type="button"
          class="editor-tool-button"
          aria-label="导出所选日报"
          title="导出所选日报"
          :disabled="loading || !sortedDocuments.length"
          @click="exportRange"
        >
          <PhDownloadSimple :size="15" aria-hidden="true" />
        </button>
      </div>
    </header>
    <div class="editor-content">
      <div class="range-panes">
        <div
          ref="viewport"
          class="range-overview-body"
          role="region"
          aria-label="框选日报原文"
          tabindex="0"
          @scroll.passive="scrollSync.onScroll"
        >
          <div class="range-content">
            <div v-if="loading" class="range-state"><PhCircleNotch class="spin" :size="17" />正在载入所选日报…</div>
            <div v-else-if="!sortedDocuments.length" class="range-state">所选日期中没有可显示的日报。</div>
            <article v-for="document in sortedDocuments" :key="document.date" class="range-entry">
              <header v-if="sortedDocuments.length > 1">
                <h3>{{ dateLabel(document.date) }}</h3>
                <span>{{ document.date }}.txt</span>
              </header>
              <pre class="range-text">{{ document.content }}</pre>
            </article>
          </div>
        </div>
      </div>
      <footer class="editor-footer">
        <span
          ><PhFileText :size="14" aria-hidden="true" />{{
            loading ? '正在载入所选日报…' : `已选择 ${dates.length} 天 · ${documents.length} 篇日报`
          }}</span
        >
        <span>{{ characterCount }} 字</span>
      </footer>
    </div>
  </aside>
</template>
