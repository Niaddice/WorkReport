import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke, isTauri } from '@tauri-apps/api/core'
import {
  DEFAULT_EXCEL_SETTINGS,
  EXCEL_STORAGE_KEY,
  RECOMMENDED_EXCEL_CONTENT_PROMPT,
  reportDateRange,
  reportOverlapsRange,
  validExcelDates,
  useExcel,
  type ExcelExportFile,
  type ExcelExportResult,
  type ExcelPreview,
  type ExcelSettings,
} from '../src/lib/useExcel'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }))

const configured: ExcelSettings = {
  enabled: true,
  templatePath: '/templates/week.xlsx',
  prompt: '将本周工作填入周报 B5，保留公式。',
  contentPrompt: '按项目整理日报成果，保留事实与工时。',
  outputDirectory: '/reports',
  filenameTemplate: '{start_date}_to_{end_date}',
}
const exported: ExcelExportResult = { path: '/reports/week.xlsx', filename: 'week.xlsx', cells: 3 }
const prepared: ExcelPreview = {
  id: 'preview-week',
  templateName: 'week.xlsx',
  outputDirectory: '/reports',
  start: '20261019',
  end: '20261025',
  cells: [{ sheet: 'Sheet1', cell: 'B5', value: '本周工作', previousValue: '=SUM(B1:B4)', replacesFormula: true }],
  styles: [{ sheet: 'Sheet1', range: 'A14:F20', border: 'black', wrapText: true, autoRowHeight: true }],
  sheets: [],
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(isTauri).mockReturnValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Excel selection dates', () => {
  it('accepts any dates from Monday through Sunday in the same week', () => {
    expect(validExcelDates(['20261019', '20261025'])).toBe(true)
    expect(validExcelDates(['20261025', '20261021', '20261021'])).toBe(true)
    expect(validExcelDates(['20261021'])).toBe(true)
  })
  it('accepts weeks that cross a month or year boundary', () => {
    expect(validExcelDates(['20260928', '20261004'])).toBe(true)
    expect(validExcelDates(['20261228', '20270103'])).toBe(true)
  })
  it('accepts ranges that span weeks', () => {
    expect(validExcelDates(['20261018', '20261019'])).toBe(true)
    expect(validExcelDates(['20261025', '20261026'])).toBe(true)
  })
  it('strictly validates actual calendar dates without local timezone conversion', () => {
    for (const dates of [
      [],
      [''],
      ['2026-10-21'],
      ['20260229'],
      ['20261301'],
      ['20260001'],
      ['20261000'],
      ['00001021'],
      ['202610211'],
      ['20260431'],
    ])
      expect(validExcelDates(dates)).toBe(false)
    expect(validExcelDates(['20240229'])).toBe(true)
  })
})

describe('report date range parsing', () => {
  it('parses the standard weekly filename range', () => {
    expect(reportDateRange('周报_20261019-20261025_abc123.xlsx')).toEqual({ start: '20261019', end: '20261025' })
    expect(reportDateRange('周报_20260928-20261004_xyz.xlsx')).toEqual({ start: '20260928', end: '20261004' })
  })
  it('parses general report names and keeps legacy weekly names compatible', () => {
    expect(reportDateRange('总结_20261001-20261115_20261028_160500.xlsx')).toEqual({
      start: '20261001',
      end: '20261115',
    })
    expect(reportDateRange('总结_20261001-20261115_20261028_160500_1.xlsx')).toEqual({
      start: '20261001',
      end: '20261115',
    })
    expect(reportDateRange('报告_20261001-20261115_new.xlsx')).toEqual({ start: '20261001', end: '20261115' })
    expect(reportDateRange('Excel报告_20261201-20270131_new.xlsx')).toEqual({ start: '20261201', end: '20270131' })
  })
  it('does not treat invalid or reversed date ranges as recognised metadata', () => {
    expect(reportDateRange('报告_20260229-20260301_bad.xlsx')).toBeNull()
    expect(reportDateRange('报告_20261101-20261001_bad.xlsx')).toBeNull()
  })
  it('returns null for unrecognised filenames', () => {
    expect(reportDateRange('week.xlsx')).toBeNull()
    expect(reportDateRange('周报_20261019.xlsx')).toBeNull()
    expect(reportDateRange('20261019-20261025.xlsx')).toBeNull()
    expect(reportDateRange('')).toBeNull()
  })
  it('uses recorded dates for custom names and gives valid metadata priority over a legacy name', () => {
    expect(reportDateRange({ filename: '项目成果.xlsx', startDate: '20261019', endDate: '20261025' })).toEqual({
      start: '20261019',
      end: '20261025',
    })
    const renamed = { filename: '总结_20260901-20260902_old.xlsx', startDate: '20261019', endDate: '20261025' }
    expect(reportOverlapsRange(renamed, '20261021', '20261021')).toBe(true)
    expect(reportOverlapsRange(renamed, '20261101', '20261130')).toBe(false)
    expect(reportDateRange({ ...renamed, startDate: '20260229' })).toEqual({ start: '20260901', end: '20260902' })
  })
})

describe('report range overlap', () => {
  const report = '周报_20261026-20261101_abc.xlsx'
  it('matches when the report overlaps the selected range', () => {
    expect(reportOverlapsRange(report, '20261026', '20261101')).toBe(true)
    expect(reportOverlapsRange(report, '20261028', '20261028')).toBe(true)
    expect(reportOverlapsRange(report, '20261028', '20261030')).toBe(true)
    expect(reportOverlapsRange(report, '20261001', '20261026')).toBe(true)
    expect(reportOverlapsRange(report, '20261101', '20261130')).toBe(true)
    expect(reportOverlapsRange(report, '20261001', '20261231')).toBe(true)
  })
  it('does not associate files without a report date range with every selection', () => {
    expect(reportOverlapsRange('week.xlsx', '20261026', '20261101')).toBe(false)
    expect(reportOverlapsRange('外包人员工作周报-张三-20261114.xlsx', '20261208', '20261208')).toBe(false)
    expect(
      reportOverlapsRange(
        { filename: '自定义报告.xlsx', startDate: '20260229', endDate: '20260301' },
        '20261208',
        '20261208',
      ),
    ).toBe(false)
  })
  it('hides reports from a different week', () => {
    expect(reportOverlapsRange('周报_20261019-20261025_old.xlsx', '20261026', '20261101')).toBe(false)
    expect(reportOverlapsRange(report, '20261102', '20261108')).toBe(false)
  })
})

describe('Excel export list refresh', () => {
  const file = (name: string): ExcelExportFile => ({
    filename: name,
    path: `/reports/${name}`,
    modified: 0,
    size: 1,
  })

  it('keeps the latest list when an earlier directory read finishes later', async () => {
    const earlier = deferred<ExcelExportFile[]>()
    const latest = deferred<ExcelExportFile[]>()
    vi.mocked(invoke).mockReturnValueOnce(earlier.promise).mockReturnValueOnce(latest.promise)
    const excel = useExcel()
    excel.acceptSaved(configured)
    const previousRead = excel.loadExports()
    const currentRead = excel.loadExports()
    latest.resolve([file('new.xlsx')])
    expect(await currentRead).toBe(true)
    earlier.resolve([])
    expect(await previousRead).toBe(false)
    expect(excel.exports.value).toEqual([file('new.xlsx')])
  })

  it('ignores a stale error while the latest directory read is pending', async () => {
    const earlier = deferred<ExcelExportFile[]>()
    const latest = deferred<ExcelExportFile[]>()
    vi.mocked(invoke).mockReturnValueOnce(earlier.promise).mockReturnValueOnce(latest.promise)
    const excel = useExcel()
    excel.acceptSaved(configured)
    excel.exports.value = [file('old.xlsx')]
    const previousRead = excel.loadExports()
    const currentRead = excel.loadExports()
    earlier.reject('旧目录已关闭')
    expect(await previousRead).toBe(false)
    expect(excel.exportsError.value).toBe('')
    expect(excel.exportsLoading.value).toBe(true)
    latest.resolve([file('new.xlsx')])
    expect(await currentRead).toBe(true)
    expect(excel.exportsLoading.value).toBe(false)
  })

  it('returns empty list without IPC when output directory is not configured', async () => {
    const excel = useExcel()
    expect(await excel.loadExports()).toBe(false)
    expect(excel.exports.value).toEqual([])
    expect(invoke).not.toHaveBeenCalled()
  })
})

describe('Excel settings state', () => {
  it('loads settings and does not write disabled defaults', async () => {
    const excel = useExcel()
    expect(excel.settings.value).toEqual(DEFAULT_EXCEL_SETTINGS)
    expect(invoke).not.toHaveBeenCalled()
    vi.mocked(invoke).mockResolvedValueOnce(configured)
    expect(await excel.load()).toBe(true)
    expect(excel.settings.value).toEqual(configured)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('load_excel_settings')
  })

  it('saves selected outputDirectory directly via save_excel_output_directory', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ ...DEFAULT_EXCEL_SETTINGS, outputDirectory: '/custom/excel' })
    const excel = useExcel()
    expect(await excel.saveOutputDirectory('/custom/excel')).toBe(true)
    expect(invoke).toHaveBeenCalledWith('save_excel_output_directory', { outputDirectory: '/custom/excel' })
    expect(excel.settings.value.outputDirectory).toBe('/custom/excel')
  })

  it('exposes a read failure without replacing current settings', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(configured).mockRejectedValueOnce('cannot read')
    const excel = useExcel()
    await excel.load()
    expect(await excel.load()).toBe(false)
    expect(excel.error.value).toContain('cannot read')
    expect(excel.settings.value).toEqual(configured)
    expect(excel.loading.value).toBe(false)
  })
})

describe('Excel content, fill and confirmation lifecycle', () => {
  const generatedContent = '## 客户管理平台\n完成客户检索与导出功能，解决 2 个问题。'
  const dates = ['20261021']
  const settle = async () => {
    for (let index = 0; index < 12; index++) await Promise.resolve()
  }
  function mockConfiguredCommands() {
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'load_excel_settings') return Promise.resolve(configured)
      if (command === 'generate_excel_content') return Promise.resolve(generatedContent)
      if (command === 'prepare_excel') return Promise.resolve(prepared)
      if (command === 'confirm_excel') return Promise.resolve(exported)
      return Promise.resolve()
    })
  }
  const commands = () => vi.mocked(invoke).mock.calls.map(([command]) => command)
  async function generate(excel: ReturnType<typeof useExcel>, selected = dates) {
    expect(await excel.generateContent(selected)).toBe(true)
  }
  async function fill(excel: ReturnType<typeof useExcel>, selected = dates) {
    await generate(excel, selected)
    expect(await excel.prepareSelection(selected, undefined, generatedContent)).toBe(true)
  }

  it('requires selecting outputDirectory before generating content', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ ...configured, outputDirectory: '' })
    const excel = useExcel()
    expect(await excel.generateContent(dates)).toBe(false)
    expect(excel.exportError.value).toContain('输出目录')
    expect(commands()).not.toContain('generate_excel_content')
  })

  it('generates readable content for the sorted unique selection and waits for confirmation before filling', async () => {
    mockConfiguredCommands()
    const excel = useExcel()
    expect(await excel.generateContent(['20261025', '20261019', '20261025'])).toBe(true)
    expect(invoke).toHaveBeenCalledWith('generate_excel_content', {
      dates: ['20261019', '20261025'],
      requestId: expect.any(String),
    })
    expect(excel.contentDraft.value).toBe(generatedContent)
    expect(excel.preview.value).toBeNull()
    expect(excel.result.value).toBeNull()
    expect(commands()).not.toContain('prepare_excel')
    expect(commands()).not.toContain('confirm_excel')
  })

  it('keeps generation and filling prompts independent and sends the user-edited content to the second AI request', async () => {
    mockConfiguredCommands()
    const excel = useExcel()
    const contentPrompt = '只归纳已完成成果，不估算工时'
    const fillingPrompt = '按已确认内容填入 Sheet1!B5，保留模板样式'
    expect(await excel.generateContent(dates, contentPrompt)).toBe(true)
    const approved = `${generatedContent}\n用户补充：导出功能已验收。`
    expect(await excel.prepareSelection(dates, fillingPrompt, approved)).toBe(true)
    expect(invoke).toHaveBeenCalledWith('generate_excel_content', {
      dates,
      requestId: expect.any(String),
      prompt: contentPrompt,
    })
    expect(invoke).toHaveBeenLastCalledWith('prepare_excel', {
      dates,
      requestId: expect.any(String),
      prompt: fillingPrompt,
      content: approved,
    })
    expect(excel.contentDraft.value).toBe(generatedContent)
    expect(excel.contentPrompt.value).toBe(contentPrompt)
    expect(excel.previewPrompt.value).toBe(fillingPrompt)
    expect(excel.settings.value).toEqual(configured)
  })

  it('rejects filling before content generation or without confirmed content', async () => {
    mockConfiguredCommands()
    const excel = useExcel()
    expect(await excel.prepareSelection(dates, configured.prompt, '手工传入正文')).toBe(false)
    expect(commands()).not.toContain('prepare_excel')
    await generate(excel)
    expect(await excel.prepareSelection(dates)).toBe(false)
    expect(await excel.prepareSelection(dates, configured.prompt, '  ')).toBe(false)
    expect(commands()).not.toContain('prepare_excel')
    expect(excel.contentDraft.value).toBe(generatedContent)
  })

  it('writes the approved workbook on confirmation and retries on failure', async () => {
    mockConfiguredCommands()
    const excel = useExcel()
    await fill(excel)
    vi.mocked(invoke).mockRejectedValueOnce('directory is read only').mockResolvedValueOnce(exported)
    expect(await excel.confirmPreview()).toBe(false)
    expect(excel.exportError.value).toContain('directory is read only')
    expect(excel.preview.value).toEqual(prepared)
    expect(await excel.confirmPreview()).toBe(true)
    expect(invoke).toHaveBeenLastCalledWith('confirm_excel', { previewId: prepared.id })
    expect(excel.result.value).toEqual(exported)
    expect(excel.preview.value).toBeNull()
  })

  it('cancels content generation and ignores late result', async () => {
    const native = deferred<string>()
    const canceled = deferred<void>()
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === 'load_excel_settings') return Promise.resolve(configured)
      if (command === 'generate_excel_content') return native.promise
      if (command === 'cancel_ai') return canceled.promise
      return Promise.resolve()
    })
    const excel = useExcel()
    const pending = excel.generateContent(dates)
    await settle()
    expect(excel.generatingContent.value).toBe(true)
    const cancellation = excel.cancel()
    canceled.resolve()
    await cancellation
    native.resolve(generatedContent)
    expect(await pending).toBe(false)
    expect(excel.contentDraft.value).toBe('')
  })

  it('invalidates active draft when saved settings change', async () => {
    mockConfiguredCommands()
    const excel = useExcel()
    await generate(excel)
    excel.acceptSaved({ ...configured, outputDirectory: '/other-reports' })
    expect(excel.contentDraft.value).toBe('')
    expect(excel.settings.value.outputDirectory).toBe('/other-reports')
  })

  it('keeps browser preferences local and never starts AI stages in browser preview', async () => {
    const storage = new Map<string, string>([[EXCEL_STORAGE_KEY, JSON.stringify(configured)]])
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => storage.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
    })
    vi.mocked(isTauri).mockReturnValue(false)
    const excel = useExcel()
    await excel.load()
    expect(excel.settings.value).toEqual(configured)
    expect(await excel.generateContent(dates)).toBe(false)
    expect(excel.exportError.value).toContain('桌面应用')
    expect(invoke).not.toHaveBeenCalled()
    expect(RECOMMENDED_EXCEL_CONTENT_PROMPT.length).toBeGreaterThan(0)
  })
})
