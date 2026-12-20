<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { PhFileXls, PhFolderOpen, PhGearSix } from '@phosphor-icons/vue'
import ExcelPreviewDialog from './ExcelPreviewDialog.vue'
import { aiProviderReady } from '../lib/ai'
import {
  RECOMMENDED_EXCEL_CONTENT_PROMPT,
  excelTemplateName,
  loadRecentExcelTemplates,
  rememberExcelTemplate,
  validExcelDates,
} from '../lib/useExcel'
import { useModuleContext } from '../modules/context'
import { pushMessage } from '../lib/messages'

const context = useModuleContext()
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
} = excel

const actionError = ref('')
const directoryOpening = ref(false)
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
const pickingTemplate = ref(false)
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

/** 与总结使用同一日历选择，单日不扩展为整周。 */
const dates = computed(() =>
  context.rangeDates.value.length ? [...new Set(context.rangeDates.value)].sort() : [selectedDate.value],
)

function rangeLabel(values: string[]) {
  if (!values.length) return '未选择日期'
  const first = dayjs(values[0])
  if (values.length === 1) return first.format('YYYY 年 M 月 D 日')
  const last = dayjs(values[values.length - 1])
  return `${first.format('YYYY 年 M 月 D 日')} – ${last.format(last.isSame(first, 'year') ? 'M 月 D 日' : 'YYYY 年 M 月 D 日')}`
}

onBeforeUnmount(() => clearInterval(progressTimer))
watch(result, (value) => {
  if (!value) return
  generationOpen.value = false
})

const dialogBlockedReason = computed(() => {
  const activeDates = generationDates.value.length ? generationDates.value : dates.value
  if (!validExcelDates(activeDates)) return '请选择有效的日期或日期范围。'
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
  actions.openExcelSettings()
}
function configureAi() {
  actions.openAiSettings()
}
async function pickTemplate() {
  if (generationBusy.value || exporting.value || pickingTemplate.value) return
  actionError.value = ''
  exportError.value = ''
  if (!isTauri()) {
    actionError.value = '请在桌面应用中使用文件选择，或前往 Excel 设置配置模板。'
    pushMessage({ tone: 'error', text: actionError.value })
    return
  }
  const revision = generationRevision
  pickingTemplate.value = true
  try {
    const selected = await open({
      title: '选择 Excel 输出模板',
      multiple: false,
      directory: false,
      filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
    })
    if (revision !== generationRevision || typeof selected !== 'string') return
    if (!/\.xlsx$/i.test(selected.trim())) {
      actionError.value = '请选择 .xlsx 格式的 Excel 模板文件。'
      return
    }
    updateSessionTemplatePath(selected)
  } catch (cause) {
    if (revision === generationRevision) actionError.value = `选择模板失败：${String(cause)}`
  } finally {
    pickingTemplate.value = false
  }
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
  if (!effectiveTemplatePath.value) {
    await pickTemplate()
    if (!effectiveTemplatePath.value || !reviewingContent.value) return
  }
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
  exportError.value = ''
  try {
    await actions.openExcelOutputDirectory()
    if (exportError.value) pushMessage({ tone: 'error', text: exportError.value })
  } catch (cause) {
    actionError.value = `打开输出目录失败：${String(cause)}`
    pushMessage({ tone: 'error', text: actionError.value })
  } finally {
    directoryOpening.value = false
  }
}

const tools = computed(() => [
  {
    id: 'excel-generate',
    label: '生成 Excel 报告',
    icon: PhFileXls,
    loading: generationBusy.value,
    disabled: generationBusy.value || exporting.value || settingsLoading.value || disabled.value,
    hasPopup: 'dialog' as const,
    separatorBefore: true,
    onClick: () => requestGeneration(),
  },
  {
    id: 'excel-open-directory',
    label: '打开输出目录',
    icon: PhFolderOpen,
    loading: directoryOpening.value,
    disabled: directoryOpening.value || (!generationDirectory.value && !excel.lastOutputDirectory?.value),
    onClick: () => void openDirectory(),
  },
  {
    id: 'excel-settings',
    label: 'Excel 设置',
    icon: PhGearSix,
    disabled: generationBusy.value || exporting.value,
    hasPopup: 'dialog' as const,
    onClick: () => configureExcel(),
  },
])
</script>

<template>
  <slot :tools="tools" />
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
    :error="exportError || actionError || settingsError"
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
</template>
