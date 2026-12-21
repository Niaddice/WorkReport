import { computed, ref } from 'vue'
import { api, type Document, type Entry, type GitAppendResult, type GitReportEntry } from './workspace'
import { dateKey } from './calendar'

function asText<T extends Entry>(value: T): T {
  return { ...value, format: 'txt', filename: `${value.date}.txt` }
}

function emptyDocument(date: string): Document {
  return { date, filename: `${date}.txt`, format: 'txt', content: '', revision: '' }
}

export function useJournal(options: { beforeFlush?: () => Promise<boolean> } = {}) {
  const ready = ref(false)
  const entries = ref<Entry[]>([])
  const previews = ref<Record<string, string>>({})
  const selectedDate = ref(dateKey())
  const document = ref<Document | null>(null)
  const isNewDraft = ref(false)
  const draft = ref('')
  const busy = ref(false)
  const saving = ref(false)
  const appendingGit = ref(false)
  const error = ref('')
  const savedAt = ref<Date | null>(null)
  const canUndo = ref(false)
  const canRedo = ref(false)
  const dirty = computed(() => document.value !== null && draft.value !== document.value.content)
  const undoStack: string[] = []
  const redoStack: string[] = []
  const HISTORY_LIMIT = 100
  let lastHistoryAt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pendingSave: Promise<boolean> | null = null
  let pendingRefresh: Promise<void> | null = null
  let pendingHistory = false
  let previewRevision = 0
  const pendingPreviews = new Map<string, object>()
  const previewVersions = new Map<string, number>()
  function reportError(cause: unknown) {
    error.value = String(cause)
  }

  function clearPreviews() {
    previewRevision++
    previews.value = {}
    pendingPreviews.clear()
    previewVersions.clear()
  }

  async function refreshIndex() {
    clearPreviews()
    entries.value = (await api.list()).map(asText)
  }

  function invalidatePreview(date: string) {
    previewVersions.set(date, (previewVersions.get(date) ?? 0) + 1)
    delete previews.value[date]
    pendingPreviews.delete(date)
  }

  function upsertEntry(value: Document) {
    const next = entries.value.filter((entry) => entry.date !== value.date)
    next.push({ date: value.date, filename: `${value.date}.txt`, format: 'txt' })
    next.sort((left, right) => left.date.localeCompare(right.date))
    entries.value = next
  }

  function updateHistoryFlags() {
    canUndo.value = undoStack.length > 0
    canRedo.value = redoStack.length > 0
  }

  function resetHistory() {
    undoStack.length = 0
    redoStack.length = 0
    lastHistoryAt = 0
    updateHistoryFlags()
  }

  function pushUndo(value: string) {
    if (undoStack[undoStack.length - 1] === value) return
    undoStack.push(value)
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift()
    redoStack.length = 0
    updateHistoryFlags()
  }

  function applyDocument(value: Document | null, preserveHistory = false) {
    isNewDraft.value = false
    pendingHistory = false
    document.value = value ? asText(value) : null
    draft.value = value?.content ?? ''
    savedAt.value = null
    if (!preserveHistory) resetHistory()
  }

  function applyDraft(date: string) {
    isNewDraft.value = true
    pendingHistory = false
    document.value = emptyDocument(date)
    draft.value = ''
    savedAt.value = null
    resetHistory()
  }

  async function loadPreviews(dates: string[]) {
    if (!ready.value) return
    const requested = [...new Set(dates)].filter(
      (date) => previews.value[date] === undefined && !pendingPreviews.has(date),
    )
    if (!requested.length) return
    const revision = previewRevision
    const versions = new Map(requested.map((date) => [date, previewVersions.get(date) ?? 0]))
    const tokens = new Map<string, object>()
    for (const date of requested) {
      const token = {}
      tokens.set(date, token)
      pendingPreviews.set(date, token)
    }
    try {
      const result = await api.previews(requested)
      if (revision !== previewRevision) return
      for (const preview of result) {
        if ((previewVersions.get(preview.date) ?? 0) !== versions.get(preview.date)) continue
        previews.value[preview.date] = preview.preview
      }
    } catch {
      // 预览是可选信息，失败不应阻塞编辑或自动保存。
    } finally {
      for (const date of requested) {
        if (pendingPreviews.get(date) === tokens.get(date)) pendingPreviews.delete(date)
      }
    }
  }

  async function readPreviousReport(): Promise<Document | null> {
    if (!ready.value || !document.value || busy.value) return null
    const date = selectedDate.value
    const current = () => ready.value && selectedDate.value === date && !busy.value
    const index = await api.list()
    if (!current()) return null
    const candidates = index
      .filter((entry) => entry.date < date)
      .sort((left, right) => right.date.localeCompare(left.date))
    for (const entry of candidates) {
      const value = asText(await api.read(entry.date, 'txt'))
      if (!current()) return null
      if (value.content.trim()) return asText(value)
    }
    return null
  }

  async function flushJournal(automatic = false): Promise<boolean> {
    clearTimeout(timer)
    if (pendingSave)
      return pendingSave.then((success) =>
        success && (dirty.value || (!automatic && pendingHistory)) ? flushJournal(automatic) : success,
      )
    if (!document.value) return true
    if (isNewDraft.value && !draft.value.trim()) return true
    const task = (async () => {
      saving.value = true
      let lastSaved: Document | null = null
      try {
        if (isNewDraft.value && document.value) {
          const created = await api.create(document.value.date, document.value.format, draft.value)
          document.value = asText(created)
          isNewDraft.value = false
          savedAt.value = new Date()
          lastSaved = created
        }
        while (document.value && dirty.value) {
          const snapshot = draft.value
          const { date, revision, format } = document.value
          const saved = await (automatic
            ? api.save(date, snapshot, revision, format, true)
            : api.save(date, snapshot, revision, format))
          document.value = asText(saved)
          pendingHistory = automatic
          savedAt.value = new Date()
          lastSaved = saved
        }
        if (!automatic && pendingHistory && document.value) {
          try {
            await api.checkpointHistory(document.value.date, document.value.format)
            pendingHistory = false
            savedAt.value = new Date()
          } catch {
            // History is best effort and must not block a persisted journal.
          }
        }
        error.value = ''
        if (lastSaved) {
          upsertEntry(lastSaved)
          invalidatePreview(lastSaved.date)
          await loadPreviews([lastSaved.date])
        }
        return true
      } catch (cause) {
        reportError(cause)
        return false
      } finally {
        saving.value = false
      }
    })()
    pendingSave = task
    void task.finally(() => {
      if (pendingSave === task) {
        pendingSave = null
        saving.value = false
      }
    })
    return task.then((success) => (success && dirty.value ? flushJournal(automatic) : success))
  }

  async function flush(automatic = false): Promise<boolean> {
    if (options.beforeFlush && !(await options.beforeFlush())) return false
    return flushJournal(automatic)
  }

  function scheduleSave() {
    clearTimeout(timer)
    if (!error.value)
      timer = setTimeout(() => {
        void flush(true)
      }, 650)
  }

  function edit(content: string, forceHistory = false) {
    if (appendingGit.value || !document.value || content === draft.value) return
    const now = Date.now()
    if (forceHistory || now - lastHistoryAt > 800) {
      pushUndo(draft.value)
      lastHistoryAt = now
    }
    draft.value = content
    scheduleSave()
  }

  function undo(): boolean {
    if (appendingGit.value || !document.value || !undoStack.length) return false
    clearTimeout(timer)
    redoStack.push(draft.value)
    draft.value = undoStack.pop()!
    lastHistoryAt = 0
    updateHistoryFlags()
    scheduleSave()
    return true
  }

  function redo(): boolean {
    if (appendingGit.value || !document.value || !redoStack.length) return false
    clearTimeout(timer)
    undoStack.push(draft.value)
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift()
    draft.value = redoStack.pop()!
    lastHistoryAt = 0
    updateHistoryFlags()
    scheduleSave()
    return true
  }

  async function select(date: string): Promise<boolean> {
    if (busy.value) return false
    if (date === selectedDate.value && document.value) return true
    busy.value = true
    try {
      if (!(await flush())) return false
      const entry = entries.value.find((entry) => entry.date === date)
      if (entry) applyDocument(await api.read(date, 'txt'))
      else applyDraft(date)
      selectedDate.value = date
      error.value = ''
      return true
    } catch (cause) {
      reportError(cause)
      return false
    } finally {
      busy.value = false
    }
  }

  async function init(): Promise<boolean> {
    if (busy.value) return false
    busy.value = true
    try {
      error.value = ''
      applyDocument(null)
      entries.value = []
      await refreshIndex()
      ready.value = true
      const entry = entries.value.find((entry) => entry.date === selectedDate.value)
      if (entry) applyDocument(await api.read(selectedDate.value, 'txt'))
      else applyDraft(selectedDate.value)
      error.value = ''
      return true
    } catch (cause) {
      ready.value = false
      applyDocument(null)
      reportError(cause)
      return false
    } finally {
      busy.value = false
    }
  }

  async function reload(preserveUnchangedHistory = false) {
    if (busy.value || saving.value) return
    busy.value = true
    try {
      await refreshIndex()
      ready.value = true
      const entry =
        entries.value.find((entry) => entry.date === selectedDate.value && entry.format === document.value?.format) ??
        entries.value.find((entry) => entry.date === selectedDate.value)
      if (entry) {
        const value = asText(await api.read(selectedDate.value, 'txt'))
        const unchanged =
          preserveUnchangedHistory &&
          !isNewDraft.value &&
          document.value?.date === value.date &&
          document.value.format === value.format &&
          document.value.content === value.content &&
          draft.value === value.content
        applyDocument(value, unchanged)
      } else {
        const unchangedDraft =
          preserveUnchangedHistory &&
          isNewDraft.value &&
          document.value?.date === selectedDate.value &&
          document.value.format === 'txt' &&
          draft.value === ''
        if (!unchangedDraft) applyDraft(selectedDate.value)
      }
      error.value = ''
    } catch (cause) {
      reportError(cause)
    } finally {
      busy.value = false
    }
  }

  function entriesEqual(left: Entry[], right: Entry[]): boolean {
    if (left.length !== right.length) return false
    return left.every(
      (entry, index) =>
        entry.date === right[index]?.date &&
        entry.filename === right[index]?.filename &&
        entry.format === right[index]?.format,
    )
  }

  /** 窗口重新获得焦点时的静默后台刷新：不切换 busy，避免禁用编辑框或打断输入。 */
  async function refresh() {
    if (busy.value || saving.value || appendingGit.value || !ready.value) return
    if (pendingRefresh) return pendingRefresh
    const task = (async () => {
      if (!(await flush())) return
      if (busy.value || saving.value || appendingGit.value || !ready.value || dirty.value) return
      const targetDate = selectedDate.value
      const snapshotDraft = draft.value
      const snapshotFormat = document.value?.format
      const stillCurrent = () =>
        ready.value &&
        !busy.value &&
        !saving.value &&
        !appendingGit.value &&
        !dirty.value &&
        selectedDate.value === targetDate &&
        draft.value === snapshotDraft
      try {
        const nextEntries = (await api.list()).map(asText)
        if (!stillCurrent()) return
        const indexChanged = !entriesEqual(entries.value, nextEntries)
        if (indexChanged) {
          clearPreviews()
          entries.value = nextEntries
        }
        const entry =
          nextEntries.find((item) => item.date === targetDate && item.format === snapshotFormat) ??
          nextEntries.find((item) => item.date === targetDate)
        if (entry) {
          const value = asText(await api.read(targetDate, 'txt'))
          if (!stillCurrent()) return
          const contentUnchanged =
            !isNewDraft.value &&
            document.value?.date === value.date &&
            document.value.format === value.format &&
            document.value.content === value.content &&
            draft.value === value.content
          if (contentUnchanged) {
            if (document.value?.revision !== value.revision) {
              document.value = value
            }
          } else {
            if (!indexChanged) invalidatePreview(targetDate)
            applyDocument(value, false)
          }
        } else {
          const unchangedDraft =
            isNewDraft.value &&
            document.value?.date === targetDate &&
            document.value.format === 'txt' &&
            draft.value === ''
          if (!unchangedDraft) {
            if (!indexChanged) invalidatePreview(targetDate)
            applyDraft(targetDate)
          }
        }
      } catch {
        // 后台失焦/切回刷新失败不应阻断编辑或停用自动保存。
      }
    })()
    pendingRefresh = task
    try {
      await task
    } finally {
      if (pendingRefresh === task) pendingRefresh = null
    }
  }

  async function appendGitReports(
    reports: GitReportEntry[],
    options: { isCurrent?: () => boolean; afterSave?: () => Promise<void> } = {},
  ): Promise<GitAppendResult | null> {
    if (busy.value || saving.value || !ready.value || !reports.length) return null
    const date = selectedDate.value
    const current = () => ready.value && selectedDate.value === date && (options.isCurrent?.() ?? true)
    const requested = reports.map((report) => ({ ...report }))
    busy.value = true
    appendingGit.value = true
    try {
      if (!(await flush()) || !current()) return null
      const incoming = await api.appendGitReports(requested)
      const result = { ...incoming, documents: incoming.documents.map(asText) }
      if (!current()) return null

      const acceptDocument = (value: Document) => {
        if (value.date !== date) return
        if (draft.value !== value.content) pushUndo(draft.value)
        applyDocument(value, true)
        savedAt.value = new Date()
      }
      const changedDates = result.documents.map((value) => value.date)
      for (const value of result.documents) {
        upsertEntry(value)
        invalidatePreview(value.date)
        acceptDocument(value)
      }
      let refreshError = ''
      try {
        const nextEntries = (await api.list()).map(asText)
        if (!current()) return null
        clearPreviews()
        entries.value = nextEntries
        if (result.skippedDates.includes(date)) {
          const entry = nextEntries.find((entry) => entry.date === date)
          if (entry) {
            const value = asText(await api.read(date, 'txt'))
            if (!current()) return null
            acceptDocument(value)
          }
        }
        const previewDates = [...new Set([...changedDates, ...result.skippedDates])]
        if (previewDates.length) {
          try {
            const nextPreviews = await api.previews(previewDates)
            if (!current()) return null
            for (const preview of nextPreviews) previews.value[preview.date] = preview.preview
          } catch {
            // Calendar snippets are optional.
          }
        }
      } catch (cause) {
        refreshError = `Git 工作记录已处理，但刷新日报失败：${String(cause)}`
      }
      if (!current()) return null
      try {
        if (options.afterSave) await options.afterSave()
      } catch (cause) {
        refreshError = [refreshError, `Git 工作记录已处理，但刷新所选日报失败：${String(cause)}`]
          .filter(Boolean)
          .join('\n')
      }
      if (!current()) return null
      error.value = [...result.failed.map((failure) => `${failure.date}：${failure.error}`), refreshError]
        .filter(Boolean)
        .join('\n')
      return result
    } catch (cause) {
      if (current()) reportError(cause)
      return null
    } finally {
      appendingGit.value = false
      busy.value = false
    }
  }

  function dispose() {
    clearTimeout(timer)
  }

  return {
    ready,
    entries,
    previews,
    selectedDate,
    document,
    isNewDraft,
    draft,
    dirty,
    canUndo,
    canRedo,
    busy,
    saving,
    appendingGit,
    error,
    savedAt,
    edit,
    undo,
    redo,
    flush,
    select,
    init,
    reload,
    refresh,
    appendGitReports,
    loadPreviews,
    readPreviousReport,
    reportError,
    dispose,
  }
}
