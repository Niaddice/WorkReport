import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, type Document } from '../src/lib/workspace'
import { useJournal } from '../src/lib/useJournal'

vi.mock('../src/lib/workspace', () => ({
  api: {
    list: vi.fn(),
    previews: vi.fn(),
    read: vi.fn(),
    create: vi.fn(),
    save: vi.fn(),
    checkpointHistory: vi.fn(),
  },
}))
const original: Document = {
  date: '20261018',
  filename: '20261018.txt',
  format: 'txt',
  content: '# 日报\n',
  revision: 'r1',
}

async function setup() {
  vi.mocked(api.list).mockResolvedValue([{ date: original.date, filename: original.filename, format: 'txt' }])
  vi.mocked(api.previews).mockResolvedValue([])
  vi.mocked(api.read).mockResolvedValue({ ...original })
  const journal = useJournal()
  journal.selectedDate.value = original.date
  await journal.init()
  return journal
}

describe('database journal save lifecycle', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts unready until init loads database entries', () => {
    const journal = useJournal()
    expect(journal.ready.value).toBe(false)
    expect(api.list).not.toHaveBeenCalled()
  })

  it('uses throttled history for autosave and checkpoints the final clean draft when explicitly flushed', async () => {
    const journal = await setup()
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'r2' }))
    journal.edit('自动保存后的最终内容')
    await vi.advanceTimersByTimeAsync(650)
    expect(journal.dirty.value).toBe(false)
    expect(api.save).toHaveBeenCalledExactlyOnceWith(original.date, '自动保存后的最终内容', 'r1', 'txt', true)
    expect(api.checkpointHistory).not.toHaveBeenCalled()

    expect(await journal.flush()).toBe(true)
    expect(api.checkpointHistory).toHaveBeenCalledExactlyOnceWith(original.date, 'txt')
    expect(api.save).toHaveBeenCalledOnce()
    await journal.flush()
    expect(api.checkpointHistory).toHaveBeenCalledOnce()
    journal.dispose()
  })

  it('checkpoints an autosaved draft before changing date', async () => {
    const journal = await setup()
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'r2' }))
    journal.edit('离开前的内容')
    await vi.advanceTimersByTimeAsync(650)
    await journal.select('20261019')
    expect(api.checkpointHistory).toHaveBeenCalledExactlyOnceWith(original.date, 'txt')
    expect(journal.selectedDate.value).toBe('20261019')
    journal.dispose()
  })

  it('waits for an in-flight autosave before checkpointing an explicit save', async () => {
    const journal = await setup()
    let finish!: (value: Document) => void
    vi.mocked(api.save).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    journal.edit('正在自动保存的内容')
    await vi.advanceTimersByTimeAsync(650)
    const manual = journal.flush()
    expect(api.checkpointHistory).not.toHaveBeenCalled()
    finish({ ...original, content: '正在自动保存的内容', revision: 'r2' })
    expect(await manual).toBe(true)
    expect(api.checkpointHistory).toHaveBeenCalledExactlyOnceWith(original.date, 'txt')
    expect(journal.dirty.value).toBe(false)
    journal.dispose()
  })

  it('retries a failed checkpoint without treating a persisted journal as unsaved', async () => {
    const journal = await setup()
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'r2' }))
    vi.mocked(api.checkpointHistory).mockRejectedValueOnce(new Error('历史目录不可写'))
    journal.edit('已保存的内容')
    await vi.advanceTimersByTimeAsync(650)
    expect(await journal.flush()).toBe(true)
    expect(journal.dirty.value).toBe(false)
    expect(journal.error.value).toBe('')
    expect(await journal.flush()).toBe(true)
    expect(api.checkpointHistory).toHaveBeenCalledTimes(2)
    journal.dispose()
  })

  it('opens legacy Markdown metadata as TXT while preserving every content character', async () => {
    const legacy: Document = {
      ...original,
      format: 'md',
      filename: '20261018.md',
      content: '# 标题\n\n**保留原文**\n- 条目\n',
    }
    vi.mocked(api.list).mockResolvedValue([legacy])
    vi.mocked(api.previews).mockResolvedValue([])
    vi.mocked(api.read).mockResolvedValue(legacy)
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...legacy, date, content, revision: 'r2' }))
    const journal = useJournal()
    journal.selectedDate.value = legacy.date
    await journal.init()
    expect(journal.document.value).toMatchObject({ filename: '20261018.txt', format: 'txt', content: legacy.content })
    expect(journal.draft.value).toBe(legacy.content)
    expect(api.read).toHaveBeenCalledWith(legacy.date, 'txt')
    journal.edit(legacy.content + '新增正文')
    await journal.flush()
    expect(api.save).toHaveBeenCalledWith(legacy.date, legacy.content + '新增正文', 'r1', 'txt')
    expect(journal.document.value?.format).toBe('txt')
    journal.dispose()
  })

  it('starts every new draft as TXT', async () => {
    const journal = await setup()
    expect(await journal.select('20261020')).toBe(true)
    expect(journal.isNewDraft.value).toBe(true)
    expect(journal.document.value?.format).toBe('txt')
    expect(journal.document.value?.filename).toBe('20261020.txt')
    journal.dispose()
  })

  it('finds the nearest earlier nonempty report from a fresh index across dates and formats', async () => {
    const journal = await setup()
    const report = (date: string, content: string, format: 'txt' = 'txt'): Document => ({
      date,
      filename: `${date}.${format}`,
      format,
      content,
      revision: date,
    })
    const reports = [
      report('20261019', '未来日报'),
      report('20261010', '更早的日报'),
      report('20261017', ' \n\t '),
      report('20261016', '上次工作\n第二行\n', 'txt'),
      original,
    ]
    vi.mocked(api.list).mockResolvedValue(reports)
    vi.mocked(api.read).mockImplementation(async (date) => reports.find((value) => value.date === date)!)
    vi.mocked(api.read).mockClear()
    const previous = await journal.readPreviousReport()
    expect(previous).toEqual(reports[3])
    expect(api.read).toHaveBeenCalledTimes(2)
    expect(api.read).toHaveBeenNthCalledWith(1, '20261017', 'txt')
    expect(api.read).toHaveBeenNthCalledWith(2, '20261016', 'txt')
    expect(journal.draft.value).toBe(original.content)
    expect(journal.selectedDate.value).toBe(original.date)
    expect(api.save).not.toHaveBeenCalled()
    journal.dispose()
  })

  it('returns no previous report when all earlier reports are empty', async () => {
    const journal = await setup()
    vi.mocked(api.list).mockResolvedValue([{ date: '20261017', filename: '20261017.txt', format: 'txt' }])
    vi.mocked(api.read).mockResolvedValue({ ...original, date: '20261017', content: '\n ' })
    expect(await journal.readPreviousReport()).toBeNull()
    vi.mocked(api.list).mockResolvedValue([original])
    expect(await journal.readPreviousReport()).toBeNull()
    journal.dispose()
  })

  it('propagates a previous report read failure without marking the draft as a save error', async () => {
    const journal = await setup()
    vi.mocked(api.list).mockResolvedValue([{ date: '20261017', filename: '20261017.txt', format: 'txt' }])
    vi.mocked(api.read).mockRejectedValue(new Error('读取失败'))
    await expect(journal.readPreviousReport()).rejects.toThrow('读取失败')
    expect(journal.error.value).toBe('')
    expect(journal.draft.value).toBe(original.content)
    journal.dispose()
  })

  it('discards a previous report lookup when the date changes', async () => {
    const journal = await setup()
    let resolve!: (value: Document) => void
    vi.mocked(api.list).mockResolvedValue([{ date: '20261017', filename: '20261017.txt', format: 'txt' }])
    vi.mocked(api.read).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    const lookup = journal.readPreviousReport()
    await Promise.resolve()
    await journal.select('20261020')
    resolve({ ...original, date: '20261017', content: '旧日期的日报' })
    expect(await lookup).toBeNull()
    expect(journal.draft.value).not.toBe('旧日期的日报')
    journal.dispose()
  })

  it('debounces typing and saves the literal Markdown content', async () => {
    const journal = await setup()
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'r2' }))
    journal.edit('第一版')
    await vi.advanceTimersByTimeAsync(300)
    journal.edit('# 第二版\n\n- 完成工作\n')
    await vi.advanceTimersByTimeAsync(650)
    expect(api.save).toHaveBeenCalledExactlyOnceWith(original.date, '# 第二版\n\n- 完成工作\n', 'r1', 'txt', true)
    expect(journal.dirty.value).toBe(false)
    journal.dispose()
  })

  it('keeps error state clean when a database load fails', async () => {
    const journal = await setup()
    vi.mocked(api.list).mockRejectedValueOnce('数据库连接失败')
    expect(await journal.init()).toBe(false)
    expect(journal.document.value).toBeNull()
    expect(journal.error.value).toContain('数据库连接失败')
    expect(journal.dirty.value).toBe(false)
    journal.dispose()
  })

  it('serializes edits made while a save is in flight', async () => {
    const journal = await setup()
    let resolveFirst!: (value: Document) => void
    vi.mocked(api.save)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve
        }),
      )
      .mockImplementationOnce(async (date, content, revision) => {
        expect(revision).toBe('r2')
        return { ...original, date, content, revision: 'r3' }
      })
    journal.edit('first')
    const pending = journal.flush()
    journal.edit('second')
    resolveFirst({ ...original, content: 'first', revision: 'r2' })
    expect(await pending).toBe(true)
    expect(api.save).toHaveBeenCalledTimes(2)
    expect(journal.document.value?.content).toBe('second')
    expect(journal.dirty.value).toBe(false)
    journal.dispose()
  })

  it('keeps unsaved content and blocks date changes after a save error', async () => {
    const journal = await setup()
    vi.mocked(api.save).mockRejectedValue(new Error('保存失败'))
    journal.edit('valuable draft')
    expect(await journal.select('20261019')).toBe(false)
    expect(journal.selectedDate.value).toBe(original.date)
    expect(journal.draft.value).toBe('valuable draft')
    journal.dispose()
  })

  it('saves typing continued during a slow calendar preview before changing date', async () => {
    const journal = await setup()
    let resolvePreview!: (value: []) => void
    vi.mocked(api.previews)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePreview = resolve
        }),
      )
      .mockResolvedValue([])
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: content }))
    journal.edit('first save')
    const pending = journal.flush()
    await Promise.resolve()
    expect(api.previews).toHaveBeenCalledOnce()
    journal.edit('continued typing')
    const selecting = journal.select('20261019')
    resolvePreview([])
    await pending
    expect(await selecting).toBe(true)
    expect(api.save).toHaveBeenLastCalledWith(original.date, 'continued typing', 'first save', 'txt')
    journal.dispose()
  })

  it('does not finish the first flush while newer typing still needs saving', async () => {
    const journal = await setup()
    let resolvePreview!: (value: []) => void
    vi.mocked(api.previews)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePreview = resolve
        }),
      )
      .mockResolvedValue([])
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: content }))
    journal.edit('first save')
    const pending = journal.flush()
    await Promise.resolve()
    expect(api.previews).toHaveBeenCalledOnce()
    journal.edit('continued typing')
    resolvePreview([])
    expect(await pending).toBe(true)
    expect(api.save).toHaveBeenLastCalledWith(original.date, 'continued typing', 'first save', 'txt')
    expect(journal.dirty.value).toBe(false)
    journal.dispose()
  })

  it('keeps a new TXT draft blank through refresh without creating an entry', async () => {
    const journal = await setup()
    expect(await journal.select('20261019')).toBe(true)
    expect(journal.document.value).toMatchObject({
      date: '20261019',
      filename: '20261019.txt',
      format: 'txt',
      content: '',
      revision: '',
    })
    expect(journal.draft.value).toBe('')
    expect(await journal.flush()).toBe(true)
    await journal.refresh()
    expect(journal.draft.value).toBe('')
    journal.edit(' \n\t ')
    expect(await journal.flush()).toBe(true)
    expect(api.create).not.toHaveBeenCalled()
    journal.dispose()
  })

  it('creates the report from the first typed content', async () => {
    const journal = await setup()
    await journal.select('20261019')
    const created: Document = {
      date: '20261019',
      filename: '20261019.txt',
      format: 'txt',
      content: '新的工作',
      revision: 'c1',
    }
    vi.mocked(api.create).mockResolvedValue(created)
    journal.edit('新的工作')
    await vi.advanceTimersByTimeAsync(650)
    expect(api.create).toHaveBeenCalledWith('20261019', 'txt', '新的工作')
    expect(journal.isNewDraft.value).toBe(false)
    expect(journal.document.value).toEqual(created)
    expect(journal.dirty.value).toBe(false)
    expect(journal.entries.value.some((entry) => entry.date === '20261019')).toBe(true)
    expect(api.save).not.toHaveBeenCalled()
    journal.dispose()
  })

  it('flushes before changing date and never creates a file by single-clicking', async () => {
    const journal = await setup()
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'r2' }))
    journal.edit('finished')
    expect(await journal.select('20261019')).toBe(true)
    expect(api.save).toHaveBeenCalledOnce()
    expect(api.create).not.toHaveBeenCalled()
    expect(journal.isNewDraft.value).toBe(true)
    expect(journal.document.value?.date).toBe('20261019')
    expect(journal.draft.value).toBe('')
    journal.dispose()
  })

  it('loads previews once per visible date set', async () => {
    const journal = await setup()
    vi.mocked(api.previews).mockResolvedValue([{ date: original.date, preview: '预览' }])
    await journal.loadPreviews([original.date, original.date])
    expect(api.previews).toHaveBeenCalledOnce()
    expect(api.previews).toHaveBeenCalledWith([original.date])
    expect(journal.previews.value[original.date]).toBe('预览')
    await journal.loadPreviews([original.date])
    expect(api.previews).toHaveBeenCalledOnce()
    journal.dispose()
  })

  it('updates the calendar entry and preview after saving without re-listing', async () => {
    const journal = await setup()
    const listCalls = vi.mocked(api.list).mock.calls.length
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'r2' }))
    vi.mocked(api.previews).mockResolvedValue([{ date: original.date, preview: '完成工作' }])
    journal.edit('完成工作')
    expect(await journal.flush()).toBe(true)
    expect(api.list).toHaveBeenCalledTimes(listCalls)
    expect(journal.entries.value).toEqual([{ date: original.date, filename: original.filename, format: 'txt' }])
    expect(journal.previews.value[original.date]).toBe('完成工作')
    journal.dispose()
  })

  it('ignores a stale preview response after a save invalidates it', async () => {
    const journal = await setup()
    let resolveOld!: (value: { date: string; preview: string }[]) => void
    vi.mocked(api.previews)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOld = resolve
        }),
      )
      .mockResolvedValueOnce([{ date: original.date, preview: '新预览' }])
    const old = journal.loadPreviews([original.date])
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'r2' }))
    journal.edit('新内容')
    expect(await journal.flush()).toBe(true)
    expect(journal.previews.value[original.date]).toBe('新预览')
    resolveOld([{ date: original.date, preview: '旧预览' }])
    await old
    expect(journal.previews.value[original.date]).toBe('新预览')
    journal.dispose()
  })

  it('keeps undo after autosave and an unchanged focus refresh, while accepting the latest revision', async () => {
    const journal = await setup()
    let stored = { ...original }
    vi.mocked(api.save).mockImplementation(async (date, content) => {
      stored = { ...stored, date, content, revision: 'saved' }
      return { ...stored }
    })
    vi.mocked(api.read).mockImplementation(async () => ({ ...stored, revision: 'refreshed' }))
    journal.edit('自动保存后的正文')
    await vi.advanceTimersByTimeAsync(650)
    expect(journal.dirty.value).toBe(false)

    await journal.refresh()

    expect(journal.document.value?.revision).toBe('refreshed')
    expect(journal.canUndo.value).toBe(true)
    expect(journal.undo()).toBe(true)
    expect(journal.draft.value).toBe(original.content)
    expect(await journal.flush()).toBe(true)
    expect(api.save).toHaveBeenLastCalledWith(original.date, original.content, 'refreshed', 'txt')
    journal.dispose()
  })

  it('keeps both history stacks when refreshing after undo', async () => {
    const journal = await setup()
    let stored = { ...original }
    vi.mocked(api.save).mockImplementation(async (date, content) => {
      stored = { ...stored, date, content, revision: content }
      return { ...stored }
    })
    vi.mocked(api.read).mockImplementation(async () => ({ ...stored }))
    journal.edit('first', true)
    journal.edit('second', true)
    await journal.flush()
    expect(journal.undo()).toBe(true)

    await journal.refresh()

    expect(journal.draft.value).toBe('first')
    expect(journal.canUndo.value).toBe(true)
    expect(journal.canRedo.value).toBe(true)
    expect(journal.redo()).toBe(true)
    expect(journal.draft.value).toBe('second')
    expect(journal.undo()).toBe(true)
    expect(journal.draft.value).toBe('first')
    journal.dispose()
  })

  it('keeps redo for a new draft undone to empty without creating a file on refresh', async () => {
    const journal = await setup()
    await journal.select('20261019')
    journal.edit('未落盘的第一版')
    expect(journal.undo()).toBe(true)

    await journal.refresh()

    expect(journal.isNewDraft.value).toBe(true)
    expect(journal.canRedo.value).toBe(true)
    expect(api.create).not.toHaveBeenCalled()
    expect(journal.redo()).toBe(true)
    expect(journal.draft.value).toBe('未落盘的第一版')
    journal.dispose()
  })

  it('clears both history stacks when a refresh finds externally changed content', async () => {
    const journal = await setup()
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'saved' }))
    journal.edit('first', true)
    journal.edit('second', true)
    journal.undo()
    await journal.flush()
    vi.mocked(api.read).mockResolvedValue({ ...original, content: '另一程序修改的正文', revision: 'external' })

    await journal.refresh()

    expect(journal.draft.value).toBe('另一程序修改的正文')
    expect(journal.canUndo.value).toBe(false)
    expect(journal.canRedo.value).toBe(false)
    expect(journal.undo()).toBe(false)
    expect(journal.redo()).toBe(false)
    journal.dispose()
  })

  it('keeps local history when legacy Markdown metadata refreshes with unchanged plain-text contents', async () => {
    const journal = await setup()
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'saved' }))
    journal.edit('same contents')
    await journal.flush()
    vi.mocked(api.list).mockResolvedValue([{ date: original.date, filename: '20261018.md', format: 'md' }])
    vi.mocked(api.read).mockResolvedValue({
      ...original,
      filename: '20261018.md',
      format: 'md',
      content: 'same contents',
      revision: 'external',
    })

    await journal.refresh()

    expect(journal.document.value?.format).toBe('txt')
    expect(journal.canUndo.value).toBe(true)
    expect(journal.canRedo.value).toBe(false)
    journal.dispose()
  })

  it('still discards local history on explicit reload even when saved contents are unchanged', async () => {
    const journal = await setup()
    const saved = { ...original, content: 'saved contents', revision: 'saved' }
    vi.mocked(api.save).mockResolvedValue(saved)
    journal.edit(saved.content)
    await journal.flush()
    vi.mocked(api.read).mockResolvedValue(saved)

    await journal.reload()

    expect(journal.draft.value).toBe(saved.content)
    expect(journal.canUndo.value).toBe(false)
    expect(journal.canRedo.value).toBe(false)
    journal.dispose()
  })

  it('clears local history when reloading database index', async () => {
    const journal = await setup()
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'saved' }))
    journal.edit('saved contents')
    await journal.flush()

    await journal.init()

    expect(journal.canUndo.value).toBe(false)
    expect(journal.canRedo.value).toBe(false)
    journal.dispose()
  })

  it('undoes and redoes edits, and resets history when changing date', async () => {
    const journal = await setup()
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'r2' }))
    expect(journal.canUndo.value).toBe(false)
    journal.edit('first')
    journal.edit('second', true)
    expect(journal.canUndo.value).toBe(true)
    expect(journal.undo()).toBe(true)
    expect(journal.draft.value).toBe('first')
    expect(journal.canRedo.value).toBe(true)
    expect(journal.redo()).toBe(true)
    expect(journal.draft.value).toBe('second')
    expect(journal.canRedo.value).toBe(false)
    expect(await journal.select('20261019')).toBe(true)
    expect(journal.canUndo.value).toBe(false)
    expect(journal.canRedo.value).toBe(false)
    journal.dispose()
  })

  it('refreshes silently without setting busy or clobbering edits made while IPC is in flight', async () => {
    const journal = await setup()
    let resolveRead!: (value: Document) => void
    let notifyReadStarted!: () => void
    const readStarted = new Promise<void>((resolve) => {
      notifyReadStarted = resolve
    })
    vi.mocked(api.read).mockImplementation(
      () =>
        new Promise<Document>((resolve) => {
          resolveRead = resolve
          notifyReadStarted()
        }),
    )

    const refreshTask = journal.refresh()
    await readStarted
    expect(journal.busy.value).toBe(false)

    journal.edit('切回应用后立刻输入的正文')
    resolveRead({ ...original, content: '旧版本正文', revision: 'stale' })
    await refreshTask

    expect(journal.busy.value).toBe(false)
    expect(journal.draft.value).toBe('切回应用后立刻输入的正文')
    expect(journal.dirty.value).toBe(true)
    journal.dispose()
  })

  it('keeps autosave working when a background focus refresh fails transiently', async () => {
    const journal = await setup()
    vi.mocked(api.list).mockRejectedValueOnce(new Error('temporary wakeup error'))
    vi.mocked(api.save).mockImplementation(async (date, content) => ({ ...original, date, content, revision: 'r3' }))

    await journal.refresh()
    expect(journal.error.value).toBe('')
    expect(journal.busy.value).toBe(false)

    journal.edit('恢复后继续编辑')
    await vi.advanceTimersByTimeAsync(650)
    expect(api.save).toHaveBeenCalledWith(original.date, '恢复后继续编辑', original.revision, 'txt', true)
    journal.dispose()
  })
})
