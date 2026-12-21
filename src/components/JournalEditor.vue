<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { PhFileText, PhCopy, PhCheck, PhCircleNotch, PhDownloadSimple, PhGitBranch } from '@phosphor-icons/vue'
import dayjs from 'dayjs'
import { historyShortcut, isMacPlatform, saveShortcut } from '../lib/shortcuts'
import { api, type Document } from '../lib/workspace'
import { pushMessage } from '../lib/messages'
import { aiApi, aiProviderReady } from '../lib/ai'
import { MODULE_CONTEXT } from '../modules/context'
import { useRegisterPanelTools, type PanelToolItem } from '../modules/panelTools'
import { registerContextEditor } from '../lib/contextMenus'
import AiIcon from './AiIcon.vue'
import PreviousJournalButton from './PreviousJournalButton.vue'
import PreviousJournalIcon from './PreviousJournalIcon.vue'
import GitDraftPopover from './GitDraftPopover.vue'
import PolishGenerationDialog from './PolishGenerationDialog.vue'
import { DEFAULT_POLISH_PROMPT } from '../lib/polishPresets'
import type { GitRepository } from '../lib/useGit'

const moduleContext = inject(MODULE_CONTEXT, null)
const moduleToolsMode = computed(() => moduleContext?.moduleToolsMode?.value ?? 'header')
const previousJournalButton = ref<InstanceType<typeof PreviousJournalButton>>()
const gitDraftAnchor = ref<HTMLElement>()

const props = withDefaults(
  defineProps<{
    date: string
    document: Document | null
    isNew: boolean
    content: string
    dirty: boolean
    saving: boolean
    disabled: boolean
    error: string
    savedAt: Date | null
    canRestore: boolean
    canUndo: boolean
    canRedo: boolean
    generatingGitDraft?: boolean
    scrollSourceKey?: string
    filePath?: string
    storageMode?: 'files' | 'dual' | 'database'
    gitRepositories?: GitRepository[]
    aiAvailable?: boolean | null
    loadPreviousReport?: () => Promise<Document | null>
  }>(),
  {
    aiAvailable: null,
  },
)
const resolvedGitRepositories = computed(() => props.gitRepositories ?? moduleContext?.git?.settings.value.repositories)
const resolvedAiAvailable = computed(
  () => props.aiAvailable ?? (moduleContext?.ai ? availablePolishProviders.value.length > 0 : true),
)
const defaultPolishProviderId = computed(() => moduleContext?.ai?.defaultProvider.value?.id ?? '')
const availablePolishProviders = computed(() => {
  const ai = moduleContext?.ai
  if (!ai) return []
  const defaultId = ai.settings.value.defaultProviderId
  return ai.settings.value.providers
    .filter((provider) => provider.name.trim() && (aiProviderReady(provider) || provider.id === defaultId))
    .map((provider) => ({
      value: provider.id,
      label: provider.id === defaultId ? `${provider.name}（默认）` : provider.name,
    }))
})
const polishProviderId = ref('')
const resolvedAiProviderName = computed(() => {
  if (availablePolishProviders.value.length > 0) {
    const selected = moduleContext?.ai?.settings.value.providers.find(
      (provider) => provider.id === polishProviderId.value,
    )
    if (selected?.name) return selected.name
  }
  return moduleContext?.ai?.defaultProvider.value?.name || (resolvedAiAvailable.value ? '默认 AI' : '')
})
const resolvedPolishPreference = computed(() => moduleContext?.ai?.settings.value.generationPreference?.trim() || '')
const resolvedPolishDefaultPrompt = computed(() => resolvedPolishPreference.value || DEFAULT_POLISH_PROMPT)
const emit = defineEmits<{
  edit: [content: string, forceHistory?: boolean]
  undo: []
  redo: []
  save: []
  reload: []
  restore: []
  error: [value: string]
  'generate-git': [
    options?: {
      mode: 'replace' | 'append'
      customPrompt?: string
      repositoryIds?: string[]
      generationMode?: 'ai' | 'direct'
    },
  ]
  'cancel-git': []
  shortcuts: []
}>()
const textarea = ref<HTMLTextAreaElement>()
const scrollKey = computed(() => props.scrollSourceKey ?? props.date)
watch(
  textarea,
  (element, _previous, onCleanup) => {
    if (!element) return
    const unregister = registerContextEditor(element, {
      scope: () => `${props.date}/${props.document?.filename}`,
      canUndo: () => !props.disabled && props.canUndo,
      canRedo: () => !props.disabled && props.canRedo,
      undo: () => {
        if (!props.disabled && props.canUndo) emit('undo')
      },
      redo: () => {
        if (!props.disabled && props.canRedo) emit('redo')
      },
      replace: (text, start, end) => {
        if (props.disabled) return
        emit('edit', props.content.slice(0, start) + text + props.content.slice(end), true)
        void nextTick(() => {
          if (element === textarea.value) element.setSelectionRange(start + text.length, start + text.length)
        })
      },
      replaceSelection: (text) => {
        if (props.disabled) return
        const start = element.selectionStart
        const end = element.selectionEnd
        emit('edit', props.content.slice(0, start) + text + props.content.slice(end), true)
        void nextTick(() => {
          if (element === textarea.value) element.setSelectionRange(start + text.length, start + text.length)
        })
      },
      selectedText: () => {
        const start = element.selectionStart
        const end = element.selectionEnd
        return props.content.slice(start, end)
      },
      polish: async (prompt) => {
        openPolishDialog(prompt)
      },
    })
    onCleanup(unregister)
  },
  { flush: 'post' },
)
const editorBody = ref<HTMLElement>()
const copied = ref(false)
const polishDialogOpen = ref(false)
const polishConfiguring = ref(true)
const polishStarting = ref(false)
const polishing = computed(() => polishStarting.value)
const polishElapsedSeconds = ref(0)
const polishSessionPrompt = ref('')
const polishResult = ref('')
const polishError = ref('')
let currentPolishId: string | null = null
let polishRevision = 0
let polishProgressTimer: ReturnType<typeof setInterval> | undefined
let polishProgressStartedAt = 0
const gitDraftOpened = ref(false)
const gitDraftTrigger = ref<HTMLButtonElement>()
interface PolishSessionState {
  date: string
  filePath?: string
  format: 'txt'
  originalText: string
  isSelection: boolean
  selectionRange?: { start: number; end: number }
}
const polishSession = ref<PolishSessionState | null>(null)
const polishBlockedReason = computed(() => {
  if (!polishDialogOpen.value) return ''
  if (moduleContext?.ai) {
    if (availablePolishProviders.value.length === 0) return '请先在「设置 → 模型配置」中配置并接入 AI。'
    if (!polishProviderId.value) return '请选择本次润色使用的 AI。'
  } else if (!resolvedAiAvailable.value) {
    return '请先在「设置 → 模型配置」中配置并选择默认 AI。'
  }
  if (!polishSession.value?.originalText.trim()) return '当前没有可润色的内容。'
  return ''
})
const hasSelectedText = ref(false)
watch(
  scrollKey,
  () => {
    gitDraftOpened.value = false
    if (textarea.value) textarea.value.scrollTop = 0
  },
  { flush: 'post' },
)
let copiedTimer: ReturnType<typeof setTimeout> | undefined
let dateAnimation: Animation | undefined
const isMac = isMacPlatform()

const hasContent = computed(() => props.content.trim().length > 0)

async function exportJournal() {
  const doc = props.document
  if (!doc || !hasContent.value) return
  if (!isTauri()) {
    pushMessage({ tone: 'error', text: '请在桌面应用中导出日报文件。' })
    return
  }
  const format = 'txt'
  try {
    const targetPath = await save({
      title: '导出当前日报',
      defaultPath: `${props.date}.${format}`,
      filters: [
        {
          name: '纯文本文件',
          extensions: [format],
        },
      ],
    })
    if (!targetPath) return
    await api.exportFile(targetPath, props.content)
    pushMessage({ tone: 'success', text: '日报已导出到本地文件。' })
  } catch (cause) {
    pushMessage({ tone: 'error', text: `导出日报失败：${String(cause)}` })
  }
}

watch(
  () => props.content,
  () => {
    copied.value = false
    clearTimeout(copiedTimer)
  },
)
watch(
  () => props.date,
  (nextDate, previousDate) => {
    closePopovers()
    dateAnimation?.cancel()
    const body = editorBody.value
    if (!body || typeof body.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
      return
    const offsetY = previousDate && nextDate < previousDate ? -6 : 6
    dateAnimation = body.animate(
      [
        { opacity: 0.32, transform: `translateY(${offsetY}px)` },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 180, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    )
    // 切换日期或进入框选预览时会取消动画，处理 finished 的 AbortError。
    void dateAnimation.finished.catch(() => {})
  },
  { flush: 'post' },
)
onBeforeUnmount(() => {
  polishRevision++
  if (currentPolishId) {
    void aiApi.cancel(currentPolishId).catch(() => {})
    currentPolishId = null
  }
  stopPolishProgress()
  polishSession.value = null
  dateAnimation?.cancel()
  clearTimeout(copiedTimer)
})
function onInput(event: Event) {
  emit('edit', (event.target as HTMLTextAreaElement).value)
}
function onTextTab(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || props.disabled) return
  event.preventDefault()
  event.stopPropagation()
  const input = event.currentTarget as HTMLTextAreaElement
  const start = input.selectionStart
  input.value = `${input.value.slice(0, start)}\t${input.value.slice(input.selectionEnd)}`
  input.setSelectionRange(start + 1, start + 1)
  emit('edit', input.value, true)
}
function onTextKeydown(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    props.disabled ||
    document.querySelector('dialog[open]:not(.is-inline)')
  )
    return
  if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    onTextTab(event)
    return
  }
  if (saveShortcut(event, isMac)) {
    event.preventDefault()
    emit('save')
    return
  }
  onTextHistory(event)
}
function onTextHistory(event: KeyboardEvent) {
  const action = historyShortcut(event, isMac)
  if (!action) return
  event.preventDefault()
  event.stopPropagation()
  if (action === 'undo' && props.canUndo) emit('undo')
  if (action === 'redo' && props.canRedo) emit('redo')
}
function canRestoreEditorFocus(input: HTMLElement): boolean {
  const active = document.activeElement
  if (!active || active === document.body || active === document.documentElement || active === input) return true
  const ownPanel = input.closest('.module-panel')
  return Boolean(ownPanel && active === ownPanel)
}
function onEditorBodyPointerDown(event: PointerEvent) {
  if (props.disabled || event.button !== 0) return
  if (event.target !== editorBody.value) return
  const input = textarea.value
  if (input && !input.disabled && document.activeElement !== input) {
    event.preventDefault()
    input.focus({ preventScroll: true })
  }
}
function onTextareaClick() {
  if (props.disabled) return
  const input = textarea.value
  if (input && !input.disabled && document.activeElement !== input) {
    input.focus({ preventScroll: true })
  }
}
let suspendedFocus: {
  input: HTMLElement
  source: string
  selection: readonly [number, number, 'forward' | 'backward' | 'none'] | null
} | null = null
watch(
  () => props.disabled,
  (disabled) => {
    if (!disabled) return
    const input = textarea.value
    if (input && document.activeElement === input) {
      suspendedFocus = {
        input,
        source: scrollKey.value,
        selection: textarea.value
          ? [textarea.value.selectionStart, textarea.value.selectionEnd, textarea.value.selectionDirection]
          : null,
      }
    } else if (!input || !canRestoreEditorFocus(input) || suspendedFocus?.input !== input) {
      suspendedFocus = null
    }
    closePopovers()
  },
)
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) return
    const snapshot = suspendedFocus
    suspendedFocus = null
    if (!snapshot) return
    // Restore the text selection only if no other control took focus during refresh.
    const { input, source, selection } = snapshot
    if (source !== scrollKey.value || !input.isConnected) return
    if (!canRestoreEditorFocus(input)) return
    if (textarea.value === input && input instanceof HTMLTextAreaElement) {
      const top = input.scrollTop
      input.focus({ preventScroll: true })
      if (selection) input.setSelectionRange(...selection)
      input.scrollTop = top
    }
  },
  { flush: 'post' },
)

function closePopovers() {
  gitDraftOpened.value = false
}
function updateSelectedTextState() {
  if (textarea.value) {
    hasSelectedText.value = textarea.value.selectionEnd > textarea.value.selectionStart
  } else {
    hasSelectedText.value = false
  }
}
function stopPolishProgress() {
  if (polishProgressTimer !== undefined) {
    clearInterval(polishProgressTimer)
    polishProgressTimer = undefined
  }
}
function startPolishProgress() {
  stopPolishProgress()
  polishProgressStartedAt = Date.now()
  polishElapsedSeconds.value = 0
  polishProgressTimer = setInterval(() => {
    polishElapsedSeconds.value = Math.floor((Date.now() - polishProgressStartedAt) / 1000)
  }, 1000)
}
function capturePolishTarget() {
  let targetText = ''
  let isSelection = false
  let selRange: { start: number; end: number } | undefined

  if (textarea.value) {
    const start = textarea.value.selectionStart
    const end = textarea.value.selectionEnd
    if (end > start) {
      targetText = props.content.slice(start, end)
      isSelection = true
      selRange = { start, end }
    }
  }

  if (!isSelection) {
    targetText = props.content
  }

  return {
    targetText: targetText.trim(),
    isSelection,
    selectionRange: selRange,
  }
}
function openPolishDialog(initialPrompt?: string) {
  if (props.disabled || polishing.value) return
  closePopovers()
  updateSelectedTextState()

  const { targetText, isSelection, selectionRange } = capturePolishTarget()
  if (!targetText) {
    pushMessage({ tone: 'info', text: '内容为空，无需润色' })
    return
  }

  const format = 'txt' as const
  const existing = polishSession.value
  const canResume =
    !initialPrompt &&
    existing &&
    existing.date === props.date &&
    existing.filePath === props.filePath &&
    existing.format === format &&
    existing.originalText === targetText &&
    existing.isSelection === isSelection

  if (canResume) {
    existing.selectionRange = selectionRange
    if (
      availablePolishProviders.value.length > 0 &&
      !availablePolishProviders.value.some((provider) => provider.value === polishProviderId.value)
    ) {
      polishProviderId.value = defaultPolishProviderId.value || availablePolishProviders.value[0]?.value || ''
    }
    polishDialogOpen.value = true
    return
  }

  polishSession.value = {
    date: props.date,
    filePath: props.filePath,
    format,
    originalText: targetText,
    isSelection,
    selectionRange,
  }
  polishSessionPrompt.value = initialPrompt?.trim() || resolvedPolishDefaultPrompt.value
  polishProviderId.value = defaultPolishProviderId.value || availablePolishProviders.value[0]?.value || ''
  polishConfiguring.value = true
  polishResult.value = ''
  polishError.value = ''
  polishElapsedSeconds.value = 0
  polishDialogOpen.value = true
}
function onGitDraftButtonClick(anchorElement?: HTMLElement) {
  if (props.disabled) return
  gitDraftAnchor.value = anchorElement ?? gitDraftTrigger.value
  if (props.generatingGitDraft) {
    const next = !gitDraftOpened.value
    closePopovers()
    gitDraftOpened.value = next
    return
  }
  const next = !gitDraftOpened.value
  closePopovers()
  gitDraftOpened.value = next
}
async function startPolishGeneration() {
  if (
    polishing.value ||
    !polishSession.value ||
    polishBlockedReason.value ||
    !polishSessionPrompt.value.trim() ||
    polishSessionPrompt.value.length > 2000
  )
    return

  const session = polishSession.value
  const revision = ++polishRevision
  const requestId = String(Date.now())
  currentPolishId = requestId
  polishConfiguring.value = false
  polishStarting.value = true
  polishError.value = ''
  polishResult.value = ''
  startPolishProgress()

  try {
    const overrideProviderId =
      polishProviderId.value && polishProviderId.value !== defaultPolishProviderId.value
        ? polishProviderId.value
        : undefined
    const result = overrideProviderId
      ? await aiApi.polish(
          session.originalText,
          requestId,
          session.format,
          polishSessionPrompt.value.trim(),
          undefined,
          overrideProviderId,
        )
      : await aiApi.polish(session.originalText, requestId, session.format, polishSessionPrompt.value.trim())
    if (revision !== polishRevision || currentPolishId !== requestId) return
    if (!result?.trim()) {
      throw new Error('AI 未返回润色结果，请重试。')
    }
    polishResult.value = result
  } catch (err: unknown) {
    if (revision !== polishRevision || currentPolishId !== requestId) return
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('abort') || msg.includes('cancel')) {
      polishDialogOpen.value = false
      polishSession.value = null
      pushMessage({ tone: 'info', text: '已取消 AI 润色' })
    } else {
      polishError.value = msg
      polishConfiguring.value = true
    }
  } finally {
    if (currentPolishId === requestId) {
      polishStarting.value = false
      currentPolishId = null
      stopPolishProgress()
    }
  }
}
function editPolishPrompt() {
  if (polishing.value) return
  polishConfiguring.value = true
  polishError.value = ''
}
function closePolishDialog() {
  polishRevision++
  const activeId = currentPolishId
  currentPolishId = null
  const wasGenerating = polishStarting.value
  polishStarting.value = false
  stopPolishProgress()
  polishDialogOpen.value = false
  if (wasGenerating) {
    polishConfiguring.value = true
    if (activeId) {
      void aiApi.cancel(activeId).catch(() => {})
    }
    pushMessage({ tone: 'info', text: '已取消 AI 润色' })
  }
}
function configurePolishAi() {
  moduleContext?.actions?.openAiSettings()
}
function applyPolishResult() {
  if (!polishSession.value || !polishResult.value.trim()) return
  const session = polishSession.value
  const polished = polishResult.value
  polishDialogOpen.value = false
  polishSession.value = null
  polishConfiguring.value = true
  polishResult.value = ''
  polishError.value = ''

  if (session.isSelection) {
    if (textarea.value) {
      const start = session.selectionRange?.start ?? textarea.value.selectionStart
      const end = session.selectionRange?.end ?? textarea.value.selectionEnd
      emit('edit', props.content.slice(0, start) + polished + props.content.slice(end), true)
      void nextTick(() => {
        if (textarea.value) {
          textarea.value.setSelectionRange(start, start + polished.length)
        }
      })
    }
  } else {
    emit('edit', polished, true)
  }
  emit('save')

  const parsedDate = dayjs(session.date)
  const dateLabel = parsedDate.isValid() ? parsedDate.format('YYYY年M月D日') : session.date
  pushMessage({
    tone: 'success',
    text: session.filePath ? '已将润色结果回填到当前文件' : `已将润色结果回填到 ${dateLabel} 日报`,
  })
  focus()
}
watch([() => props.date, () => props.filePath], () => {
  if (polishDialogOpen.value) closePolishDialog()
  polishSession.value = null
  polishResult.value = ''
  polishError.value = ''
  polishConfiguring.value = true
})
async function copyDraft() {
  try {
    if (isTauri()) await api.copy(props.content)
    else await navigator.clipboard.writeText(props.content)
    copied.value = true
    pushMessage({ tone: 'success', text: props.filePath ? '文件内容已复制到剪贴板' : '日报正文已复制到剪贴板' })
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copied.value = false
    }, 1600)
  } catch {
    emit('error', '复制失败，请重试或选中文本后手动复制。')
  }
}
function importPreviousReport(content: string) {
  if (props.disabled || props.filePath || !props.document) return
  closePopovers()
  emit('edit', content, true)
  focus()
}
function focus() {
  void nextTick(() => {
    textarea.value?.focus()
  })
}
defineExpose({ focus })

useRegisterPanelTools(() => {
  const doc = props.document
  if (!doc) return []
  const items: PanelToolItem[] = []
  if (!props.filePath && props.loadPreviousReport) {
    items.push({
      id: 'previous-journal',
      label: '带入上次日报',
      icon: PreviousJournalIcon,
      disabled: props.disabled,
      hasPopup: 'dialog',
      onClick: (anchor) => void previousJournalButton.value?.open(anchor),
    })
  }
  if (hasContent.value) {
    items.push({
      id: 'ai-polish',
      label: hasSelectedText.value ? 'AI 润色选区' : 'AI 润色全文',
      icon: AiIcon,
      loading: polishing.value,
      disabled: props.disabled,
      hasPopup: 'dialog',
      onClick: () => openPolishDialog(),
    })
  }
  if (!props.filePath) {
    items.push({
      id: 'git-draft',
      label: props.generatingGitDraft ? '正在从 Git 生成…' : '从今日 Git 提交生成日报',
      icon: PhGitBranch,
      loading: !!props.generatingGitDraft,
      disabled: props.disabled,
      hasPopup: 'dialog',
      onClick: (anchor) => onGitDraftButtonClick(anchor),
    })
  }
  if (hasContent.value) {
    items.push(
      {
        id: 'copy-draft',
        label: copied.value ? '已复制' : props.filePath ? '复制文件内容' : '复制日报',
        icon: copied.value ? PhCheck : PhCopy,
        active: copied.value,
        disabled: props.disabled,
        onClick: () => void copyDraft(),
      },
      {
        id: 'export-draft',
        label: '导出为文件…',
        icon: PhDownloadSimple,
        disabled: props.disabled,
        onClick: () => void exportJournal(),
      },
    )
  }
  return items
})
</script>
<template>
  <aside class="editor-panel" :aria-label="filePath ? '文件编辑区' : '日报编辑区'" :aria-busy="disabled">
    <div class="editor-state-stage">
      <Transition name="editor-state">
        <div v-if="document" key="document" class="editor-content">
          <div ref="editorBody" class="editor-body" @pointerdown="onEditorBodyPointerDown">
            <textarea
              :key="scrollKey"
              ref="textarea"
              class="markdown-editor"
              :value="content"
              :disabled="disabled"
              spellcheck="false"
              :aria-label="filePath ? '文件文本内容' : '日报文本内容'"
              :placeholder="filePath ? '编辑文件内容…' : '写下今天的工作…'"
              @click="onTextareaClick"
              @input="onInput"
              @keydown="onTextKeydown"
              @select="updateSelectedTextState"
              @keyup="updateSelectedTextState"
              @mouseup="updateSelectedTextState"
            ></textarea>
            <span class="editor-watermark" aria-hidden="true"
              ><PhFileText :size="14" />{{ filePath ? document.filename : `${date}.txt` }}</span
            >
            <div v-if="moduleToolsMode !== 'header'" class="editor-body-tools">
              <PreviousJournalButton
                v-if="!filePath && loadPreviousReport"
                ref="previousJournalButton"
                :disabled="disabled"
                :has-content="hasContent"
                :source-key="`${scrollKey}\0${document.format}`"
                :load="loadPreviousReport"
                @confirm="importPreviousReport"
              />
              <button
                v-if="hasContent"
                type="button"
                class="editor-tool-button ai-polish-button"
                :class="{ 'is-loading': polishing, 'is-active': polishDialogOpen }"
                :aria-label="hasSelectedText ? 'AI 润色选区' : 'AI 润色全文'"
                :title="hasSelectedText ? 'AI 润色选区' : 'AI 润色全文'"
                aria-haspopup="dialog"
                :aria-expanded="polishDialogOpen"
                :aria-controls="polishDialogOpen ? 'polish-generation-dialog' : undefined"
                :disabled="disabled"
                @click="openPolishDialog()"
              >
                <PhCircleNotch v-if="polishing" class="spin" :size="15" aria-hidden="true" />
                <AiIcon v-else />
              </button>
              <button
                v-if="document && !filePath"
                ref="gitDraftTrigger"
                type="button"
                class="editor-tool-button git-draft-button"
                :class="{ 'is-loading': generatingGitDraft, 'is-active': gitDraftOpened }"
                :aria-label="generatingGitDraft ? '正在从 Git 提交生成日报… 点击查看进度' : '从今日 Git 提交生成日报'"
                :title="generatingGitDraft ? '正在从 Git 提交生成日报… 点击查看进度' : '从今日 Git 提交生成日报'"
                :aria-expanded="gitDraftOpened"
                aria-haspopup="dialog"
                :disabled="disabled"
                @click="onGitDraftButtonClick()"
              >
                <PhCircleNotch v-if="generatingGitDraft" class="spin" :size="15" aria-hidden="true" />
                <PhGitBranch v-else :size="15" aria-hidden="true" />
              </button>
              <button
                v-if="hasContent"
                type="button"
                class="editor-tool-button copy-icon"
                :title="copied ? '已复制' : filePath ? '复制文件内容' : '复制日报'"
                :aria-label="copied ? '已复制' : filePath ? '复制文件内容' : '复制日报'"
                :disabled="disabled"
                @click="copyDraft"
              >
                <Transition name="button-label" mode="out-in"
                  ><PhCheck v-if="copied" key="copied" :size="14" /><PhCopy v-else key="copy" :size="14"
                /></Transition>
              </button>
              <button
                v-if="hasContent && !filePath"
                type="button"
                class="editor-tool-button export-icon"
                title="导出为本地文件"
                aria-label="导出为本地文件"
                :disabled="disabled"
                @click="exportJournal"
              >
                <PhDownloadSimple :size="14" aria-hidden="true" />
              </button>
            </div>
            <template v-else>
              <PreviousJournalButton
                v-if="!filePath && loadPreviousReport"
                ref="previousJournalButton"
                hide-trigger
                :disabled="disabled"
                :has-content="hasContent"
                :source-key="`${scrollKey}\0${document.format}`"
                :load="loadPreviousReport"
                @confirm="importPreviousReport"
              />
            </template>
          </div>
        </div>
        <div v-else key="empty" class="editor-empty">
          <div class="empty-document"><PhFileText :size="38" weight="light" /></div>
          <h3>正在载入日报…</h3>
          <p>选择一个日期开始记录。</p>
        </div>
      </Transition>
    </div>
    <PolishGenerationDialog
      v-model:prompt="polishSessionPrompt"
      v-model:provider-id="polishProviderId"
      :visible="polishDialogOpen"
      :configuring="polishConfiguring"
      :default-prompt="resolvedPolishDefaultPrompt"
      :provider="resolvedAiProviderName"
      :providers="availablePolishProviders"
      :date="polishSession?.date ?? date"
      :file-path="polishSession?.filePath ?? filePath"
      format="txt"
      :original-text="polishSession?.originalText ?? ''"
      :is-selection="polishSession?.isSelection ?? false"
      :generating="polishing"
      :elapsed-seconds="polishElapsedSeconds"
      :result="polishResult"
      :error="polishError"
      :blocked-reason="polishBlockedReason"
      @close="closePolishDialog"
      @generate="startPolishGeneration"
      @edit="editPolishPrompt"
      @configure="configurePolishAi"
      @apply="applyPolishResult"
    />
    <GitDraftPopover
      :anchor="gitDraftAnchor ?? gitDraftTrigger"
      :opened="gitDraftOpened"
      :date="date"
      :has-content="hasContent"
      :generating="generatingGitDraft"
      :repositories="resolvedGitRepositories"
      :ai-available="resolvedAiAvailable"
      @confirm="(opts) => emit('generate-git', opts)"
      @cancel-generation="emit('cancel-git')"
      @close="gitDraftOpened = false"
    />
  </aside>
</template>
