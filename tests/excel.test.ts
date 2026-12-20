import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { open } from '@tauri-apps/plugin-dialog'
import { invoke, isTauri } from '@tauri-apps/api/core'
import {
  DEFAULT_EXCEL_SETTINGS,
  EXCEL_STORAGE_KEY,
  RECOMMENDED_EXCEL_CONTENT_PROMPT,
  validExcelDates,
  useExcel,
  type ExcelExportResult,
  type ExcelPreview,
  type ExcelSettings,
} from '../src/lib/useExcel'

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }))

const configured: ExcelSettings = {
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

describe('Excel settings state', () => {
  it('ignores legacy disabled flags without losing saved paths or writing settings', async () => {
    const excel = useExcel()
    expect(excel.settings.value).toEqual(DEFAULT_EXCEL_SETTINGS)
    expect(excel.settings.value).not.toHaveProperty('enabled')
    expect(invoke).not.toHaveBeenCalled()
    const disabled = { ...configured, enabled: false }
    vi.mocked(invoke).mockResolvedValueOnce(disabled)
    expect(await excel.load()).toBe(true)
    expect(excel.settings.value).toEqual(configured)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('load_excel_settings')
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

  it('generates content before choosing a template, then asks for a directory only at confirmation', async () => {
    const excel = useExcel()
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'load_excel_settings') return DEFAULT_EXCEL_SETTINGS
      if (command === 'generate_excel_content') return generatedContent
      if (command === 'prepare_excel') return { ...prepared, outputDirectory: '' }
      if (command === 'confirm_excel') return exported
    })
    await generate(excel)
    expect(await excel.prepareSelection(dates, configured.prompt, generatedContent)).toBe(false)
    expect(commands()).not.toContain('prepare_excel')
    expect(
      await excel.prepareSelection(dates, configured.prompt, generatedContent, {
        templatePath: configured.templatePath,
      }),
    ).toBe(true)
    expect(open).not.toHaveBeenCalled()
    vi.mocked(open).mockResolvedValueOnce(null).mockResolvedValueOnce('/reports')
    expect(await excel.confirmPreview()).toBe(false)
    expect(excel.preview.value?.id).toBe(prepared.id)
    expect(commands()).not.toContain('confirm_excel')
    expect(await excel.confirmPreview()).toBe(true)
    expect(invoke).toHaveBeenLastCalledWith('confirm_excel', { previewId: prepared.id, outputDirectory: '/reports' })
    expect(excel.settings.value).toEqual(DEFAULT_EXCEL_SETTINGS)
    expect(excel.lastOutputDirectory.value).toBe('/reports')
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
