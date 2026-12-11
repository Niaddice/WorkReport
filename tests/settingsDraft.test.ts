import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { DEFAULT_DATABASE_SETTINGS, cloneDatabaseSettings } from '../src/lib/database'
import { cloneAppSettings, useSettingsDraft, type AppSettings } from '../src/lib/settingsDraft'
import { cloneGitSettings } from '../src/lib/useGit'
import { cloneExcelSettings, DEFAULT_EXCEL_SETTINGS } from '../src/lib/useExcel'

const scopes: EffectScope[] = []
afterEach(() => {
  scopes.splice(0).forEach((scope) => scope.stop())
})

function initialSettings(): AppSettings {
  return {
    appearance: {
      scale: 100,
      rail: 'right',
      railHoldDelayMs: 2000,
      railHoldDurationMs: 2000,
      moduleToolsMode: 'header',
    },
    git: cloneGitSettings(),
    database: cloneDatabaseSettings(DEFAULT_DATABASE_SETTINGS),
    ai: {
      providers: [
        {
          id: 'main',
          name: '默认 AI',
          kind: 'http',
          executable: '',
          model: 'example-model',
          baseUrl: 'https://example.test/v1',
          apiKey: 'local-key',
        },
      ],
      defaultProviderId: 'main',
      generationPreference: '',
      summaryPrompt: '',
    },
    excel: cloneExcelSettings(DEFAULT_EXCEL_SETTINGS),
  }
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

function createDraft(persist = vi.fn<(settings: AppSettings) => Promise<boolean>>().mockResolvedValue(true)) {
  const source = ref(initialSettings())
  const scope = effectScope()
  scopes.push(scope)
  const state = scope.run(() => useSettingsDraft(() => source.value, persist))!
  return { source, persist, ...state }
}

describe('manual settings draft', () => {
  it('drops legacy daily skeleton configuration from drafts and saved settings while retaining other preferences', async () => {
    const original = initialSettings()
    const source = ref({
      ...original,
      editor: {
        defaultTemplateId: 'custom',
        customTemplate: '旧骨架正文 {date}',
        autoApplyTemplate: true,
      },
    })
    const persist = vi.fn<(settings: AppSettings) => Promise<boolean>>().mockResolvedValue(true)
    const scope = effectScope()
    scopes.push(scope)
    const state = scope.run(() => useSettingsDraft(() => source.value, persist))!

    expect(state.draft.value).not.toHaveProperty('editor')
    state.draft.value.ai.generationPreference = '保留原有事项'
    expect(await state.save()).toBe(true)
    expect(persist).toHaveBeenCalledExactlyOnceWith({
      ...original,
      ai: { ...original.ai, generationPreference: '保留原有事项' },
    })
    expect(source.value.editor.customTemplate).toBe('旧骨架正文 {date}')
  })

  it('keeps scale, AI selection and every section local until an explicit save', async () => {
    const state = createDraft()
    const original = initialSettings()
    state.draft.value.appearance.scale = 120
    state.draft.value.ai.providers[0]!.name = '修改后的 AI'
    state.draft.value.ai.providers.push({
      id: 'second',
      name: '备用 AI',
      kind: 'http',
      executable: '',
      model: 'second-model',
      baseUrl: 'https://second.example.test/v1',
      apiKey: '',
    })
    state.draft.value.ai.defaultProviderId = 'second'
    state.draft.value.ai.generationPreference = '改写时保留数字'
    state.draft.value.ai.summaryPrompt = '按项目整理'
    state.draft.value.git.commitPrompt = '按 Conventional Commits 生成中文说明'
    state.draft.value.git.repositories.push({ id: 'repo', name: '日报', path: '/tmp/project', author: '', branch: '' })
    state.draft.value.excel = {
      enabled: true,
      templatePath: '/templates/week.xlsx',
      prompt: '填入工作明细',
      outputDirectory: '/tmp/excel',
      filenameTemplate: '{start_date}_to_{end_date}',
    }
    await nextTick()
    expect(state.unchanged.value).toBe(false)
    expect(state.source.value).toEqual(original)
    expect(state.persist).not.toHaveBeenCalled()
  })

  it('submits one complete detached snapshot only when save is clicked', async () => {
    const state = createDraft()
    state.draft.value.appearance.scale = 90
    state.draft.value.appearance.railHoldDelayMs = 800
    state.draft.value.appearance.railHoldDurationMs = 3500
    state.draft.value.ai.summaryPrompt = '用简短段落总结'
    state.draft.value.excel.outputDirectory = '/exports/excel'
    state.draft.value.excel.prompt = '整理工作记录'
    state.draft.value.git.commitPrompt = '只输出一行提交说明'
    state.draft.value.database.cloudBackupEnabled = true
    state.draft.value.git.repositories.push({
      id: 'repo',
      name: '日报',
      path: '/tmp/project',
      author: '本人',
      branch: 'main',
    })
    const expected = cloneAppSettings(state.draft.value)
    expect(await state.save()).toBe(true)
    expect(state.persist).toHaveBeenCalledExactlyOnceWith(expected)
    expect(state.unchanged.value).toBe(true)
    expect(state.saved.value).toBe(true)
    state.draft.value.ai.providers[0]!.name = '之后的修改'
    state.draft.value.git.repositories[0]!.author = '之后修改的作者'
    expect(state.persist.mock.calls[0]![0].ai.providers[0]!.name).toBe('默认 AI')
    expect(state.persist.mock.calls[0]![0].git.repositories[0]!.author).toBe('本人')
    expect(state.unchanged.value).toBe(false)
    expect(state.saved.value).toBe(false)
  })

  it.each(['false', 'rejection'] as const)(
    'retains edits and dirty state when persistence fails by %s',
    async (failure) => {
      const persist = vi.fn<(settings: AppSettings) => Promise<boolean>>()
      if (failure === 'false') persist.mockResolvedValueOnce(false)
      else persist.mockRejectedValueOnce(new Error('磁盘已满'))
      const state = createDraft(persist)
      state.draft.value.excel.outputDirectory = '/tmp/excel-out'
      expect(await state.save()).toBe(false)
      expect(state.draft.value.excel.outputDirectory).toBe('/tmp/excel-out')
      expect(state.source.value.excel.outputDirectory).toBe('')
      expect(state.unchanged.value).toBe(false)
      expect(state.saved.value).toBe(false)
      expect(state.saving.value).toBe(false)
      expect(state.error.value).toContain('保存设置失败')
      persist.mockResolvedValueOnce(true)
      expect(await state.save()).toBe(true)
      expect(persist).toHaveBeenCalledTimes(2)
      expect(state.error.value).toBe('')
    },
  )

  it('does not persist unchanged settings or a temporary edit reverted before saving', async () => {
    const state = createDraft()
    expect(await state.save()).toBe(true)
    state.draft.value.appearance.scale = 80
    state.draft.value.appearance.scale = 100
    expect(await state.save()).toBe(true)
    expect(state.persist).not.toHaveBeenCalled()
  })

  it('discards every unsaved section on reset without writing any settings', () => {
    const state = createDraft()
    state.draft.value.appearance.scale = 110
    state.draft.value.ai.providers.length = 0
    state.draft.value.ai.defaultProviderId = null
    state.draft.value.excel.enabled = true
    state.draft.value.excel.contentPrompt = '临时内容生成规则'
    state.draft.value.excel.prompt = '临时模板填充规则'
    state.draft.value.excel.outputDirectory = '/tmp/excel'
    state.reset()
    expect(state.draft.value).toEqual(initialSettings())
    expect(state.unchanged.value).toBe(true)
    expect(state.saved.value).toBe(false)
    expect(state.error.value).toBe('')
    expect(state.persist).not.toHaveBeenCalled()
    state.draft.value.ai.providers[0]!.name = '独立副本'
    expect(state.source.value.ai.providers[0]!.name).toBe('默认 AI')
  })

  it('accepts background source reloads while clean and preserves local edits while dirty', async () => {
    const state = createDraft()
    state.source.value = { ...initialSettings(), appearance: { scale: 90, rail: 'right' } }
    await nextTick()
    expect(state.draft.value.appearance.scale).toBe(90)
    expect(state.unchanged.value).toBe(true)
    state.draft.value.ai.summaryPrompt = '我的未保存提示词'
    state.source.value = {
      ...initialSettings(),
      appearance: { scale: 120, rail: 'right' },
      excel: { ...cloneExcelSettings(DEFAULT_EXCEL_SETTINGS), outputDirectory: '/tmp/bg-excel' },
    }
    await nextTick()
    expect(state.draft.value.appearance.scale).toBe(90)
    expect(state.draft.value.ai.summaryPrompt).toBe('我的未保存提示词')
    expect(state.draft.value.excel.outputDirectory).toBe('')
    expect(state.unchanged.value).toBe(false)
    expect(state.persist).not.toHaveBeenCalled()
    state.reset()
    expect(state.draft.value).toEqual(cloneAppSettings(state.source.value))
    expect(state.draft.value.excel.outputDirectory).toBe('/tmp/bg-excel')
  })

  it('shares concurrent save requests and persists the snapshot just once', async () => {
    const write = deferred<boolean>()
    const persist = vi.fn<(settings: AppSettings) => Promise<boolean>>().mockReturnValue(write.promise)
    const state = createDraft(persist)
    state.draft.value.ai.summaryPrompt = '合并重复保存'
    const first = state.save()
    const second = state.save()
    expect(first).toBe(second)
    expect(state.saving.value).toBe(true)
    expect(persist).toHaveBeenCalledTimes(1)
    write.resolve(true)
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(state.unchanged.value).toBe(true)
    expect(state.saving.value).toBe(false)
  })

  it('retains edits made during an in-flight save and requires another explicit save', async () => {
    const write = deferred<boolean>()
    const persist = vi
      .fn<(settings: AppSettings) => Promise<boolean>>()
      .mockReturnValueOnce(write.promise)
      .mockResolvedValue(true)
    const state = createDraft(persist)
    state.draft.value.appearance.scale = 110
    const first = state.save()
    state.draft.value.appearance.scale = 120
    state.draft.value.excel.outputDirectory = '/tmp/in-flight'
    write.resolve(true)
    expect(await first).toBe(false)
    expect(state.draft.value.appearance.scale).toBe(120)
    expect(state.draft.value.excel.outputDirectory).toBe('/tmp/in-flight')
    expect(state.unchanged.value).toBe(false)
    expect(state.saved.value).toBe(false)
    expect(state.error.value).toContain('未保存')
    expect(persist).toHaveBeenCalledTimes(1)
    expect(persist.mock.calls[0]![0].appearance.scale).toBe(110)
    expect(await state.save()).toBe(true)
    expect(persist).toHaveBeenCalledTimes(2)
    expect(persist.mock.calls[1]![0].appearance.scale).toBe(120)
    expect(state.unchanged.value).toBe(true)
  })

  it('uses the server-normalized result as the saved baseline and displayed draft', async () => {
    const write = deferred<boolean>()
    const persist = vi.fn<(settings: AppSettings) => Promise<boolean>>().mockReturnValue(write.promise)
    const state = createDraft(persist)
    state.draft.value.ai.providers[0]!.name = '  模型名称  '
    state.draft.value.excel.outputDirectory = '  /tmp/excel  '
    const saving = state.save()
    const committed = cloneAppSettings(persist.mock.calls[0]![0])
    committed.ai.providers[0]!.name = '模型名称'
    committed.excel.outputDirectory = '/tmp/excel'
    state.source.value = committed
    await nextTick()
    expect(state.draft.value.excel.outputDirectory).toBe('  /tmp/excel  ')
    write.resolve(true)
    expect(await saving).toBe(true)
    expect(state.draft.value).toEqual(committed)
    expect(state.unchanged.value).toBe(true)
    expect(state.saved.value).toBe(true)
    expect(await state.save()).toBe(true)
    expect(persist).toHaveBeenCalledTimes(1)
  })
})
