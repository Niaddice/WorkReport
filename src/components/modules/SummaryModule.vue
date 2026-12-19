<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { PhClockCounterClockwise, PhFloppyDisk } from '@phosphor-icons/vue'
import AiSummaryDialog from '../AiSummaryDialog.vue'
import ExcelReportDialog from '../ExcelReportDialog.vue'
import SummaryGenerationDialog from '../SummaryGenerationDialog.vue'
import SummaryHistoryDialog from '../SummaryHistoryDialog.vue'
import SummaryIntersectingDrawer from '../SummaryIntersectingDrawer.vue'
import { DEFAULT_SUMMARY_PROMPT, aiProviderReady } from '../../lib/ai'
import {
  formatSummaryRange,
  summaryApi,
  summaryIntersectsBounds,
  summaryRangeKey,
  type SummaryRangeGroup,
  type SummaryRecord,
} from '../../lib/summary'
import type { SummaryExportFormat } from '../../lib/useSummaryOutput'
import { pushMessage } from '../../lib/messages'
import { useModuleContext } from '../../modules/context'
import { useRegisterPanelHeaderActions, type PanelHeaderActionItem } from '../../modules/panelTools'

const context = useModuleContext()
const { journal, ai, summaryOutput, actions, disabled } = context
const { selectedDate } = journal
const {
  defaultProvider,
  summaryVisible,
  summaryGenerating,
  summaryElapsedSeconds,
  summaryDates,
  summaryScopeDates,
  summaryResult,
  summaryPreview,
  summaryError,
  summaryMode,
} = ai
const { loading: outputLoading, exporting: outputExporting } = summaryOutput

const preparing = ref(false)
const prepareError = ref('')
let prepareToken = 0

/** 已保存的总结列表（包含选中日期或与选中范围有交集）。 */
const savedSummaries = ref<SummaryRecord[]>([])
const loadingSaved = ref(false)
const savingSaved = ref(false)
const selectedSavedId = ref<string | null>(null)
const directKind = ref<'merge' | 'organized'>('merge')
const historyOpen = ref(false)
const historyRangeKey = ref<string | null>(null)
const historyRangeLabel = ref('')
const replacingHistory = ref(false)
const drawerOpen = ref(false)
const deletingSavedId = ref<string | null>(null)
const loadedScopeKey = ref<string | null>(null)
const summaryQueryCache = new Map<string, SummaryRecord[]>()
const MAX_SUMMARY_QUERY_CACHE = 24
let savedQueryToken = 0

function invalidateSummaryCache() {
  summaryQueryCache.clear()
  loadedScopeKey.value = null
}

function cacheSummaryQuery(key: string, items: SummaryRecord[]) {
  if (summaryQueryCache.has(key)) summaryQueryCache.delete(key)
  summaryQueryCache.set(key, items)
  if (summaryQueryCache.size > MAX_SUMMARY_QUERY_CACHE) {
    const oldestKey = summaryQueryCache.keys().next().value
    if (oldestKey !== undefined) summaryQueryCache.delete(oldestKey)
  }
}

/** 有框选范围时总结整个范围，否则总结当前选中的一天。 */
const scopeDates = computed(() =>
  context.rangeDates.value.length ? [...context.rangeDates.value].sort() : [selectedDate.value],
)
const scopeBounds = computed<{ minDate: string; maxDate: string } | null>(() => {
  const dates = scopeDates.value
  let minDate = ''
  let maxDate = ''
  for (const d of dates) {
    if (!/^\d{8}$/.test(d)) continue
    if (!minDate || d < minDate) minDate = d
    if (!maxDate || d > maxDate) maxDate = d
  }
  return minDate ? { minDate, maxDate } : null
})

const scopeKey = computed(() => scopeDates.value.join(','))
const summaryScopeKey = computed(() => summaryScopeDates.value.join(','))
const prepared = computed(() => summaryVisible.value && summaryScopeKey.value === scopeKey.value)
const aiConfigured = computed(() => !!defaultProvider.value)
const providerName = computed(() => defaultProvider.value?.name ?? '')
const outputError = computed(() => summaryOutput.exportError.value || summaryOutput.error.value)

const intersectingSummaries = computed(() => {
  const bounds = scopeBounds.value
  if (!bounds) return []
  return savedSummaries.value.filter((item) => summaryIntersectsBounds(item, bounds.minDate, bounds.maxDate))
})
const activeRangeKey = computed(() => {
  if (activeSaved.value) return summaryRangeKey(activeSaved.value) || `id:${activeSaved.value.id}`
  const bounds = scopeBounds.value
  return bounds ? `${bounds.minDate}:${bounds.maxDate}` : ''
})
const activeRangeLabel = computed(() => {
  if (activeSaved.value) return formatSummaryRange(activeSaved.value)
  const bounds = scopeBounds.value
  return bounds ? formatSummaryRange({ startDate: bounds.minDate, endDate: bounds.maxDate }) : ''
})
const historyDialogRecords = computed(() => {
  const targetKey = historyRangeKey.value || activeRangeKey.value
  if (!targetKey) return []
  return intersectingSummaries.value
    .filter((item) => (summaryRangeKey(item) || `id:${item.id}`) === targetKey)
    .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))
})
const activeSaved = computed(
  () => intersectingSummaries.value.find((item) => item.id === selectedSavedId.value) ?? null,
)
const editedDraft = ref<string | null>(null)
const displayedDates = computed(() =>
  activeSaved.value ? activeSaved.value.dates : prepared.value ? summaryDates.value : scopeDates.value,
)
const baseDisplayedResult = computed(() => {
  if (summaryGenerating.value) return ''
  if (activeSaved.value) return activeSaved.value.content
  return prepared.value ? summaryResult.value : ''
})
const displayedResult = computed(() => {
  if (summaryGenerating.value) return baseDisplayedResult.value
  return editedDraft.value ?? baseDisplayedResult.value
})
const hasUnsavedEdit = computed(() => editedDraft.value !== null && editedDraft.value !== baseDisplayedResult.value)
const displayedMode = computed<'ai' | 'direct' | ''>(() => {
  if (summaryGenerating.value) return 'ai'
  if (activeSaved.value) return activeSaved.value.mode === 'direct' ? 'direct' : 'ai'
  return prepared.value ? summaryMode.value : ''
})
const displayedProvider = computed(() => activeSaved.value?.providerName || providerName.value)
const hasMatchingSaved = computed(() => {
  if (hasUnsavedEdit.value) return false
  const text = summaryResult.value.trim()
  if (!text) return false
  const datesKey = [...new Set(summaryDates.value.length ? summaryDates.value : scopeDates.value)].sort().join(',')
  const mode = summaryMode.value === 'direct' ? 'direct' : 'ai'
  return savedSummaries.value.some(
    (item) => item.mode === mode && item.content.trim() === text && item.dates.join(',') === datesKey,
  )
})
const canSaveDirect = computed(() => {
  if (summaryGenerating.value || savingSaved.value || !displayedResult.value.trim()) return false
  if (hasUnsavedEdit.value) return true
  return !activeSaved.value && prepared.value && summaryMode.value === 'direct' && !hasMatchingSaved.value
})

useRegisterPanelHeaderActions(() => {
  const items: PanelHeaderActionItem[] = [
    {
      id: 'summary-save',
      label: savingSaved.value
        ? '正在保存总结…'
        : canSaveDirect.value
          ? '保存当前总结'
          : activeSaved.value || hasMatchingSaved.value
            ? '当前总结已保存'
            : '暂无可保存的总结',
      icon: PhFloppyDisk,
      placement: 'left',
      highlight: canSaveDirect.value,
      disabled: disabled.value || !canSaveDirect.value || savingSaved.value,
      onClick: () => void saveCurrentDirectSummary(),
    },
    {
      id: 'summary-history',
      label: '总结历史',
      icon: PhClockCounterClockwise,
      placement: 'right',
      highlight: false,
      active: historyOpen.value,
      disabled: disabled.value || !activeRangeKey.value,
      hasPopup: 'dialog',
      onClick: () => void openHistoryDialog(),
    },
  ]
  return items
})

/** Excel 相关事件在内嵌总结里不可用（excel-enabled 为 false），统一 no-op。 */
function noop() {}

const sessionOpen = ref(false)
const sessionEditing = ref(true)
const sessionStarting = ref(false)
const sessionPrompt = ref('')
const readyProviders = computed(() => ai.settings.value.providers.filter(aiProviderReady))
const providerOptions = computed(() =>
  readyProviders.value.map((provider) => ({
    value: provider.id,
    label: provider.name,
    detail: provider.model || undefined,
  })),
)
const sessionProviderId = ref(defaultProvider.value?.id ?? readyProviders.value[0]?.id ?? '')
watch(
  [defaultProvider, readyProviders],
  ([currentDefault, available]) => {
    if (
      sessionOpen.value &&
      sessionProviderId.value &&
      available.some((provider) => provider.id === sessionProviderId.value)
    ) {
      return
    }
    sessionProviderId.value = currentDefault?.id ?? available[0]?.id ?? ''
  },
  { immediate: true },
)
const selectedProvider = computed(
  () =>
    readyProviders.value.find((provider) => provider.id === sessionProviderId.value) ?? defaultProvider.value ?? null,
)
const sessionProviderOverride = computed(() => {
  const id = sessionProviderId.value.trim()
  if (!id || id === defaultProvider.value?.id) return undefined
  return id
})
const sessionDates = ref<string[]>([])
const sessionError = ref('')
let sessionRevision = 0
const sessionProviderName = ref('')
const sessionBusy = computed(() => sessionStarting.value || summaryGenerating.value)
const sessionBlockedReason = computed(() =>
  !selectedProvider.value
    ? '请先在「设置 → 模型配置」中配置并选择默认 AI。'
    : !prepared.value
      ? '所选日期没有可总结的日报。'
      : '',
)

function applySavedSummaries(items: SummaryRecord[], preferId?: string | null, autoSelectFirst = true) {
  savedSummaries.value = items
  if (preferId && items.some((item) => item.id === preferId)) {
    selectedSavedId.value = preferId
  } else if (selectedSavedId.value && items.some((item) => item.id === selectedSavedId.value)) {
    // keep current selection
  } else if (autoSelectFirst) {
    selectedSavedId.value = items[0]?.id ?? null
  } else if (selectedSavedId.value && !items.some((item) => item.id === selectedSavedId.value)) {
    selectedSavedId.value = null
  }
}

async function refreshSavedSummaries(preferId?: string | null, autoSelectFirst = true, force = false) {
  const bounds = scopeBounds.value
  if (!isTauri() || !bounds) {
    savedSummaries.value = []
    selectedSavedId.value = null
    loadedScopeKey.value = null
    return
  }
  const currentScopeKey = scopeKey.value
  const boundsKey = `${bounds.minDate}:${bounds.maxDate}`
  if (!force && summaryQueryCache.has(boundsKey)) {
    const cached = summaryQueryCache.get(boundsKey)!
    cacheSummaryQuery(boundsKey, cached)
    applySavedSummaries(cached, preferId, autoSelectFirst)
    loadedScopeKey.value = currentScopeKey
    return
  }
  const token = ++savedQueryToken
  loadingSaved.value = true
  try {
    const raw = await summaryApi.list(bounds.minDate, bounds.maxDate)
    if (token !== savedQueryToken) return
    const items = raw.filter((item) => summaryIntersectsBounds(item, bounds.minDate, bounds.maxDate))
    cacheSummaryQuery(boundsKey, items)
    applySavedSummaries(items, preferId, autoSelectFirst)
    loadedScopeKey.value = currentScopeKey
  } catch {
    if (token === savedQueryToken) {
      savedSummaries.value = []
      loadedScopeKey.value = null
    }
  } finally {
    if (token === savedQueryToken) loadingSaved.value = false
  }
}

async function openHistoryDialog() {
  if (disabled.value || !activeRangeKey.value) return
  drawerOpen.value = false
  historyRangeKey.value = activeRangeKey.value
  historyRangeLabel.value = activeRangeLabel.value
  historyOpen.value = true
  if (loadedScopeKey.value === scopeKey.value && !loadingSaved.value) {
    return
  }
  await refreshSavedSummaries(undefined, false)
}

function openRangeHistory(group: SummaryRangeGroup) {
  if (disabled.value || summaryGenerating.value) return
  historyRangeKey.value = group.rangeKey
  historyRangeLabel.value = formatSummaryRange(group.primary)
  historyOpen.value = true
}

function closeHistoryDialog() {
  if (replacingHistory.value) return
  historyOpen.value = false
  historyRangeKey.value = null
  historyRangeLabel.value = ''
}

function openDrawer() {
  if (disabled.value) return
  drawerOpen.value = true
  if (loadedScopeKey.value !== scopeKey.value && !loadingSaved.value) {
    void refreshSavedSummaries(undefined, false)
  }
}

function closeDrawer() {
  drawerOpen.value = false
}

function toggleDrawer() {
  if (drawerOpen.value) closeDrawer()
  else openDrawer()
}

function onEditSummaryResult(value: string) {
  if (summaryGenerating.value || disabled.value) return
  editedDraft.value = value
}

function selectDrawerSummary(record: SummaryRecord) {
  if (summaryGenerating.value || disabled.value) return
  editedDraft.value = null
  selectedSavedId.value = record.id
}

async function deleteSavedSummary(record: SummaryRecord, versions?: SummaryRecord[]) {
  if (!isTauri() || deletingSavedId.value || disabled.value) return
  const targets = versions?.length ? versions : [record]
  const targetIds = new Set(targets.map((item) => item.id))
  deletingSavedId.value = record.id
  try {
    for (const item of targets) {
      await summaryApi.delete(item.id)
    }
    invalidateSummaryCache()
    const wasSelected = Boolean(selectedSavedId.value && targetIds.has(selectedSavedId.value))
    if (wasSelected) selectedSavedId.value = null
    await refreshSavedSummaries(undefined, false, true)
    if (wasSelected && !summaryResult.value) {
      actions.directSummary()
    }
    pushMessage({
      tone: 'success',
      text: targets.length > 1 ? `已删除该日期区间的全部 ${targets.length} 条总结记录。` : '已删除该条总结。',
    })
  } catch (cause) {
    pushMessage({ tone: 'error', text: `删除总结失败：${String(cause)}` })
  } finally {
    deletingSavedId.value = null
  }
}

async function deleteHistorySummary(record: SummaryRecord) {
  if (!isTauri() || deletingSavedId.value || disabled.value || replacingHistory.value) return
  deletingSavedId.value = record.id
  try {
    const rangeKey = summaryRangeKey(record) || `id:${record.id}`
    const wasSelected = selectedSavedId.value === record.id
    await summaryApi.delete(record.id)
    invalidateSummaryCache()
    if (wasSelected) selectedSavedId.value = null
    await refreshSavedSummaries(undefined, false, true)
    const remainingInRange = intersectingSummaries.value
      .filter((item) => (summaryRangeKey(item) || `id:${item.id}`) === rangeKey)
      .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))
    if (wasSelected) {
      if (remainingInRange[0]) {
        selectedSavedId.value = remainingInRange[0].id
      } else if (!summaryResult.value) {
        actions.directSummary()
      }
    }
    if (!remainingInRange.length && historyOpen.value && historyRangeKey.value === rangeKey) {
      historyOpen.value = false
      historyRangeKey.value = null
      historyRangeLabel.value = ''
    }
    pushMessage({ tone: 'success', text: '已删除该条历史总结。' })
  } catch (cause) {
    pushMessage({ tone: 'error', text: `删除历史总结失败：${String(cause)}` })
  } finally {
    deletingSavedId.value = null
  }
}

async function persistSummaryRecord(params: {
  dates: string[]
  mode: 'ai' | 'direct'
  prompt: string
  providerName: string
  content: string
  updatedAt?: number
}): Promise<SummaryRecord | null> {
  if (!isTauri() || !params.content.trim() || !params.dates.length) return null
  const sorted = [...new Set(params.dates)].sort()
  const rangeKey = summaryRangeKey({ startDate: sorted[0]!, endDate: sorted[sorted.length - 1]!, dates: sorted })
  const latestInRange = savedSummaries.value
    .filter((item) => summaryRangeKey(item) === rangeKey)
    .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))[0]
  if (
    latestInRange &&
    latestInRange.mode === params.mode &&
    latestInRange.providerName === params.providerName &&
    latestInRange.content.trim() === params.content.trim() &&
    latestInRange.dates.join(',') === sorted.join(',')
  ) {
    selectedSavedId.value = latestInRange.id
    return latestInRange
  }
  const now = Date.now()
  const record: SummaryRecord = {
    id: crypto.randomUUID(),
    startDate: sorted[0]!,
    endDate: sorted[sorted.length - 1]!,
    dates: sorted,
    mode: params.mode,
    prompt: params.prompt,
    providerName: params.providerName,
    content: params.content,
    createdAt: now,
    updatedAt: params.updatedAt ?? now,
  }
  savingSaved.value = true
  try {
    const saved = await summaryApi.save(record)
    invalidateSummaryCache()
    await refreshSavedSummaries(saved.id, true, true)
    return saved
  } catch (cause) {
    pushMessage({ tone: 'error', text: `保存总结到数据库失败：${String(cause)}` })
    return null
  } finally {
    savingSaved.value = false
  }
}

async function replaceWithHistoryRecord(chosen: SummaryRecord) {
  if (!isTauri() || replacingHistory.value) return
  replacingHistory.value = true
  try {
    const now = Date.now()
    // 若当前显示的总结尚未保存进历史（例如未保存的合并总结或临时内容），先将其存入历史再替换。
    const currentText = displayedResult.value.trim()
    if (!activeSaved.value && currentText) {
      const currentDates = [...new Set(displayedDates.value.length ? displayedDates.value : scopeDates.value)].sort()
      const currentMode = displayedMode.value === 'direct' ? 'direct' : 'ai'
      const alreadySaved = savedSummaries.value.some(
        (item) =>
          item.mode === currentMode &&
          item.content.trim() === currentText &&
          item.dates.join(',') === currentDates.join(','),
      )
      if (!alreadySaved) {
        const archive: SummaryRecord = {
          id: crypto.randomUUID(),
          startDate: currentDates[0]!,
          endDate: currentDates[currentDates.length - 1]!,
          dates: currentDates,
          mode: currentMode,
          prompt: '',
          providerName: currentMode === 'direct' ? '' : displayedProvider.value,
          content: displayedResult.value,
          createdAt: now - 1,
          updatedAt: now - 1,
        }
        await summaryApi.save(archive)
      }
    }
    const promoted = await summaryApi.save({
      ...chosen,
      updatedAt: now,
    })
    invalidateSummaryCache()
    historyOpen.value = false
    historyRangeKey.value = null
    historyRangeLabel.value = ''
    await refreshSavedSummaries(promoted.id, true, true)
    pushMessage({ tone: 'success', text: '已替换为所选历史总结，原总结已保留在历史中。' })
  } catch (cause) {
    pushMessage({ tone: 'error', text: `替换历史总结失败：${String(cause)}` })
  } finally {
    replacingHistory.value = false
  }
}

async function saveCurrentDirectSummary() {
  if (!canSaveDirect.value) return
  if (activeSaved.value) {
    savingSaved.value = true
    try {
      const updated = await summaryApi.save({
        ...activeSaved.value,
        content: displayedResult.value,
        updatedAt: Date.now(),
      })
      editedDraft.value = null
      invalidateSummaryCache()
      await refreshSavedSummaries(updated.id, true, true)
      pushMessage({ tone: 'success', text: '已更新并保存总结到数据库。' })
    } catch (cause) {
      pushMessage({ tone: 'error', text: `保存总结到数据库失败：${String(cause)}` })
    } finally {
      savingSaved.value = false
    }
    return
  }
  const mode = displayedMode.value === 'ai' ? 'ai' : 'direct'
  const saved = await persistSummaryRecord({
    dates: summaryDates.value.length ? summaryDates.value : scopeDates.value,
    mode,
    prompt: mode === 'ai' ? sessionPrompt.value : '',
    providerName:
      mode === 'ai'
        ? selectedProvider.value?.name || providerName.value
        : directKind.value === 'organized'
          ? '直接总结'
          : '',
    content: displayedResult.value,
  })
  if (saved) {
    editedDraft.value = null
    pushMessage({
      tone: 'success',
      text:
        mode === 'ai'
          ? '已保存修改后的 AI 总结到数据库。'
          : directKind.value === 'organized'
            ? '已保存直接总结到数据库。'
            : '已保存合并总结到数据库。',
    })
  }
}

function runDirectOrganizedSummary() {
  if (!prepared.value || preparing.value || disabled.value || summaryGenerating.value) return
  editedDraft.value = null
  selectedSavedId.value = null
  directKind.value = 'organized'
  if (actions.organizedDirectSummary) actions.organizedDirectSummary()
  else actions.directSummary()
  const content = summaryResult.value
  if (content.trim()) {
    void persistSummaryRecord({
      dates: summaryDates.value.length ? summaryDates.value : scopeDates.value,
      mode: 'direct',
      prompt: '',
      providerName: '直接总结',
      content,
    })
  }
}

function switchToMergedSummary() {
  editedDraft.value = null
  selectedSavedId.value = null
  directKind.value = 'merge'
  actions.directSummary()
}

function handleExport(format: SummaryExportFormat = 'txt') {
  if (activeSaved.value || hasUnsavedEdit.value) {
    void summaryOutput.exportSummary(displayedDates.value, displayedResult.value, format)
    return
  }
  actions.exportSummary(format)
}

function openGeneration() {
  if (
    !prepared.value ||
    preparing.value ||
    disabled.value ||
    sessionBusy.value ||
    savingSaved.value ||
    outputExporting.value
  )
    return
  drawerOpen.value = false
  sessionProviderId.value = defaultProvider.value?.id ?? readyProviders.value[0]?.id ?? ''
  sessionPrompt.value = ai.settings.value.summaryPrompt || DEFAULT_SUMMARY_PROMPT
  sessionDates.value = [...scopeDates.value]
  summaryPreview.value = ''
  sessionEditing.value = true
  sessionError.value = ''
  summaryOutput.clearExport()
  sessionOpen.value = true
}
async function generateSummary() {
  if (
    sessionBusy.value ||
    outputExporting.value ||
    sessionBlockedReason.value ||
    !sessionPrompt.value.trim() ||
    sessionPrompt.value.length > 2000
  )
    return
  const revision = ++sessionRevision
  sessionProviderName.value = selectedProvider.value?.name ?? providerName.value
  summaryPreview.value = ''
  sessionEditing.value = false
  sessionStarting.value = true
  sessionError.value = ''
  summaryError.value = ''
  try {
    if (sessionProviderOverride.value) {
      await actions.generateSummary(sessionPrompt.value, sessionProviderOverride.value)
    } else {
      await actions.generateSummary(sessionPrompt.value)
    }
  } catch (cause) {
    if (revision === sessionRevision) sessionError.value = String(cause)
  } finally {
    if (revision === sessionRevision) {
      sessionStarting.value = false
      if (!summaryPreview.value.trim() && !summaryError.value && !sessionError.value) {
        sessionError.value = '没有生成总结，请调整提示词后重试。'
      }
      if (summaryError.value || sessionError.value) sessionEditing.value = true
    }
  }
}
async function confirmGeneration() {
  if (
    !sessionOpen.value ||
    sessionEditing.value ||
    sessionBusy.value ||
    savingSaved.value ||
    !prepared.value ||
    summaryError.value ||
    sessionError.value ||
    !summaryPreview.value.trim()
  )
    return
  if (!isTauri()) {
    pushMessage({ tone: 'error', text: '请在桌面应用中确认并保存总结。' })
    return
  }
  const revision = sessionRevision
  const saved = await persistSummaryRecord({
    dates: summaryDates.value.length ? summaryDates.value : sessionDates.value,
    mode: 'ai',
    prompt: sessionPrompt.value,
    providerName: sessionProviderName.value,
    content: summaryPreview.value,
  })
  if (!saved || revision !== sessionRevision) return
  ai.acceptSummaryPreview()
  editedDraft.value = null
  sessionOpen.value = false
  pushMessage({ tone: 'success', text: '已加入总结池。' })
}
function closeGeneration() {
  sessionRevision++
  sessionOpen.value = false
  if (sessionBusy.value) actions.cancelSummary()
  summaryPreview.value = ''
  summaryError.value = ''
  sessionStarting.value = false
}
function editGeneration() {
  if (sessionBusy.value || savingSaved.value) return
  sessionEditing.value = true
  sessionError.value = ''
  summaryError.value = ''
}
function configureAi() {
  actions.openAiSettings()
}
function stopSummary() {
  actions.cancelSummary()
  if (!summaryResult.value) actions.directSummary()
}

watch(
  scopeKey,
  () => {
    if (sessionOpen.value) closeGeneration()
    if (historyOpen.value) {
      historyOpen.value = false
      historyRangeKey.value = null
      historyRangeLabel.value = ''
    }
    editedDraft.value = null
    selectedSavedId.value = null
    directKind.value = 'merge'
    void refreshSavedSummaries()
  },
  { immediate: true },
)

async function prepareContent() {
  if (preparing.value || disabled.value || summaryGenerating.value) return
  const token = ++prepareToken
  const requestedSource = scopeKey.value
  preparing.value = true
  prepareError.value = ''
  try {
    await actions.requestSummary([...scopeDates.value])
    if (token !== prepareToken) return
  } catch (cause) {
    if (token === prepareToken) prepareError.value = `读取日报内容失败：${String(cause)}`
  } finally {
    if (token === prepareToken) {
      preparing.value = false
      // 框选在读取期间发生变化时，补读最新范围，避免沿用上一段日期的状态。
      if (requestedSource !== scopeKey.value && !prepared.value) void prepareContent()
    }
  }
}

// 打开模块或日历选择变化时自动准备原文；用户不再需要点击“准备总结”。
watch(
  [scopeKey, summaryScopeKey, summaryVisible, () => summaryGenerating.value, () => disabled.value],
  () => {
    if (prepared.value) {
      prepareError.value = ''
      preparing.value = false
      return
    }
    void prepareContent()
  },
  { immediate: true },
)
watch(disabled, (nowDisabled, prevDisabled) => {
  if (prevDisabled && !nowDisabled) {
    invalidateSummaryCache()
    void refreshSavedSummaries(undefined, !sessionOpen.value, true)
  }
})

onBeforeUnmount(() => {
  prepareToken++
  if (sessionOpen.value) closeGeneration()
})

// 原文准备好后默认直接合并所选日报；AI 总结改由“总结”按钮确认后触发。
watch(
  [prepared, summaryMode, summaryGenerating],
  ([ready, mode, generating]) => {
    if (!ready || mode || generating) return
    actions.directSummary()
  },
  { immediate: true },
)
</script>

<template>
  <div class="summary-module" :aria-busy="preparing || loadingSaved">
    <div class="summary-module-panel">
      <ExcelReportDialog v-slot="{ tools }">
        <AiSummaryDialog
          :additional-tools="tools"
          inline
          :visible="true"
          :prepared="!!activeSaved || prepared"
          :preparing="preparing"
          :prepare-error="prepareError"
          :ai-available="aiConfigured"
          :generating="summaryGenerating"
          :elapsed-seconds="summaryElapsedSeconds"
          :dates="displayedDates"
          :result="summaryGenerating ? summaryPreview : displayedResult"
          :error="activeSaved ? '' : prepared ? summaryError : ''"
          :provider="displayedProvider"
          :mode="displayedMode"
          :output-loading="outputLoading"
          :output-exporting="outputExporting"
          :output-error="outputError"
          :excel-enabled="false"
          :excel-preparing="false"
          :excel-exporting="false"
          :excel-blocked-reason="''"
          :excel-result="null"
          :excel-preview="null"
          :excel-error="''"
          can-direct-organize
          :can-switch-merged="!!activeSaved || directKind === 'organized'"
          :editable="!disabled"
          @update:result="onEditSummaryResult"
          @close="stopSummary"
          @ai="openGeneration"
          @direct-organize="runDirectOrganizedSummary"
          @switch-merged="switchToMergedSummary"
          @configure-ai="actions.openAiSettings"
          @export="handleExport"
          @excel="noop"
          @excel-unavailable="noop"
          @cancel-excel="noop"
          @confirm-excel="noop"
          @discard-excel="noop"
          @regenerate-excel="noop"
          @open-excel-directory="noop"
        />
      </ExcelReportDialog>
    </div>
    <SummaryIntersectingDrawer
      :open="drawerOpen"
      :scope-dates="scopeDates"
      :records="intersectingSummaries"
      :current-record-id="activeSaved?.id ?? null"
      :loading="loadingSaved"
      :deleting-id="deletingSavedId"
      :disabled="disabled"
      :selection-disabled="summaryGenerating"
      @open="openDrawer"
      @close="closeDrawer"
      @toggle="toggleDrawer"
      @select="selectDrawerSummary"
      @history="openRangeHistory"
      @delete="deleteSavedSummary"
    />
    <SummaryGenerationDialog
      v-model:prompt="sessionPrompt"
      v-model:provider-id="sessionProviderId"
      :visible="sessionOpen"
      :configuring="sessionEditing"
      :provider="selectedProvider?.name ?? providerName"
      :providers="providerOptions"
      :dates="sessionDates"
      :report-count="summaryDates.length"
      :generating="sessionBusy"
      :elapsed-seconds="summaryElapsedSeconds"
      :result="summaryPreview"
      :error="sessionError || summaryError"
      :blocked-reason="sessionBlockedReason"
      :confirming="savingSaved"
      @close="closeGeneration"
      @generate="generateSummary"
      @edit="editGeneration"
      @configure="configureAi"
      @confirm="confirmGeneration"
    />
    <SummaryHistoryDialog
      :visible="historyOpen"
      :date="selectedDate"
      :range-label="historyRangeLabel || activeRangeLabel || undefined"
      :records="historyDialogRecords"
      :current-record-id="activeSaved?.id ?? null"
      :loading="loadingSaved"
      :replacing="replacingHistory"
      :deleting-id="deletingSavedId"
      @close="closeHistoryDialog"
      @replace="replaceWithHistoryRecord"
      @delete="deleteHistorySummary"
    />
  </div>
</template>
