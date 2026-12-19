<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { PhCircleNotch } from '@phosphor-icons/vue'
import AppToolbar from './components/AppToolbar.vue'
import AppRail from './components/AppRail.vue'
import SkinDialog from './components/SkinDialog.vue'
import GlobalSearchDialog from './components/GlobalSearchDialog.vue'
import ShortcutsDialog from './components/ShortcutsDialog.vue'
import SettingsView from './components/SettingsView.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import ModuleSettingsDialog from './components/ModuleSettingsDialog.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import CloudSyncDiffDialog from './components/CloudSyncDiffDialog.vue'
import SettingsLeaveDialog from './components/SettingsLeaveDialog.vue'
import MessageHost from './components/MessageHost.vue'
import ButtonTooltip from './components/ButtonTooltip.vue'
import { api, type AppInfo, type Document } from './lib/workspace'
import { cheatsheetShortcut, historyShortcut, saveShortcut, searchShortcut } from './lib/shortcuts'
import { installContextMenuGuard } from './lib/contextMenus'
import TextContextMenu from './components/TextContextMenu.vue'
import { useJournal } from './lib/useJournal'
import { aiSummarySource, organizeDirectSummary, plainTextSummary } from './lib/summary'
import { aiProviderReady, useAi } from './lib/ai'
import ModuleBoard from './components/ModuleBoard.vue'
import type { DropSide, LayoutMetrics, ModuleId, ModuleType } from './modules/types'
import { isModuleId, moduleType } from './modules/types'
import { MODULE_CONTEXT, type CalendarHandle, type EditorHandle, type ModuleActions } from './modules/context'
import { useModuleLayout } from './modules/useModuleLayout'
import { skinById, toggleSkinMode, type SkinId } from './lib/skins'
import { resolveFontFamilyStack, useAppearance } from './lib/useAppearance'
import { validExcelDates, useExcel } from './lib/useExcel'
import { useSummaryOutput, type SummaryExportFormat } from './lib/useSummaryOutput'
import { settingsApi, type AppSettings } from './lib/settingsDraft'
import type { GlobalSettingsSection } from './lib/settingsSections'
import type { SettingSearchTarget } from './lib/settingsSearch'
import {
  databaseApi,
  cloneDatabaseSettings,
  DEFAULT_DATABASE_SETTINGS,
  type CloudBackupProvider,
  type CloudSyncComparison,
} from './lib/database'
import { dateKey } from './lib/calendar'
import { useHolidays } from './lib/holidays'
import { useHolidayReminder } from './lib/useHolidayReminder'
import { clearMessages, dismissMessage, pushMessage } from './lib/messages'
import { useJournalPreview } from './lib/useJournalPreview'
import { useGit } from './lib/useGit'
import { useUpdater } from './lib/useUpdater'
import UpdateDialog from './components/UpdateDialog.vue'

const nativeApp = isTauri()
const updater = useUpdater({ beforeInstall: prepareForUpdate })
const journal: ReturnType<typeof useJournal> = useJournal()
const { ready: journalReady, entries, selectedDate, document: activeDocument, dirty, busy, saving, error } = journal
const ai = useAi()
const appearance = useAppearance()
const excel = useExcel()
let excelGenerationRevision = 0
const summaryOutput = useSummaryOutput()
const holidays = useHolidays()
const git = useGit()
const { state: holidayState, loading: holidayLoading, syncing: holidaySyncing, error: holidayError } = holidays
const holidayReady = ref(false)
const appInfo = ref<AppInfo | null>(null)
const {
  settings: excelSettings,
  preparing: excelPreparing,
  generatingContent: excelGeneratingContent,
  exporting: excelExporting,
} = excel
const {
  scale: appearanceScale,
  rail: appearanceRail,
  moduleToolsMode,
  fontFamily: appearanceFontFamily,
  loading: appearanceLoading,
  error: appearanceError,
} = appearance
watch(
  appearanceScale,
  (scale) => {
    document.documentElement.style.setProperty('--font-scale', String(scale / 100))
  },
  { immediate: true, flush: 'sync' },
)
watch(
  appearanceFontFamily,
  (fontFamily) => {
    document.documentElement.style.setProperty('--app-font-family', resolveFontFamilyStack(fontFamily))
  },
  { immediate: true, flush: 'sync' },
)
const { settings: aiSettings, error: aiSettingsError, defaultProvider, summaryVisible, summaryResult } = ai
watch(summaryResult, () => summaryOutput.clearExport())
const page = ref<'home' | 'settings'>('home')
const startupPending = ref(nativeApp)
const requestingAi = ref(false)
const excelBusy = computed(() => excelGeneratingContent.value || excelPreparing.value || excelExporting.value)
const summarySelectionDates = ref<string[]>([])
const settingsView = ref<InstanceType<typeof SettingsView>>()
const moduleSettingsDialog = ref<InstanceType<typeof ModuleSettingsDialog>>()
/** 当前从模块标题栏打开设置的模块；为空表示没有模块设置弹窗。 */
const moduleSettingsModule = ref<ModuleType | null>(null)
const moduleSettingsSource = ref<ModuleId | null>(null)
const moduleSettingsInitialSection = ref<string | null>(null)
const moduleSettingsVisible = computed(() => moduleSettingsModule.value !== null)
const moduleSettingsBusy = computed(() => settingsLoading.value || settingsSaving.value || databaseBusy.value)
const appRail = ref<InstanceType<typeof AppRail>>()
const settingsCloseTarget = ref<'settings' | 'close'>('settings')
function settingsButtonRect() {
  return appRail.value?.getSettingsRect() ?? null
}
const databaseSettings = ref(cloneDatabaseSettings(DEFAULT_DATABASE_SETTINGS))
const databaseLoading = ref(false)
const settingsDatabaseError = ref('')
const databaseActivity = ref(false)
const storageRefreshing = ref(false)
const databaseBusy = computed(() => databaseActivity.value || storageRefreshing.value)

const appSettings = computed<AppSettings>(() => ({
  appearance: {
    scale: appearanceScale.value,
    rail: appearanceRail.value,
    moduleToolsMode: moduleToolsMode.value,
    fontFamily: appearanceFontFamily.value,
  },
  ai: aiSettings.value,
  excel: excelSettings.value,
  database: databaseSettings.value,
  git: git.settings.value,
}))
const storageLabel = computed(() => 'SQLite 本地数据库')
const statusStorageText = computed(
  () => appInfo.value?.activeSqlitePath || appInfo.value?.defaultSqlitePath || 'workreport.sqlite',
)
const settingsReading = ref(false)
const settingsSaving = ref(false)
const settingsCommitting = computed(() => settingsSaving.value || (settingsView.value?.savingProxy ?? false))
const settingsReady = ref(false)
const settingsError = ref('')
const settingsLoading = computed(
  () =>
    settingsReading.value ||
    appearanceLoading.value ||
    excel.loading.value ||
    databaseLoading.value ||
    git.loading.value,
)
const settingsDialogBusy = computed(
  () =>
    busy.value ||
    settingsLoading.value ||
    settingsCommitting.value ||
    settingsLeaveBusy.value ||
    databaseBusy.value ||
    summaryOutput.exporting.value ||
    excelBusy.value,
)
let settingsLoadRevision = 0
type SettingsExit = 'home' | 'close'
const settingsLeaveDialog = ref<InstanceType<typeof SettingsLeaveDialog>>()
const skinDialog = ref<InstanceType<typeof SkinDialog>>()
const searchDialog = ref<InstanceType<typeof GlobalSearchDialog>>()
const shortcutsOpened = ref(false)
const pendingSettingsExit = ref<SettingsExit | null>(null)
const settingsLeaveBusy = ref(false)
const settingsLeaveError = ref('')
const confirmDialog = ref<InstanceType<typeof ConfirmDialog>>()
const modalKind = ref<'reload' | 'restore'>('reload')
const layoutError = ref('')
const moduleLayout = useModuleLayout({
  onError: (message) => {
    layoutError.value = message
  },
})
const { layout: layoutTree, items: layoutItems, skin: activeSkin } = moduleLayout
const moduleBoard = ref<InstanceType<typeof ModuleBoard>>()
const calendarHandle = ref<CalendarHandle | null>(null)
const editorHandle = ref<EditorHandle | null>(null)

watch(
  activeSkin,
  (skin) => {
    document.documentElement.dataset.skin = skin
  },
  { immediate: true },
)
function removeModule(id: ModuleId) {
  moduleLayout.remove(id)
}
/** 模块标题栏齿轮：按模块类型打开对应的模块设置弹窗。 */
function openModuleFromBoard(id: ModuleId) {
  void openModuleSettings(moduleType(id), id)
}
function moduleSettingsButtonRect() {
  return moduleSettingsSource.value ? (moduleBoard.value?.getSettingsRect(moduleSettingsSource.value) ?? null) : null
}
async function activateModule(id: ModuleId) {
  if (!isModuleId(id)) return
  if (page.value !== 'home') {
    await navigate('home')
    if ((page.value as string) !== 'home') return
  }
  const existing = layoutItems.value.find((item) => moduleType(item.id) === moduleType(id))
  if (!existing) moduleLayout.add(id)
  await nextTick()
  moduleBoard.value?.reveal(existing?.id ?? id)
}
function splitModule(dragged: ModuleId, target: ModuleId, side: DropSide) {
  moduleLayout.split(dragged, target, side)
}
function insertModuleAtGutter(dragged: ModuleId, path: number[]) {
  moduleLayout.insertAtGutter(dragged, path)
}
function moveModuleToEdge(dragged: ModuleId, side: 'left' | 'right') {
  moduleLayout.moveToEdge(dragged, side)
}
function resizeModules(path: number[], ratio: number, metrics: LayoutMetrics) {
  moduleLayout.resize(path, ratio, metrics)
}
function openSkinDialog() {
  skinDialog.value?.open()
}
function closeSkinDialog() {
  void skinDialog.value?.close()
}
function openSearchDialog() {
  if (page.value !== 'home' || busy.value || excelBusy.value || moduleSettingsVisible.value) return
  searchDialog.value?.open()
}
function closeSearchDialog() {
  void searchDialog.value?.close()
}
async function onSearchSelectJournal(date: string) {
  await searchDialog.value?.close()
  const editorModule = layoutItems.value.find((item) => moduleType(item.id) === 'editor')
  if (!editorModule) moduleLayout.add('editor')
  await nextTick()
  moduleBoard.value?.reveal(editorModule?.id ?? 'editor', { focus: false })
  await selectReport(date)
}
async function onSearchSelectSummary(date: string | null) {
  await searchDialog.value?.close()
  const summaryModule = layoutItems.value.find((item) => moduleType(item.id) === 'summary')
  if (!summaryModule) moduleLayout.add('summary')
  await nextTick()
  moduleBoard.value?.reveal(summaryModule?.id ?? 'summary', { focus: false })
  if (date) await selectReport(date)
}
async function onSearchSelectSetting(target: SettingSearchTarget) {
  await searchDialog.value?.close()
  if (target.type === 'global') {
    if (page.value !== 'settings') {
      await navigate('settings')
    }
    if ((page.value as string) === 'settings') {
      await settingsView.value?.navigate(target.section, target.targetId)
    }
  } else if (target.type === 'module') {
    await openModuleSettings(target.module, target.module, target.sectionId)
  }
}
/** 历史记录或检索选择单篇表示聚焦这一天：先解除框选，避免总结 / Excel 仍按旧范围统计。 */
async function selectReport(date: string) {
  if (journal.appendingGit.value) return
  if (date === selectedDate.value && !rangeDates.value.length) return
  if (rangeDates.value.length) {
    calendarHandle.value?.clearRange()
    clearRange()
  }
  await selectDate(date)
}
function applySkin(id: SkinId) {
  moduleLayout.setSkin(id)
}
const isDarkSkin = computed(() => skinById(activeSkin.value).mode === 'dark')
function toggleTheme() {
  applySkin(toggleSkinMode(activeSkin.value))
}
const rangeDates = ref<string[]>([])
const rangeDocuments = ref<Document[]>([])
const rangeLoading = ref(false)
const rangeError = ref('')
const journalPreview = useJournalPreview(journal, {
  dates: rangeDates,
  documents: rangeDocuments,
  loading: rangeLoading,
  error: rangeError,
})
const excelBlockedReason = computed(() => {
  if (!excelSettings.value.outputDirectory.trim()) return '使用前请先选定 Excel 输出目录。'
  if (!validExcelDates(summarySelectionDates.value)) return '请选择有效的日期或日期范围。'
  if (!defaultProvider.value) return '请先在设置中配置并选择默认 AI。'
  if (!excelSettings.value.templatePath) return '请先完成 Excel 输出设置。'
  return ''
})
let rangeRevision = 0
const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent)
const now = ref(dayjs())
const today = computed(() => dateKey(now.value))
const holidayDate = computed(() => now.value.format('YYYY-MM-DD'))
const { visible: holidayReminderVisible, dismiss: dismissHolidayReminder } = useHolidayReminder(
  holidayState,
  holidayDate,
  holidayReady,
)
const holidayCurrentFailure = computed(() => {
  const record = holidayState.value.years.find((item) => item.year === now.value.year())
  return holidayState.value.failures.some(
    (item) =>
      item.year === now.value.year() && (!record || Date.parse(item.attemptedAt) >= Date.parse(record.syncedAt)),
  )
})
const holidayReminderText = computed(
  () =>
    `${now.value.year()} 年放假信息${holidayCurrentFailure.value ? '上次同步失败' : '尚未同步成功'}，请手动同步到日历。`,
)
const greeting = computed(() => (now.value.hour() < 12 ? '上午好' : now.value.hour() < 18 ? '下午好' : '晚上好'))
const documentKey = computed(() => selectedDate.value)
const backups = ref<Record<string, string>>({})
const canRestore = computed(() => backups.value[documentKey.value] !== undefined)
const windowMaximized = ref(false)
let unlistenClose: (() => void) | undefined
let unlistenHistory: (() => void) | undefined
let unlistenWindowResize: (() => void) | undefined
let removeContextMenuGuard: (() => void) | undefined
let clockTimer: ReturnType<typeof setInterval> | undefined
let updateTimer: ReturnType<typeof setTimeout> | undefined

async function prepareForUpdate(): Promise<boolean> {
  if (
    journal.appendingGit.value ||
    busy.value ||
    settingsLoading.value ||
    settingsCommitting.value ||
    settingsLeaveBusy.value ||
    databaseBusy.value ||
    requestingAi.value ||
    ai.summaryGenerating.value ||
    summaryOutput.exporting.value ||
    excelBusy.value ||
    moduleSettingsVisible.value
  )
    return false
  if (!(await journal.flush())) throw new Error(error.value || '日报保存失败，请检查后重试。')
  if (page.value === 'settings' && settingsView.value && !settingsView.value.unchanged) {
    if (!(await settingsView.value.save())) throw new Error(settingsError.value || '设置保存失败，请检查设置后重试。')
  }
  return true
}

async function refreshAppInfo() {
  if (!nativeApp) return
  try {
    appInfo.value = await api.appInfo()
  } catch {
    /* ignore */
  }
}

async function navigate(target: 'home' | 'settings', closeTarget: 'settings' | 'close' = 'settings') {
  // 模块设置弹窗是模态的；关闭它之后再切换页面。
  if (moduleSettingsModule.value) return
  if (
    busy.value ||
    settingsCommitting.value ||
    settingsReading.value ||
    databaseBusy.value ||
    settingsLeaveBusy.value ||
    summaryOutput.exporting.value ||
    excelBusy.value ||
    page.value === target
  )
    return
  settingsCloseTarget.value = target === 'home' ? closeTarget : 'settings'
  if (target === 'home' && requestSettingsExit('home')) return
  if (!(await journal.flush())) return
  page.value = target
  if (target === 'settings') {
    await loadAllSettings(false)
    await refreshAppInfo()
    await nextTick()
    settingsView.value?.reset()
  }
}
async function toggleSettings() {
  if (moduleSettingsModule.value) return
  if (page.value !== 'settings') {
    await navigate('settings')
    return
  }
  if (
    !settingsView.value ||
    busy.value ||
    settingsLoading.value ||
    settingsCommitting.value ||
    settingsLeaveBusy.value ||
    databaseBusy.value ||
    summaryOutput.exporting.value ||
    excelBusy.value
  )
    return
  settingsCloseTarget.value = 'settings'
  settingsLeaveBusy.value = true
  try {
    if (!settingsView.value.unchanged && !(await settingsView.value.save())) return
    if (await journal.flush()) page.value = 'home'
  } finally {
    settingsLeaveBusy.value = false
  }
}
/** 打开模块自己的设置弹窗；模块标题栏齿轮与模块内「设置」入口共用。 */
async function openModuleSettings(module: ModuleType, source: ModuleId = module, initialSectionId?: string) {
  if (busy.value || settingsCommitting.value || databaseBusy.value || excelBusy.value) return
  if (page.value !== 'home') {
    await navigate('home')
    if ((page.value as string) !== 'home') return
  }
  settingsError.value = ''
  if (!settingsReady.value) await loadAllSettings(false)
  if (busy.value) return
  moduleSettingsSource.value = source
  moduleSettingsInitialSection.value = initialSectionId ?? null
  moduleSettingsModule.value = module
  if (initialSectionId) {
    await nextTick()
    moduleSettingsDialog.value?.navigateToSection(initialSectionId)
  }
}
function closeModuleSettings() {
  moduleSettingsModule.value = null
  moduleSettingsInitialSection.value = null
}
/** 模块设置里点「前往模型配置」等入口时，先关闭弹窗再去全局设置对应分类。 */
async function openModuleGlobalSettings(section: GlobalSettingsSection) {
  moduleSettingsModule.value = null
  await nextTick()
  await navigate('settings')
  if (page.value === 'settings') await settingsView.value?.navigate(section)
}
async function saveModuleSettings(settings: AppSettings): Promise<boolean> {
  if (settingsCommitting.value || databaseBusy.value) return false
  const savedOk = await saveAppSettings(settings)
  if (savedOk) pushMessage({ tone: 'success', text: '设置已保存' })
  return savedOk
}
async function openHolidaySettings() {
  await openModuleSettings('calendar')
}
async function openAiSettings() {
  await navigate('settings')
  if ((page.value as string) === 'settings') await settingsView.value?.navigate('ai')
}
async function openDatabaseSettings() {
  await navigate('settings')
  if ((page.value as string) === 'settings') await settingsView.value?.navigate('database')
}
async function openExcelSettings() {
  await openModuleSettings('summary', 'summary', 'excel-export')
}
async function openGitSettings() {
  await openModuleSettings('git')
}
async function loadDatabaseSettings(): Promise<boolean> {
  databaseLoading.value = true
  settingsDatabaseError.value = ''
  try {
    const stored = nativeApp ? await databaseApi.load() : cloneDatabaseSettings(DEFAULT_DATABASE_SETTINGS)
    databaseSettings.value = cloneDatabaseSettings(stored)
    return true
  } catch (cause) {
    settingsDatabaseError.value = `读取数据库设置失败：${String(cause)}`
    return false
  } finally {
    databaseLoading.value = false
  }
}
async function loadAllSettings(reload: boolean): Promise<boolean> {
  const revision = ++settingsLoadRevision
  settingsReading.value = true
  settingsReady.value = false
  settingsError.value = ''
  const results = await Promise.all([
    reload ? appearance.reload() : appearance.load(),
    reload ? ai.reload() : ai.load(),
    reload ? excel.reload() : excel.load(),
    loadDatabaseSettings(),
    git.load(),
  ])
  if (revision !== settingsLoadRevision) return false
  settingsReading.value = false
  settingsReady.value = results.every(Boolean)
  if (!settingsReady.value)
    settingsError.value =
      [appearanceError.value, aiSettingsError.value, excel.error.value, settingsDatabaseError.value, git.error.value]
        .filter(Boolean)
        .join('；') || '读取设置失败，请重新进入设置后重试。'
  return settingsReady.value
}
async function onBackupRestored() {
  storageRefreshing.value = true
  try {
    await loadAllSettings(true)
    await refreshAppInfo()
    await nextTick()
    settingsView.value?.reset()
    clearRange()
    calendarHandle.value?.clearRange()
    await journal.reload(true)
  } finally {
    storageRefreshing.value = false
  }
}

const cloudSyncComparison = ref<CloudSyncComparison | null>(null)
const cloudSyncDialogVisible = ref(false)
const cloudSyncAction = ref<'' | 'restore' | 'upload'>('')

function cloudProviderLabel(provider: CloudBackupProvider): string {
  switch (provider) {
    case 'webdav':
      return 'WebDAV'
    case 'dropbox':
      return 'Dropbox'
    case 'github':
      return 'GitHub'
    default:
      return 'iCloud'
  }
}

async function checkStartupCloudSync() {
  if (!nativeApp || !databaseSettings.value.cloudBackupEnabled) return
  try {
    const result = await databaseApi.checkCloudSyncDiff()
    if (!result || !result.enabled) return
    if (!result.ready) {
      pushMessage({
        tone: 'warning',
        text: `启动检查 ${cloudProviderLabel(result.provider)} 云端版本失败：${result.reason}`,
        actions: [{ label: '前往云端设置', run: () => void openDatabaseSettings() }],
      })
      return
    }
    if (!result.inSync && result.diffCount > 0) {
      cloudSyncComparison.value = result
      cloudSyncDialogVisible.value = true
    }
  } catch (cause) {
    pushMessage({
      tone: 'warning',
      text: `启动检查云端版本失败：${String(cause)}`,
      actions: [{ label: '前往云端设置', run: () => void openDatabaseSettings() }],
    })
  }
}

function closeCloudSyncDialog() {
  if (cloudSyncAction.value) return
  cloudSyncDialogVisible.value = false
  const pending = cloudSyncComparison.value
  if (pending && pending.diffCount > 0) {
    pushMessage({
      tone: 'info',
      text: `本地与 ${cloudProviderLabel(pending.provider)} 仍有 ${pending.diffCount} 处版本不一致，已暂缓处理。`,
      actions: [
        {
          label: '查看差异',
          run: () => {
            cloudSyncDialogVisible.value = true
          },
        },
      ],
    })
  }
}

async function confirmCloudSyncRestore() {
  if (cloudSyncAction.value || !cloudSyncComparison.value?.hasCloudBackup) return
  cloudSyncAction.value = 'restore'
  databaseActivity.value = true
  try {
    const result = await databaseApi.restoreFromCloud()
    cloudSyncDialogVisible.value = false
    cloudSyncComparison.value = null
    await onBackupRestored()
    pushMessage({
      tone: 'success',
      text: `已使用 ${cloudProviderLabel(result.provider)} 云端版本覆盖本地（日报 ${result.counts.journals} 篇 · 总结 ${result.counts.summaries} 份 · 历史 ${result.counts.history} 条）。`,
    })
  } catch (cause) {
    pushMessage({
      tone: 'error',
      text: `云端覆盖本地失败：${String(cause)}`,
    })
  } finally {
    cloudSyncAction.value = ''
    databaseActivity.value = false
  }
}

async function confirmCloudSyncUpload() {
  if (cloudSyncAction.value || !cloudSyncComparison.value) return
  cloudSyncAction.value = 'upload'
  databaseActivity.value = true
  try {
    await journal.flush()
    const result = await databaseApi.backupToCloud()
    cloudSyncDialogVisible.value = false
    cloudSyncComparison.value = null
    pushMessage({
      tone: 'success',
      text: `已使用本地版本覆盖 ${cloudProviderLabel(result.provider)} 云端备份（日报 ${result.counts.journals} 篇 · 总结 ${result.counts.summaries} 份 · 历史 ${result.counts.history} 条）。`,
    })
  } catch (cause) {
    pushMessage({
      tone: 'error',
      text: `本地覆盖云端失败：${String(cause)}`,
    })
  } finally {
    cloudSyncAction.value = ''
    databaseActivity.value = false
  }
}
async function saveAppSettings(value: AppSettings): Promise<boolean> {
  if (settingsCommitting.value || databaseBusy.value) return false
  if (!settingsReady.value) {
    settingsError.value = '请先等待设置读取完成后重试。'
    return false
  }
  settingsSaving.value = true
  settingsError.value = ''
  try {
    if (!(await journal.flush())) {
      settingsError.value = '请先保存当前日报，再更改存储设置。'
      return false
    }
    const storageChanged = JSON.stringify(value.database) !== JSON.stringify(databaseSettings.value)
    const stored = await settingsApi.save(value)
    ai.acceptSaved(stored.ai)
    appearance.acceptSaved(stored.appearance)
    excel.acceptSaved(stored.excel)
    git.acceptSaved(stored.git)
    databaseSettings.value = cloneDatabaseSettings(stored.database)
    await refreshAppInfo()
    if (storageChanged) {
      clearRange()
      calendarHandle.value?.clearRange()
      await journal.reload(true)
    }
    return true
  } catch (cause) {
    settingsError.value = `保存设置失败：${String(cause)}`
    return false
  } finally {
    settingsSaving.value = false
  }
}
function requestSettingsExit(action: SettingsExit): boolean {
  if (page.value !== 'settings' || !settingsView.value || settingsView.value.unchanged) return false
  if (!pendingSettingsExit.value) {
    pendingSettingsExit.value = action
    settingsLeaveError.value = ''
    settingsLeaveDialog.value?.open()
  }
  return true
}
function cancelSettingsExit() {
  if (settingsLeaveBusy.value || settingsCommitting.value) return
  pendingSettingsExit.value = null
  settingsCloseTarget.value = 'settings'
  settingsLeaveError.value = ''
  void settingsLeaveDialog.value?.close()
}
async function finishSettingsExit(save: boolean) {
  if (!pendingSettingsExit.value || settingsLeaveBusy.value || settingsCommitting.value) return
  settingsLeaveBusy.value = true
  settingsLeaveError.value = ''
  const action = pendingSettingsExit.value
  try {
    if (save && !(await settingsView.value?.save())) {
      settingsLeaveError.value = settingsError.value || '设置未保存，请继续编辑并检查标出的内容。'
      return
    }
    if (!save) settingsView.value?.reset()
    pendingSettingsExit.value = null
    const closing = settingsLeaveDialog.value?.close() ?? Promise.resolve(true)
    if (!(await closing)) return
    if (action === 'close') await closeWindow()
    else if (await journal.flush()) page.value = 'home'
  } finally {
    settingsLeaveBusy.value = false
  }
}
async function closeWindow() {
  if (excelExporting.value || journal.appendingGit.value) return
  rangeRevision++
  ai.closeSummary()
  await excel.cancel()
  if (await journal.flush()) await getCurrentWindow().destroy()
}
function showConfirmation() {
  confirmDialog.value?.open()
}
async function selectDate(date: string) {
  if (excelBusy.value || busy.value) return
  excelGenerationRevision++
  await journal.select(date)
}
function requestReload() {
  modalKind.value = 'reload'
  showConfirmation()
}
function requestRestore() {
  modalKind.value = 'restore'
  showConfirmation()
}
async function confirmModal() {
  if (modalKind.value === 'restore') {
    const original = backups.value[documentKey.value]
    if (original !== undefined) {
      journal.edit(original)
      if (!(await journal.flush())) return
      delete backups.value[documentKey.value]
    }
    void confirmDialog.value?.close()
  } else {
    await journal.reload()
    void confirmDialog.value?.close()
  }
}
function cancelConfirm() {
  if (!busy.value) void confirmDialog.value?.close()
}
function clearRange() {
  excelGenerationRevision++
  excel.clearSelection()
  rangeRevision++
  rangeDates.value = []
  rangeDocuments.value = []
  rangeLoading.value = false
  rangeError.value = ''
}
async function loadRange(dates: string[], duringGitAppend = false) {
  if (excelBusy.value || (journal.appendingGit.value && !duringGitAppend)) return
  excelGenerationRevision++
  if (!dates.length) {
    clearRange()
    return
  }
  const revision = ++rangeRevision
  if (!(await journal.flush()) || revision !== rangeRevision) return
  excel.clearSelection()
  rangeDates.value = [...dates].sort()
  rangeDocuments.value = []
  rangeError.value = ''
  rangeLoading.value = true
  try {
    if (revision !== rangeRevision) return
    const selected = entries.value
      .filter((entry) => dates.includes(entry.date))
      .sort((left, right) => right.date.localeCompare(left.date))
    if (!selected.length) return
    const documents = await Promise.all(selected.map((entry) => api.read(entry.date, entry.format)))
    if (revision !== rangeRevision) return
    rangeDocuments.value = documents.sort((left, right) => right.date.localeCompare(left.date))
  } catch (cause) {
    if (revision === rangeRevision) rangeError.value = String(cause)
  } finally {
    if (revision === rangeRevision) rangeLoading.value = false
  }
}
function performHistory(action: 'undo' | 'redo') {
  const active = document.activeElement
  const editable = active instanceof HTMLElement ? active.closest('input, textarea, [contenteditable="true"]') : null
  if (editable && !editable.closest('.markdown-editor')) {
    document.execCommand(action)
    return
  }
  // 总结和 Excel 模块也复用 open 的 dialog，只读内嵌区域不能阻断日报历史。
  if (
    page.value !== 'home' ||
    busy.value ||
    rangeDates.value.length ||
    document.querySelector('dialog[open]:not(.is-inline)')
  )
    return
  if (action === 'undo') journal.undo()
  else journal.redo()
}
function onHistoryKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
  if (searchShortcut(event, isMac)) {
    if (searchDialog.value?.isOpen()) {
      event.preventDefault()
      closeSearchDialog()
      return
    }
    if (
      page.value === 'home' &&
      !busy.value &&
      !excelBusy.value &&
      !moduleSettingsVisible.value &&
      !document.querySelector('dialog[open]:not(.is-inline)')
    ) {
      event.preventDefault()
      openSearchDialog()
    }
    return
  }
  if (saveShortcut(event, isMac)) {
    if (document.querySelector('dialog[open]:not(.is-inline)')) return
    event.preventDefault()
    if (page.value === 'settings') {
      void settingsView.value?.save()
      return
    }
    void journal.flush()
    pushMessage({ tone: 'success', text: '草稿已立即保存' })
    return
  }
  if (cheatsheetShortcut(event, isMac)) {
    if (!shortcutsOpened.value && document.querySelector('dialog[open]:not(#shortcuts-dialog):not(.is-inline)')) {
      return
    }
    event.preventDefault()
    shortcutsOpened.value = !shortcutsOpened.value
    return
  }
  if (event.key === '?' && !event.metaKey && !event.ctrlKey && !event.altKey) {
    const target = event.target
    if (
      !(target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"]')) &&
      page.value === 'home' &&
      !document.querySelector('dialog[open]:not(.is-inline)')
    ) {
      event.preventDefault()
      shortcutsOpened.value = true
      return
    }
  }
  if (
    page.value !== 'home' ||
    busy.value ||
    rangeDates.value.length ||
    document.querySelector('dialog[open]:not(.is-inline)')
  )
    return
  const target = event.target
  if (
    target instanceof HTMLElement &&
    target !== document.body &&
    target.closest('input, textarea, [contenteditable="true"]') &&
    !target.closest('.markdown-editor')
  )
    return
  const action = historyShortcut(event, isMac)
  if (!action) return
  event.preventDefault()
  performHistory(action)
}
async function requestSummary(dates: string[]) {
  if (requestingAi.value || busy.value || excelBusy.value) return
  const selectionRevision = rangeRevision
  requestingAi.value = true
  try {
    if (!(await journal.flush())) return
    if (page.value !== 'home' || selectionRevision !== rangeRevision) return
    const selected = entries.value
      .filter((entry) => dates.includes(entry.date))
      .sort((left, right) => left.date.localeCompare(right.date))
    if (!selected.length) {
      closeSummary()
      return
    }
    const documents = await Promise.all(selected.map((entry) => api.read(entry.date, entry.format)))
    if (page.value !== 'home' || selectionRevision !== rangeRevision) return
    if (!documents.some((document) => document.content.trim())) {
      closeSummary()
      return
    }
    const aiContent = aiSummarySource(documents)
    const directContent = plainTextSummary(documents)
    const organizedContent = organizeDirectSummary(documents)
    summarySelectionDates.value = [...dates]
    summaryOutput.clearExport()
    if (summaryVisible.value) ai.closeSummary()
    ai.openSummary(
      { ai: aiContent, direct: directContent, organized: organizedContent },
      documents.map((document) => document.date),
      dates,
    )
  } catch (cause) {
    if (page.value === 'home' && selectionRevision === rangeRevision) journal.reportError(cause)
  } finally {
    requestingAi.value = false
  }
}
function closeSummary() {
  ai.closeSummary()
  summaryOutput.clearExport()
}
function exportSummary(format: SummaryExportFormat = 'txt', dates?: string[], content?: string) {
  if (ai.summaryGenerating.value || summaryOutput.exporting.value || excelBusy.value) return
  const targetDates = dates ?? [...ai.summaryScopeDates.value]
  const targetContent = content ?? summaryResult.value
  if (!targetContent.trim()) return
  void summaryOutput.exportSummary(targetDates, targetContent, format)
}
function excelActionBlockedReason(dates: string[], options?: { providerId?: string; templatePath?: string }): string {
  if (!excelSettings.value.outputDirectory.trim()) return '使用前请先选定 Excel 输出目录。'
  if (!validExcelDates(dates)) return '请选择有效的日期或日期范围。'
  const requestedProvider = options?.providerId?.trim()
  const hasProvider = requestedProvider
    ? aiSettings.value.providers.some((provider) => provider.id === requestedProvider && aiProviderReady(provider))
    : Boolean(defaultProvider.value)
  if (!hasProvider) return '请先在设置中配置并选择默认 AI。'
  const templatePath = options?.templatePath?.trim() || excelSettings.value.templatePath.trim()
  if (!templatePath) return '请先完成 Excel 输出设置。'
  return ''
}
async function generateExcelContent(
  dates: string[],
  prompt?: string,
  options?: { providerId?: string; templatePath?: string },
) {
  if (busy.value || excelBusy.value) return
  const revision = ++excelGenerationRevision
  summarySelectionDates.value = [...dates].sort()
  excel.exportError.value = ''
  if (!excelSettings.value.enabled) {
    excel.exportError.value = '请先在 Excel 设置中启用输出。'
    return
  }
  const blockedReason = excelActionBlockedReason(dates, options)
  if (blockedReason) {
    excel.exportError.value = blockedReason
    return
  }
  const flushed = await journal.flush()
  if (revision !== excelGenerationRevision || excelBusy.value) return
  if (!flushed) {
    excel.exportError.value = error.value || '请先保存当前日报，再生成报告内容。'
    return
  }
  await excel.generateContent([...dates], prompt, options)
}
async function prepareExcel(
  dates: string[],
  prompt?: string,
  content?: string,
  options?: { providerId?: string; templatePath?: string },
) {
  if (busy.value || excelBusy.value) return
  summarySelectionDates.value = [...dates].sort()
  excel.exportError.value = ''
  if (!excelSettings.value.enabled) {
    excel.exportError.value = '请先在 Excel 设置中启用输出。'
    return
  }
  const blockedReason = excelActionBlockedReason(dates, options)
  if (blockedReason) {
    excel.exportError.value = blockedReason
    return
  }
  await excel.prepareSelection(summarySelectionDates.value, prompt, content, options)
}
async function confirmExcelPreview() {
  if (excelExporting.value || excelBusy.value || !excel.preview.value) return
  await excel.confirmPreview()
}
function discardExcelPreview() {
  if (excelExporting.value) return
  excelGenerationRevision++
  void excel.discardPreview()
}
async function openExcelOutputDirectory() {
  if (!nativeApp) return
  try {
    await invoke<void>('open_excel_output_directory')
  } catch (cause) {
    excel.exportError.value = `无法打开 Excel 输出目录：${String(cause)}`
  }
}
let summaryGenerationRevision = 0
function cancelAiSummary() {
  summaryGenerationRevision++
  requestingAi.value = false
  ai.cancelSummary()
}
async function startAiSummary(prompt?: string, providerId?: string) {
  if (requestingAi.value || ai.summaryGenerating.value || excelBusy.value || !summaryVisible.value) return
  const revision = ++summaryGenerationRevision
  const scope = ai.summaryScopeDates.value.join(',')
  requestingAi.value = true
  try {
    const loaded = await ai.load()
    if (
      revision !== summaryGenerationRevision ||
      scope !== ai.summaryScopeDates.value.join(',') ||
      !summaryVisible.value
    )
      return
    if (!loaded) {
      ai.summaryError.value = `无法读取 AI 设置：${aiSettingsError.value}`
      return
    }
    const requestedProviderId = providerId?.trim() || ''
    if (requestedProviderId) {
      const valid = aiSettings.value.providers.some(
        (provider) => provider.id === requestedProviderId && aiProviderReady(provider),
      )
      if (!valid) {
        ai.summaryError.value = '所选 AI 不可用，请重新选择或前往设置检查配置。'
        return
      }
    } else if (!defaultProvider.value) {
      ai.summaryError.value = '请先在设置中配置并选择默认 AI。'
      return
    }
    requestingAi.value = false
    if (requestedProviderId) {
      await ai.generateSummary(prompt, requestedProviderId)
    } else {
      await ai.generateSummary(prompt)
    }
  } finally {
    if (revision === summaryGenerationRevision) requestingAi.value = false
  }
}
async function appendGitReport(date: string, content: string): Promise<boolean> {
  if (
    !content.trim() ||
    busy.value ||
    saving.value ||
    settingsLoading.value ||
    settingsCommitting.value ||
    page.value !== 'home' ||
    selectedDate.value !== date ||
    activeDocument.value?.date !== date ||
    rangeDates.value.length
  )
    return false
  const existing = journal.draft.value
  if (existing.includes(content.trim())) {
    pushMessage({ tone: 'info', text: '当前日报已包含这份 Git 工作记录。' })
    return false
  }
  const separator = !existing ? '' : existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n'
  journal.edit(`${existing}${separator}${content.trim()}`, true)
  const saved = await journal.flush()
  if (saved) pushMessage({ tone: 'success', text: 'Git 工作记录已追加到日报并保存' })
  return saved
}
const moduleDisabled = computed(() => page.value !== 'home' || busy.value || requestingAi.value)

const moduleActions: ModuleActions = {
  selectDate,
  selectReport,
  loadRange,
  requestSummary,
  generateSummary: startAiSummary,
  cancelSummary: cancelAiSummary,
  directSummary: ai.directSummary,
  organizedDirectSummary: ai.organizedDirectSummary,
  closeSummary,
  exportSummary,
  generateExcelContent,
  prepareExcel,
  confirmExcel: confirmExcelPreview,
  discardExcelPreview,
  openExcelOutputDirectory,
  requestReload,
  requestRestore,
  openAiSettings: () => {
    void openAiSettings()
  },
  openDatabaseSettings: () => {
    void openDatabaseSettings()
  },
  openExcelSettings: () => {
    void openExcelSettings()
  },
  openHolidaySettings: () => {
    void openHolidaySettings()
  },
  openGitSettings: () => {
    void openGitSettings()
  },
  openShortcuts: () => {
    shortcutsOpened.value = true
  },
  appendGitReport,
  syncHolidays: (year: number) => {
    void syncHolidays(year)
  },
}
provide(MODULE_CONTEXT, {
  journal,
  ai,
  holidays,
  excel,
  summaryOutput,
  moduleToolsMode,
  git,
  summarySelectionDates,
  excelBlockedReason,
  now,
  today,
  canRestore,
  disabled: moduleDisabled,
  rangeDates,
  rangeDocuments,
  rangeLoading,
  rangeError,
  journalPreview,
  calendar: calendarHandle,
  editor: editorHandle,
  actions: moduleActions,
})
const messageIds: { layout: number; holiday: number } = { layout: 0, holiday: 0 }

async function syncHolidays(year: number) {
  if (await holidays.sync(year)) pushMessage({ tone: 'success', text: `${year} 年放假信息已同步` })
}

watch(error, (value) => {
  if (!value) return
  pushMessage({
    tone: 'error',
    text: value,
    duration: dirty.value ? 0 : undefined,
    actions: dirty.value
      ? [
          { label: '重试保存', run: () => void journal.flush() },
          {
            label: '复制草稿',
            keepOpen: true,
            run: async () => {
              const draft = journal.draft.value
              if (!draft) {
                pushMessage({ tone: 'info', text: '当前草稿为空。' })
                return
              }
              try {
                await api.copy(draft)
                pushMessage({ tone: 'success', text: '已复制当前草稿内容。' })
              } catch (copyError) {
                pushMessage({
                  tone: 'error',
                  text: copyError instanceof Error ? copyError.message : '复制草稿失败。',
                })
              }
            },
          },
          { label: '重新载入', run: requestReload },
        ]
      : undefined,
  })
})
watch(layoutError, (value) => {
  if (value) {
    if (messageIds.layout) dismissMessage(messageIds.layout)
    messageIds.layout = pushMessage({ tone: 'error', text: value })
  } else if (messageIds.layout) {
    dismissMessage(messageIds.layout)
    messageIds.layout = 0
  }
})
watch(
  () => summaryOutput.result.value,
  (value) => {
    if (!value?.filename) return
    pushMessage({
      tone: 'success',
      text: `总结已导出：${value.filename}`,
      duration: 4000,
    })
  },
)
watch(
  () => excel.result.value,
  (value) => {
    if (value?.filename) pushMessage({ tone: 'success', text: `Excel报告已生成：${value.filename}` })
  },
)
watch(
  [holidayReminderVisible, holidayReminderText],
  ([visible, text]) => {
    if (visible) {
      if (messageIds.holiday) dismissMessage(messageIds.holiday)
      messageIds.holiday = pushMessage({
        tone: 'warning',
        title: '放假信息提醒',
        text,
        duration: 0,
        actions: [
          {
            label: '前往同步',
            run: () => {
              dismissHolidayReminder()
              void openHolidaySettings()
            },
          },
          { label: '今天不再提醒', run: () => dismissHolidayReminder() },
        ],
      })
    } else if (messageIds.holiday) {
      dismissMessage(messageIds.holiday)
      messageIds.holiday = 0
    }
  },
  { immediate: true },
)
function beforeUnload(event: BeforeUnloadEvent) {
  if (
    journal.appendingGit.value ||
    updater.busy.value ||
    dirty.value ||
    saving.value ||
    settingsCommitting.value ||
    databaseBusy.value ||
    summaryOutput.exporting.value ||
    excelBusy.value ||
    (moduleSettingsVisible.value && moduleSettingsDialog.value?.unchanged === false) ||
    (page.value === 'settings' && !settingsView.value?.unchanged)
  ) {
    event.preventDefault()
    event.returnValue = ''
  }
}
function onFocus() {
  now.value = dayjs()
  if (
    journalReady.value &&
    !dirty.value &&
    !updater.busy.value &&
    !saving.value &&
    !error.value &&
    !confirmDialog.value?.isOpen() &&
    !excelBusy.value &&
    !rangeDates.value.length &&
    !databaseBusy.value
  ) {
    void journal.refresh()
  }
}
onMounted(async () => {
  removeContextMenuGuard = installContextMenuGuard()
  window.addEventListener('beforeunload', beforeUnload)
  window.addEventListener('focus', onFocus)
  window.addEventListener('keydown', onHistoryKeydown)
  clockTimer = setInterval(() => {
    now.value = dayjs()
  }, 60_000)

  void holidays.load().finally(() => {
    holidayReady.value = true
  })

  try {
    await Promise.all([refreshAppInfo(), loadAllSettings(false), journal.init(), moduleLayout.load()])
  } finally {
    startupPending.value = false
  }

  if (nativeApp) {
    void checkStartupCloudSync()
    if (import.meta.env.PROD) updateTimer = setTimeout(() => void updater.checkForUpdates(false), 30000)
    try {
      const currentWindow = getCurrentWindow() as {
        isMaximized?: () => Promise<boolean>
        isFullscreen?: () => Promise<boolean>
        onResized?: (cb: () => void) => Promise<() => void>
      }
      const syncWindowMaximizeState = async () => {
        try {
          const [maximized, fullscreen] = await Promise.all([
            currentWindow.isMaximized?.() ?? Promise.resolve(false),
            currentWindow.isFullscreen?.() ?? Promise.resolve(false),
          ])
          windowMaximized.value = Boolean(maximized || fullscreen)
          document.documentElement.classList.toggle('is-window-maximized', windowMaximized.value)
        } catch {
          /* ignore */
        }
      }
      await syncWindowMaximizeState()
      if (typeof currentWindow.onResized === 'function') {
        unlistenWindowResize = await currentWindow.onResized(() => {
          void syncWindowMaximizeState()
        })
      }
      unlistenClose = await getCurrentWindow().onCloseRequested(async (event) => {
        event.preventDefault()
        // 模块设置弹窗优先关闭；有未保存修改时先弹出弹窗内的放弃确认。
        if (moduleSettingsVisible.value) {
          moduleSettingsDialog.value?.requestClose()
          return
        }
        if (
          journal.appendingGit.value ||
          updater.busy.value ||
          busy.value ||
          settingsCommitting.value ||
          settingsReading.value ||
          databaseBusy.value ||
          settingsLeaveBusy.value ||
          summaryOutput.exporting.value ||
          excelBusy.value
        )
          return
        if (requestSettingsExit('close')) return
        await closeWindow()
      })
      unlistenHistory = await listen<string>('history-action', (event) => {
        if (event.payload === 'undo' || event.payload === 'redo') performHistory(event.payload)
      })
    } catch (cause) {
      journal.reportError(cause)
    }
  }
})
onBeforeUnmount(() => {
  rangeRevision++
  settingsLoadRevision++
  window.removeEventListener('beforeunload', beforeUnload)
  window.removeEventListener('focus', onFocus)
  window.removeEventListener('keydown', onHistoryKeydown)
  removeContextMenuGuard?.()
  clearInterval(clockTimer)
  clearTimeout(updateTimer)
  updater.dispose()
  unlistenClose?.()
  unlistenHistory?.()
  unlistenWindowResize?.()
  document.documentElement.classList.remove('is-window-maximized')
  ai.closeSummary()
  void excel.cancel()
  journal.dispose()
  clearMessages()
})
</script>

<template>
  <div
    class="app-shell"
    :class="{
      'has-native-titlebar': nativeApp,
      'is-window-maximized': windowMaximized,
      'rail-left': appearanceRail === 'left',
      'settings-open': page === 'settings',
    }"
  >
    <div class="app-main">
      <AppToolbar
        :inert="page === 'settings' || moduleSettingsVisible"
        :page="page"
        :native-titlebar="nativeApp"
        :is-mac="isMac"
        :is-dark="isDarkSkin"
        :greeting="greeting"
        :date-label="now.format('M 月 D 日 dddd')"
        :busy="busy"
        :excel-busy="excelBusy"
        :settings-saving="settingsCommitting"
        :settings-reading="settingsReading"
        :settings-leave-busy="settingsLeaveBusy"
        :database-busy="databaseBusy"
        @navigate="navigate"
        @search="openSearchDialog"
        @shortcuts="shortcutsOpened = true"
        @toggle-theme="toggleTheme"
      />
      <div class="app-content">
        <main v-if="startupPending" class="workspace-loading" role="status" aria-live="polite">
          <PhCircleNotch class="spin" :size="18" aria-hidden="true" /><span>正在初始化数据库…</span>
        </main>
        <Transition name="page-switch">
          <main v-if="!startupPending" class="home" :inert="page !== 'home' || moduleSettingsVisible">
            <ModuleBoard
              ref="moduleBoard"
              :layout="layoutTree"
              :module-tools-mode="moduleToolsMode"
              @split="splitModule"
              @insert="insertModuleAtGutter"
              @edge="moveModuleToEdge"
              @resize="resizeModules"
              @remove="removeModule"
              @settings="openModuleFromBoard"
            />
          </main>
        </Transition>
      </div>
      <footer v-if="!startupPending" class="app-statusbar" aria-label="存储状态">
        <span class="app-statusbar-path" :title="statusStorageText">{{ statusStorageText }}</span>
        <span>{{ entries.length }} 篇日报</span>
        <span class="app-statusbar-document" :title="selectedDate">{{ activeDocument?.filename || selectedDate }}</span>
        <span v-if="activeDocument">纯文本</span>
      </footer>
      <SettingsDialog
        :visible="page === 'settings'"
        :busy="settingsDialogBusy"
        :button-rect="settingsButtonRect"
        :close-target="settingsCloseTarget"
        @close="navigate('home', $event)"
      >
        <div class="settings-viewport" :inert="page !== 'settings'">
          <SettingsView
            ref="settingsView"
            :bundle="appSettings"
            :default-sqlite-path="appInfo?.defaultSqlitePath"
            :sqlite-display-path="appInfo?.activeSqlitePath"
            :storage-label="storageLabel"
            :loading="settingsLoading"
            :saving="settingsSaving"
            :database-busy="databaseBusy"
            :error="settingsError"
            :save="saveAppSettings"
            :updater="updater"
            @database-busy="databaseActivity = $event"
            @restored="onBackupRestored"
            @back="navigate('home')"
          />
        </div>
      </SettingsDialog>
      <ModuleSettingsDialog
        ref="moduleSettingsDialog"
        :visible="moduleSettingsVisible"
        :module="moduleSettingsModule"
        :initial-section-id="moduleSettingsInitialSection"
        :button-rect="moduleSettingsButtonRect"
        :bundle="appSettings"
        :busy="moduleSettingsBusy"
        :error="settingsError"
        :save="saveModuleSettings"
        :holidays="holidayState"
        :holiday-loading="holidayLoading"
        :holiday-syncing="holidaySyncing"
        :holiday-error="holidayError"
        :current-year="now.year()"
        @close="closeModuleSettings"
        @open-global-settings="openModuleGlobalSettings"
        @sync-holidays="syncHolidays"
      />
      <SettingsLeaveDialog
        ref="settingsLeaveDialog"
        :action="pendingSettingsExit"
        :busy="settingsLeaveBusy"
        :saving="settingsSaving"
        :error="settingsLeaveError"
        @cancel="cancelSettingsExit"
        @discard="finishSettingsExit(false)"
        @save="finishSettingsExit(true)"
      />
      <ConfirmDialog
        ref="confirmDialog"
        :kind="modalKind"
        storage-mode="database"
        :error="error"
        :busy="busy"
        @confirm="confirmModal"
        @cancel="cancelConfirm"
      />
      <CloudSyncDiffDialog
        :visible="cloudSyncDialogVisible"
        :comparison="cloudSyncComparison"
        :syncing-action="cloudSyncAction"
        @close="closeCloudSyncDialog"
        @restore="confirmCloudSyncRestore"
        @upload="confirmCloudSyncUpload"
      />
      <SkinDialog ref="skinDialog" :active="activeSkin" @select="applySkin" @close="closeSkinDialog" />
      <GlobalSearchDialog
        ref="searchDialog"
        :entries="entries"
        :is-mac="isMac"
        @select-journal="onSearchSelectJournal"
        @select-summary="onSearchSelectSummary"
        @select-setting="onSearchSelectSetting"
        @close="closeSearchDialog"
      />
      <ShortcutsDialog :visible="shortcutsOpened" @close="shortcutsOpened = false" />
    </div>
    <AppRail
      v-if="!startupPending"
      ref="appRail"
      :disabled="busy || excelBusy || moduleSettingsVisible"
      :active="layoutItems.map((item) => item.id)"
      :settings-active="page === 'settings'"
      :settings-busy="
        settingsLoading || settingsCommitting || settingsLeaveBusy || databaseBusy || moduleSettingsVisible
      "
      @module="activateModule"
      @remove="removeModule"
      @settings="toggleSettings"
      @skin="openSkinDialog"
    />
    <UpdateDialog :updater="updater" />
    <MessageHost />
    <TextContextMenu :scope="`${documentKey}/${page}`" />
    <ButtonTooltip />
  </div>
</template>
