import { invoke, isTauri } from '@tauri-apps/api/core'
import { ref } from 'vue'
import { open } from '@tauri-apps/plugin-dialog'
import type { ExcelSheetPreviewData } from './excelPreview'

export const DEFAULT_EXCEL_FILENAME_TEMPLATE = '总结_{startDate}-{endDate}_{date}_{time}'

export interface ExcelSettings {
  templatePath: string
  outputDirectory: string
  filenameTemplate?: string
  /** 兼容旧版内容提示词，供生成窗口初始化内容风格。 */
  contentPrompt?: string
  /** 兼容旧版填充提示词，供生成窗口初始化填充风格。 */
  prompt: string
}
export interface ExcelExportResult {
  path: string
  filename: string
  cells: number
}
export interface ExcelPreview {
  id: string
  templateName: string
  outputDirectory: string
  start: string
  end: string
  cells: {
    sheet: string
    cell: string
    value: string | number | boolean | null
    previousValue: string
    replacesFormula: boolean
  }[]
  styles: {
    sheet: string
    range: string
    border: 'black' | null
    wrapText: boolean | null
    autoRowHeight: boolean | null
  }[]
  sheets: ExcelSheetPreviewData[]
}
export const EXCEL_STORAGE_KEY = 'work-report.excel-preview'
export const RECOMMENDED_EXCEL_CONTENT_PROMPT =
  '根据所选日期的日报，按项目归类整理工作成果、进展、问题和下一步计划，保留事实、数字和完成状态。输出清晰、可核对的 Markdown 正文，不包含 Excel 单元格坐标或填表规则。'
export const RECOMMENDED_EXCEL_PROMPT = `1、F2填写框选区域的最后日期，格式按照YYYYMMDD
2、使用用户已确认的项目分类与成果内容，不重新生成或改写成果事实
3、在第14行开始填写根据分类提炼的成果内容，A列序号，从1开始递增；B列项目分类名称；C列固定文本：开发；D列固定文本：功能正常；E列引入F2内容；F列固定文本：张三；G列根据项目分类预估工时，保证所有任务总和工时为工作日数*8；H列固定文本：进行中；I列固定文本：李四；J列每个项目分类提炼的详细内容；K列留空
4、D11为G列工时的总和
5、B11为任务数量
6、第14行开始的单元格格式使用黑色边框，多个子任务内容换行显示`
export const DEFAULT_EXCEL_SETTINGS: ExcelSettings = {
  templatePath: '',
  outputDirectory: '',
  filenameTemplate: DEFAULT_EXCEL_FILENAME_TEMPLATE,
  contentPrompt: RECOMMENDED_EXCEL_CONTENT_PROMPT,
  prompt: '',
}

export interface ExcelGenerationOptions {
  providerId?: string
  templatePath?: string
}

const RECENT_EXCEL_TEMPLATES_KEY = 'work-report.excel-recent-templates'
const MAX_RECENT_EXCEL_TEMPLATES = 6

export function excelTemplateName(path: string): string {
  const trimmed = path.trim()
  return trimmed.split(/[\\/]/).pop() ?? trimmed
}

function normalizeRecentExcelTemplates(items: unknown[]): string[] {
  const result: string[] = []
  for (const item of items) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || !/\.xlsx$/i.test(trimmed) || result.includes(trimmed)) continue
    result.push(trimmed)
    if (result.length >= MAX_RECENT_EXCEL_TEMPLATES) break
  }
  return result
}

export function loadRecentExcelTemplates(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_EXCEL_TEMPLATES_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? normalizeRecentExcelTemplates(parsed) : []
  } catch {
    return []
  }
}

export function rememberExcelTemplate(path: string, current: string[] = []): string[] {
  const trimmed = path.trim()
  if (!trimmed || !/\.xlsx$/i.test(trimmed)) return normalizeRecentExcelTemplates(current)
  const next = normalizeRecentExcelTemplates([trimmed, ...current])
  try {
    globalThis.localStorage?.setItem(RECENT_EXCEL_TEMPLATES_KEY, JSON.stringify(next))
  } catch {
    /* Ignore storage quota or sandbox restrictions for recent template history. */
  }
  return next
}

export function cloneExcelSettings(value: ExcelSettings): ExcelSettings {
  return {
    templatePath: value.templatePath ?? '',
    outputDirectory: value.outputDirectory ?? '',
    filenameTemplate: value.filenameTemplate ?? DEFAULT_EXCEL_FILENAME_TEMPLATE,
    contentPrompt: value.contentPrompt ?? RECOMMENDED_EXCEL_CONTENT_PROMPT,
    prompt: value.prompt ?? '',
  }
}

/** Validate journal dates without restricting the selected range to one week. */
export function validExcelDates(dates: string[]): boolean {
  if (!dates.length) return false
  for (const key of dates) {
    if (!/^\d{8}$/.test(key)) return false
    const year = Number(key.slice(0, 4))
    const month = Number(key.slice(4, 6))
    const day = Number(key.slice(6, 8))
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false
    const date = new Date(0)
    date.setUTCFullYear(year, month - 1, day)
    date.setUTCHours(0, 0, 0, 0)
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false
  }
  return true
}

function readPreviewSettings(): ExcelSettings {
  const saved = globalThis.localStorage.getItem(EXCEL_STORAGE_KEY)
  if (!saved) return cloneExcelSettings(DEFAULT_EXCEL_SETTINGS)
  try {
    const value: unknown = JSON.parse(saved)
    if (value && typeof value === 'object' && !Array.isArray(value)) return cloneExcelSettings(value as ExcelSettings)
  } catch {
    /* A preview with invalid local preferences uses the defaults. */
  }
  return cloneExcelSettings(DEFAULT_EXCEL_SETTINGS)
}

export function useExcel() {
  const settings = ref<ExcelSettings>(cloneExcelSettings(DEFAULT_EXCEL_SETTINGS))
  const loading = ref(false)
  const error = ref('')
  const preparing = ref(false)
  const generatingContent = ref(false)
  const contentDraft = ref('')
  const contentPrompt = ref('')
  const exporting = ref(false)
  const preview = ref<ExcelPreview | null>(null)
  const previewPrompt = ref('')
  const result = ref<ExcelExportResult | null>(null)
  const lastOutputDirectory = ref('')
  const exportError = ref('')
  let loadTask: Promise<boolean> | undefined
  let scope = 0
  let requestId = ''
  let exportRevision = 0
  let contentDates = ''
  let writingPreviewId = ''

  function discardToken(id: string): Promise<void> {
    return isTauri() ? invoke<void>('discard_excel_preview', { previewId: id }).catch(() => {}) : Promise.resolve()
  }

  function clearWorkbook(): Promise<void> {
    const pending = preview.value
    preview.value = null
    previewPrompt.value = ''
    return pending && pending.id !== writingPreviewId ? discardToken(pending.id) : Promise.resolve()
  }

  async function discardWorkbookPreview(): Promise<void> {
    if (exporting.value) return
    const id = preparing.value ? requestId : ''
    exportRevision++
    if (id) requestId = ''
    preparing.value = false
    await Promise.all([
      clearWorkbook(),
      id && isTauri() ? invoke<void>('cancel_ai', { requestId: id }).catch(() => {}) : Promise.resolve(),
    ])
  }

  async function cancel(): Promise<void> {
    const id = requestId
    exportRevision++
    requestId = ''
    preparing.value = false
    generatingContent.value = false
    contentDraft.value = ''
    contentPrompt.value = ''
    contentDates = ''
    await Promise.all([
      id && isTauri() ? invoke<void>('cancel_ai', { requestId: id }).catch(() => {}) : Promise.resolve(),
      clearWorkbook(),
    ])
  }

  function discardPreview(): Promise<void> {
    return cancel()
  }

  function clearSelection() {
    void cancel()
    result.value = null
    exportError.value = ''
  }

  function clearExport() {
    clearSelection()
  }

  function load(): Promise<boolean> {
    if (loadTask) return loadTask
    const currentScope = scope
    loading.value = true
    error.value = ''
    loadTask = (async () => {
      try {
        const value = await (isTauri()
          ? invoke<ExcelSettings>('load_excel_settings')
          : Promise.resolve(readPreviewSettings()))
        if (scope === currentScope) settings.value = cloneExcelSettings(value)
        return scope === currentScope
      } catch (cause) {
        if (scope === currentScope) error.value = `读取 Excel 输出设置失败：${String(cause)}`
        return false
      } finally {
        if (scope === currentScope) {
          loading.value = false
          loadTask = undefined
        }
      }
    })()
    return loadTask
  }

  function reload(): Promise<boolean> {
    scope++
    clearExport()
    loadTask = undefined
    lastOutputDirectory.value = ''
    settings.value = cloneExcelSettings(DEFAULT_EXCEL_SETTINGS)
    error.value = ''
    return load()
  }

  async function generateContent(dates: string[], prompt?: string, options?: ExcelGenerationOptions): Promise<boolean> {
    if (generatingContent.value || preparing.value || exporting.value) return false
    void discardWorkbookPreview()
    exportError.value = ''
    result.value = null
    if (!validExcelDates(dates)) {
      exportError.value = '请选择有效的日期或日期范围。'
      return false
    }
    if (prompt !== undefined && prompt.length > 6000) {
      exportError.value = '内容生成提示词不能超过 6000 字。'
      return false
    }
    if (!isTauri()) {
      exportError.value = '请在桌面应用中使用 Excel 输出。'
      return false
    }
    const providerId = options?.providerId?.trim() || undefined
    const templatePath = options?.templatePath?.trim() || undefined
    const selection = [...new Set(dates)].sort()
    const dateScope = selection.join(',')
    if (contentDates !== dateScope) {
      contentDraft.value = ''
      contentDates = ''
    }
    const currentScope = scope
    const id = crypto.randomUUID()
    requestId = id
    generatingContent.value = true
    contentPrompt.value = prompt ?? settings.value.contentPrompt ?? RECOMMENDED_EXCEL_CONTENT_PROMPT
    const current = () => scope === currentScope && requestId === id
    try {
      if (!(await load())) {
        if (current()) exportError.value = error.value || '读取 Excel 输出设置失败，请重试。'
        return false
      }
      if (!current()) return false
      contentPrompt.value = prompt ?? settings.value.contentPrompt ?? RECOMMENDED_EXCEL_CONTENT_PROMPT
      const value = await invoke<string>('generate_excel_content', {
        dates: selection,
        requestId: id,
        ...(prompt === undefined ? {} : { prompt }),
        ...(providerId ? { providerId } : {}),
        ...(templatePath ? { templatePath } : {}),
      })
      if (!current()) return false
      if (typeof value !== 'string' || !value.trim() || new TextEncoder().encode(value).length > 500_000) {
        exportError.value = '生成内容为空或超过 500 KB，请调整提示词或缩小日期范围后重试。'
        return false
      }
      contentDraft.value = value
      contentDates = dateScope
      return true
    } catch (cause) {
      if (current()) exportError.value = String(cause)
      return false
    } finally {
      if (requestId === id) {
        requestId = ''
        generatingContent.value = false
      }
    }
  }

  async function prepareSelection(
    dates: string[],
    prompt?: string,
    content?: string,
    options?: ExcelGenerationOptions,
  ): Promise<boolean> {
    if (generatingContent.value || preparing.value || exporting.value) return false
    exportError.value = ''
    if (!validExcelDates(dates)) {
      exportError.value = '请选择有效的日期或日期范围。'
      return false
    }
    if (prompt !== undefined && (!prompt.trim() || prompt.length > 6000)) {
      exportError.value = '请填写 Excel 填充提示词，长度不能超过 6000 字。'
      return false
    }
    if (!isTauri()) {
      exportError.value = '请在桌面应用中使用 Excel 输出。'
      return false
    }
    const providerId = options?.providerId?.trim() || undefined
    const templatePath = options?.templatePath?.trim() || undefined
    const selection = [...new Set(dates)].sort()
    if (!contentDraft.value || contentDates !== selection.join(',')) {
      exportError.value = '请先为当前日期范围生成内容，再确认填充 Excel。'
      return false
    }
    if (!content?.trim() || new TextEncoder().encode(content).length > 500_000) {
      exportError.value = '请确认需要填充的内容，正文不能为空或超过 500 KB。'
      return false
    }
    void discardWorkbookPreview()
    previewPrompt.value = prompt ?? settings.value.prompt
    result.value = null
    const currentScope = scope
    const id = crypto.randomUUID()
    requestId = id
    preparing.value = true
    const current = () => scope === currentScope && requestId === id
    try {
      if (!(await load())) {
        if (current()) exportError.value = error.value || '读取 Excel 输出设置失败，请重试。'
        return false
      }
      if (!current()) return false
      if (!templatePath && !settings.value.templatePath.trim()) {
        exportError.value = '填充前请选择 Excel 模板。'
        return false
      }
      previewPrompt.value = prompt ?? settings.value.prompt
      const value = await invoke<ExcelPreview>('prepare_excel', {
        dates: selection,
        requestId: id,
        content,
        ...(prompt === undefined ? {} : { prompt }),
        ...(providerId ? { providerId } : {}),
        ...(templatePath ? { templatePath } : {}),
      })
      if (!current()) {
        await discardToken(value.id)
        return false
      }
      preview.value = value
      return true
    } catch (cause) {
      if (current()) exportError.value = String(cause)
      return false
    } finally {
      if (requestId === id) {
        requestId = ''
        preparing.value = false
      }
    }
  }

  async function confirmPreview(): Promise<boolean> {
    if (generatingContent.value || preparing.value || exporting.value) return false
    const approved = preview.value
    if (!approved) {
      exportError.value = '请先生成 Excel 预览。'
      return false
    }
    if (!isTauri()) {
      exportError.value = '请在桌面应用中使用 Excel 输出。'
      return false
    }
    const currentScope = scope
    const currentRevision = exportRevision
    const current = () =>
      scope === currentScope && exportRevision === currentRevision && preview.value?.id === approved.id
    writingPreviewId = approved.id
    exporting.value = true
    result.value = null
    exportError.value = ''
    try {
      let outputDirectory: string | undefined
      if (!approved.outputDirectory.trim()) {
        const selected = await open({
          title: '选择本次 Excel 报告的输出目录',
          directory: true,
          multiple: false,
          defaultPath: lastOutputDirectory.value || undefined,
        })
        if (!current() || typeof selected !== 'string' || !selected.trim()) return false
        outputDirectory = selected
      }
      const value = await invoke<ExcelExportResult>('confirm_excel', {
        previewId: approved.id,
        ...(outputDirectory ? { outputDirectory } : {}),
      })
      if (!current()) return false
      lastOutputDirectory.value = outputDirectory ?? approved.outputDirectory
      result.value = value
      preview.value = null
      previewPrompt.value = ''
      contentDraft.value = ''
      contentPrompt.value = ''
      contentDates = ''
      return true
    } catch (cause) {
      if (current()) exportError.value = String(cause)
      return false
    } finally {
      if (scope !== currentScope || exportRevision !== currentRevision) await discardToken(approved.id)
      if (writingPreviewId === approved.id) {
        writingPreviewId = ''
        exporting.value = false
      }
    }
  }

  function acceptSaved(value: ExcelSettings) {
    scope++
    clearSelection()
    loadTask = undefined
    settings.value = cloneExcelSettings(value)
    loading.value = false
    error.value = ''
  }

  return {
    settings,
    loading,
    error,
    load,
    reload,
    generateContent,
    prepareSelection,
    confirmPreview,
    lastOutputDirectory,
    discardPreview,
    discardWorkbookPreview,
    cancel,
    clearExport,
    clearSelection,
    preparing,
    generatingContent,
    contentDraft,
    contentPrompt,
    preview,
    previewPrompt,
    exporting,
    result,
    exportError,
    acceptSaved,
  }
}
