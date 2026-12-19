import { computed, ref } from 'vue'
import { Channel, invoke } from '@tauri-apps/api/core'

export type ProviderKind = 'codex' | 'claude' | 'opencode' | 'cursor' | 'grok' | 'http' | 'anthropic'
export interface AiProvider {
  id: string
  name: string
  kind: ProviderKind
  executable: string
  model: string
  baseUrl: string
  apiKey: string
}
export interface AiSettings {
  providers: AiProvider[]
  defaultProviderId: string | null
  generationPreference: string
  summaryPrompt: string
}
// Array operations can retain nested Vue proxies; copy the plain settings schema explicitly.
export function cloneAiSettings(value: AiSettings): AiSettings {
  return {
    providers: value.providers.map((provider) => ({ ...provider })),
    defaultProviderId: value.defaultProviderId,
    generationPreference: value.generationPreference,
    summaryPrompt: value.summaryPrompt,
  }
}
export interface DetectedCli {
  kind: ProviderKind
  name: string
  executable: string
  version: string
  cliAvailable?: boolean
  appPath?: string
  message?: string
}
/** 单个 AI 配置是否可直接用于总结、Excel 填充与 Git 提交说明。 */
export function aiProviderReady(provider: AiProvider | undefined): boolean {
  if (!provider || !provider.name.trim()) return false
  if (provider.kind !== 'http' && provider.kind !== 'anthropic') return provider.executable.trim().startsWith('/')
  try {
    const url = new URL(provider.baseUrl)
    return !!provider.model.trim() && ['http:', 'https:'].includes(url.protocol) && !!url.hostname
  } catch {
    return false
  }
}
/** 默认 AI 是否配置完整；模块设置弹窗与全局设置页共用同一判定。 */
export function aiSettingsReady(settings: AiSettings): boolean {
  return aiProviderReady(settings.providers.find((provider) => provider.id === settings.defaultProviderId))
}
export interface AiModel {
  id: string
  name: string
}
export interface TestProviderResult {
  success: boolean
  latencyMs: number
  reply: string
  error?: string | null
}
export type SummaryMode = 'ai' | 'direct' | ''
export const DEFAULT_SUMMARY_PROMPT =
  '根据所选日期的日报，按项目或主题归纳工作成果、进展、问题和下一步计划，突出跨日期的变化与关联。只使用日报中的事实，保持数字、状态和原意，不编造、不夸大，使用纯文本（TXT）输出清晰、精炼的总结，不使用 Markdown 标记。'
export const aiApi = {
  load: () => invoke<AiSettings>('load_ai_settings'),
  detect: () => invoke<DetectedCli[]>('detect_ai_clis'),
  openClientApp: (target: string) => invoke<void>('open_ai_client_app', { target }),
  models: (baseUrl: string, apiKey: string, kind: ProviderKind) =>
    invoke<AiModel[]>('list_ai_models', { baseUrl, apiKey, kind }),
  cliModels: (kind: ProviderKind, executable: string) => invoke<AiModel[]>('list_cli_models', { kind, executable }),
  testProvider: (provider: AiProvider) => invoke<TestProviderResult>('test_ai_provider', { provider }),
  summarize: (content: string, requestId: string, prompt?: string, onChunk?: Channel<string>, providerId?: string) => {
    const requestedProviderId = providerId?.trim() || undefined
    return invoke<string>('summarize_entries', {
      content,
      requestId,
      ...(prompt === undefined ? {} : { prompt }),
      ...(requestedProviderId ? { providerId: requestedProviderId } : {}),
      onChunk: onChunk ?? new Channel<string>(),
    })
  },
  polish: (
    content: string,
    requestId: string,
    format = 'md',
    prompt?: string,
    onChunk?: Channel<string>,
    providerId?: string,
  ) =>
    invoke<string>('polish_entry', {
      content,
      format,
      requestId,
      ...(prompt === undefined ? {} : { prompt }),
      ...(providerId ? { providerId } : {}),
      onChunk: onChunk ?? new Channel<string>(),
    }),
  cancel: (requestId: string) => invoke<void>('cancel_ai', { requestId }),
}
export function useAi() {
  const settings = ref<AiSettings>({
    providers: [],
    defaultProviderId: null,
    generationPreference: '',
    summaryPrompt: '',
  })
  const error = ref('')
  const defaultProvider = computed(() =>
    settings.value.providers.find((provider) => provider.id === settings.value.defaultProviderId),
  )
  const summaryVisible = ref(false)
  const summaryGenerating = ref(false)
  const summaryElapsedSeconds = ref(0)
  const summaryDates = ref<string[]>([])
  /** 完整框选范围，包含没有日报的日期；summaryDates 仅包含实际参与总结的日报。 */
  const summaryScopeDates = ref<string[]>([])
  const summaryResult = ref('')
  // 流式片段和待确认的结果只用于预览，避免被模块保存或随历史替换归档。
  const summaryPreview = ref('')
  const summaryError = ref('')
  const summaryMode = ref<SummaryMode>('')
  const summaryPromptUsed = ref('')
  let summaryRequestId = ''
  let summaryContent = ''
  let summaryDirectContent = ''
  let summaryOrganizedContent = ''
  let settingsScope = 0
  let pendingLoad: Promise<boolean> | undefined
  let summaryProgressTimer: ReturnType<typeof setInterval> | undefined
  let summaryProgressStartedAt = 0

  function stopSummaryProgress() {
    if (summaryProgressTimer !== undefined) {
      clearInterval(summaryProgressTimer)
      summaryProgressTimer = undefined
    }
  }
  function startSummaryProgress() {
    stopSummaryProgress()
    summaryProgressStartedAt = Date.now()
    summaryElapsedSeconds.value = 0
    summaryProgressTimer = setInterval(() => {
      summaryElapsedSeconds.value = Math.floor((Date.now() - summaryProgressStartedAt) / 1000)
    }, 1000)
  }

  async function load(): Promise<boolean> {
    const scope = settingsScope
    if (pendingLoad) return pendingLoad
    error.value = ''
    pendingLoad = (async () => {
      try {
        const value = await aiApi.load()
        if (scope === settingsScope) settings.value = value
        return scope === settingsScope
      } catch (cause) {
        if (scope === settingsScope) error.value = String(cause)
        return false
      } finally {
        if (scope === settingsScope) pendingLoad = undefined
      }
    })()
    return pendingLoad
  }
  /** Discard previous workspace callbacks before reading the new workspace. */
  function reload(): Promise<boolean> {
    settingsScope++
    pendingLoad = undefined
    settings.value = { providers: [], defaultProviderId: null, generationPreference: '', summaryPrompt: '' }
    error.value = ''
    closeSummary()
    return load()
  }
  function acceptSaved(value: AiSettings) {
    settingsScope++
    pendingLoad = undefined
    settings.value = cloneAiSettings(value)
    error.value = ''
  }
  async function generateSummary(prompt?: string, providerId?: string) {
    if (summaryGenerating.value || !summaryVisible.value) return
    if (prompt !== undefined && (!prompt.trim() || prompt.length > 2000)) {
      summaryError.value = '请填写本次总结提示词，长度不能超过 2000 字。'
      return
    }
    if (!summaryContent.trim()) {
      summaryError.value = '所选日期没有可总结的日报内容'
      return
    }
    const id = crypto.randomUUID()
    summaryRequestId = id
    summaryPromptUsed.value = prompt ?? settings.value.summaryPrompt
    summaryGenerating.value = true
    summaryError.value = ''
    summaryPreview.value = ''
    startSummaryProgress()
    const onChunk = new Channel<string>()
    onChunk.onmessage = (chunk) => {
      if (summaryRequestId === id && summaryVisible.value) summaryPreview.value += chunk
    }
    try {
      const requestedProviderId = providerId?.trim() || undefined
      const text = await (requestedProviderId
        ? aiApi.summarize(summaryContent, id, prompt, onChunk, requestedProviderId)
        : prompt === undefined
          ? aiApi.summarize(summaryContent, id, undefined, onChunk)
          : aiApi.summarize(summaryContent, id, prompt, onChunk))
      if (summaryRequestId === id && summaryVisible.value) summaryPreview.value = text
    } catch (cause) {
      if (summaryRequestId === id && summaryVisible.value) summaryError.value = String(cause)
    } finally {
      if (summaryRequestId === id) {
        summaryRequestId = ''
        if (summaryError.value) summaryPreview.value = ''
        summaryGenerating.value = false
        stopSummaryProgress()
      }
    }
  }

  function acceptSummaryPreview() {
    if (summaryGenerating.value || !summaryPreview.value.trim() || summaryError.value) return
    summaryResult.value = summaryPreview.value
    summaryMode.value = 'ai'
    summaryPreview.value = ''
  }

  const polishing = ref(false)
  const polishError = ref('')
  let polishRequestId = ''

  async function polishContent(
    content: string,
    options?: { prompt?: string; format?: string; onChunk?: (chunk: string) => void },
  ): Promise<string> {
    if (polishing.value) throw new Error('AI 正在处理中，请稍候')
    if (!content.trim()) throw new Error('没有可润色的内容')
    const id = crypto.randomUUID()
    polishRequestId = id
    polishing.value = true
    polishError.value = ''
    try {
      const channel = new Channel<string>()
      if (options?.onChunk) {
        channel.onmessage = (chunk) => {
          if (polishing.value && polishRequestId === id) {
            options.onChunk!(chunk)
          }
        }
      }
      const result = await aiApi.polish(content, id, options?.format ?? 'md', options?.prompt, channel)
      return result
    } catch (cause) {
      polishError.value = String(cause)
      throw cause
    } finally {
      if (polishRequestId === id) {
        polishing.value = false
      }
    }
  }

  function cancelPolish() {
    const id = polishRequestId
    polishRequestId = ''
    polishing.value = false
    if (id) void aiApi.cancel(id).catch(() => {})
  }
  function directSummary() {
    if (!summaryVisible.value || summaryGenerating.value) return
    if (!summaryDirectContent.trim()) {
      summaryMode.value = 'direct'
      summaryError.value = '所选日期没有可合并的日报内容'
      return
    }
    summaryMode.value = 'direct'
    summaryError.value = ''
    summaryResult.value = summaryDirectContent
  }
  function organizedDirectSummary() {
    if (!summaryVisible.value || summaryGenerating.value) return
    const content = summaryOrganizedContent.trim() ? summaryOrganizedContent : summaryDirectContent
    if (!content.trim()) {
      summaryMode.value = 'direct'
      summaryError.value = '所选日期没有可归纳整理的日报内容'
      return
    }
    summaryMode.value = 'direct'
    summaryError.value = ''
    summaryResult.value = content
  }
  function openSummary(
    contents: { ai: string; direct: string; organized?: string },
    dates: string[],
    scopeDates: string[] = dates,
  ) {
    cancelSummary()
    summaryContent = contents.ai
    summaryDirectContent = contents.direct
    summaryOrganizedContent = contents.organized ?? contents.direct
    summaryDates.value = [...dates].sort()
    summaryScopeDates.value = [...new Set(scopeDates)].sort()
    summaryResult.value = ''
    summaryError.value = ''
    summaryMode.value = ''
    summaryVisible.value = true
  }
  function cancelSummary() {
    const id = summaryRequestId
    summaryRequestId = ''
    summaryPreview.value = ''
    summaryGenerating.value = false
    stopSummaryProgress()
    if (id) void aiApi.cancel(id).catch(() => {})
  }
  function closeSummary() {
    cancelSummary()
    summaryVisible.value = false
    summaryMode.value = ''
    summaryPromptUsed.value = ''
  }
  return {
    settings,
    error,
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
    summaryPromptUsed,
    load,
    reload,
    acceptSaved,
    generateSummary,
    acceptSummaryPreview,
    directSummary,
    organizedDirectSummary,
    openSummary,
    closeSummary,
    cancelSummary,
    polishing,
    polishError,
    polishContent,
    cancelPolish,
  }
}
