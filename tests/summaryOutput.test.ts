import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { useSummaryOutput } from '../src/lib/useSummaryOutput'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
const tick = async () => {
  for (let index = 0; index < 8; index++) await Promise.resolve()
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(isTauri).mockReturnValue(true)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('summary export via native save dialog', () => {
  it('exports sorted unique dates as TXT and keeps content verbatim', async () => {
    vi.mocked(save).mockResolvedValueOnce('/exports/总结_20261019-20261022.txt')
    vi.mocked(invoke).mockResolvedValueOnce(undefined)
    const output = useSummaryOutput()
    const content = '一、工作总结\n\n1. 完成核心功能开发\n'
    expect(await output.exportSummary(['20261022', '20261019', '20261022'], content, 'txt')).toBe(true)
    expect(save).toHaveBeenCalledExactlyOnceWith({
      title: '导出总结为纯文本',
      defaultPath: '总结_20261019-20261022.txt',
      filters: [{ name: '纯文本文件', extensions: ['txt'] }],
    })
    expect(invoke).toHaveBeenCalledExactlyOnceWith('export_text_file', {
      path: '/exports/总结_20261019-20261022.txt',
      content,
    })
    expect(output.result.value).toEqual({
      filename: '总结_20261019-20261022.txt',
      path: '/exports/总结_20261019-20261022.txt',
    })
    expect(output.exporting.value).toBe(false)
  })

  it('keeps both AI and direct TXT summary content unchanged on export', async () => {
    vi.mocked(save).mockResolvedValue('/exports/summary.txt')
    vi.mocked(invoke).mockResolvedValue(undefined)
    const output = useSummaryOutput()
    const aiContent = '总结 #1\n\n保留 **原样**'
    expect(await output.exportSummary(['20261022'], aiContent, 'txt')).toBe(true)
    expect(invoke).toHaveBeenLastCalledWith('export_text_file', {
      path: '/exports/summary.txt',
      content: aiContent,
    })
    const direct = '1. 保留 **原文**\n   第二行\n'
    expect(await output.exportSummary(['20261022'], direct, 'txt')).toBe(true)
    expect(invoke).toHaveBeenLastCalledWith('export_text_file', {
      path: '/exports/summary.txt',
      content: direct,
    })
  })

  it('returns false cleanly when user cancels save dialog', async () => {
    vi.mocked(save).mockResolvedValueOnce(null)
    const output = useSummaryOutput()
    expect(await output.exportSummary(['20261022'], '总结内容', 'txt')).toBe(false)
    expect(invoke).not.toHaveBeenCalled()
    expect(output.exportError.value).toBe('')
  })

  it('deduplicates concurrent exports and cancels stale presentation results', async () => {
    const write = deferred<void>()
    vi.mocked(save).mockResolvedValueOnce('/exports/out.txt')
    vi.mocked(invoke).mockReturnValueOnce(write.promise)
    const output = useSummaryOutput()
    const pending = output.exportSummary(['20261022'], '总结', 'txt')
    await tick()
    expect(await output.exportSummary(['20261022'], '重复', 'txt')).toBe(false)
    output.clearExport()
    expect(output.exporting.value).toBe(true)
    write.resolve(undefined)
    expect(await pending).toBe(false)
    expect(output.result.value).toBeNull()
    expect(output.exporting.value).toBe(false)
    expect(output.exportError.value).toBe('')
  })

  it('rejects non-desktop summary export without invoking backend', async () => {
    vi.mocked(isTauri).mockReturnValue(false)
    const output = useSummaryOutput()
    expect(await output.exportSummary(['20261022'], '总结', 'txt')).toBe(false)
    expect(output.exportError.value).toContain('桌面应用')
    expect(invoke).not.toHaveBeenCalled()
  })
})
