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
  it('exports sorted unique dates and leaves Markdown intact', async () => {
    vi.mocked(save).mockResolvedValueOnce('/exports/总结_20261019-20261022.md')
    vi.mocked(invoke).mockResolvedValueOnce(undefined)
    const output = useSummaryOutput()
    const content = '# 总结\n\n**完成**\n'
    expect(await output.exportSummary(['20261022', '20261019', '20261022'], content, 'md', 'ai')).toBe(true)
    expect(save).toHaveBeenCalledOnce()
    expect(invoke).toHaveBeenCalledExactlyOnceWith('export_text_file', {
      path: '/exports/总结_20261019-20261022.md',
      content,
    })
    expect(output.result.value).toEqual({
      filename: '总结_20261019-20261022.md',
      path: '/exports/总结_20261019-20261022.md',
    })
    expect(output.exporting.value).toBe(false)
  })

  it('exports readable AI text while keeping direct text unchanged', async () => {
    vi.mocked(save).mockResolvedValue('/exports/summary.txt')
    vi.mocked(invoke).mockResolvedValue(undefined)
    const output = useSummaryOutput()
    expect(await output.exportSummary(['20261022'], '# 总结\n\n**完成**', 'txt', 'ai')).toBe(true)
    expect(invoke).toHaveBeenLastCalledWith('export_text_file', {
      path: '/exports/summary.txt',
      content: '总结\n\n完成',
    })
    const direct = '1. 保留 **原文**\n   第二行\n'
    expect(await output.exportSummary(['20261022'], direct, 'txt', 'direct')).toBe(true)
    expect(invoke).toHaveBeenLastCalledWith('export_text_file', {
      path: '/exports/summary.txt',
      content: direct,
    })
  })

  it('returns false cleanly when user cancels save dialog', async () => {
    vi.mocked(save).mockResolvedValueOnce(null)
    const output = useSummaryOutput()
    expect(await output.exportSummary(['20261022'], '总结内容', 'md')).toBe(false)
    expect(invoke).not.toHaveBeenCalled()
    expect(output.exportError.value).toBe('')
  })

  it('deduplicates concurrent exports and cancels stale presentation results', async () => {
    const write = deferred<void>()
    vi.mocked(save).mockResolvedValueOnce('/exports/out.md')
    vi.mocked(invoke).mockReturnValueOnce(write.promise)
    const output = useSummaryOutput()
    const pending = output.exportSummary(['20261022'], '总结', 'md')
    await tick()
    expect(await output.exportSummary(['20261022'], '重复', 'md')).toBe(false)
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
    expect(await output.exportSummary(['20261022'], '总结', 'md')).toBe(false)
    expect(output.exportError.value).toContain('桌面应用')
    expect(invoke).not.toHaveBeenCalled()
  })
})
