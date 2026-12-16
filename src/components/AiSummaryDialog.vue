<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { isTauri } from '@tauri-apps/api/core'
import {
  PhCircleNotch,
  PhFolderOpen,
  PhDownloadSimple,
  PhFileText,
  PhCopy,
  PhCheck,
  PhEye,
  PhListChecks,
  PhPencilSimple,
  PhSparkle,
  PhFileText as PhMergeDoc,
  PhMicrosoftExcelLogo,
  PhX,
} from '@phosphor-icons/vue'
import { api } from '../lib/workspace'
import type { FileFormat } from '../lib/workspace'
import { createDialogMotion } from '../lib/dialogMotion'
import type { SummaryMode } from '../lib/ai'
import type { ExcelExportResult, ExcelPreview } from '../lib/useExcel'
import { MODULE_CONTEXT } from '../modules/context'
import { useRegisterPanelTools, type PanelToolItem } from '../modules/panelTools'
import { watchToast } from '../lib/messages'
import ExcelPreviewDialog from './ExcelPreviewDialog.vue'

const props = defineProps<{
  /** 在模块内直接渲染，不使用原生 modal dialog。 */
  inline?: boolean
  visible: boolean
  /** 是否已经读取好所选日期的日报原文。未准备时在同一界面内显示“准备总结”。 */
  prepared?: boolean
  preparing?: boolean
  prepareError?: string
  /** 是否已配置默认 AI；未配置时 AI 总结仅提示前往设置。 */
  aiAvailable?: boolean
  generating: boolean
  elapsedSeconds: number
  dates: string[]
  result: string
  error: string
  provider: string
  mode: SummaryMode
  outputLoading: boolean
  outputExporting: boolean
  outputError: string
  excelEnabled: boolean
  excelPreparing: boolean
  excelExporting: boolean
  excelBlockedReason: string
  excelResult: ExcelExportResult | null
  excelPreview: ExcelPreview | null
  excelError: string
  canDirectOrganize?: boolean
  canSwitchMerged?: boolean
  editable?: boolean
  /** 合并到总结标题栏和浮动下拉中的附加操作。 */
  additionalTools?: PanelToolItem[]
}>()
const emit = defineEmits<{
  close: []
  ai: []
  directOrganize: []
  switchMerged: []
  configureAi: []
  export: [format: FileFormat]
  'update:result': [value: string]
  excel: []
  excelUnavailable: []
  cancelExcel: []
  confirmExcel: []
  discardExcel: []
  regenerateExcel: []
  openExcelDirectory: []
}>()
const dialog = ref<HTMLDialogElement>()
const dialogMotion = createDialogMotion(() => dialog.value)
const excelConfirmation = ref<HTMLDialogElement>()
const excelConfirmationMotion = createDialogMotion(() => excelConfirmation.value)
const excelConfirming = ref(false)
const copied = ref(false)
const editingMarkdown = ref(false)
type MenuKind = 'export'
const activeMenu = ref<MenuKind | null>(null)
const exportMenuOpen = computed(() => activeMenu.value === 'export')
const exportControl = ref<HTMLElement>()
const exportButton = ref<HTMLButtonElement>()
const exportMenu = ref<HTMLElement>()
const excelBusy = computed(() => props.excelPreparing || props.excelExporting)
const summaryActionDisabled = computed(
  () => !props.prepared || props.preparing || props.generating || props.outputExporting || excelBusy.value,
)
const exportDisabled = computed(
  () => props.generating || props.outputLoading || props.outputExporting || excelBusy.value || !props.result.trim(),
)
const canEditResult = computed(() => Boolean(props.editable) && !props.generating && !props.preparing && props.prepared)
const showEditor = computed(
  () => canEditResult.value && (editingMarkdown.value || props.mode === 'direct' || !props.result),
)
watch([() => props.generating, () => props.mode], ([generating, mode]) => {
  if (generating || mode === 'direct') editingMarkdown.value = false
})
function toggleEditMarkdown() {
  if (!canEditResult.value) return
  editingMarkdown.value = !editingMarkdown.value
}
function startEditMarkdown() {
  if (!canEditResult.value) return
  editingMarkdown.value = true
}
function onResultInput(event: Event) {
  emit('update:result', (event.target as HTMLTextAreaElement).value)
}
const rendered = computed(() =>
  DOMPurify.sanitize(marked.parse(props.result, { async: false }) as string, {
    FORBID_TAGS: ['img', 'style', 'input', 'a'],
    FORBID_ATTR: ['style'],
  }),
)
const rangeLabel = computed(() => {
  const dates = [...props.dates].sort()
  if (!dates.length) return '所选日期没有日报'
  const first = dayjs(dates[0])
  if (dates.length === 1) return first.format('YYYY 年 M 月 D 日')
  const last = dayjs(dates[dates.length - 1])
  return `${first.format('YYYY 年 M 月 D 日')} – ${last.format(last.isSame(first, 'year') ? 'M 月 D 日' : 'YYYY 年 M 月 D 日')}`
})
const countLabel = computed(() => `${props.dates.length} 天有日报`)
const progressText = computed(() => {
  if (props.elapsedSeconds < 3) return `正在整理 ${props.dates.length} 天的日报…`
  if (props.elapsedSeconds < 12) return 'AI 正在总结所选日报…'
  if (props.elapsedSeconds < 30) return '正在归纳重点，内容较多时会需要更久…'
  return '仍在等待 AI 返回，可停止后重试…'
})
const elapsedLabel = computed(() => {
  const seconds = props.elapsedSeconds
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒`
})
watch(
  () => props.visible,
  (visible) => {
    activeMenu.value = null
    if (!visible) cancelExcelConfirmation()
  },
)
watch(
  [() => props.visible, dialog],
  ([visible]) => {
    if (props.inline) return
    if (visible) dialogMotion.open()
    else void dialogMotion.close()
  },
  { flush: 'post', immediate: true },
)
watch([() => props.excelEnabled, excelBusy, () => props.outputExporting], ([enabled, exporting, outputExporting]) => {
  if (!enabled || exporting || outputExporting) cancelExcelConfirmation()
})
watch(
  () => props.result,
  () => {
    copied.value = false
    activeMenu.value = null
  },
)
watch(exportDisabled, (disabled) => {
  if (disabled && !props.additionalTools?.length && exportMenuOpen.value) closeMenu()
})
function closeMenu(focus = false) {
  const button = exportButton.value
  activeMenu.value = null
  if (focus) button?.focus()
}
function menuItems() {
  return [...(exportMenu.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])]
}
async function showMenu(kind: MenuKind, last = false) {
  if (exportDisabled.value && !props.additionalTools?.length) return
  activeMenu.value = kind
  await nextTick()
  if (activeMenu.value !== kind) return
  const items = menuItems()
  items[last ? items.length - 1 : 0]?.focus()
}
function onMenuKeydown(kind: MenuKind, event: KeyboardEvent) {
  if (event.key === 'Escape' && activeMenu.value === kind) {
    event.preventDefault()
    event.stopPropagation()
    closeMenu(true)
    return
  }
  if (event.key === 'Tab') {
    closeMenu()
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  if (activeMenu.value !== kind) {
    void showMenu(kind, event.key === 'ArrowUp' || event.key === 'End')
    return
  }
  const items = menuItems()
  if (!items.length) return
  const index = items.indexOf(document.activeElement as HTMLButtonElement)
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
  items[next]?.focus()
}
function exportAs(format: FileFormat) {
  closeMenu()
  emit('export', format)
}
function requestAiSummary() {
  if (summaryActionDisabled.value) return
  closeMenu()
  emit('ai')
}
function onOutsidePointer(event: PointerEvent) {
  const target = event.target as Node
  if (activeMenu.value && !exportControl.value?.contains(target)) closeMenu()
}
onMounted(() => document.addEventListener('pointerdown', onOutsidePointer))
onBeforeUnmount(() => {
  excelConfirmationMotion.dispose()
  dialogMotion.dispose()
  document.removeEventListener('pointerdown', onOutsidePointer)
})
function requestExcel() {
  if (!props.visible || props.outputExporting || excelBusy.value) return
  if (props.excelBlockedReason) {
    emit('excelUnavailable')
    return
  }
  closeMenu()
  excelConfirming.value = true
  excelConfirmationMotion.open()
}
function cancelExcelConfirmation() {
  excelConfirming.value = false
  void excelConfirmationMotion.close()
}
async function confirmExcel() {
  if (!excelConfirming.value || !props.visible || props.outputExporting || excelBusy.value) return
  excelConfirming.value = false
  if (!(await excelConfirmationMotion.close()) || !props.visible || props.outputExporting || excelBusy.value) return
  emit('excel')
}
const moduleContext = inject(MODULE_CONTEXT, null)
const moduleToolsMode = computed(() =>
  props.inline ? (moduleContext?.moduleToolsMode?.value ?? 'header') : 'floating',
)

watchToast(
  () => (props.visible ? props.prepareError || '' : ''),
  (text) => ({ tone: 'error', text }),
  {
    immediate: true,
    dismissOnClear: true,
  },
)
watchToast(
  () => (props.visible ? props.error : ''),
  (text) => ({ tone: 'error', text }),
  {
    immediate: true,
    dismissOnClear: true,
  },
)
watchToast(
  () => (props.visible ? props.outputError : ''),
  (text) => ({ tone: 'error', text }),
  {
    immediate: true,
    dismissOnClear: true,
  },
)
watchToast(
  () => (props.visible ? props.excelError : ''),
  (text) => ({ tone: 'error', text }),
  {
    immediate: true,
    dismissOnClear: true,
  },
)

function runAdditionalTool(item: PanelToolItem) {
  if (item.disabled) return
  const anchor = exportButton.value
  closeMenu()
  item.onClick(anchor)
}

async function copySummary() {
  try {
    if (isTauri()) await api.copy(props.result)
    else await navigator.clipboard.writeText(props.result)
    copied.value = true
  } catch {
    /* The dialog stays usable if the clipboard is unavailable. */
  }
}

if (props.inline) {
  useRegisterPanelTools(() => {
    const items: PanelToolItem[] = [
      {
        id: 'summary-ai',
        label: 'AI 总结',
        icon: PhSparkle,
        disabled: summaryActionDisabled.value,
        hasPopup: 'dialog',
        onClick: () => requestAiSummary(),
      },
    ]
    if (props.canDirectOrganize) {
      items.push({
        id: 'summary-direct',
        label: '直接总结（自动归纳）',
        icon: PhListChecks,
        disabled: summaryActionDisabled.value,
        onClick: () => emit('directOrganize'),
      })
    }
    if (props.canSwitchMerged) {
      items.push({
        id: 'summary-merged',
        label: '当前日报合并',
        icon: PhMergeDoc,
        disabled: summaryActionDisabled.value,
        onClick: () => emit('switchMerged'),
      })
    }
    if (props.result && props.mode === 'ai' && canEditResult.value) {
      items.push({
        id: 'summary-edit-toggle',
        label: editingMarkdown.value ? '预览排版' : '编辑总结',
        icon: editingMarkdown.value ? PhEye : PhPencilSimple,
        active: editingMarkdown.value,
        onClick: () => toggleEditMarkdown(),
      })
    }
    if (props.result) {
      items.push(
        {
          id: 'summary-copy',
          label: copied.value ? '已复制' : '复制总结',
          icon: copied.value ? PhCheck : PhCopy,
          active: copied.value,
          onClick: () => void copySummary(),
        },
        {
          id: 'summary-export-md',
          label: '导出为 Markdown (.md)',
          icon: PhDownloadSimple,
          loading: props.outputExporting,
          disabled: exportDisabled.value,
          separatorBefore: true,
          onClick: () => exportAs('md'),
        },
        {
          id: 'summary-export-txt',
          label: '导出为 TXT (.txt)',
          icon: PhDownloadSimple,
          loading: props.outputExporting,
          disabled: exportDisabled.value,
          onClick: () => exportAs('txt'),
        },
      )
    }
    return [...items, ...(props.additionalTools ?? [])]
  })
}
</script>

<template>
  <!-- eslint-disable vue/no-v-html -- AI 结果先经 DOMPurify 清洗再渲染 -->
  <Teleport to="body" :disabled="inline">
    <dialog
      ref="dialog"
      tabindex="-1"
      :open="inline ? true : undefined"
      :role="inline ? 'region' : 'dialog'"
      :aria-modal="inline ? undefined : 'true'"
      class="ai-dialog summary-dialog"
      :class="{ 'is-inline': inline }"
      aria-label="总结"
      aria-describedby="summary-dialog-description"
      @cancel.prevent="!outputExporting && !excelExporting && emit('close')"
    >
      <header class="summary-header">
        <p id="summary-dialog-description" class="ai-dialog-description">
          {{ rangeLabel }}<span v-if="prepared && dates.length"> · {{ countLabel }}</span>
        </p>
        <div
          v-if="!(inline && moduleToolsMode === 'header')"
          class="summary-result-actions"
          role="group"
          aria-label="总结操作"
        >
          <button
            v-if="result && mode === 'ai' && canEditResult"
            type="button"
            class="summary-result-icon summary-edit-icon"
            :class="{ 'is-active': editingMarkdown }"
            :title="editingMarkdown ? '预览排版' : '编辑总结'"
            :aria-label="editingMarkdown ? '预览排版' : '编辑总结'"
            :aria-pressed="editingMarkdown"
            @click="toggleEditMarkdown"
          >
            <PhEye v-if="editingMarkdown" :size="14" aria-hidden="true" />
            <PhPencilSimple v-else :size="14" aria-hidden="true" />
          </button>
          <button
            v-if="result"
            type="button"
            class="summary-result-icon summary-copy-icon"
            :title="copied ? '已复制' : '复制总结'"
            :aria-label="copied ? '已复制' : '复制总结'"
            @click="copySummary"
          >
            <Transition name="button-label" mode="out-in"
              ><PhCheck v-if="copied" key="copied" :size="14" /><PhCopy v-else key="copy" :size="14"
            /></Transition>
          </button>
          <div
            v-if="result || additionalTools?.length"
            ref="exportControl"
            class="summary-export"
            @keydown="onMenuKeydown('export', $event)"
          >
            <button
              ref="exportButton"
              type="button"
              class="summary-result-icon summary-export-icon"
              :disabled="!additionalTools?.length && exportDisabled"
              :title="additionalTools?.length ? '总结操作' : outputExporting ? '正在导出' : '导出总结'"
              :aria-label="additionalTools?.length ? '总结操作' : outputExporting ? '正在导出' : '导出总结'"
              aria-haspopup="menu"
              :aria-expanded="exportMenuOpen"
              aria-controls="summary-export-menu"
              @click="exportMenuOpen ? closeMenu() : showMenu('export')"
            >
              <PhCircleNotch v-if="outputExporting" class="spin" :size="14" aria-hidden="true" /><PhDownloadSimple
                v-else
                :size="14"
                aria-hidden="true"
              />
            </button>
            <Transition name="status-fade"
              ><div
                v-if="exportMenuOpen"
                id="summary-export-menu"
                ref="exportMenu"
                class="summary-export-menu"
                role="menu"
                :aria-label="additionalTools?.length ? '总结操作' : '选择总结导出格式'"
              >
                <button v-if="result" type="button" role="menuitem" :disabled="exportDisabled" @click="exportAs('md')">
                  <PhFileText :size="16" aria-hidden="true" /><span>Markdown <small>.md</small></span></button
                ><button
                  v-if="result"
                  type="button"
                  role="menuitem"
                  :disabled="exportDisabled"
                  @click="exportAs('txt')"
                >
                  <PhFileText :size="16" aria-hidden="true" /><span>TXT <small>.txt</small></span>
                </button>
                <button
                  v-for="item in additionalTools"
                  :key="item.id"
                  type="button"
                  role="menuitem"
                  :data-tool-id="item.id"
                  :disabled="item.disabled"
                  :aria-haspopup="item.hasPopup"
                  @click="runAdditionalTool(item)"
                >
                  <PhCircleNotch v-if="item.loading" class="spin" :size="16" aria-hidden="true" />
                  <component :is="item.icon" v-else :size="16" aria-hidden="true" />
                  <span>{{ item.label }}</span>
                </button>
              </div></Transition
            >
          </div>
          <button
            v-if="canDirectOrganize"
            type="button"
            class="summary-direct-button"
            :disabled="summaryActionDisabled"
            title="不调用 AI，根据内容自动归纳整理"
            @click="emit('directOrganize')"
          >
            <PhListChecks :size="14" aria-hidden="true" /><span>直接总结</span>
          </button>
          <button
            type="button"
            class="summary-run-button"
            :disabled="summaryActionDisabled"
            title="打开 AI 总结窗口"
            aria-haspopup="dialog"
            aria-controls="summary-generation-dialog"
            @click="requestAiSummary"
          >
            <PhSparkle :size="14" aria-hidden="true" /><span>总结</span>
          </button>
          <button
            v-if="!inline"
            type="button"
            class="summary-result-icon"
            data-window-close="default"
            aria-label="关闭总结"
            :disabled="outputExporting || excelExporting"
            @click="emit('close')"
          >
            <PhX :size="14" />
          </button>
        </div>
      </header>
      <div class="summary-result" :aria-busy="generating">
        <Transition name="status-fade" mode="out-in">
          <div v-if="generating && result" key="streaming" class="summary-streaming">
            <div class="ai-progress-head streaming-head">
              <PhCircleNotch class="spin" :size="14" /><span>正在流式生成… ({{ elapsedLabel }})</span>
              <button type="button" class="text-action summary-stop" @click="emit('close')">停止总结</button>
            </div>
            <div class="summary-markdown" v-html="rendered"></div>
          </div>
          <div v-else-if="generating" key="generating" class="summary-empty">
            <section class="ai-progress summary-progress" aria-live="polite">
              <div class="ai-progress-head">
                <PhCircleNotch class="spin" :size="15" /><span>{{ progressText }}</span
                ><span class="ai-progress-time" aria-hidden="true">{{ elapsedLabel }}</span>
              </div>
              <div
                class="ai-progress-track"
                role="progressbar"
                aria-label="AI 总结进度"
                aria-valuetext="正在等待 AI 返回"
              >
                <span></span>
              </div>
              <p class="ai-progress-hint">
                AI 返回前可以继续等待，或<button type="button" class="text-action summary-stop" @click="emit('close')">
                  停止总结
                </button>
              </p>
            </section>
          </div>
          <textarea
            v-else-if="showEditor"
            key="editor"
            class="summary-editor-input"
            :value="result"
            aria-label="总结内容编辑"
            placeholder="暂无总结内容，可直接输入总结，或点击右上角「总结」由 AI 生成"
            @input="onResultInput"
          />
          <pre v-else-if="result && mode === 'direct'" key="direct" class="summary-plain">{{ result }}</pre>
          <div
            v-else-if="result"
            key="result"
            class="summary-markdown"
            :title="canEditResult ? '双击编辑总结内容' : undefined"
            @dblclick="startEditMarkdown"
            v-html="rendered"
          ></div>
          <div v-else-if="!prepared" key="prepare" class="summary-empty">
            <template v-if="preparing">正在读取所选日报原文…</template>
          </div>
          <div v-else key="empty" class="summary-empty">
            <span>暂无总结内容<br />点击右上角「总结」按钮由 AI 生成</span>
          </div>
        </Transition>
      </div>
      <section v-if="excelEnabled" id="summary-excel-status" class="summary-excel-feedback" aria-live="polite">
        <p v-if="excelPreparing">
          <PhCircleNotch class="spin" :size="14" aria-hidden="true" /><span>正在调用默认 AI，生成 Excel 填充预览…</span
          ><button type="button" class="text-action" @click="emit('cancelExcel')">停止生成</button>
        </p>
        <p v-else-if="excelExporting">
          <PhCircleNotch class="spin" :size="14" aria-hidden="true" /><span>正在保存已确认的 Excel…</span>
        </p>
        <p v-else-if="excelResult" class="settings-success">
          <span :title="excelResult.path">Excel 已输出：{{ excelResult.filename }}</span
          ><button type="button" class="text-action" @click="emit('openExcelDirectory')">
            <PhFolderOpen :size="14" aria-hidden="true" />打开输出目录
          </button>
        </p>
        <p v-else>{{ excelBlockedReason || '无需先生成总结；先调用 AI 生成填充预览，核对并确认后再输出 Excel。' }}</p>
      </section>
      <footer v-if="excelEnabled" class="ai-dialog-actions summary-dialog-actions">
        <div class="ai-dialog-confirm-actions">
          <button
            type="button"
            class="summary-export-toggle summary-excel-button"
            :disabled="outputExporting || excelBusy"
            :title="excelBlockedReason || '调用默认 AI 生成预览，确认内容后输出 Excel'"
            aria-describedby="summary-excel-status"
            @click="requestExcel"
          >
            <PhMicrosoftExcelLogo :size="15" aria-hidden="true" /><span>Excel 输出</span>
          </button>
        </div>
      </footer>
    </dialog>
    <dialog
      v-if="excelEnabled"
      ref="excelConfirmation"
      tabindex="-1"
      role="alertdialog"
      aria-modal="true"
      class="confirmation-dialog excel-confirmation-dialog"
      aria-labelledby="excel-confirmation-title"
      aria-describedby="excel-confirmation-description"
      @cancel.prevent="cancelExcelConfirmation"
    >
      <div class="dialog-icon"><PhMicrosoftExcelLogo :size="28" weight="light" /></div>
      <h2 id="excel-confirmation-title">调用 AI 生成 Excel 预览？</h2>
      <p id="excel-confirmation-description">
        将调用默认 AI「{{ provider || '未设置' }}」，读取所选 {{ dates.length }} 天的日报与 Excel 模板，按照 Excel
        输出提示词生成填充预览。核对预览并确认后，才会保存 Excel 文件。
      </p>
      <p class="excel-confirmation-range">{{ rangeLabel }}</p>
      <div class="dialog-actions">
        <md-text-button
          class="dialog-button dialog-button-secondary"
          data-window-close="default"
          @click="cancelExcelConfirmation"
          >取消</md-text-button
        ><md-filled-button class="dialog-button dialog-button-primary" data-window-close @click="confirmExcel"
          >生成预览</md-filled-button
        >
      </div>
    </dialog>
  </Teleport>
  <ExcelPreviewDialog
    v-if="excelEnabled"
    :visible="visible && !!excelPreview"
    :preview="excelPreview"
    :exporting="excelExporting"
    :error="excelError"
    @close="emit('discardExcel')"
    @confirm="emit('confirmExcel')"
    @regenerate="emit('regenerateExcel')"
  />
</template>
