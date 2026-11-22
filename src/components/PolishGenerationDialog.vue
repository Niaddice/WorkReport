<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { isTauri } from '@tauri-apps/api/core'
import {
  PhArrowClockwise,
  PhArrowCounterClockwise,
  PhCheck,
  PhCircleNotch,
  PhCopy,
  PhFileText,
  PhMagicWand,
  PhX,
} from '@phosphor-icons/vue'
import AppSelect from './AppSelect.vue'
import { createDialogMotion } from '../lib/dialogMotion'
import { computeLineDiff } from '../lib/lineDiff'
import { DEFAULT_POLISH_PROMPT, POLISH_PRESETS, matchPolishPreset } from '../lib/polishPresets'
import type { SelectOption } from '../lib/select'
import { api, type FileFormat } from '../lib/workspace'

const props = defineProps<{
  visible: boolean
  configuring: boolean
  prompt: string
  defaultPrompt?: string
  provider: string
  providerId?: string
  providers?: SelectOption[]
  date: string
  filePath?: string
  format: FileFormat
  originalText: string
  isSelection: boolean
  generating: boolean
  elapsedSeconds: number
  result: string
  error: string
  blockedReason: string
}>()

const emit = defineEmits<{
  close: []
  generate: []
  edit: []
  configure: []
  apply: []
  'update:prompt': [value: string]
  'update:providerId': [value: string]
}>()

const dialog = ref<HTMLDialogElement>()
const motion = createDialogMotion(() => dialog.value)
const copied = ref(false)
const resultView = ref<'preview' | 'diff'>('preview')

const step = computed(() => (props.configuring ? 0 : props.generating ? 1 : 2))
const providerOptions = computed(() => props.providers ?? [])
const hasProviderSelect = computed(() => providerOptions.value.length > 0)
const activeProviderLabel = computed(
  () => providerOptions.value.find((option) => option.value === props.providerId)?.label || props.provider,
)
const currentPreset = computed(() => matchPolishPreset(props.prompt))
const currentPresetId = computed(() => currentPreset.value?.id ?? 'custom')
const effectiveDefaultPrompt = computed(() => props.defaultPrompt?.trim() || DEFAULT_POLISH_PROMPT)
const isDefaultPrompt = computed(() => props.prompt.trim() === effectiveDefaultPrompt.value.trim())
const promptError = computed(() =>
  !props.prompt.trim() ? '请填写本次润色提示词。' : props.prompt.length > 2000 ? '提示词不能超过 2000 字。' : '',
)

function resetPrompt() {
  emit('update:prompt', effectiveDefaultPrompt.value)
}

const targetLabel = computed(() => {
  if (props.filePath) {
    return props.filePath.split(/[\\/]/).pop() || props.filePath
  }
  const parsed = dayjs(props.date)
  return parsed.isValid() ? parsed.format('YYYY 年 M 月 D 日') : props.date
})

const scopeLabel = computed(
  () =>
    `${props.isSelection ? '选区润色' : '全文润色'} · ${props.originalText.length} 字 · ${props.format === 'txt' ? 'TXT' : 'Markdown'}`,
)

const rendered = computed(() =>
  DOMPurify.sanitize(marked.parse(props.result, { async: false }) as string, {
    FORBID_TAGS: ['img', 'style', 'input', 'a'],
    FORBID_ATTR: ['style'],
  }),
)

const diff = computed(() => computeLineDiff(props.originalText, props.result))
const charDelta = computed(() => props.result.length - props.originalText.length)
const deltaText = computed(() => {
  if (charDelta.value === 0) return '字数未变'
  if (charDelta.value > 0) return `增加 ${charDelta.value} 字`
  return `精简 ${Math.abs(charDelta.value)} 字`
})

watch(
  [() => props.visible, dialog],
  ([visible]) => {
    if (visible) {
      motion.open()
    } else {
      void motion.close()
    }
  },
  { immediate: true, flush: 'post' },
)

watch(
  () => props.result,
  () => {
    copied.value = false
    resultView.value = 'preview'
  },
)

onBeforeUnmount(() => motion.dispose())

async function copy() {
  try {
    if (isTauri()) await api.copy(props.result)
    else await navigator.clipboard.writeText(props.result)
    copied.value = true
  } catch {
    /* Copy failure must not discard the polished result. */
  }
}
</script>

<template>
  <!-- eslint-disable vue/no-v-html -- Markdown is sanitized with DOMPurify. -->
  <Teleport to="body">
    <dialog
      id="polish-generation-dialog"
      ref="dialog"
      class="ai-dialog summary-generation-dialog polish-generation-dialog"
      tabindex="-1"
      aria-labelledby="polish-generation-title"
      aria-describedby="polish-generation-description"
      @cancel.prevent="emit('close')"
      @click.self="emit('close')"
    >
      <header class="ai-dialog-heading">
        <div>
          <PhMagicWand :size="23" aria-hidden="true" />
          <h2 id="polish-generation-title">AI 润色</h2>
        </div>
        <span>{{ configuring ? '确认润色' : generating ? 'AI 处理中' : '结果与回填' }}</span>
        <button
          type="button"
          class="toolbar-icon-button"
          data-window-close="default"
          aria-label="关闭 AI 润色"
          @click="emit('close')"
        >
          <PhX :size="16" aria-hidden="true" />
        </button>
      </header>
      <p id="polish-generation-description" class="ai-dialog-description">
        {{
          configuring
            ? '核对润色范围与提示词，确认后使用默认 AI 进行润色。'
            : generating
              ? '正在润色所选内容，完成后自动展示结果。'
              : filePath
                ? '核对润色结果，确认后回填到当前文件。'
                : '核对润色结果，确认后回填到润色当日的日报中。'
        }}
      </p>
      <ol class="summary-workflow-steps" aria-label="AI 润色流程">
        <li
          v-for="(label, index) in ['确认润色', 'AI 处理', '结果回填']"
          :key="label"
          :class="{ 'is-current': step === index, 'is-complete': step > index }"
          :aria-current="step === index ? 'step' : undefined"
        >
          <span>{{ index + 1 }}</span
          >{{ label }}
        </li>
      </ol>
      <template v-if="visible && configuring">
        <div class="summary-session-overview polish-session-overview">
          <div>
            <span>{{ filePath ? '目标文件' : '润色日期' }}</span
            ><strong>{{ targetLabel }}</strong>
          </div>
          <div>
            <span>{{ hasProviderSelect ? '使用 AI（仅本次有效）' : '使用 AI' }}</span>
            <AppSelect
              v-if="hasProviderSelect"
              id="polish-session-provider"
              class="polish-provider-select"
              :model-value="providerId ?? ''"
              :options="providerOptions"
              placeholder="选择本次使用的 AI"
              aria-label="选择本次润色使用的 AI"
              @update:model-value="emit('update:providerId', $event)"
            />
            <strong v-else>{{ provider || '尚未配置' }}</strong>
          </div>
          <div>
            <span>润色范围</span><strong>{{ scopeLabel }}</strong>
          </div>
        </div>
        <div class="summary-generation-editor">
          <div class="summary-generation-editor-heading">
            <label for="polish-session-prompt">本次润色提示词</label>
            <div class="polish-editor-heading-actions">
              <button
                type="button"
                class="text-action polish-prompt-reset"
                :disabled="isDefaultPrompt"
                title="重置为默认或预设提示词"
                @click="resetPrompt"
              >
                <PhArrowCounterClockwise :size="13" aria-hidden="true" />
                重置
              </button>
              <span>仅本次有效</span>
            </div>
          </div>
          <div class="summary-presets-bar" role="group" aria-label="润色风格快选">
            <span class="summary-presets-label">润色风格：</span>
            <div class="summary-presets-list">
              <button
                v-for="preset in POLISH_PRESETS"
                :key="preset.id"
                type="button"
                class="summary-preset-pill"
                :class="{ active: currentPresetId === preset.id }"
                :title="preset.description"
                @click="emit('update:prompt', preset.prompt)"
              >
                {{ preset.label }}
              </button>
              <span
                v-if="currentPresetId === 'custom'"
                class="summary-preset-pill active custom-pill"
                title="已基于预设调整或使用自定义提示词"
              >
                自定义
              </span>
            </div>
          </div>
          <textarea
            id="polish-session-prompt"
            :value="prompt"
            maxlength="2000"
            spellcheck="false"
            aria-describedby="polish-session-prompt-hint"
            :aria-invalid="!prompt.trim() || undefined"
            @input="emit('update:prompt', ($event.target as HTMLTextAreaElement).value)"
          />
          <div class="summary-generation-editor-hint">
            <p id="polish-session-prompt-hint">
              修改仅用于本次润色，不会同步到模块设置；点击「重置」可恢复默认或预设提示词。
            </p>
            <span>{{ prompt.length }} / 2000</span>
          </div>
          <p v-if="blockedReason" class="settings-error" role="alert">
            {{ blockedReason }}
            <button type="button" class="text-action" @click="emit('configure')">前往 AI 设置</button>
          </p>
          <p v-else-if="promptError || error" class="settings-error" role="alert">{{ promptError || error }}</p>
        </div>
      </template>
      <template v-else-if="visible">
        <details class="summary-session-prompt">
          <summary>本次提示词{{ activeProviderLabel ? ` · 使用 AI：${activeProviderLabel}` : '' }}</summary>
          <pre>{{ prompt }}</pre>
        </details>
        <div v-if="generating" class="summary-generation-progress" :aria-busy="true">
          <p class="summary-generation-scope">{{ targetLabel }} · {{ isSelection ? '选区润色' : '全文润色' }}</p>
          <div class="ai-progress" role="status" aria-live="polite">
            <div class="ai-progress-head">
              <PhCircleNotch class="spin" :size="18" aria-hidden="true" /><strong>AI 正在润色当前内容…</strong
              ><span class="ai-progress-time">已用时 {{ elapsedSeconds }} 秒</span>
            </div>
            <div class="ai-progress-track" role="progressbar" aria-label="AI 润色进度"><span /></div>
            <p class="ai-progress-hint">完成后将自动展示润色结果；内容较多时需要更久。</p>
          </div>
        </div>
        <template v-else-if="result">
          <div class="polish-result-bar">
            <div class="polish-result-stats">
              <span>原 {{ originalText.length }} 字 → 现 {{ result.length }} 字（{{ deltaText }}）</span>
              <span v-if="diff.identical" class="polish-identical-badge">与原文一致</span>
            </div>
            <div class="polish-result-tabs" role="radiogroup" aria-label="结果查看方式">
              <button
                type="button"
                role="radio"
                :aria-checked="resultView === 'preview'"
                :class="{ active: resultView === 'preview' }"
                @click="resultView = 'preview'"
              >
                效果预览
              </button>
              <button
                type="button"
                role="radio"
                :aria-checked="resultView === 'diff'"
                :class="{ active: resultView === 'diff' }"
                @click="resultView = 'diff'"
              >
                对比原文
              </button>
            </div>
          </div>
          <template v-if="resultView === 'preview'">
            <pre
              v-if="format === 'txt'"
              class="summary-generation-result polish-result-plain"
              tabindex="0"
              aria-label="AI 润色结果"
              >{{ result }}</pre>
            <div
              v-else
              class="summary-generation-result summary-markdown"
              tabindex="0"
              aria-label="AI 润色结果"
              v-html="rendered"
            />
          </template>
          <div v-else class="summary-generation-result polish-diff-view" tabindex="0" aria-label="AI 润色前后对比">
            <p v-if="diff.identical" class="polish-diff-same">润色结果与原内容完全一致，没有文本修改。</p>
            <div v-else class="polish-diff-lines">
              <div v-for="(line, idx) in diff.lines" :key="idx" class="polish-diff-line" :class="`diff-${line.kind}`">
                <span class="polish-diff-marker" aria-hidden="true">
                  {{ line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' ' }}
                </span>
                <span class="polish-diff-text">{{ line.text || ' ' }}</span>
              </div>
            </div>
          </div>
        </template>
        <div v-else class="summary-generation-progress">
          <p class="settings-error" role="alert">{{ error || '没有生成润色结果，请返回修改提示词后重试。' }}</p>
        </div>
      </template>
      <footer class="summary-generation-actions">
        <div class="excel-preview-directory" :title="filePath || targetLabel">
          <PhFileText :size="15" aria-hidden="true" />
          <span>{{
            filePath
              ? `回填目标：${targetLabel}（${isSelection ? '替换选中内容' : '替换全文'}）`
              : `回填目标：${targetLabel} 日报（${isSelection ? '替换选中内容' : '替换当日全文'}）`
          }}</span>
        </div>
        <div class="ai-dialog-confirm-actions">
          <button
            v-if="!configuring && !generating"
            type="button"
            class="text-action summary-edit-generation polish-edit-generation"
            @click="emit('edit')"
          >
            <PhArrowClockwise :size="14" aria-hidden="true" />修改提示词并重新润色
          </button>
          <button
            v-if="!configuring && !generating && result"
            type="button"
            class="summary-result-icon polish-result-icon"
            :aria-label="copied ? '已复制' : '复制润色结果'"
            @click="copy"
          >
            <PhCheck v-if="copied" :size="15" /><PhCopy v-else :size="15" />
          </button>
          <md-text-button class="dialog-button dialog-button-secondary" data-window-close @click="emit('close')">
            {{ generating ? '取消润色' : configuring ? '取消' : '返回' }}
          </md-text-button>
          <md-filled-button
            v-if="configuring"
            class="dialog-button dialog-button-primary polish-start-generation"
            :disabled="!!blockedReason || !!promptError"
            @click="emit('generate')"
          >
            确认并润色
          </md-filled-button>
          <md-filled-button
            v-else-if="!generating && result"
            class="dialog-button dialog-button-primary polish-apply-button"
            @click="emit('apply')"
          >
            {{ filePath ? '回填到当前文件' : '回填到当日日报' }}
          </md-filled-button>
        </div>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.polish-session-overview {
  grid-template-columns: minmax(120px, 0.9fr) minmax(180px, 1.15fr) minmax(170px, 1.15fr);
  align-items: start;
}

.polish-provider-select {
  width: min(100%, 12rem);
  min-width: 0;
}

.polish-provider-select :deep(.app-select-trigger) {
  height: 30px;
  min-height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  font-size: var(--text-body);
  font-weight: 500;
}

.polish-editor-heading-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.polish-prompt-reset {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-small);
}

.polish-prompt-reset:disabled {
  opacity: 0.45;
  cursor: default;
}

@media (max-width: 700px) {
  .polish-session-overview {
    grid-template-columns: 1fr;
  }

  .polish-session-overview > div {
    align-items: center;
    gap: 12px;
  }

  .polish-session-overview > div > span {
    flex-shrink: 0;
    white-space: nowrap;
  }

  .polish-provider-select {
    width: min(12rem, 58%);
    min-width: 0;
  }
}

.polish-result-bar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 10px;
}

.polish-result-stats {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-small);
  color: var(--skin-text-muted);
}

.polish-identical-badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--skin-subtle);
  color: var(--skin-text-muted);
  font-size: var(--text-caption);
}

.polish-result-tabs {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--skin-border);
  border-radius: 8px;
  background: var(--skin-subtle);
}

.polish-result-tabs button {
  border: 0;
  border-radius: 6px;
  padding: 4px 10px;
  background: transparent;
  color: var(--skin-text-muted);
  font-family: inherit;
  font-size: var(--text-small);
  cursor: pointer;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}

.polish-result-tabs button.active {
  background: var(--skin-surface);
  color: var(--skin-accent);
  font-weight: 500;
}

.polish-result-plain {
  margin: 0;
  font-family: inherit;
  font-size: var(--text-body);
  line-height: 1.8;
  color: var(--skin-text);
  white-space: pre-wrap;
  word-break: break-word;
}

.polish-diff-view {
  padding: 12px 14px;
}

.polish-diff-same {
  margin: 0;
  color: var(--skin-text-muted);
  font-size: var(--text-body);
}

.polish-diff-lines {
  display: flex;
  flex-direction: column;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: var(--text-small);
  line-height: 1.65;
}

.polish-diff-line {
  display: flex;
  gap: 8px;
  padding: 1px 6px;
  border-radius: 4px;
  white-space: pre-wrap;
  word-break: break-word;
}

.polish-diff-line.diff-add {
  background: rgba(22, 163, 74, 0.12);
  color: var(--skin-text);
}

.polish-diff-line.diff-remove {
  background: rgba(220, 38, 38, 0.1);
  color: var(--skin-text-muted);
}

.polish-diff-marker {
  flex: 0 0 12px;
  text-align: center;
  user-select: none;
  opacity: 0.75;
}

.polish-diff-text {
  flex: 1;
  min-width: 0;
}
</style>
