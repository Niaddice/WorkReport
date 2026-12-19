<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { isTauri } from '@tauri-apps/api/core'
import {
  PhArrowClockwise,
  PhCheck,
  PhCircleNotch,
  PhCopy,
  PhFolderOpen,
  PhGearSix,
  PhSparkle,
  PhX,
} from '@phosphor-icons/vue'
import AppSelect from './AppSelect.vue'
import CloseConfirmPopover from './CloseConfirmPopover.vue'
import { createDialogMotion } from '../lib/dialogMotion'
import type { SelectOption } from '../lib/select'
import { api } from '../lib/workspace'
import type { SummaryExportFormat } from '../lib/useSummaryOutput'
import { SUMMARY_PRESETS, matchSummaryPreset } from '../lib/summaryPresets'
import { watchToast } from '../lib/messages'

const props = defineProps<{
  visible: boolean
  configuring: boolean
  prompt: string
  provider: string
  providerId?: string
  providers?: SelectOption[]
  dates: string[]
  reportCount: number
  generating: boolean
  elapsedSeconds: number
  result: string
  error: string
  blockedReason: string
  exporting: boolean
  outputDirectory?: string
  outputError: string
}>()
const emit = defineEmits<{
  close: []
  generate: []
  edit: []
  configure: []
  export: [format: SummaryExportFormat]
  'update:prompt': [value: string]
  'update:providerId': [value: string]
}>()
const dialog = ref<HTMLDialogElement>()
const motion = createDialogMotion(() => dialog.value)
type CloseAnchor = 'header' | 'footer'
const closePopoverAnchor = ref<CloseAnchor | null>(null)
const headerCloseAnchor = ref<HTMLElement>()
const footerCloseAnchor = ref<HTMLElement>()
const copied = ref(false)
const initialPrompt = ref(props.prompt)
const sessionGenerated = ref(!props.configuring && !props.generating && Boolean(props.result.trim()))
const promptModified = computed(() => props.prompt !== initialPrompt.value)
const needsCloseConfirm = computed(() => props.generating || sessionGenerated.value || promptModified.value)
const closeConfirmCopy = computed(() => {
  if (props.generating) {
    return {
      title: '停止生成并关闭？',
      description: 'AI 正在生成总结，关闭弹窗将中止本次生成。',
      cancelLabel: '继续生成',
      confirmLabel: '停止并关闭',
    }
  }
  if (sessionGenerated.value && promptModified.value) {
    return {
      title: '确认关闭 AI 总结？',
      description: '本次总结已生成，关闭后临时提示词调整将不会保留。',
      cancelLabel: '继续留在弹窗',
      confirmLabel: '确认关闭',
    }
  }
  if (sessionGenerated.value) {
    return {
      title: '确认关闭 AI 总结？',
      description: '本次总结已生成，确定关闭当前弹窗吗？',
      cancelLabel: '继续查看',
      confirmLabel: '确认关闭',
    }
  }
  return {
    title: '放弃提示词调整并关闭？',
    description: '当前已调整本次总结提示词，关闭后修改将不会保留。',
    cancelLabel: '继续编辑',
    confirmLabel: '确认关闭',
  }
})
const step = computed(() => (props.configuring ? 0 : props.generating ? 1 : 2))
const providerOptions = computed(() => props.providers ?? [])
const hasProviderSelect = computed(() => providerOptions.value.length > 0)
const activeProviderLabel = computed(
  () => providerOptions.value.find((option) => option.value === props.providerId)?.label || props.provider,
)
const currentPreset = computed(() => matchSummaryPreset(props.prompt))
const currentPresetId = computed(() => currentPreset.value?.id ?? 'custom')
const promptError = computed(() =>
  !props.prompt.trim() ? '请填写本次总结提示词。' : props.prompt.length > 2000 ? '提示词不能超过 2000 字。' : '',
)
watchToast(
  () => {
    if (!props.visible) return ''
    if (props.configuring) return props.blockedReason || promptError.value || props.error
    if (!props.generating && !props.result) return props.error || '没有生成总结，请返回修改提示词后重试。'
    return ''
  },
  (text) =>
    props.configuring && props.blockedReason
      ? { tone: 'error', text, actions: [{ label: '前往 AI 设置', run: () => emit('configure') }] }
      : { tone: 'error', text },
  { immediate: true, dismissOnClear: true },
)
watchToast(
  () => (props.visible ? props.outputError : ''),
  (text) => ({ tone: 'error', text }),
  {
    immediate: true,
    dismissOnClear: true,
  },
)
const rangeLabel = computed(() => {
  const dates = [...props.dates].sort()
  if (!dates.length) return '未选择日期'
  const start = dayjs(dates[0])
  const end = dayjs(dates.at(-1))
  return dates.length === 1
    ? start.format('YYYY 年 M 月 D 日')
    : `${start.format('YYYY 年 M 月 D 日')} – ${end.format(end.isSame(start, 'year') ? 'M 月 D 日' : 'YYYY 年 M 月 D 日')}`
})
watch(
  () => props.visible,
  (visible) => {
    if (visible) {
      initialPrompt.value = props.prompt
      sessionGenerated.value = !props.configuring && !props.generating && Boolean(props.result.trim())
      closePopoverAnchor.value = null
    } else {
      closePopoverAnchor.value = null
      sessionGenerated.value = false
    }
  },
)
watch(
  [() => props.visible, () => props.configuring, () => props.generating, () => props.result],
  ([visible, configuring, generating, result]) => {
    if (visible && !configuring && !generating && result.trim()) {
      sessionGenerated.value = true
    }
  },
)
watch(
  () => props.configuring,
  (configuring) => {
    if (!configuring && closePopoverAnchor.value === 'footer') {
      closePopoverAnchor.value = null
    }
  },
)
watch(
  [() => props.visible, dialog],
  ([visible]) => {
    if (visible) motion.open()
    else void motion.close()
  },
  { immediate: true, flush: 'post' },
)
watch(
  () => props.result,
  () => {
    copied.value = false
  },
)
function onOutsidePointer(event: PointerEvent) {
  if (!closePopoverAnchor.value) return
  const target = event.target as Node | null
  if (!target) return
  const activeRoot = closePopoverAnchor.value === 'header' ? headerCloseAnchor.value : footerCloseAnchor.value
  if (!activeRoot?.contains(target)) closePopoverAnchor.value = null
}
onMounted(() => document.addEventListener('pointerdown', onOutsidePointer))
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutsidePointer)
  motion.dispose()
})
function requestClose(anchor: CloseAnchor) {
  if (props.exporting) return
  if (!needsCloseConfirm.value) {
    closePopoverAnchor.value = null
    emit('close')
    return
  }
  closePopoverAnchor.value = closePopoverAnchor.value === anchor ? null : anchor
}
function cancelCloseConfirm() {
  closePopoverAnchor.value = null
}
function confirmClose() {
  if (!closePopoverAnchor.value || props.exporting) return
  closePopoverAnchor.value = null
  emit('close')
}
function onDialogCancel() {
  if (closePopoverAnchor.value) closePopoverAnchor.value = null
}
async function copy() {
  try {
    if (isTauri()) await api.copy(props.result)
    else await navigator.clipboard.writeText(props.result)
    copied.value = true
  } catch {
    /* Copy failure must not discard the generated summary. */
  }
}
</script>

<template>
  <Teleport to="body">
    <dialog
      id="summary-generation-dialog"
      ref="dialog"
      class="ai-dialog summary-generation-dialog"
      tabindex="-1"
      aria-labelledby="summary-generation-title"
      aria-describedby="summary-generation-description"
      @cancel.prevent="onDialogCancel"
    >
      <header class="ai-dialog-heading">
        <div>
          <PhSparkle :size="23" aria-hidden="true" />
          <h2 id="summary-generation-title">AI 总结</h2>
        </div>
        <span>{{ configuring ? '确认生成' : generating ? 'AI 处理中' : '结果与导出' }}</span>
        <div ref="headerCloseAnchor" class="summary-close-anchor">
          <button
            type="button"
            class="toolbar-icon-button"
            data-window-close="default"
            aria-label="关闭 AI 总结"
            :aria-expanded="closePopoverAnchor === 'header'"
            aria-haspopup="dialog"
            :disabled="exporting"
            @click="requestClose('header')"
          >
            <PhX :size="16" aria-hidden="true" />
          </button>
          <CloseConfirmPopover
            :open="closePopoverAnchor === 'header'"
            anchor="header"
            placement="bottom"
            id-prefix="summary-close-confirm"
            :title="closeConfirmCopy.title"
            :description="closeConfirmCopy.description"
            :cancel-label="closeConfirmCopy.cancelLabel"
            :confirm-label="closeConfirmCopy.confirmLabel"
            :danger="generating"
            :disabled="exporting"
            @cancel="cancelCloseConfirm"
            @confirm="confirmClose"
          />
        </div>
      </header>
      <p id="summary-generation-description" class="ai-dialog-description">
        {{
          configuring
            ? hasProviderSelect
              ? '核对日期、使用 AI 与提示词，确认后生成总结。'
              : '核对日期与提示词，确认后使用默认 AI 生成总结。'
            : generating
              ? '正在整理所选日报，完成后自动显示总结。'
              : '核对生成结果，可复制内容或导出为 TXT。'
        }}
      </p>
      <ol class="summary-workflow-steps" aria-label="AI 总结生成流程">
        <li
          v-for="(label, index) in ['确认生成', 'AI 处理', '结果导出']"
          :key="label"
          :class="{ 'is-current': step === index, 'is-complete': step > index }"
          :aria-current="step === index ? 'step' : undefined"
        >
          <span>{{ index + 1 }}</span
          >{{ label }}
        </li>
      </ol>
      <template v-if="configuring">
        <div class="summary-session-overview">
          <div>
            <span>总结日期</span><strong>{{ rangeLabel }}</strong>
          </div>
          <div>
            <div class="ai-overview-header">
              <span>{{ hasProviderSelect ? '使用 AI（仅本次）' : '使用 AI' }}</span>
              <button
                type="button"
                class="text-action ai-overview-action summary-configure-ai"
                title="打开 AI 模型设置"
                aria-label="打开 AI 设置"
                :disabled="exporting"
                @click="emit('configure')"
              >
                <PhGearSix :size="13" aria-hidden="true" />设置
              </button>
            </div>
            <AppSelect
              v-if="hasProviderSelect"
              id="summary-session-provider"
              class="ai-overview-select summary-provider-select"
              :model-value="providerId ?? ''"
              :options="providerOptions"
              placeholder="选择本次使用的 AI"
              aria-label="选择本次总结使用的 AI"
              :disabled="exporting"
              @update:model-value="emit('update:providerId', $event)"
            />
            <strong v-else>{{ activeProviderLabel || '尚未配置' }}</strong>
          </div>
          <div>
            <span>参与总结</span><strong>{{ reportCount }} 天有日报 · 已选择 {{ dates.length }} 天</strong>
          </div>
        </div>
        <div class="summary-generation-editor">
          <div class="summary-generation-editor-heading">
            <label for="summary-session-prompt">本次总结提示词</label><span>仅本次有效</span>
          </div>
          <div class="summary-presets-bar" role="group" aria-label="场景预设快选">
            <span class="summary-presets-label">场景快选：</span>
            <div class="summary-presets-list">
              <button
                v-for="preset in SUMMARY_PRESETS"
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
            id="summary-session-prompt"
            :value="prompt"
            maxlength="2000"
            spellcheck="false"
            aria-describedby="summary-session-prompt-hint"
            :aria-invalid="!prompt.trim() || undefined"
            @input="emit('update:prompt', ($event.target as HTMLTextAreaElement).value)"
          />
          <div class="summary-generation-editor-hint">
            <p id="summary-session-prompt-hint">
              修改仅用于本次生成，不会同步到模块设置；关闭后恢复总结设置中的提示词。
            </p>
            <span>{{ prompt.length }} / 2000</span>
          </div>
        </div>
      </template>
      <template v-else>
        <details class="summary-session-prompt">
          <summary>本次提示词</summary>
          <pre>{{ prompt }}</pre>
        </details>
        <div v-if="generating" class="summary-generation-progress" :aria-busy="true">
          <p class="summary-generation-scope">{{ rangeLabel }}</p>
          <div class="ai-progress" role="status" aria-live="polite">
            <div class="ai-progress-head">
              <PhCircleNotch class="spin" :size="18" aria-hidden="true" /><strong>AI 正在总结所选日报…</strong
              ><span class="ai-progress-time">已用时 {{ elapsedSeconds }} 秒</span>
            </div>
            <div class="ai-progress-track" role="progressbar" aria-label="AI 总结进度"><span /></div>
            <p class="ai-progress-hint">完成后将自动展示总结；内容较多时需要更久。</p>
          </div>
        </div>
        <pre v-else-if="result" class="summary-generation-result summary-plain" tabindex="0" aria-label="AI 总结结果">{{
          result
        }}</pre>
        <div v-else class="summary-generation-progress">
          <p>暂无生成总结，请返回调整提示词后重试。</p>
        </div>
      </template>
      <footer class="summary-generation-actions">
        <div class="excel-preview-directory" :title="outputDirectory || '总结保存于数据库，导出时自选本地文件位置'">
          <PhFolderOpen :size="15" aria-hidden="true" /><span>{{
            outputDirectory || '数据库存储 · 导出自选路径'
          }}</span>
        </div>
        <div class="ai-dialog-confirm-actions">
          <button
            v-if="!configuring && !generating"
            type="button"
            class="text-action summary-edit-generation"
            :disabled="exporting"
            @click="emit('edit')"
          >
            <PhArrowClockwise :size="14" aria-hidden="true" />修改提示词并重新生成
          </button>
          <button
            v-if="!configuring && !generating && result"
            type="button"
            class="summary-result-icon"
            :disabled="exporting"
            :aria-label="copied ? '已复制' : '复制总结'"
            @click="copy"
          >
            <PhCheck v-if="copied" :size="15" /><PhCopy v-else :size="15" />
          </button>
          <div ref="footerCloseAnchor" class="summary-close-anchor">
            <md-text-button
              class="dialog-button dialog-button-secondary"
              :data-window-close="configuring || generating ? '' : undefined"
              :aria-expanded="configuring || generating ? closePopoverAnchor === 'footer' : undefined"
              :disabled="exporting"
              @click="configuring || generating ? requestClose('footer') : emit('edit')"
              >{{ generating ? '取消生成' : configuring ? '取消' : '返回' }}</md-text-button
            >
            <CloseConfirmPopover
              :open="closePopoverAnchor === 'footer'"
              anchor="footer"
              placement="top"
              id-prefix="summary-close-confirm"
              :title="closeConfirmCopy.title"
              :description="closeConfirmCopy.description"
              :cancel-label="closeConfirmCopy.cancelLabel"
              :confirm-label="closeConfirmCopy.confirmLabel"
              :danger="generating"
              :disabled="exporting"
              @cancel="cancelCloseConfirm"
              @confirm="confirmClose"
            />
          </div>
          <md-filled-button
            v-if="configuring"
            class="dialog-button dialog-button-primary summary-start-generation"
            :disabled="!!blockedReason || !!promptError || exporting"
            @click="emit('generate')"
            >确认并生成</md-filled-button
          >
          <md-filled-button
            v-else-if="!generating && result"
            class="dialog-button dialog-button-primary"
            :disabled="exporting"
            @click="emit('export', 'txt')"
            ><PhCircleNotch v-if="exporting" slot="icon" class="spin" :size="14" />{{
              exporting ? '正在导出…' : '导出 TXT'
            }}</md-filled-button
          >
        </div>
      </footer>
    </dialog>
  </Teleport>
</template>
