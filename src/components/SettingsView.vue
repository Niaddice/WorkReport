<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { isTauri } from '@tauri-apps/api/core'
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog'
import {
  PhArrowCircleDown,
  PhDatabase,
  PhDownloadSimple,
  PhFloppyDisk,
  PhGlobe,
  PhHardDrives,
  PhMinus,
  PhMonitor,
  PhPlus,
  PhSparkle,
  PhUploadSimple,
  PhCircleNotch,
  PhCheck,
  PhCopy,
  PhEye,
  PhEyeSlash,
  PhX,
} from '@phosphor-icons/vue'
import { isMacPlatform } from '../lib/shortcuts'
import { aiApi, aiSettingsReady, type AiProvider, type DetectedCli, type TestProviderResult } from '../lib/ai'
import { api } from '../lib/workspace'
import { databaseApi, type LegacyImportOptions, type LegacyWorkspacePreview } from '../lib/database'
import { useSettingsDraft, type AppSettings } from '../lib/settingsDraft'
import { pushMessage } from '../lib/messages'
import { createDialogMotion } from '../lib/dialogMotion'
import ModelPicker from './ModelPicker.vue'
import CliModelPicker from './CliModelPicker.vue'
import SettingHint from './SettingHint.vue'
import { APPEARANCE_SCALES, DEFAULT_APPEARANCE_SCALE, DEFAULT_MODULE_TOOLS_MODE } from '../lib/useAppearance'
import {
  DEFAULT_RAIL_HOLD_MS,
  MIN_RAIL_HOLD_MS,
  MAX_RAIL_HOLD_MS,
  RAIL_HOLD_STEP_MS,
  normalizeRailHoldMs,
} from '../lib/railHoldSettings'
import DatabaseSettings from './DatabaseSettings.vue'
import AppSelect from './AppSelect.vue'
import UpdateSettings from './UpdateSettings.vue'
import ProxySettings from './ProxySettings.vue'
import type { AppUpdater } from '../lib/useUpdater'
import type { GlobalSettingsSection } from '../lib/settingsSections'

const props = defineProps<{
  bundle: AppSettings
  defaultSqlitePath?: string
  sqliteDisplayPath?: string
  storageLabel?: string
  loading: boolean
  saving: boolean
  databaseBusy: boolean
  error: string
  save: (settings: AppSettings) => Promise<boolean>
  updater?: AppUpdater
}>()
const emit = defineEmits<{
  back: []
  databaseBusy: [value: boolean]
  restored: []
}>()
const {
  draft,
  unchanged: workspaceUnchanged,
  save: saveDraft,
  reset: resetDraft,
  saving: draftSaving,
  saved,
  error: draftError,
} = useSettingsDraft(
  () => props.bundle,
  (settings) => props.save(settings),
)
const proxyForm = ref<InstanceType<typeof ProxySettings>>()
const savingProxy = computed(() => proxyForm.value?.saving ?? false)
const unchanged = computed(() => workspaceUnchanged.value && (proxyForm.value?.unchanged ?? true))
const busy = computed(
  () =>
    props.loading ||
    props.saving ||
    props.databaseBusy ||
    draftSaving.value ||
    (proxyForm.value?.loading ?? false) ||
    (proxyForm.value?.saving ?? false),
)
const isMac = isMacPlatform()
const visibleKeyProviderIds = ref<Record<string, boolean>>({})
function toggleKeyVisibility(providerId: string) {
  visibleKeyProviderIds.value[providerId] = !visibleKeyProviderIds.value[providerId]
}
const copiedKeyProviderId = ref<string | null>(null)
let copyTimer: ReturnType<typeof setTimeout> | null = null

async function copyApiKey(apiKey: string, providerId: string) {
  if (!apiKey) return
  try {
    await navigator.clipboard.writeText(apiKey)
    copiedKeyProviderId.value = providerId
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedKeyProviderId.value = null
    }, 1500)
    pushMessage({ tone: 'success', text: '已复制 API Key 到剪贴板' })
  } catch {
    pushMessage({ tone: 'error', text: '复制失败，请手动选择复制' })
  }
}

const railHoldOptions = [
  { key: 'railHoldDelayMs', label: '长按等待时间', description: '按住已打开模块的功能按钮，等待此时长后显示进度圈。' },
  {
    key: 'railHoldDurationMs',
    label: '进度圈完成时间',
    description: '进度圈填满后关闭模块；松开鼠标或移出按钮即可取消。',
  },
] as const
function onRailHoldInput(event: Event, key: (typeof railHoldOptions)[number]['key']) {
  const milliseconds =
    Math.round((Number((event.target as HTMLInputElement).value) * 1000) / RAIL_HOLD_STEP_MS) * RAIL_HOLD_STEP_MS
  draft.value.appearance[key] = normalizeRailHoldMs(milliseconds)
}
const databaseForm = ref<InstanceType<typeof DatabaseSettings>>()
const validationError = ref('')
const saveError = computed(() => validationError.value || props.error || draftError.value || proxyForm.value?.error)
const aiReady = computed(() => aiSettingsReady(draft.value.ai))
function validateAi(): boolean {
  const ai = draft.value.ai
  if (ai.generationPreference.length > 2000 || ai.summaryPrompt.length > 2000) {
    validationError.value = 'AI 提示词不能超过 2000 字。'
    navigate('ai')
    return false
  }
  for (const provider of ai.providers) {
    let message = ''
    if (!provider.name.trim()) message = '请填写 AI 名称。'
    else if (provider.kind === 'http' || provider.kind === 'anthropic') {
      try {
        const url = new URL(provider.baseUrl)
        if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) message = '请填写有效的 AI 接口地址。'
      } catch {
        message = '请填写有效的 AI 接口地址。'
      }
      if (!message && !provider.model.trim()) message = '请填写 AI 模型 ID。'
    } else if (!provider.executable.trim().startsWith('/')) message = '请填写 CLI 的绝对路径，或重新检测本机 CLI。'
    if (message) {
      editingId.value = provider.id
      validationError.value = message
      void navigate('ai', `settings-provider-${provider.id}`)
      return false
    }
  }
  return true
}
let pendingSave: Promise<boolean> | undefined
function saveAll(): Promise<boolean> {
  if (pendingSave) return pendingSave
  pendingSave = performSave().finally(() => {
    pendingSave = undefined
  })
  return pendingSave
}
async function saveProxy(): Promise<boolean> {
  const savedOk = (await proxyForm.value?.save()) ?? true
  if (!savedOk) await navigate('proxy')
  else pushMessage({ tone: 'success', text: '设置已保存' })
  return savedOk
}
async function performSave(): Promise<boolean> {
  if (busy.value) return false
  validationError.value = ''
  if (proxyForm.value && !proxyForm.value.validate()) {
    await navigate('proxy')
    return false
  }
  if (workspaceUnchanged.value) return saveProxy()
  if (databaseForm.value && !databaseForm.value.validate()) {
    validationError.value = '请检查数据库存储配置。'
    void navigate('database')
    return false
  }
  if (!validateAi()) return false
  const savedOk = await saveDraft()
  return savedOk ? saveProxy() : false
}
function reset() {
  resetDraft()
  proxyForm.value?.reset()
  validationError.value = ''
  localError.value = ''
  if (!draft.value.ai.providers.some((provider) => provider.id === editingId.value)) editingId.value = ''
}
watch(
  draft,
  () => {
    validationError.value = ''
  },
  { deep: true, flush: 'sync' },
)
defineExpose({ save: saveAll, unchanged, reset, navigate, savingProxy })
const detected = ref<DetectedCli[]>([])
const detecting = ref(false)
const detectedOnce = ref(false)
const localError = ref('')
const editingId = ref('')
const preset = ref('deepseek')
const presetOptions = [
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'gemini', label: 'Gemini' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'ollama', label: 'Ollama (本地)' },
  { value: 'lmstudio', label: 'LM Studio (本地)' },
  { value: 'codex', label: 'Codex 客户端 / CLI' },
  { value: 'cursor', label: 'Cursor CLI' },
  { value: 'grok', label: 'Grok Build CLI' },
  { value: 'custom', label: '自定义 OpenAI 兼容' },
]
const pageRoot = ref<HTMLElement>()
const contentHeading = ref<HTMLElement>()
const navigation = [
  {
    label: '基础设置',
    items: [
      { id: 'appearance', title: '外观与字体', description: '字号、功能栏与长按关闭', icon: PhMonitor },
      { id: 'database', title: '数据存储', description: '数据导出与云端自动备份', icon: PhDatabase },
      { id: 'proxy', title: '网络代理', description: '本机连接方式与代理服务器', icon: PhGlobe },
      { id: 'updates', title: '应用更新', description: '查看版本与检查更新', icon: PhArrowCircleDown },
    ],
  },
  {
    label: 'AI 助手',
    items: [{ id: 'ai', title: '模型配置', description: '管理模型与默认 AI', icon: PhSparkle }],
  },
] satisfies {
  label: string
  items: { id: GlobalSettingsSection; title: string; description: string; icon: typeof PhMonitor }[]
}[]
const activeSection = ref<GlobalSettingsSection>('appearance')
const exportingAll = ref(false)
const exportDialog = ref<HTMLDialogElement>()
const exportMotion = createDialogMotion(() => exportDialog.value)
const exportChoices = ref({
  journals: true,
  summaries: true,
  history: true,
})
const exportSelectionError = ref('')
const hasExportChoice = computed(
  () => exportChoices.value.journals || exportChoices.value.summaries || exportChoices.value.history,
)

function openExportDialog() {
  if (busy.value || exportingAll.value) return
  exportSelectionError.value = ''
  exportMotion.open()
}

async function closeExportDialog() {
  if (exportingAll.value) return
  exportSelectionError.value = ''
  await exportMotion.close()
}

async function confirmExportToZip() {
  if (busy.value || exportingAll.value) return
  if (!hasExportChoice.value) {
    exportSelectionError.value = '请至少选择一项要导出的数据。'
    return
  }
  if (!isTauri()) {
    exportSelectionError.value = '请在桌面应用中导出 ZIP 压缩包。'
    return
  }
  exportingAll.value = true
  exportSelectionError.value = ''
  try {
    const targetPath = await saveDialog({
      title: '导出数据为 ZIP 压缩包',
      defaultPath: `workreport-export-${dayjs().format('YYYYMMDD-HHmmss')}.zip`,
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    })
    if (typeof targetPath !== 'string' || !targetPath.trim()) return
    const result = await api.exportAllZip(targetPath, exportChoices.value)
    await exportMotion.close()
    const parts: string[] = []
    if (exportChoices.value.journals) parts.push(`日报 ${result.journals} 篇`)
    if (exportChoices.value.summaries) parts.push(`总结 ${result.summaries} 份`)
    if (exportChoices.value.history) parts.push(`历史记录 ${result.history} 条`)
    pushMessage({
      tone: 'success',
      text: `已打包导出到 ZIP：${parts.join(' · ')}。`,
    })
  } catch (cause) {
    exportSelectionError.value = `导出 ZIP 失败：${String(cause)}`
  } finally {
    exportingAll.value = false
  }
}

onBeforeUnmount(() => {
  exportMotion.dispose()
  legacyImportMotion.dispose()
})

const inspectingLegacy = ref(false)
const importingLegacy = ref(false)
const legacyImportDialog = ref<HTMLDialogElement>()
const legacyImportMotion = createDialogMotion(() => legacyImportDialog.value)
const legacyPreview = ref<LegacyWorkspacePreview | null>(null)
const legacyImportError = ref('')
const legacyImportOptions = ref<LegacyImportOptions>({
  includeJournals: true,
  includeSummaries: true,
  includeHistory: true,
  overwriteExisting: false,
})

const legacyTotalFound = computed(() => {
  const preview = legacyPreview.value
  if (!preview) return 0
  return preview.journalsFound + preview.summariesFound + preview.historyFound
})

const canConfirmLegacyImport = computed(() => {
  const preview = legacyPreview.value
  if (!preview) return false
  return (
    (legacyImportOptions.value.includeJournals && preview.journalsFound > 0) ||
    (legacyImportOptions.value.includeSummaries && preview.summariesFound > 0) ||
    (legacyImportOptions.value.includeHistory && preview.historyFound > 0)
  )
})

async function pickAndInspectLegacyDir(reopenIfCancelled = false) {
  if (busy.value || inspectingLegacy.value || importingLegacy.value) return
  if (!isTauri()) {
    pushMessage({ tone: 'info', text: '请在桌面应用中导入旧工作空间数据。' })
    return
  }
  const selected = await openDialog({
    title: '选择旧工作空间目录',
    directory: true,
    multiple: false,
  })
  if (typeof selected !== 'string' || !selected.trim()) {
    if (reopenIfCancelled && legacyPreview.value) {
      legacyImportMotion.open()
    }
    return
  }
  inspectingLegacy.value = true
  legacyImportError.value = ''
  try {
    const preview = await databaseApi.inspectLegacyWorkspace(selected)
    legacyPreview.value = preview
    legacyImportOptions.value = {
      includeJournals: preview.journalsFound > 0,
      includeSummaries: preview.summariesFound > 0,
      includeHistory: preview.historyFound > 0,
      overwriteExisting: false,
    }
    legacyImportMotion.open()
  } catch (cause) {
    pushMessage({ tone: 'error', text: `扫描旧工作空间失败：${String(cause)}` })
    if (reopenIfCancelled && legacyPreview.value) {
      legacyImportMotion.open()
    }
  } finally {
    inspectingLegacy.value = false
  }
}

async function openLegacyImportDialog() {
  await pickAndInspectLegacyDir(false)
}

async function reselectLegacyDirectory() {
  if (inspectingLegacy.value || importingLegacy.value) return
  await legacyImportMotion.close()
  await pickAndInspectLegacyDir(true)
}

async function closeLegacyImportDialog() {
  if (importingLegacy.value) return
  legacyImportError.value = ''
  await legacyImportMotion.close()
}

async function confirmLegacyImport() {
  const preview = legacyPreview.value
  if (!preview || busy.value || importingLegacy.value || !canConfirmLegacyImport.value) return
  importingLegacy.value = true
  legacyImportError.value = ''
  try {
    const result = await databaseApi.importLegacyWorkspace(preview.sourcePath, { ...legacyImportOptions.value })
    await legacyImportMotion.close()
    legacyPreview.value = null
    emit('restored')
    await databaseForm.value?.refreshStorageStats()

    const parts: string[] = []
    if (legacyImportOptions.value.includeJournals) {
      const detail: string[] = []
      if (result.journalsOverwritten > 0) detail.push(`覆盖 ${result.journalsOverwritten} 篇`)
      if (result.journalsSkipped > 0) detail.push(`跳过 ${result.journalsSkipped} 篇`)
      const suffix = detail.length ? `（${detail.join('，')}）` : ''
      parts.push(`日报新增 ${result.journalsImported} 篇${suffix}`)
    }
    if (legacyImportOptions.value.includeSummaries) {
      parts.push(`总结新增 ${result.summariesImported} 份`)
    }
    if (legacyImportOptions.value.includeHistory) {
      parts.push(`历史记录新增 ${result.historyImported} 条`)
    }
    const changed =
      result.journalsImported + result.journalsOverwritten + result.summariesImported + result.historyImported
    pushMessage({
      tone: changed > 0 ? 'success' : 'info',
      text:
        changed > 0
          ? `历史数据导入完成：${parts.join(' · ')}。`
          : '所选旧工作空间中的数据均已存在（或已按规则跳过），未写入重复数据。',
    })
  } catch (cause) {
    legacyImportError.value = `导入历史数据失败：${String(cause)}`
  } finally {
    importingLegacy.value = false
  }
}
const activeGroup = computed(() =>
  navigation.find((group) => group.items.some((item) => item.id === activeSection.value))!,
)
const activeItem = computed(() => activeGroup.value.items.find((item) => item.id === activeSection.value)!)
const sectionChanges = computed<Record<GlobalSettingsSection, boolean>>(() => {
  const current = draft.value
  const stored = props.bundle
  const differs = (left: unknown, right: unknown) => JSON.stringify(left) !== JSON.stringify(right)
  return {
    updates: false,
    proxy: !(proxyForm.value?.unchanged ?? true),
    database: differs(current.database, stored.database),
    appearance: differs(current.appearance, stored.appearance),
    ai: differs(
      [current.ai.providers, current.ai.defaultProviderId],
      [stored.ai.providers, stored.ai.defaultProviderId],
    ),
  }
})
const changedSections = computed(() => Object.values(sectionChanges.value).filter(Boolean).length)
async function navigate(section: GlobalSettingsSection, targetId?: string) {
  activeSection.value = section
  await nextTick()
  const scroller = pageRoot.value?.querySelector<HTMLElement>(`#settings-panel-${section}`)
  scroller?.scrollTo({ top: 0, behavior: 'instant' })
  if (document.querySelector('dialog[open]')) return
  const target = targetId ? document.getElementById(targetId) : undefined
  if (target && scroller?.contains(target)) {
    const top = scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 24
    scroller.scrollTo({ top, behavior: 'instant' })
    target.focus({ preventScroll: true })
  } else contentHeading.value?.focus({ preventScroll: true })
}
function changeScale(step: -1 | 1) {
  const index = APPEARANCE_SCALES.findIndex((scale) => scale === draft.value.appearance.scale)
  const next = APPEARANCE_SCALES[index + step]
  if (!busy.value && next !== undefined) draft.value.appearance.scale = next
}

/** 功能栏可停靠的一侧，默认在右侧。 */
const RAIL_OPTIONS = [
  { id: 'right', label: '右侧' },
  { id: 'left', label: '左侧' },
] as const

/** 各模块悬浮功能按钮的显示方式。 */
const MODULE_TOOLS_OPTIONS = [
  { id: 'floating', label: '悬浮显示' },
  { id: 'header', label: '标题栏收起' },
] as const
function onScaleKeydown(event: KeyboardEvent) {
  if (busy.value) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
    event.preventDefault()
    changeScale(-1)
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
    event.preventDefault()
    changeScale(1)
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    draft.value.appearance.scale =
      event.key === 'Home' ? APPEARANCE_SCALES[0] : APPEARANCE_SCALES[APPEARANCE_SCALES.length - 1]
  }
}
async function detect() {
  detecting.value = true
  localError.value = ''
  try {
    detected.value = await aiApi.detect()
    detectedOnce.value = true
  } catch (cause) {
    localError.value = String(cause)
  } finally {
    detecting.value = false
  }
}
function addCli(cli: DetectedCli) {
  if (cli.cliAvailable === false) return
  const existing = draft.value.ai.providers.find(
    (provider) => provider.kind === cli.kind && provider.executable === cli.executable,
  )
  if (existing) {
    editingId.value = existing.id
    return
  }
  const provider: AiProvider = {
    id: crypto.randomUUID(),
    name: cli.name,
    kind: cli.kind,
    executable: cli.executable,
    model: '',
    baseUrl: '',
    apiKey: '',
  }
  draft.value.ai.providers.push(provider)
  editingId.value = provider.id
}
function isDesktopClientProvider(provider: AiProvider): boolean {
  if (provider.kind !== 'codex') return false
  const exe = provider.executable.trim().toLowerCase()
  return (
    exe.includes('codex.app') ||
    exe.includes('chatgpt.app') ||
    exe.includes('/programs/codex/') ||
    exe.includes('\\programs\\codex\\') ||
    exe.includes('/programs/chatgpt/') ||
    exe.includes('\\programs\\chatgpt\\')
  )
}
async function openClientApp(target: string) {
  try {
    await aiApi.openClientApp(target)
  } catch (cause) {
    pushMessage({ tone: 'error', text: String(cause) })
  }
}
async function addCustom() {
  if (preset.value === 'codex') {
    if (!detectedOnce.value) {
      await detect()
    }
    const foundCodex = detected.value.find((item) => item.kind === 'codex' && item.cliAvailable !== false)
    if (foundCodex) {
      addCli(foundCodex)
      return
    }
    addCli({
      kind: 'codex',
      name: 'Codex 客户端',
      executable: '',
      version: '',
    })
    return
  }
  if (preset.value === 'cursor' || preset.value === 'grok') {
    addCli({
      kind: preset.value,
      name: preset.value === 'cursor' ? 'Cursor' : 'Grok Build',
      executable: '',
      version: '',
    })
    return
  }
  const isAnthropic = preset.value === 'anthropic'
  const isOllama = preset.value === 'ollama'
  const isLmStudio = preset.value === 'lmstudio'
  const name =
    preset.value === 'deepseek'
      ? 'DeepSeek'
      : preset.value === 'gemini'
        ? 'Gemini'
        : isAnthropic
          ? 'Anthropic'
          : isOllama
            ? 'Ollama'
            : isLmStudio
              ? 'LM Studio'
              : '自定义 AI'
  const baseUrl =
    preset.value === 'deepseek'
      ? 'https://api.deepseek.com/v1'
      : preset.value === 'gemini'
        ? 'https://generativelanguage.googleapis.com/v1beta/openai'
        : isAnthropic
          ? 'https://api.anthropic.com/v1'
          : isOllama
            ? 'http://localhost:11434/v1'
            : isLmStudio
              ? 'http://localhost:1234/v1'
              : ''
  const model = preset.value === 'deepseek' ? 'deepseek-chat' : isOllama ? 'qwen2.5:latest' : ''
  const provider: AiProvider = {
    id: crypto.randomUUID(),
    name,
    kind: isAnthropic ? 'anthropic' : 'http',
    executable: '',
    model,
    baseUrl,
    apiKey: '',
  }
  draft.value.ai.providers.push(provider)
  editingId.value = provider.id
}
function remove(id: string) {
  draft.value.ai.providers = draft.value.ai.providers.filter((provider) => provider.id !== id)
  if (draft.value.ai.defaultProviderId === id) draft.value.ai.defaultProviderId = null
  if (editingId.value === id) editingId.value = ''
}
const testingProviderId = ref<string | null>(null)
const testResults = ref<Record<string, TestProviderResult>>({})

async function testConnection(provider: AiProvider) {
  if (testingProviderId.value) return
  testingProviderId.value = provider.id
  try {
    const result = await aiApi.testProvider(provider)
    testResults.value[provider.id] = result
    if (result.success) {
      pushMessage({ tone: 'success', text: `${provider.name || 'AI'} 连接测试成功 (${result.latencyMs}ms)` })
    } else {
      pushMessage({ tone: 'error', text: `${provider.name || 'AI'} 连接失败: ${result.error || '未知错误'}` })
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    testResults.value[provider.id] = {
      success: false,
      latencyMs: 0,
      reply: '',
      error: msg,
    }
    pushMessage({ tone: 'error', text: `${provider.name || 'AI'} 测试失败: ${msg}` })
  } finally {
    testingProviderId.value = null
  }
}
</script>

<template>
  <div class="settings-layout">
    <main ref="pageRoot" class="settings-page">
      <aside class="settings-sidebar">
        <div class="settings-sidebar-heading">
          <h1>设置</h1>
          <p>让记录更贴合你的工作习惯。</p>
        </div>
        <nav class="settings-nav" aria-label="设置分类">
          <div v-for="group in navigation" :key="group.label" class="settings-nav-group">
            <p class="settings-nav-group-title">{{ group.label }}</p>
            <button
              v-for="item in group.items"
              :key="item.id"
              type="button"
              class="settings-nav-item"
              :aria-current="activeSection === item.id ? 'page' : undefined"
              :aria-controls="`settings-panel-${item.id}`"
              @click="navigate(item.id)"
            >
              <span class="settings-nav-icon"><component :is="item.icon" :size="18" aria-hidden="true" /></span>
              <span class="settings-nav-copy"
                ><strong>{{ item.title }}</strong
                ><small>{{ item.description }}</small></span
              >
              <span
                v-if="sectionChanges[item.id]"
                class="settings-nav-dirty"
                role="img"
                aria-label="有未保存的修改"
              ></span>
            </button>
          </div>
        </nav>
        <div class="settings-sidebar-note">
          <PhHardDrives :size="17" aria-hidden="true" /><span
            ><strong>{{ storageLabel || 'SQLite 数据库' }}</strong
            ><br />app设置保存在数据库，代理仅本机</span
          >
        </div>
      </aside>
      <div class="settings-content">
        <header class="settings-content-heading">
          <span class="settings-category-label">{{ activeGroup.label }}</span>
          <h2 ref="contentHeading" tabindex="-1">{{ activeItem.title }}</h2>
          <p>{{ activeItem.description }}</p>
        </header>
        <div class="settings-panels">
          <Transition name="settings-panel">
            <section
              v-show="activeSection === 'appearance'"
              id="settings-panel-appearance"
              tabindex="0"
              class="settings-section settings-panel"
              :inert="activeSection !== 'appearance'"
              aria-labelledby="appearance-settings-title"
            >
              <div class="settings-section-heading">
                <div>
                  <h3 id="appearance-settings-title">外观与字体</h3>
                  <p>调整界面字号、功能栏位置与长按关闭交互，保存后生效。</p>
                </div>
              </div>
              <div class="settings-form-grid">
                <div class="settings-form-item is-top">
                  <div class="settings-form-label">
                    <span id="appearance-scale-label">界面缩放</span>
                    <SettingHint text="仅调整字体大小，保存后应用到整个 App。" />
                  </div>
                  <div class="settings-form-control">
                    <div class="appearance-scale-actions">
                      <div
                        class="appearance-stepper"
                        role="group"
                        aria-labelledby="appearance-scale-label"
                        @keydown="onScaleKeydown"
                      >
                        <button
                          type="button"
                          aria-label="缩小字体"
                          title="缩小字体"
                          :disabled="busy || draft.appearance.scale <= APPEARANCE_SCALES[0]"
                          @click="changeScale(-1)"
                        >
                          <PhMinus :size="14" aria-hidden="true" />
                        </button>
                        <output class="appearance-scale-value" aria-live="polite" aria-atomic="true"
                          ><Transition name="button-label" mode="out-in"
                            ><span :key="draft.appearance.scale">{{ draft.appearance.scale }}%</span></Transition
                          ></output
                        >
                        <button
                          type="button"
                          aria-label="放大字体"
                          title="放大字体"
                          :disabled="busy || draft.appearance.scale >= APPEARANCE_SCALES[APPEARANCE_SCALES.length - 1]"
                          @click="changeScale(1)"
                        >
                          <PhPlus :size="14" aria-hidden="true" />
                        </button>
                      </div>
                      <button
                        type="button"
                        class="text-action appearance-reset"
                        :disabled="busy || draft.appearance.scale === DEFAULT_APPEARANCE_SCALE"
                        @click="draft.appearance.scale = DEFAULT_APPEARANCE_SCALE"
                      >
                        恢复默认
                      </button>
                    </div>
                    <span class="field-hint">80%–120% · 每次 10%</span>
                  </div>
                </div>
                <div class="settings-form-item">
                  <div class="settings-form-label">
                    <span id="appearance-rail-label">功能栏位置</span>
                    <SettingHint text="模块侧边栏停靠在窗口左侧或右侧，默认在右侧。" />
                  </div>
                  <div class="settings-form-control">
                    <div class="appearance-rail-actions" role="group" aria-labelledby="appearance-rail-label">
                      <button
                        v-for="option in RAIL_OPTIONS"
                        :key="option.id"
                        type="button"
                        class="appearance-rail-option"
                        :class="{ 'is-active': draft.appearance.rail === option.id }"
                        :aria-pressed="draft.appearance.rail === option.id"
                        :disabled="busy"
                        @click="draft.appearance.rail = option.id"
                      >
                        {{ option.label }}
                      </button>
                    </div>
                  </div>
                </div>
                <div class="settings-form-item">
                  <div class="settings-form-label">
                    <span id="appearance-module-tools-label">模块功能按钮</span>
                    <SettingHint
                      text="切换各个模块的悬浮功能按钮显示逻辑：悬浮显示在模块内部右上角，或收缩在各模块顶部标题栏齿轮左侧的下拉按钮中。"
                    />
                  </div>
                  <div class="settings-form-control">
                    <div class="appearance-rail-actions" role="group" aria-labelledby="appearance-module-tools-label">
                      <button
                        v-for="option in MODULE_TOOLS_OPTIONS"
                        :key="option.id"
                        type="button"
                        class="appearance-rail-option"
                        :class="{
                          'is-active': (draft.appearance.moduleToolsMode ?? DEFAULT_MODULE_TOOLS_MODE) === option.id,
                        }"
                        :aria-pressed="(draft.appearance.moduleToolsMode ?? DEFAULT_MODULE_TOOLS_MODE) === option.id"
                        :disabled="busy"
                        @click="draft.appearance.moduleToolsMode = option.id"
                      >
                        {{ option.label }}
                      </button>
                    </div>
                  </div>
                </div>
                <div v-for="option in railHoldOptions" :key="option.key" class="settings-form-item is-top">
                  <div class="settings-form-label">
                    <label :id="`${option.key}-label`" :for="option.key">{{ option.label }}</label>
                    <SettingHint :text="option.description" />
                  </div>
                  <div class="settings-form-control">
                    <div class="history-limit rail-hold-slider">
                      <input
                        :id="option.key"
                        type="range"
                        :min="MIN_RAIL_HOLD_MS / 1000"
                        :max="MAX_RAIL_HOLD_MS / 1000"
                        :step="RAIL_HOLD_STEP_MS / 1000"
                        :value="(draft.appearance[option.key] ?? DEFAULT_RAIL_HOLD_MS) / 1000"
                        :aria-labelledby="`${option.key}-label`"
                        :aria-valuetext="`${(draft.appearance[option.key] ?? DEFAULT_RAIL_HOLD_MS) / 1000} 秒`"
                        :disabled="busy"
                        @input="onRailHoldInput($event, option.key)"
                      />
                      <output :for="option.key"
                        >{{ (draft.appearance[option.key] ?? DEFAULT_RAIL_HOLD_MS) / 1000 }} 秒</output
                      >
                    </div>
                    <span class="field-hint">0.5–10 秒 · 每次 0.1 秒 · 默认 2 秒</span>
                  </div>
                </div>
                <div class="settings-form-item is-full is-top">
                  <div class="settings-form-label">
                    <span>字体预览</span>
                  </div>
                  <div class="settings-form-control">
                    <div
                      class="appearance-preview"
                      :style="{
                        '--preview-font-unit': `calc(var(--fluid-font-unit) * ${draft.appearance.scale / 100})`,
                      }"
                    >
                      <span>字体预览 · {{ draft.appearance.scale }}%</span>
                      <strong>每一天，一份工作记录</strong>
                      <p>记录今天的进展，让明天的工作更从容。</p>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </Transition>
          <Transition name="settings-panel">
            <section
              v-show="activeSection === 'database'"
              id="settings-panel-database"
              tabindex="0"
              class="settings-section settings-panel"
              :inert="activeSection !== 'database'"
              aria-labelledby="database-settings-title"
            >
              <div class="settings-section-heading">
                <div>
                  <h3 id="database-settings-title">数据存储、导出与云端备份</h3>
                  <p>数据默认存储在应用安装目录的 SQLite 数据库中，支持按需导出 ZIP 压缩包与云端自动备份。</p>
                </div>
              </div>
              <div class="settings-form-grid">
                <div class="settings-form-item">
                  <div class="settings-form-label">
                    <span>导出数据</span>
                    <SettingHint text="选择导出日报、总结或历史记录（按原保存格式），自动打包为 ZIP 压缩包。" />
                  </div>
                  <div class="settings-form-control-inline">
                    <button
                      id="export-data-button"
                      type="button"
                      class="settings-action-button"
                      :disabled="busy || exportingAll || inspectingLegacy || importingLegacy"
                      @click="openExportDialog"
                    >
                      <PhDownloadSimple :size="15" aria-hidden="true" />
                      <span>{{ exportingAll ? '正在导出…' : '导出数据…' }}</span>
                    </button>
                  </div>
                </div>
                <div class="settings-form-item">
                  <div class="settings-form-label">
                    <span>历史数据导入</span>
                    <SettingHint text="选择旧版工作空间目录，将其中的日报、总结与版本历史导入当前 SQLite 存储。" />
                  </div>
                  <div class="settings-form-control-inline">
                    <button
                      id="import-legacy-button"
                      type="button"
                      class="settings-action-button"
                      :disabled="busy || exportingAll || inspectingLegacy || importingLegacy"
                      @click="openLegacyImportDialog"
                    >
                      <PhUploadSimple :size="15" aria-hidden="true" />
                      <span>{{
                        inspectingLegacy ? '正在扫描…' : importingLegacy ? '正在导入…' : '导入历史数据…'
                      }}</span>
                    </button>
                  </div>
                </div>
              </div>
              <DatabaseSettings ref="databaseForm" v-model="draft.database" :busy="busy" @restored="emit('restored')" />
            </section>
          </Transition>
          <Transition name="settings-panel">
            <section
              v-show="activeSection === 'proxy'"
              id="settings-panel-proxy"
              tabindex="0"
              class="settings-section settings-panel"
              :inert="activeSection !== 'proxy'"
              aria-label="网络代理"
            >
              <ProxySettings ref="proxyForm" :busy="busy" />
            </section>
          </Transition>
          <Transition name="settings-panel">
            <section
              v-show="activeSection === 'updates'"
              id="settings-panel-updates"
              tabindex="0"
              class="settings-section settings-panel"
              :inert="activeSection !== 'updates'"
              aria-label="应用更新"
            >
              <UpdateSettings v-if="updater" :updater="updater" />
            </section>
          </Transition>
          <Transition name="settings-panel">
            <section
              v-show="activeSection === 'ai'"
              id="settings-panel-ai"
              tabindex="0"
              class="settings-section settings-panel"
              :inert="activeSection !== 'ai'"
              aria-labelledby="ai-settings-title"
            >
              <div class="settings-section-heading">
                <div>
                  <h3 id="ai-settings-title">可用模型</h3>
                  <p>选择一个默认 AI，用于润色、总结、Excel 填充和 Git 提交说明。</p>
                </div>
                <button class="text-action" :disabled="detecting || busy" @click="detect">
                  <Transition name="button-label" mode="out-in"
                    ><span :key="String(detecting)">{{
                      detecting ? '正在检测…' : '检测客户端 / CLI'
                    }}</span></Transition
                  >
                </button>
              </div>
              <Transition name="settings-reveal">
                <div v-if="detectedOnce" class="settings-reveal-shell">
                  <div class="settings-reveal-inner">
                    <div class="detected-clis">
                      <p v-if="!detected.length" class="settings-muted">
                        未检测到 Codex、Claude Code、OpenCode、Cursor 或 Grok 客户端或
                        CLI。可先安装并登录对应客户端/CLI，或在下方手动添加。
                      </p>
                      <article
                        v-for="cli in detected"
                        :key="`${cli.kind}:${cli.executable || cli.appPath}`"
                        class="detected-row"
                      >
                        <div>
                          <strong
                            >{{ cli.name }}<span v-if="cli.appPath" class="detected-badge">桌面客户端</span
                            ><small>{{ cli.version }}</small></strong
                          ><span>{{ cli.executable || cli.appPath }}</span>
                          <p v-if="cli.message" class="field-hint">{{ cli.message }}</p>
                        </div>
                        <div class="detected-actions">
                          <button
                            class="text-action"
                            :disabled="busy || cli.cliAvailable === false"
                            @click="addCli(cli)"
                          >
                            <Transition name="button-label" mode="out-in"
                              ><span
                                :key="
                                  String(draft.ai.providers.some((provider) => provider.executable === cli.executable))
                                "
                                >{{
                                  cli.cliAvailable === false
                                    ? '需安装 CLI'
                                    : draft.ai.providers.some((provider) => provider.executable === cli.executable)
                                      ? '已添加'
                                      : '添加'
                                }}</span
                              ></Transition
                            >
                          </button>
                          <button
                            v-if="cli.appPath"
                            type="button"
                            class="text-action muted-action"
                            :disabled="busy"
                            @click="openClientApp(cli.appPath)"
                          >
                            打开客户端
                          </button>
                        </div>
                      </article>
                    </div>
                  </div>
                </div>
              </Transition>
              <div class="settings-form-grid" style="margin-bottom: 20px">
                <div class="settings-form-item">
                  <div class="settings-form-label">
                    <label for="ai-preset">添加 AI</label>
                  </div>
                  <div class="settings-form-control-inline custom-ai-add">
                    <AppSelect id="ai-preset" v-model="preset" :options="presetOptions" :disabled="busy" /><button
                      class="text-action"
                      :disabled="busy"
                      @click="addCustom"
                    >
                      添加
                    </button>
                  </div>
                </div>
                <div class="settings-form-item">
                  <div class="settings-form-label">
                    <span>默认 AI</span>
                  </div>
                  <div class="settings-form-control-inline">
                    <span class="field-hint">{{ aiReady ? '就绪：是' : '就绪：否' }}</span>
                    <button
                      v-if="draft.ai.providers.length"
                      class="text-action muted-action"
                      :disabled="busy || !draft.ai.defaultProviderId"
                      @click="draft.ai.defaultProviderId = null"
                    >
                      暂不设置默认 AI
                    </button>
                  </div>
                </div>
              </div>
              <Transition name="status-fade">
                <div v-if="!draft.ai.providers.length" class="settings-empty-card">
                  <div class="settings-empty-icon">
                    <PhSparkle :size="24" aria-hidden="true" />
                  </div>
                  <p class="settings-empty-title">尚未配置 AI</p>
                  <p class="settings-empty-desc">检测本机 CLI，或从上方选择预设添加模型接口。</p>
                </div>
              </Transition>
              <TransitionGroup name="provider-list" tag="div" class="provider-list">
                <article
                  v-for="provider in draft.ai.providers"
                  :id="`settings-provider-${provider.id}`"
                  :key="provider.id"
                  tabindex="-1"
                  class="provider-card"
                  :class="{ 'provider-default': draft.ai.defaultProviderId === provider.id }"
                >
                  <div class="provider-heading">
                    <label class="provider-choice"
                      ><input
                        :disabled="busy"
                        :checked="draft.ai.defaultProviderId === provider.id"
                        type="radio"
                        name="default-ai"
                        :value="provider.id"
                        @change="draft.ai.defaultProviderId = provider.id"
                      /><span
                        >{{ provider.name || '未命名 AI'
                        }}<small>{{
                          provider.kind === 'http'
                            ? provider.model || 'OpenAI 兼容接口'
                            : provider.kind === 'anthropic'
                              ? provider.model || 'Anthropic 兼容接口'
                              : isDesktopClientProvider(provider)
                                ? '桌面客户端内置'
                                : '本机 CLI'
                        }}</small></span
                      ></label
                    >
                    <div class="provider-actions">
                      <Transition name="status-fade"
                        ><span v-if="draft.ai.defaultProviderId === provider.id" class="default-label"
                          >默认 AI</span
                        ></Transition
                      ><button
                        class="text-action"
                        :aria-expanded="editingId === provider.id"
                        :disabled="busy"
                        @click="editingId = editingId === provider.id ? '' : provider.id"
                      >
                        <Transition name="button-label" mode="out-in"
                          ><span :key="String(editingId === provider.id)">{{
                            editingId === provider.id ? '收起' : '编辑'
                          }}</span></Transition
                        ></button
                      ><button class="text-action muted-action" :disabled="busy" @click="remove(provider.id)">
                        移除
                      </button>
                    </div>
                  </div>
                  <Transition name="settings-reveal">
                    <div
                      v-show="editingId === provider.id"
                      class="settings-reveal-shell"
                      :inert="editingId !== provider.id"
                    >
                      <div class="settings-reveal-inner">
                        <div class="provider-fields settings-form-grid">
                          <label class="settings-form-item"
                            ><span class="settings-form-label">名称</span>
                            <div class="settings-form-control">
                              <input
                                v-model="provider.name"
                                :disabled="busy"
                                type="text"
                                placeholder="为这项 AI 起个名字"
                              />
                            </div>
                          </label>
                          <template v-if="provider.kind === 'http' || provider.kind === 'anthropic'">
                            <label class="settings-form-item"
                              ><span class="settings-form-label">接口地址</span>
                              <div class="settings-form-control">
                                <input
                                  v-model="provider.baseUrl"
                                  :disabled="busy"
                                  type="url"
                                  :placeholder="
                                    provider.kind === 'anthropic'
                                      ? 'https://api.anthropic.com/v1'
                                      : 'https://example.com/v1'
                                  "
                                  spellcheck="false"
                                />
                              </div>
                            </label>
                            <label class="settings-form-item setting-secret-field">
                              <span class="settings-form-label">API Key</span>
                              <div class="settings-form-control">
                                <div class="setting-secret-input-wrap">
                                  <input
                                    v-model="provider.apiKey"
                                    :disabled="busy"
                                    :type="visibleKeyProviderIds[provider.id] ? 'text' : 'password'"
                                    placeholder="填写 API Key，本地服务可留空"
                                    autocomplete="off"
                                    spellcheck="false"
                                  />
                                  <div class="setting-secret-actions">
                                    <button
                                      v-if="provider.apiKey"
                                      type="button"
                                      class="secret-action-btn"
                                      :title="copiedKeyProviderId === provider.id ? '已复制' : '复制 API Key'"
                                      :aria-label="copiedKeyProviderId === provider.id ? '已复制' : '复制 API Key'"
                                      :disabled="busy"
                                      @click="copyApiKey(provider.apiKey, provider.id)"
                                    >
                                      <PhCheck
                                        v-if="copiedKeyProviderId === provider.id"
                                        :size="14"
                                        aria-hidden="true"
                                      />
                                      <PhCopy v-else :size="14" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      class="secret-action-btn"
                                      :title="visibleKeyProviderIds[provider.id] ? '隐藏 API Key' : '显示 API Key'"
                                      :aria-label="visibleKeyProviderIds[provider.id] ? '隐藏 API Key' : '显示 API Key'"
                                      :disabled="busy"
                                      @click="toggleKeyVisibility(provider.id)"
                                    >
                                      <PhEyeSlash
                                        v-if="visibleKeyProviderIds[provider.id]"
                                        :size="14"
                                        aria-hidden="true"
                                      />
                                      <PhEye v-else :size="14" aria-hidden="true" />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            </label>
                            <div class="settings-form-item is-top">
                              <div class="settings-form-label">
                                <span>连接测试</span>
                              </div>
                              <div class="settings-form-control">
                                <div class="provider-test-bar">
                                  <button
                                    type="button"
                                    class="text-action test-provider-btn"
                                    :disabled="busy || testingProviderId === provider.id"
                                    @click="testConnection(provider)"
                                  >
                                    <PhCircleNotch
                                      v-if="testingProviderId === provider.id"
                                      class="spin"
                                      :size="14"
                                      aria-hidden="true"
                                    />
                                    <span>{{ testingProviderId === provider.id ? '正在测试…' : '测试连接' }}</span>
                                  </button>
                                  <span
                                    v-if="testResults[provider.id]"
                                    class="provider-test-result"
                                    :class="{
                                      'is-success': testResults[provider.id]?.success,
                                      'is-error': !testResults[provider.id]?.success,
                                    }"
                                  >
                                    <PhCheck v-if="testResults[provider.id]?.success" :size="14" aria-hidden="true" />
                                    <PhX v-else :size="14" aria-hidden="true" />
                                    <span>{{
                                      testResults[provider.id]?.success
                                        ? `连接成功 (${testResults[provider.id]?.latencyMs}ms)`
                                        : testResults[provider.id]?.error || '连接失败'
                                    }}</span>
                                  </span>
                                </div>
                              </div>
                            </div>
                            <ModelPicker
                              v-model="provider.model"
                              :base-url="provider.baseUrl"
                              :api-key="provider.apiKey"
                              :kind="provider.kind"
                              :disabled="busy"
                            />
                            <p class="field-hint settings-form-span-full">
                              {{
                                provider.kind === 'anthropic'
                                  ? '支持 Anthropic Messages 兼容接口'
                                  : '支持 Chat Completions（OpenAI）兼容接口'
                              }}，密钥保存在本机应用配置中。
                            </p>
                          </template>
                          <template v-else>
                            <div class="settings-form-item is-top">
                              <div class="settings-form-label">
                                <span>连接测试</span>
                              </div>
                              <div class="settings-form-control">
                                <div class="provider-test-bar">
                                  <button
                                    type="button"
                                    class="text-action test-provider-btn"
                                    :disabled="busy || testingProviderId === provider.id"
                                    @click="testConnection(provider)"
                                  >
                                    <PhCircleNotch
                                      v-if="testingProviderId === provider.id"
                                      class="spin"
                                      :size="14"
                                      aria-hidden="true"
                                    />
                                    <span>{{ testingProviderId === provider.id ? '正在测试…' : '测试连接' }}</span>
                                  </button>
                                  <button
                                    v-if="isDesktopClientProvider(provider)"
                                    type="button"
                                    class="text-action muted-action"
                                    :disabled="busy"
                                    @click="openClientApp(provider.executable)"
                                  >
                                    打开客户端
                                  </button>
                                  <span
                                    v-if="testResults[provider.id]"
                                    class="provider-test-result"
                                    :class="{
                                      'is-success': testResults[provider.id]?.success,
                                      'is-error': !testResults[provider.id]?.success,
                                    }"
                                  >
                                    <PhCheck v-if="testResults[provider.id]?.success" :size="14" aria-hidden="true" />
                                    <PhX v-else :size="14" aria-hidden="true" />
                                    <span>{{
                                      testResults[provider.id]?.success
                                        ? `连接成功 (${testResults[provider.id]?.latencyMs}ms)`
                                        : testResults[provider.id]?.error || '连接失败'
                                    }}</span>
                                  </span>
                                </div>
                              </div>
                            </div>
                            <label class="settings-form-item is-full"
                              ><span class="settings-form-label">{{
                                isDesktopClientProvider(provider) ? '客户端内置路径' : 'CLI 路径'
                              }}</span>
                              <div class="settings-form-control">
                                <input v-model="provider.executable" :disabled="busy" type="text" spellcheck="false" />
                              </div>
                            </label>
                            <CliModelPicker
                              v-model="provider.model"
                              :kind="provider.kind"
                              :executable="provider.executable"
                              :disabled="busy"
                            />
                            <p v-if="isDesktopClientProvider(provider)" class="field-hint settings-form-span-full">
                              直接复用 Codex / ChatGPT 桌面客户端内置引擎与登录状态，无需在终端安装
                              CLI。如连接测试失败，请打开客户端确认已登录。
                            </p>
                            <p v-else class="field-hint settings-form-span-full">
                              使用 CLI 已有的登录状态。首次使用前请在终端完成登录。本机 CLI
                              每次调用都要启动子进程，通常比模型接口慢，请预留等待时间。
                            </p>
                          </template>
                        </div>
                      </div>
                    </div>
                  </Transition>
                </article>
              </TransitionGroup>
              <div class="ai-settings-footer">
                <span
                  >默认 AI 就绪：{{
                    aiReady ? '是' : '否'
                  }}。日报润色提示词在「编辑」模块设置中调整，框选总结提示词在「总结」模块设置中调整。</span
                >
              </div>
              <Transition name="status-fade"
                ><p v-if="localError" class="settings-error" role="alert">{{ localError }}</p></Transition
              >
            </section>
          </Transition>
        </div>
      </div>
    </main>
    <footer class="settings-savebar" aria-label="保存全部设置">
      <div class="settings-savebar-inner">
        <div
          class="settings-save-status"
          :class="{ 'has-changes': !unchanged, 'has-error': !!saveError }"
          aria-live="polite"
          aria-atomic="true"
        >
          <p v-if="saveError" class="settings-save-error" role="alert">{{ saveError }}</p>
          <p v-else-if="loading">正在读取设置…</p>
          <p v-else-if="databaseBusy">正在处理数据库操作…</p>
          <p v-else-if="busy">正在保存全部设置…</p>
          <p v-else-if="!unchanged">{{ changedSections }} 个设置分类待保存</p>
          <p v-else class="settings-save-saved">
            <PhCheck v-if="saved" :size="15" class="saved-check-icon" aria-hidden="true" />
            {{ saved ? '设置已保存' : '所有修改已保存' }}
          </p>
          <span>{{ unchanged ? '修改设置后，在这里统一保存。' : '切换分类会保留修改，点击保存后统一生效。' }}</span>
        </div>
        <button type="button" class="settings-save-button" :disabled="busy || unchanged" @click="saveAll">
          <PhFloppyDisk :size="18" aria-hidden="true" /><Transition name="button-label" mode="out-in"
            ><span :key="String(busy)">{{ busy ? '正在保存…' : '保存设置' }}</span></Transition
          >
          <kbd v-if="!busy" class="settings-save-kbd" aria-hidden="true">{{ isMac ? '⌘S' : 'Ctrl+S' }}</kbd>
        </button>
      </div>
    </footer>
    <dialog
      ref="exportDialog"
      tabindex="-1"
      role="dialog"
      aria-modal="true"
      class="confirmation-dialog export-options-dialog"
      aria-labelledby="export-options-title"
      aria-describedby="export-options-description"
      @cancel.prevent="!exportingAll && closeExportDialog()"
    >
      <div class="dialog-icon"><PhDownloadSimple :size="26" weight="light" /></div>
      <h2 id="export-options-title">导出数据</h2>
      <p id="export-options-description">选择要导出的数据内容，将按原保存格式打包为 ZIP 压缩包。</p>
      <div class="export-options-list">
        <label class="export-option-row">
          <span class="export-option-check">
            <input v-model="exportChoices.journals" type="checkbox" :disabled="exportingAll" />
            <span>日报</span>
          </span>
          <span class="export-option-desc">.md / .txt 原格式</span>
        </label>
        <label class="export-option-row">
          <span class="export-option-check">
            <input v-model="exportChoices.summaries" type="checkbox" :disabled="exportingAll" />
            <span>总结</span>
          </span>
          <span class="export-option-desc">.md 原格式</span>
        </label>
        <label class="export-option-row">
          <span class="export-option-check">
            <input v-model="exportChoices.history" type="checkbox" :disabled="exportingAll" />
            <span>历史记录</span>
          </span>
          <span class="export-option-desc">.md / .txt 原格式</span>
        </label>
      </div>
      <p v-if="exportSelectionError" class="error-text dialog-error" role="alert">{{ exportSelectionError }}</p>
      <div class="dialog-actions">
        <md-text-button
          class="dialog-button dialog-button-secondary"
          data-window-close="default"
          :disabled="exportingAll"
          @click="closeExportDialog"
          >取消</md-text-button
        >
        <md-filled-button
          class="dialog-button dialog-button-primary"
          :disabled="exportingAll || !hasExportChoice"
          @click="confirmExportToZip"
          >{{ exportingAll ? '正在导出…' : '导出 ZIP' }}</md-filled-button
        >
      </div>
    </dialog>
    <dialog
      ref="legacyImportDialog"
      tabindex="-1"
      role="dialog"
      aria-modal="true"
      class="confirmation-dialog legacy-import-dialog"
      aria-labelledby="legacy-import-title"
      aria-describedby="legacy-import-description"
      @cancel.prevent="!importingLegacy && closeLegacyImportDialog()"
    >
      <div class="dialog-icon"><PhUploadSimple :size="26" weight="light" /></div>
      <h2 id="legacy-import-title">历史数据导入</h2>
      <p id="legacy-import-description">
        {{
          legacyTotalFound > 0
            ? '已扫描所选旧工作空间目录，确认需要导入到当前存储的数据项：'
            : '未在所选目录中检测到可导入的历史日报、总结或版本记录。'
        }}
      </p>
      <div v-if="legacyPreview" class="legacy-import-body">
        <div class="cloud-sync-meta legacy-import-path-card">
          <div class="legacy-import-path-row">
            <span>来源目录</span>
            <strong :title="legacyPreview.sourcePath">{{ legacyPreview.sourcePath }}</strong>
            <button
              type="button"
              class="text-action"
              :disabled="importingLegacy || inspectingLegacy"
              @click="reselectLegacyDirectory"
            >
              更换目录
            </button>
          </div>
          <p v-if="legacyPreview.hasLegacySqlite" class="field-hint">已同步识别目录内的旧版 SQLite 数据。</p>
        </div>

        <div v-if="legacyTotalFound > 0" class="export-options-list">
          <label class="export-option-row">
            <span class="export-option-check">
              <input
                v-model="legacyImportOptions.includeJournals"
                type="checkbox"
                :disabled="importingLegacy || legacyPreview.journalsFound === 0"
              />
              <span>日报</span>
            </span>
            <span class="export-option-desc">
              共 {{ legacyPreview.journalsFound }} 篇（新增 {{ legacyPreview.journalsNew }}
              <template v-if="legacyPreview.journalsConflicting > 0">
                · 冲突 {{ legacyPreview.journalsConflicting }}
              </template>
              <template v-if="legacyPreview.journalsIdentical > 0">
                · 已存在 {{ legacyPreview.journalsIdentical }}
              </template>
              ）
            </span>
          </label>
          <label class="export-option-row">
            <span class="export-option-check">
              <input
                v-model="legacyImportOptions.includeSummaries"
                type="checkbox"
                :disabled="importingLegacy || legacyPreview.summariesFound === 0"
              />
              <span>总结</span>
            </span>
            <span class="export-option-desc">
              共 {{ legacyPreview.summariesFound }} 份（新增 {{ legacyPreview.summariesNew }}
              <template v-if="legacyPreview.summariesExisting > 0">
                · 已存在 {{ legacyPreview.summariesExisting }}
              </template>
              ）
            </span>
          </label>
          <label class="export-option-row">
            <span class="export-option-check">
              <input
                v-model="legacyImportOptions.includeHistory"
                type="checkbox"
                :disabled="importingLegacy || legacyPreview.historyFound === 0"
              />
              <span>历史记录</span>
            </span>
            <span class="export-option-desc">
              共 {{ legacyPreview.historyFound }} 条（新增 {{ legacyPreview.historyNew }}
              <template v-if="legacyPreview.historyExisting > 0">
                · 已存在 {{ legacyPreview.historyExisting }}
              </template>
              ）
            </span>
          </label>
        </div>

        <div
          v-if="legacyImportOptions.includeJournals && legacyPreview.journalsConflicting > 0"
          class="legacy-import-conflict"
        >
          <span class="legacy-import-conflict-title">
            检测到 {{ legacyPreview.journalsConflicting }} 篇日期与现有日报存在内容差异：
          </span>
          <label class="legacy-import-radio">
            <input
              v-model="legacyImportOptions.overwriteExisting"
              type="radio"
              name="legacy-conflict-policy"
              :value="false"
              :disabled="importingLegacy"
            />
            <span>跳过已有日报（保留现有内容）</span>
          </label>
          <label class="legacy-import-radio">
            <input
              v-model="legacyImportOptions.overwriteExisting"
              type="radio"
              name="legacy-conflict-policy"
              :value="true"
              :disabled="importingLegacy"
            />
            <span>覆盖已有日报（覆盖前自动保存原内容到历史记录）</span>
          </label>
        </div>

        <ul v-if="legacyPreview.warnings.length" class="legacy-import-warnings">
          <li v-for="(warning, idx) in legacyPreview.warnings.slice(0, 3)" :key="idx">{{ warning }}</li>
        </ul>
      </div>
      <p v-if="legacyImportError" class="error-text dialog-error" role="alert">{{ legacyImportError }}</p>
      <div class="dialog-actions">
        <md-text-button
          class="dialog-button dialog-button-secondary"
          data-window-close="default"
          :disabled="importingLegacy"
          @click="closeLegacyImportDialog"
          >取消</md-text-button
        >
        <md-filled-button
          class="dialog-button dialog-button-primary"
          :disabled="importingLegacy || !canConfirmLegacyImport"
          @click="confirmLegacyImport"
          >{{ importingLegacy ? '正在导入…' : '开始导入' }}</md-filled-button
        >
      </div>
    </dialog>
  </div>
</template>
