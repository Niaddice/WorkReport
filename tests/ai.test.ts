import { beforeEach, describe, expect, it, vi } from 'vitest'
import { aiApi, useAi, type AiProvider, type AiSettings } from '../src/lib/ai'
vi.mock('@tauri-apps/api/core', () => {
  class MockChannel {
    onmessage: (chunk: unknown) => void = () => {}
  }
  return { invoke: vi.fn(), Channel: MockChannel }
})
const provider: AiProvider = {
  id: 'one',
  name: 'AI',
  kind: 'http',
  executable: '',
  model: 'model',
  baseUrl: 'https://example.com/v1',
  apiKey: 'test-key',
}
describe('AI preview lifecycle', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })
  it('does not automatically choose a provider', async () => {
    const ai = useAi()
    vi.spyOn(aiApi, 'load').mockResolvedValue({
      providers: [provider],
      defaultProviderId: null,
      summaryPrompt: '',
      generationPreference: '',
    })
    await ai.load()
    expect(ai.defaultProvider.value).toBeUndefined()
  })
  it('isolates a new workspace from an earlier slow configuration read', async () => {
    const ai = useAi()
    let finishFirst!: (value: AiSettings) => void
    let finishSecond!: (value: AiSettings) => void
    vi.spyOn(aiApi, 'load')
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishFirst = resolve
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishSecond = resolve
        }),
      )
    const previous = ai.load()
    const current = ai.reload()
    expect(aiApi.load).toHaveBeenCalledTimes(2)
    finishFirst({ providers: [provider], defaultProviderId: 'one', summaryPrompt: '', generationPreference: '旧空间' })
    expect(await previous).toBe(false)
    expect(ai.defaultProvider.value).toBeUndefined()
    finishSecond({ providers: [], defaultProviderId: null, summaryPrompt: '', generationPreference: '新空间' })
    expect(await current).toBe(true)
    expect(ai.settings.value.generationPreference).toBe('新空间')
    expect(ai.defaultProvider.value).toBeUndefined()
  })

  it('keeps the new workspace unconfigured when its settings cannot be read', async () => {
    const ai = useAi()
    vi.spyOn(aiApi, 'load')
      .mockResolvedValueOnce({
        providers: [provider],
        defaultProviderId: 'one',
        summaryPrompt: '',
        generationPreference: '',
      })
      .mockRejectedValueOnce('new workspace unreadable')
    await ai.load()
    expect(await ai.reload()).toBe(false)
    expect(ai.defaultProvider.value).toBeUndefined()
    expect(ai.settings.value.providers).toEqual([])
    expect(ai.error.value).toContain('new workspace unreadable')
  })

  it('refreshes the saved default and reports configuration read failures', async () => {
    const ai = useAi()
    vi.spyOn(aiApi, 'load')
      .mockResolvedValueOnce({
        providers: [provider],
        defaultProviderId: 'one',
        summaryPrompt: '',
        generationPreference: '',
      })
      .mockRejectedValueOnce(new Error('configuration unreadable'))
    expect(await ai.load()).toBe(true)
    expect(ai.defaultProvider.value?.id).toBe('one')
    expect(await ai.load()).toBe(false)
    expect(ai.error.value).toContain('configuration unreadable')
  })

  it('opens the summary dialog without calling the AI', () => {
    const ai = useAi()
    const summarize = vi.spyOn(aiApi, 'summarize').mockResolvedValue('result')
    ai.openSummary({ ai: 'reports', direct: 'plain' }, ['20261019', '20261018'])
    expect(ai.summaryVisible.value).toBe(true)
    expect(ai.summaryResult.value).toBe('')
    expect(ai.summaryMode.value).toBe('')
    expect(ai.summaryDates.value).toEqual(['20261018', '20261019'])
    expect(ai.summaryScopeDates.value).toEqual(['20261018', '20261019'])
    expect(summarize).not.toHaveBeenCalled()
  })
  it('summarizes the selected reports only when the AI action is chosen', async () => {
    const ai = useAi()
    vi.spyOn(aiApi, 'summarize').mockResolvedValue('## 总结\n\n完成事项')
    vi.spyOn(aiApi, 'cancel').mockResolvedValue()
    ai.openSummary({ ai: 'reports', direct: 'plain' }, ['20261019', '20261018'])
    ai.directSummary()
    await ai.generateSummary()
    expect(ai.summaryResult.value).toBe('plain')
    expect(ai.summaryMode.value).toBe('direct')
    expect(ai.summaryPreview.value).toContain('完成事项')
    ai.acceptSummaryPreview()
    expect(ai.summaryPreview.value).toBe('')
    expect(aiApi.summarize).toHaveBeenCalledWith('reports', expect.any(String), undefined, expect.any(Object))
    expect(ai.summaryMode.value).toBe('ai')
    expect(ai.summaryResult.value).toContain('完成事项')
    ai.closeSummary()
    expect(ai.summaryVisible.value).toBe(false)
    expect(ai.summaryMode.value).toBe('')
  })
  it('outputs the merged reports directly as plain text without calling the AI', () => {
    const ai = useAi()
    const summarize = vi.spyOn(aiApi, 'summarize').mockResolvedValue('ai result')
    const direct = '2026年10月18日\n\n完成事项\n\n2026年10月19日\n\n继续推进'
    ai.openSummary({ ai: '### 2026年10月18日 星期日\n\n完成事项', direct }, ['20261018', '20261019'])
    ai.directSummary()
    expect(ai.summaryResult.value).toBe(direct)
    expect(ai.summaryResult.value).not.toContain('###')
    expect(ai.summaryResult.value).not.toContain('---')
    expect(ai.summaryResult.value).not.toContain('星期')
    expect(ai.summaryMode.value).toBe('direct')
    expect(ai.summaryGenerating.value).toBe(false)
    expect(summarize).not.toHaveBeenCalled()
  })
  it('uses a temporary summary prompt only for the current generation', async () => {
    const ai = useAi()
    ai.settings.value.summaryPrompt = '设置中的规则'
    const summarize = vi.spyOn(aiApi, 'summarize').mockResolvedValue('项目成果')
    ai.openSummary({ ai: 'reports', direct: 'plain' }, ['20261019'])
    await ai.generateSummary('本次按项目分类')
    expect(summarize).toHaveBeenLastCalledWith('reports', expect.any(String), '本次按项目分类', expect.any(Object))
    expect(ai.settings.value.summaryPrompt).toBe('设置中的规则')
    expect(ai.summaryPromptUsed.value).toBe('本次按项目分类')
    await ai.generateSummary()
    expect(summarize).toHaveBeenLastCalledWith('reports', expect.any(String), undefined, expect.any(Object))
    expect(ai.summaryPromptUsed.value).toBe('设置中的规则')
  })
  it.each([' ', '字'.repeat(2001)])('rejects an invalid temporary summary prompt before calling AI', async (prompt) => {
    const ai = useAi()
    const summarize = vi.spyOn(aiApi, 'summarize')
    ai.openSummary({ ai: 'reports', direct: 'plain' }, ['20261019'])
    await ai.generateSummary(prompt)
    expect(summarize).not.toHaveBeenCalled()
    expect(ai.summaryError.value).toContain('本次总结提示词')
  })
  it('can cancel and retry in the same summary scope while ignoring a late response', async () => {
    const ai = useAi()
    let finishOld!: (value: string) => void
    let finishNew!: (value: string) => void
    vi.spyOn(aiApi, 'summarize')
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishOld = resolve
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishNew = resolve
        }),
      )
    vi.spyOn(aiApi, 'cancel').mockResolvedValue()
    ai.openSummary({ ai: 'reports', direct: 'plain' }, ['20261019'])
    const old = ai.generateSummary('原请求')
    ai.cancelSummary()
    expect(ai.summaryVisible.value).toBe(true)
    expect(ai.summaryGenerating.value).toBe(false)
    const current = ai.generateSummary('重试请求')
    finishOld('迟到的内容')
    await old
    expect(ai.summaryGenerating.value).toBe(true)
    expect(ai.summaryResult.value).toBe('')
    finishNew('最新成果')
    await current
    expect(ai.summaryPreview.value).toBe('最新成果')
    expect(ai.summaryResult.value).toBe('')
    expect(ai.summaryGenerating.value).toBe(false)
  })
  it('discards streamed text on cancellation and ignores chunks received after a completed preview', async () => {
    const ai = useAi()
    ai.openSummary({ ai: 'reports', direct: '原有合并内容' }, ['20261018'])
    ai.directSummary()
    const request = vi.spyOn(aiApi, 'summarize').mockResolvedValue('最终结果')
    vi.spyOn(aiApi, 'cancel').mockResolvedValue()
    const pending = ai.generateSummary()
    request.mock.calls[0]![3]!.onmessage('尚未生成完的片段')
    expect(ai.summaryPreview.value).toBe('尚未生成完的片段')
    ai.acceptSummaryPreview()
    expect(ai.summaryResult.value).toBe('原有合并内容')
    ai.cancelSummary()
    await pending
    expect(ai.summaryPreview.value).toBe('')
    await ai.generateSummary()
    request.mock.calls[1]![3]!.onmessage('迟到的片段')
    expect(ai.summaryPreview.value).toBe('最终结果')
    expect(ai.summaryResult.value).toBe('原有合并内容')
  })

  it('ignores a late summary after it is cancelled', async () => {
    const ai = useAi()
    let resolve!: (text: string) => void
    vi.spyOn(aiApi, 'summarize').mockReturnValue(
      new Promise((done) => {
        resolve = done
      }),
    )
    vi.spyOn(aiApi, 'cancel').mockResolvedValue()
    ai.openSummary({ ai: 'reports', direct: 'plain' }, ['20261018'])
    const pending = ai.generateSummary()
    ai.closeSummary()
    resolve('late summary')
    await pending
    await Promise.resolve()
    expect(ai.summaryVisible.value).toBe(false)
    expect(ai.summaryResult.value).toBe('')
  })
  it('calls test_ai_provider and returns connectivity status', async () => {
    const { invoke } = await import('@tauri-apps/api/core')
    vi.mocked(invoke).mockResolvedValueOnce({
      success: true,
      latencyMs: 85,
      reply: 'pong',
      error: null,
    })
    const res = await aiApi.testProvider(provider)
    expect(res.success).toBe(true)
    expect(res.latencyMs).toBe(85)
    expect(invoke).toHaveBeenCalledWith('test_ai_provider', { provider })
  })

  it('calls open_ai_client_app to open detected desktop client', async () => {
    const { invoke } = await import('@tauri-apps/api/core')
    vi.mocked(invoke).mockResolvedValueOnce(undefined)
    await aiApi.openClientApp('/Applications/ChatGPT.app')
    expect(invoke).toHaveBeenCalledWith('open_ai_client_app', { target: '/Applications/ChatGPT.app' })
  })
})
