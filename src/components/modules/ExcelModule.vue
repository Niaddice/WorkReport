<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { PhArrowClockwise, PhCircleNotch, PhFileXls, PhFolderOpen, PhMicrosoftExcelLogo } from '@phosphor-icons/vue'
import ExcelPreviewDialog from '../ExcelPreviewDialog.vue'
import ExcelExportPreviewDialog from '../ExcelExportPreviewDialog.vue'
import { aiProviderReady } from '../../lib/ai'
import {
  RECOMMENDED_EXCEL_CONTENT_PROMPT,
  excelTemplateName,
  loadRecentExcelTemplates,
  rememberExcelTemplate,
  reportDateRange,
  reportOverlapsRange,
  validExcelDates,
  type ExcelExportFile,
} from '../../lib/useExcel'
import { useModuleContext } from '../../modules/context'
import { useRegisterPanelTools } from '../../modules/panelTools'

const context = useModuleContext()
const moduleToolsMode = computed(() => context.moduleToolsMode?.value ?? 'header')
const { journal, ai, excel, actions, summarySelectionDates, disabled } = context
const { selectedDate } = journal
const { defaultProvider } = ai
const {
  settings,
  loading: settingsLoading,
  error: settingsError,
  preparing,
  generatingContent,
  contentDraft,
  exporting,
  preview,
  result,
  exportError,
  exports,
  exportsLoading,
  exportsError,
  exportPreview,
  previewOpening,
  previewOpenError,
  loadExports,
  openExport,
  closeExportPreview,
} = excel

const actionError = ref('')
const directoryOpening = ref(false)
const pickingOutputDir = ref(false)
const previewFilename = ref('')
const generationOpen = ref(preparing.value || generatingContent.value || !!contentDraft.value)
const generationDates = ref<string[]>([...summarySelectionDates.value])
const generationStarting = ref(false)
const generationPhase = ref<'content' | 'fill'>('content')
const generationEditing = ref(!preparing.value && !generatingContent.value && !preview.value && !contentDraft.value)
const generationPrompt = ref(excel.previewPrompt.value || settings.value.prompt)
const generationContentPrompt = ref(
  generatingContent.value || contentDraft.value
    ? excel.contentPrompt.value
    : (settings.value.contentPrompt ?? RECOMMENDED_EXCEL_CONTENT_PROMPT),
)
const generationContent = ref(contentDraft.value)
const readyProviders = computed(() => ai.settings.value.providers.filter(aiProviderReady))
const providerOptions = computed(() =>
  readyProviders.value.map((provider) => ({
    value: provider.id,
    label: provider.name,
    detail: provider.model || undefined,
  })),
)
const generationProviderId = ref(defaultProvider.value?.id ?? readyProviders.value[0]?.id ?? '')
watch(
  [defaultProvider, readyProviders],
  ([currentDefault, available]) => {
    if (
      generationOpen.value &&
      generationProviderId.value &&
      available.some((provider) => provider.id === generationProviderId.value)
    ) {
      return
    }
    generationProviderId.value = currentDefault?.id ?? available[0]?.id ?? ''
  },
  { immediate: true },
)
const selectedProvider = computed(
  () =>
    readyProviders.value.find((provider) => provider.id === generationProviderId.value) ??
    defaultProvider.value ??
    null,
)
const sessionProviderOverride = computed(() => {
  const id = generationProviderId.value.trim()
  if (!id || id === defaultProvider.value?.id) return undefined
  return id
})
const recentTemplates = ref<string[]>(loadRecentExcelTemplates())
const generationTemplatePath = ref(settings.value.templatePath.trim())
watch(
  () => settings.value.templatePath,
  (savedPath) => {
    const trimmed = savedPath.trim()
    if (trimmed) recentTemplates.value = rememberExcelTemplate(trimmed, recentTemplates.value)
    if (!generationOpen.value || !generationTemplatePath.value.trim()) {
      generationTemplatePath.value = trimmed
    }
  },
  { immediate: true },
)
const effectiveTemplatePath = computed(() => generationTemplatePath.value.trim() || settings.value.templatePath.trim())
const templateOptions = computed(() => {
  const paths: string[] = []
  for (const candidate of [effectiveTemplatePath.value, settings.value.templatePath.trim(), ...recentTemplates.value]) {
    if (!candidate || paths.includes(candidate)) continue
    paths.push(candidate)
  }
  return paths.map((path) => ({
    value: path,
    label: excelTemplateName(path),
    detail: path,
  }))
})
const generationTemplate = computed(() => excelTemplateName(effectiveTemplatePath.value))
const sessionTemplateOverride = computed(() => {
  const path = effectiveTemplatePath.value
  if (!path || path === settings.value.templatePath.trim()) return undefined
  return path
})
const generationDirectory = computed(() => settings.value.outputDirectory.trim())
const elapsedSeconds = ref(0)
let generationRevision = 0
let progressTimer: ReturnType<typeof setInterval> | undefined
watch(
  contentDraft,
  (value, previous) => {
    if (value || !previous) return
    generationRevision++
    generationStarting.value = false
    generationContent.value = ''
    generationEditing.value = true
    generationOpen.value = false
  },
  { flush: 'sync' },
)
const generationBusy = computed(() => generationStarting.value || preparing.value || generatingContent.value)
const contentBusy = computed(
  () => generatingContent.value || (generationStarting.value && generationPhase.value === 'content'),
)
const reviewingContent = computed(
  () => !generationEditing.value && !generationBusy.value && !preview.value && !!contentDraft.value,
)
watch(
  generationBusy,
  (busy) => {
    clearInterval(progressTimer)
    if (!busy) return
    elapsedSeconds.value = 0
    const started = Date.now()
    progressTimer = setInterval(() => {
      elapsedSeconds.value = Math.floor((Date.now() - started) / 1000)
    }, 1000)
  },
  { immediate: true },
)

/** 生成与筛选均使用日历的实际选择，单日不再扩展为整周。 */
const dates = computed(() =>
  context.rangeDates.value.length ? [...new Set(context.rangeDates.value)].sort() : [selectedDate.value],
)
const scopeLabel = computed(() => rangeLabel(dates.value))
const visibleExports = computed(() => {
  const current = dates.value
  return exports.value.filter((file) => reportOverlapsRange(file, current[0]!, current[current.length - 1]!))
})
const undatedExportsCount = computed(() => exports.value.filter((file) => !reportDateRange(file)).length)
const localBlockedReason = computed(() => {
  if (!settings.value.outputDirectory.trim()) return '使用前请先选定 Excel 报告输出目录。'
  if (!validExcelDates(dates.value)) return '请选择有效的日期或日期范围。'
  if (!defaultProvider.value) return '请先在设置中配置并选择默认 AI。'
  if (!settings.value.enabled) return '请先在 Excel 设置中启用输出。'
  if (!settings.value.templatePath) return '请先在 Excel 设置中选择模板。'
  return ''
})
const blockedReason = localBlockedReason

async function chooseOutputDirectory() {
  if (pickingOutputDir.value || disabled.value) return
  if (!isTauri()) {
    actionError.value = '请在桌面应用中选择 Excel 输出目录。'
    return
  }
  pickingOutputDir.value = true
  actionError.value = ''
  try {
    const selected = await open({
      title: '选择 Excel 报告输出目录',
      directory: true,
      multiple: false,
      defaultPath: settings.value.outputDirectory.trim() || undefined,
    })
    if (typeof selected === 'string' && selected.trim()) {
      await excel.saveOutputDirectory(selected.trim())
    }
  } catch (cause) {
    actionError.value = `选定输出目录失败：${String(cause)}`
  } finally {
    pickingOutputDir.value = false
  }
}

function rangeLabel(values: string[]) {
  if (!values.length) return '未选择日期'
  const first = dayjs(values[0])
  if (values.length === 1) return first.format('YYYY 年 M 月 D 日')
  const last = dayjs(values[values.length - 1])
  return `${first.format('YYYY 年 M 月 D 日')} – ${last.format(last.isSame(first, 'year') ? 'M 月 D 日' : 'YYYY 年 M 月 D 日')}`
}

function refreshExports() {
  if (!settings.value.outputDirectory.trim()) {
    exports.value = []
    return
  }
  void loadExports()
}

onBeforeUnmount(() => clearInterval(progressTimer))
watch(
  [() => settings.value.enabled, generationDirectory, () => settings.value.filenameTemplate, dates],
  () => refreshExports(),
  {
    immediate: true,
  },
)
watch(result, (value) => {
  if (value) {
    generationOpen.value = false
    refreshExports()
  }
})

const dialogBlockedReason = computed(() => {
  const activeDates = generationDates.value.length ? generationDates.value : dates.value
  if (!settings.value.outputDirectory.trim()) return '使用前请先选定 Excel 输出目录。'
  if (!validExcelDates(activeDates)) return '请选择有效的日期或日期范围。'
  if (!settings.value.enabled) return '请先在 Excel 设置中启用输出。'
  if (!effectiveTemplatePath.value) return '请先选择 Excel 模板。'
  if (!selectedProvider.value) return '请先在设置中配置并选择可用 AI。'
  return ''
})

function requestGeneration() {
  if (generationBusy.value || exporting.value || disabled.value) return
  actions.discardExcelPreview()
  actionError.value = ''
  exportError.value = ''
  generationDates.value = [...dates.value]
  generationProviderId.value = defaultProvider.value?.id ?? readyProviders.value[0]?.id ?? ''
  generationTemplatePath.value = settings.value.templatePath.trim()
  generationPrompt.value = settings.value.prompt
  generationContentPrompt.value = settings.value.contentPrompt ?? RECOMMENDED_EXCEL_CONTENT_PROMPT
  generationContent.value = ''
  generationPhase.value = 'content'
  generationEditing.value = true
  generationOpen.value = true
}
function editGeneration() {
  if (generationBusy.value || exporting.value) return
  excel.discardWorkbookPreview()
  actionError.value = ''
  exportError.value = ''
  generationEditing.value = false
}
function editContent() {
  if (generationBusy.value || exporting.value) return
  excel.discardWorkbookPreview()
  actionError.value = ''
  exportError.value = ''
  generationEditing.value = true
}
function configureExcel() {
  closeGeneration()
  actions.openExcelSettings()
}
function configureAi() {
  closeGeneration()
  actions.openAiSettings()
}
async function pickTemplate() {
  if (generationBusy.value || exporting.value) return
  actionError.value = ''
  exportError.value = ''
  if (!isTauri()) {
    actionError.value = '请在桌面应用中使用文件选择，或前往 Excel 设置配置模板。'
    return
  }
  const selected = await open({
    title: '选择 Excel 输出模板',
    multiple: false,
    directory: false,
    filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
  })
  if (typeof selected !== 'string') return
  const path = selected.trim()
  if (!/\.xlsx$/i.test(path)) {
    actionError.value = '请选择 .xlsx 格式的 Excel 模板文件。'
    return
  }
  generationTemplatePath.value = path
  recentTemplates.value = rememberExcelTemplate(path, recentTemplates.value)
}
function updateSessionTemplatePath(value: string) {
  const path = value.trim()
  if (!path) return
  actionError.value = ''
  exportError.value = ''
  generationTemplatePath.value = path
  recentTemplates.value = rememberExcelTemplate(path, recentTemplates.value)
}
async function generateContent() {
  if (
    generationBusy.value ||
    exporting.value ||
    disabled.value ||
    dialogBlockedReason.value ||
    generationContentPrompt.value.length > 6000
  )
    return
  const revision = ++generationRevision
  actionError.value = ''
  generationOpen.value = true
  generationStarting.value = true
  generationPhase.value = 'content'
  generationEditing.value = false
  try {
    const options =
      sessionProviderOverride.value || sessionTemplateOverride.value
        ? {
            ...(sessionProviderOverride.value ? { providerId: sessionProviderOverride.value } : {}),
            ...(sessionTemplateOverride.value ? { templatePath: sessionTemplateOverride.value } : {}),
          }
        : undefined
    if (options) {
      await actions.generateExcelContent([...generationDates.value], generationContentPrompt.value, options)
    } else {
      await actions.generateExcelContent([...generationDates.value], generationContentPrompt.value)
    }
    if (revision === generationRevision && !exportError.value && contentDraft.value.trim())
      generationContent.value = contentDraft.value
  } catch (cause) {
    if (revision === generationRevision) actionError.value = `生成报告内容失败：${String(cause)}`
  } finally {
    if (revision === generationRevision) {
      generationStarting.value = false
      if (!contentDraft.value.trim()) generationEditing.value = true
    }
  }
}
async function prepare() {
  if (
    generationBusy.value ||
    exporting.value ||
    disabled.value ||
    dialogBlockedReason.value ||
    !generationContent.value.trim() ||
    !generationPrompt.value.trim() ||
    generationPrompt.value.length > 6000
  )
    return
  const revision = ++generationRevision
  actionError.value = ''
  generationOpen.value = true
  generationStarting.value = true
  generationPhase.value = 'fill'
  generationEditing.value = false
  try {
    const options =
      sessionProviderOverride.value || sessionTemplateOverride.value
        ? {
            ...(sessionProviderOverride.value ? { providerId: sessionProviderOverride.value } : {}),
            ...(sessionTemplateOverride.value ? { templatePath: sessionTemplateOverride.value } : {}),
          }
        : undefined
    if (options) {
      await actions.prepareExcel([...generationDates.value], generationPrompt.value, generationContent.value, options)
    } else {
      await actions.prepareExcel([...generationDates.value], generationPrompt.value, generationContent.value)
    }
  } catch (cause) {
    if (revision === generationRevision) actionError.value = `生成 Excel 预览失败：${String(cause)}`
  } finally {
    if (revision === generationRevision) {
      generationStarting.value = false
    }
  }
}
function closeGeneration() {
  if (exporting.value) return
  generationRevision++
  generationStarting.value = false
  generationOpen.value = false
  actions.discardExcelPreview()
}

async function openDirectory() {
  if (directoryOpening.value) return
  directoryOpening.value = true
  actionError.value = ''
  try {
    await actions.openExcelOutputDirectory()
  } catch (cause) {
    actionError.value = `打开输出目录失败：${String(cause)}`
  } finally {
    directoryOpening.value = false
  }
}

function previewExport(file: ExcelExportFile) {
  previewFilename.value = file.filename
  void openExport(file.path)
}

function formatModified(value: number) {
  return value ? dayjs(value).format('YYYY-MM-DD HH:mm') : ''
}
function formatSize(value: number) {
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  if (value >= 1024) return `${Math.round(value / 1024)} KB`
  return `${value} B`
}

useRegisterPanelTools(() => [
  {
    id: 'excel-generate',
    label: '生成 Excel报告',
    icon: PhFileXls,
    loading: generationBusy.value,
    disabled: generationBusy.value || exporting.value || settingsLoading.value || disabled.value,
    hasPopup: 'dialog',
    onClick: () => requestGeneration(),
  },
  {
    id: 'excel-open-directory',
    label: '打开输出目录',
    icon: PhFolderOpen,
    loading: directoryOpening.value,
    disabled: directoryOpening.value,
    onClick: () => void openDirectory(),
  },
  {
    id: 'excel-refresh',
    label: '刷新已导出报告',
    icon: PhArrowClockwise,
    loading: exportsLoading.value,
    disabled: exportsLoading.value,
    onClick: () => refreshExports(),
  },
])
</script>

<template>
  <div class="excel-module" :aria-busy="generationBusy || exporting || settingsLoading">
    <div class="excel-module-main">
      <p class="excel-module-range">
        <strong>{{ scopeLabel }}</strong>
        <span class="excel-module-range-days">{{ dates.length }} 天</span>
      </p>
      <p v-if="!settings.outputDirectory.trim()" class="excel-module-hint">
        使用前请先选定输出目录
        <button type="button" class="text-action" :disabled="pickingOutputDir" @click="chooseOutputDirectory">
          <PhFolderOpen :size="14" aria-hidden="true" />{{ pickingOutputDir ? '正在选择…' : '选择输出目录…' }}
        </button>
      </p>
      <p v-else-if="blockedReason" class="excel-module-hint">{{ blockedReason }}</p>
      <p v-else-if="exportError || actionError || settingsError" class="excel-module-hint error-text" role="alert">
        {{ exportError || actionError || settingsError }}
      </p>
      <hr class="excel-module-divider" />
      <section class="excel-exports" aria-label="已导出的报告">
        <div class="excel-exports-header">
          <h3>已导出</h3>
          <div v-if="moduleToolsMode !== 'header'" class="excel-module-actions" role="group" aria-label="Excel报告操作">
            <button
              type="button"
              class="excel-generate-button"
              :disabled="generationBusy || exporting || settingsLoading || disabled"
              :title="blockedReason || '生成 Excel报告'"
              aria-label="生成 Excel报告"
              aria-haspopup="dialog"
              :aria-expanded="generationOpen || !!preview"
              aria-controls="excel-generation-dialog"
              @click="requestGeneration"
            >
              <PhCircleNotch v-if="generationBusy" class="spin" :size="16" aria-hidden="true" />
              <PhFileXls v-else :size="16" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="excel-text-button"
              :disabled="directoryOpening"
              aria-label="打开输出目录"
              title="打开输出目录"
              @click="openDirectory"
            >
              <PhCircleNotch v-if="directoryOpening" class="spin" :size="16" aria-hidden="true" />
              <PhFolderOpen v-else :size="16" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="excel-text-button"
              :disabled="exportsLoading"
              aria-label="刷新已导出报告"
              title="刷新已导出报告"
              @click="refreshExports"
            >
              <PhArrowClockwise :size="16" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div class="excel-exports-content">
          <p v-if="!settings.outputDirectory.trim()" class="excel-exports-state">
            选定输出目录后将在此显示历史导出报告
          </p>
          <p v-else-if="exportsLoading" class="excel-exports-state">正在读取已导出报告…</p>
          <p v-else-if="exportsError" class="excel-exports-state error-text" role="alert">{{ exportsError }}</p>
          <p v-else-if="!exports.length" class="excel-exports-state">暂无已导出的报告</p>
          <p v-else-if="!visibleExports.length" class="excel-exports-state">当前选择日期没有对应的报告</p>
          <ul v-else class="excel-export-list">
            <li v-for="file in visibleExports" :key="file.path">
              <button type="button" class="excel-export-item" :title="file.path" @click="previewExport(file)">
                <PhMicrosoftExcelLogo :size="16" aria-hidden="true" />
                <span class="excel-export-name">{{ file.filename }}</span>
                <span class="excel-export-meta">{{ formatModified(file.modified) }} · {{ formatSize(file.size) }}</span>
              </button>
            </li>
          </ul>
          <p v-if="!exportsLoading && !exportsError && undatedExportsCount" class="excel-exports-state">
            另有 {{ undatedExportsCount }} 份报告未标注日期，
            <button type="button" class="text-action" :disabled="directoryOpening" @click="openDirectory">
              在输出目录查看
            </button>
          </p>
        </div>
      </section>
    </div>
    <ExcelPreviewDialog
      v-model:prompt="generationPrompt"
      v-model:content-prompt="generationContentPrompt"
      v-model:content="generationContent"
      v-model:provider-id="generationProviderId"
      :template-path="effectiveTemplatePath"
      :configuring="generationEditing"
      :reviewing-content="reviewingContent"
      :generating-content="contentBusy"
      :provider="selectedProvider?.name ?? defaultProvider?.name ?? ''"
      :providers="providerOptions"
      :template-name="generationTemplate"
      :templates="templateOptions"
      :output-directory="generationDirectory"
      :blocked-reason="dialogBlockedReason"
      :visible="generationOpen || !!preview"
      :preview="preview"
      :preparing="generationBusy"
      :elapsed-seconds="elapsedSeconds"
      :scope-label="rangeLabel(generationDates)"
      :exporting="exporting"
      :error="exportError || actionError"
      @update:template-path="updateSessionTemplatePath"
      @close="closeGeneration"
      @confirm="actions.confirmExcel"
      @generate="generateContent"
      @fill="prepare"
      @edit-content="editContent"
      @regenerate="editGeneration"
      @configure="configureExcel"
      @configure-ai="configureAi"
      @pick-template="pickTemplate"
    />
    <ExcelExportPreviewDialog
      :visible="!!exportPreview || previewOpening || !!previewOpenError"
      :filename="exportPreview?.filename ?? previewFilename"
      :sheets="exportPreview?.sheets ?? []"
      :loading="previewOpening"
      :error="previewOpenError"
      @close="closeExportPreview"
    />
  </div>
</template>
