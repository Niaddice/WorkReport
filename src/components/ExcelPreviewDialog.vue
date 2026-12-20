<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import dayjs from 'dayjs'
import {
  PhArrowClockwise,
  PhCircleNotch,
  PhFileXls,
  PhFolderOpen,
  PhGearSix,
  PhMicrosoftExcelLogo,
  PhX,
} from '@phosphor-icons/vue'
import AppSelect from './AppSelect.vue'
import PromptStyleEditor from './PromptStyleEditor.vue'
import CloseConfirmPopover from './CloseConfirmPopover.vue'
import { createDialogMotion } from '../lib/dialogMotion'
import type { SelectOption } from '../lib/select'
import type { ExcelPreview } from '../lib/useExcel'
import { watchToast } from '../lib/messages'
import ExcelSheetPreview from './ExcelSheetPreview.vue'

type ExcelPreviewStyle = ExcelPreview['styles'][number]

const props = defineProps<{
  inline?: boolean
  visible: boolean
  preview: ExcelPreview | null
  preparing?: boolean
  elapsedSeconds?: number
  scopeLabel?: string
  configuring?: boolean
  prompt?: string
  contentPrompt?: string
  content?: string
  reviewingContent?: boolean
  generatingContent?: boolean
  provider?: string
  providerId?: string
  providers?: SelectOption[]
  templateName?: string
  templatePath?: string
  templates?: SelectOption[]
  outputDirectory?: string
  blockedReason?: string
  exporting: boolean
  error: string
}>()
const emit = defineEmits<{
  close: []
  confirm: []
  regenerate: []
  generate: []
  fill: []
  'edit-content': []
  configure: []
  'configure-ai': []
  'pick-template': []
  'update:prompt': [value: string]
  'update:contentPrompt': [value: string]
  'update:content': [value: string]
  'update:providerId': [value: string]
  'update:templatePath': [value: string]
}>()
const dialog = ref<HTMLDialogElement>()
const motion = createDialogMotion(
  () => dialog.value,
  () => requestClose('header'),
)
type CloseAnchor = 'header' | 'footer'
const closePopoverAnchor = ref<CloseAnchor | null>(null)
const headerCloseAnchor = ref<HTMLElement>()
const footerCloseAnchor = ref<HTMLElement>()
const displayed = shallowRef<ExcelPreview | null>(null)
const view = ref<'sheet' | 'changes'>('sheet')
const session = computed(() => props.prompt !== undefined)
const twoStep = computed(() => props.contentPrompt !== undefined)
const initialPrompt = ref(props.prompt ?? '')
const initialContentPrompt = ref(props.contentPrompt ?? '')
const isGenerating = computed(() => Boolean(props.preparing || props.generatingContent))
const sessionGenerated = ref(
  Boolean((props.reviewingContent && props.content?.trim()) || props.preview || displayed.value),
)
const contentSaveFailed = ref(false)
const fillSaveFailed = ref(false)
const saveFailed = computed(() => contentSaveFailed.value || fillSaveFailed.value)
const needsCloseConfirm = computed(() => isGenerating.value || sessionGenerated.value || saveFailed.value)
const closeConfirmCopy = computed(() => {
  if (isGenerating.value) {
    return props.generatingContent
      ? {
          title: '停止生成内容并关闭？',
          description: 'AI 正在生成报告内容，关闭弹窗将中止本次生成。',
          cancelLabel: '继续生成',
          confirmLabel: '停止并关闭',
        }
      : {
          title: '停止填充并关闭？',
          description: 'AI 正在填充 Excel 模板，关闭弹窗将中止本次填充。',
          cancelLabel: '继续填充',
          confirmLabel: '停止并关闭',
        }
  }
  if (sessionGenerated.value && saveFailed.value) {
    return {
      title: '确认关闭 Excel报告？',
      description: '报告尚未输出，部分风格也未能保存到本机。请先复制需要保留的提示词。',
      cancelLabel: '继续编辑',
      confirmLabel: '确认关闭',
    }
  }
  if (sessionGenerated.value) {
    return {
      title: '确认关闭 Excel报告？',
      description: '本次报告内容或预览尚未输出，确定关闭当前弹窗吗？',
      cancelLabel: '继续查看',
      confirmLabel: '确认关闭',
    }
  }
  return {
    title: '放弃提示词调整并关闭？',
    description: '风格修改未能保存到本机。请先复制需要保留的提示词。',
    cancelLabel: '继续编辑',
    confirmLabel: '确认关闭',
  }
})
const providerOptions = computed(() => props.providers ?? [])
const hasProviderSelect = computed(() => providerOptions.value.length > 0)
const activeProviderLabel = computed(
  () => providerOptions.value.find((option) => option.value === props.providerId)?.label || props.provider,
)
const templateOptions = computed(() => props.templates ?? [])
const hasTemplateSelect = computed(() => templateOptions.value.length > 0)
const activeTemplateLabel = computed(
  () => templateOptions.value.find((option) => option.value === props.templatePath)?.label || props.templateName,
)
const step = computed(() =>
  twoStep.value
    ? props.configuring || props.generatingContent
      ? 0
      : 1
    : props.configuring
      ? 0
      : props.preparing
        ? 1
        : 2,
)
const steps = computed(() => (twoStep.value ? ['生成内容', '填充 Excel'] : ['确认生成', 'AI 处理', '预览导出']))
const activePrompt = computed(() => (twoStep.value && props.configuring ? props.contentPrompt : props.prompt))
const promptError = computed(() => ((activePrompt.value?.length ?? 0) > 6000 ? '提示词不能超过 6000 字。' : ''))
const missingFillPrompt = computed(() => (!twoStep.value || !props.configuring) && !activePrompt.value?.trim())
const contentError = computed(() =>
  !props.content?.trim()
    ? '请保留需要填入 Excel 的报告内容。'
    : new TextEncoder().encode(props.content).length > 500_000
      ? '报告内容不能超过 500 KB，请精简后再填充。'
      : '',
)
watchToast(
  () => {
    if (!props.visible) return ''
    if ((props.configuring || props.reviewingContent) && props.blockedReason) return props.blockedReason
    if (props.configuring) return promptError.value || props.error
    if (props.reviewingContent) return contentError.value || promptError.value || props.error
    return props.error
  },
  (text) =>
    (props.configuring || props.reviewingContent) && props.blockedReason
      ? {
          tone: 'error',
          text,
          actions: [
            {
              label: props.blockedReason.includes('AI') ? '前往 AI 设置' : '前往 Excel 设置',
              run: () => {
                if (props.blockedReason?.includes('AI')) emit('configure-ai')
                else emit('configure')
              },
            },
          ],
        }
      : { tone: 'error', text },
  { immediate: true, dismissOnClear: true },
)
watch(
  () => props.preview,
  (value) => {
    if (!value) return
    if (value.id !== displayed.value?.id) view.value = value.sheets?.length ? 'sheet' : 'changes'
    displayed.value = value
  },
  { immediate: true },
)
watch(
  [() => props.preparing, () => props.configuring, () => props.reviewingContent],
  ([preparing, configuring, reviewing]) => {
    if (preparing || configuring || reviewing) displayed.value = null
  },
)
watch(
  () => props.visible,
  (visible) => {
    if (visible) {
      fillSaveFailed.value = false
      contentSaveFailed.value = false
      initialPrompt.value = props.prompt ?? ''
      initialContentPrompt.value = props.contentPrompt ?? ''
      sessionGenerated.value = Boolean(
        (props.reviewingContent && props.content?.trim()) || props.preview || displayed.value,
      )
      closePopoverAnchor.value = null
    } else {
      closePopoverAnchor.value = null
      sessionGenerated.value = false
    }
  },
)
watch(
  [() => props.visible, () => props.reviewingContent, () => props.content, () => props.preview, displayed],
  ([visible, reviewing, content, preview, currentDisplayed]) => {
    if (visible && ((reviewing && content?.trim()) || preview || currentDisplayed)) {
      sessionGenerated.value = true
    }
  },
)
watch([() => props.configuring, () => props.reviewingContent, () => props.preparing, displayed], () => {
  if (closePopoverAnchor.value === 'footer') closePopoverAnchor.value = null
})
watch(
  [() => props.visible, dialog],
  ([visible]) => {
    if (props.inline) return
    if (visible) motion.open()
    else void motion.close()
  },
  { immediate: true, flush: 'post' },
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
  motion.activate()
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
const sheets = computed(() => {
  const preview = displayed.value
  if (!preview) return []
  const names = [
    ...new Set([...preview.cells.map((cell) => cell.sheet), ...preview.styles.map((style) => style.sheet)]),
  ]
  return names.map((name) => ({
    name,
    cells: preview.cells.filter((cell) => cell.sheet === name),
    styles: preview.styles.filter((style) => style.sheet === name),
  }))
})
const rangeLabel = computed(() => {
  if (!displayed.value) return ''
  const { start, end } = displayed.value
  const first = dayjs(start)
  const last = dayjs(end)
  return start === end
    ? first.format('YYYY 年 M 月 D 日')
    : `${first.format('YYYY 年 M 月 D 日')} – ${last.format(last.isSame(first, 'year') ? 'M 月 D 日' : 'YYYY 年 M 月 D 日')}`
})
function valueText(value: string | number | boolean | null): string {
  return value === null || value === ''
    ? '（清空内容）'
    : typeof value === 'boolean'
      ? value
        ? 'TRUE'
        : 'FALSE'
      : String(value)
}
function styleText(style: ExcelPreviewStyle): string {
  return [
    style.border === 'black' ? '黑色细边框' : '',
    style.wrapText === true ? '自动换行' : style.wrapText === false ? '取消自动换行' : '',
    style.autoRowHeight === true ? '按内容调整行高' : style.autoRowHeight === false ? '保持原行高' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
</script>

<template>
  <Teleport to="body" :disabled="inline">
    <dialog
      :id="session ? 'excel-generation-dialog' : undefined"
      ref="dialog"
      tabindex="-1"
      :open="inline ? true : undefined"
      :role="inline ? 'region' : 'dialog'"
      :aria-modal="inline ? undefined : 'true'"
      class="ai-dialog excel-preview-dialog"
      :class="{ 'is-inline': inline }"
      aria-labelledby="excel-preview-title"
      aria-describedby="excel-preview-description"
      @cancel.prevent="onDialogCancel"
    >
      <header class="ai-dialog-heading">
        <div>
          <PhMicrosoftExcelLogo :size="23" />
          <h2 id="excel-preview-title">{{ session ? 'Excel报告' : 'Excel 填充预览' }}</h2>
        </div>
        <span>{{
          twoStep
            ? configuring
              ? '生成内容'
              : generatingContent
                ? '正在生成内容'
                : reviewingContent
                  ? '确认内容与填充规则'
                  : preparing
                    ? '正在填充 Excel'
                    : '预览与导出'
            : configuring
              ? '确认生成'
              : preparing
                ? 'AI 处理中'
                : '预览与导出'
        }}</span>
        <div v-if="!inline" ref="headerCloseAnchor" class="summary-close-anchor">
          <button
            type="button"
            class="toolbar-icon-button"
            data-window-close="default"
            aria-label="关闭 Excel报告"
            :aria-expanded="closePopoverAnchor === 'header'"
            aria-haspopup="dialog"
            :disabled="exporting"
            @click="requestClose('header')"
          >
            <PhX :size="16" />
          </button>
          <CloseConfirmPopover
            :open="closePopoverAnchor === 'header'"
            anchor="header"
            placement="bottom"
            id-prefix="excel-close-confirm"
            :title="closeConfirmCopy.title"
            :description="closeConfirmCopy.description"
            :cancel-label="closeConfirmCopy.cancelLabel"
            :confirm-label="closeConfirmCopy.confirmLabel"
            :danger="isGenerating"
            :disabled="exporting"
            @cancel="cancelCloseConfirm"
            @confirm="confirmClose"
          />
        </div>
      </header>
      <p id="excel-preview-description" class="ai-dialog-description">
        {{
          generatingContent
            ? '正在整理所选日报。生成后先由你核对内容，再填入 Excel。'
            : preparing
              ? '正在将已确认的内容填入 Excel 模板，完成后显示工作表预览。'
              : configuring
                ? twoStep
                  ? '第一步：核对日期和内容生成提示词，先生成可编辑的报告正文。'
                  : '核对日期与提示词，确认后使用默认 AI 生成报告。'
                : reviewingContent
                  ? '第二步：核对或修改报告正文，确认后按填充提示词写入 Excel 模板。'
                  : '请核对工作表中的内容与格式，点击“确认输出”后保存 Excel 文件。'
        }}
      </p>
      <ol v-if="session" class="excel-workflow-steps" aria-label="Excel报告生成流程">
        <li
          v-for="(label, index) in steps"
          :key="label"
          :class="{ 'is-current': step === index, 'is-complete': step > index }"
          :aria-current="step === index ? 'step' : undefined"
        >
          <span>{{ index + 1 }}</span
          >{{ label }}
        </li>
      </ol>
      <template v-if="configuring">
        <div class="excel-session-overview">
          <div>
            <span>报告日期</span><strong>{{ scopeLabel }}</strong>
          </div>
          <div>
            <div class="ai-overview-header">
              <span>{{ hasProviderSelect ? '使用 AI（仅本次）' : '使用 AI' }}</span>
              <button
                type="button"
                class="text-action ai-overview-action excel-overview-action excel-configure-ai"
                title="打开 AI 模型设置"
                aria-label="打开 AI 设置"
                :disabled="preparing || exporting"
                @click="emit('configure-ai')"
              >
                <PhGearSix :size="13" aria-hidden="true" />设置
              </button>
            </div>
            <AppSelect
              v-if="hasProviderSelect"
              id="excel-session-provider"
              class="ai-overview-select excel-overview-select"
              :model-value="providerId ?? ''"
              :options="providerOptions"
              placeholder="选择本次使用的 AI"
              aria-label="选择本次 Excel 生成使用的 AI"
              :disabled="preparing || exporting"
              @update:model-value="emit('update:providerId', $event)"
            />
            <strong v-else>{{ activeProviderLabel || '尚未配置' }}</strong>
          </div>
          <div>
            <div class="ai-overview-header">
              <span>Excel 模板</span>
              <span class="ai-overview-actions">
                <button
                  type="button"
                  class="text-action ai-overview-action excel-overview-action excel-pick-template"
                  title="选择本地 .xlsx 模板文件"
                  aria-label="选择 Excel 模板文件"
                  :disabled="preparing || exporting"
                  @click="emit('pick-template')"
                >
                  <PhFileXls :size="13" aria-hidden="true" />选择
                </button>
                <button
                  type="button"
                  class="text-action ai-overview-action excel-overview-action excel-configure-excel"
                  title="打开 Excel 输出设置"
                  aria-label="打开 Excel 设置"
                  :disabled="preparing || exporting"
                  @click="emit('configure')"
                >
                  <PhGearSix :size="13" aria-hidden="true" />设置
                </button>
              </span>
            </div>
            <AppSelect
              v-if="hasTemplateSelect"
              id="excel-session-template"
              class="ai-overview-select excel-overview-select"
              :model-value="templatePath ?? ''"
              :options="templateOptions"
              placeholder="选择 Excel 模板"
              aria-label="选择本次使用的 Excel 模板"
              :disabled="preparing || exporting"
              @update:model-value="emit('update:templatePath', $event)"
            />
            <strong v-else :title="activeTemplateLabel">{{ activeTemplateLabel || '可在填充时选择' }}</strong>
          </div>
        </div>
        <PromptStyleEditor
          v-if="visible"
          class="excel-generation-editor"
          :kind="twoStep ? 'excel-content' : 'excel-fill'"
          configuring
          :prompt="activePrompt ?? ''"
          :default-prompt="twoStep ? initialContentPrompt : initialPrompt"
          @update:prompt="twoStep ? emit('update:contentPrompt', $event) : emit('update:prompt', $event)"
          @save-error="twoStep ? (contentSaveFailed = $event) : (fillSaveFailed = $event)"
        />
        <footer class="excel-generation-actions">
          <div class="excel-preview-directory" :title="outputDirectory">
            <PhFolderOpen :size="15" aria-hidden="true" /><span>{{ outputDirectory || '确认输出时选择目录' }}</span>
          </div>
          <div class="ai-dialog-confirm-actions">
            <div ref="footerCloseAnchor" class="summary-close-anchor">
              <md-text-button
                class="dialog-button dialog-button-secondary"
                data-window-close
                :aria-expanded="closePopoverAnchor === 'footer'"
                :disabled="exporting"
                @click="requestClose('footer')"
                >取消</md-text-button
              >
              <CloseConfirmPopover
                :open="closePopoverAnchor === 'footer'"
                anchor="footer"
                placement="top"
                id-prefix="excel-close-confirm"
                :title="closeConfirmCopy.title"
                :description="closeConfirmCopy.description"
                :cancel-label="closeConfirmCopy.cancelLabel"
                :confirm-label="closeConfirmCopy.confirmLabel"
                :danger="isGenerating"
                :disabled="exporting"
                @cancel="cancelCloseConfirm"
                @confirm="confirmClose"
              />
            </div>
            <md-filled-button
              class="dialog-button dialog-button-primary excel-start-generation"
              :disabled="!!blockedReason || !!promptError || missingFillPrompt || preparing || exporting"
              @click="emit('generate')"
              >{{ twoStep ? '生成报告内容' : '确认并生成' }}</md-filled-button
            >
          </div>
        </footer>
      </template>
      <template v-else-if="reviewingContent && !preparing">
        <div class="excel-content-review">
          <section class="excel-generation-editor excel-confirmed-content-field">
            <div class="excel-generation-editor-heading">
              <label for="excel-confirmed-content">待填充内容</label><span>核对后可直接修改</span>
            </div>
            <textarea
              id="excel-confirmed-content"
              :value="content"
              spellcheck="false"
              aria-describedby="excel-confirmed-content-hint"
              :aria-invalid="!!contentError || undefined"
              @input="emit('update:content', ($event.target as HTMLTextAreaElement).value)"
            />
            <div class="excel-generation-editor-hint">
              <p id="excel-confirmed-content-hint">
                填表时仅使用这里确认的正文。修改内容后，生成的 Excel 预览会以本次确认内容为准。
              </p>
              <span>{{ content?.length ?? 0 }} 字</span>
            </div>
          </section>
          <PromptStyleEditor
            v-if="visible"
            class="excel-generation-editor"
            kind="excel-fill"
            configuring
            :prompt="prompt ?? ''"
            :default-prompt="initialPrompt"
            @update:prompt="emit('update:prompt', $event)"
            @save-error="fillSaveFailed = $event"
          />
          <div class="excel-fill-template">
            <div class="excel-fill-template-item">
              <PhMicrosoftExcelLogo :size="16" aria-hidden="true" /><span>填充模板</span>
              <AppSelect
                v-if="hasTemplateSelect"
                id="excel-fill-template-select"
                class="excel-fill-select"
                :model-value="templatePath ?? ''"
                :options="templateOptions"
                placeholder="选择 Excel 模板"
                aria-label="选择填充 Excel 使用的模板"
                :disabled="preparing || exporting"
                @update:model-value="emit('update:templatePath', $event)"
              />
              <strong v-else :title="activeTemplateLabel">{{ activeTemplateLabel || '填充时选择模板' }}</strong>
              <button
                type="button"
                class="text-action ai-overview-action excel-overview-action"
                title="选择本地 .xlsx 模板文件"
                aria-label="选择 Excel 模板文件"
                :disabled="preparing || exporting"
                @click="emit('pick-template')"
              >
                <PhFileXls :size="13" aria-hidden="true" />选择
              </button>
              <button
                type="button"
                class="text-action ai-overview-action excel-overview-action"
                title="打开 Excel 输出设置"
                aria-label="打开 Excel 设置"
                :disabled="preparing || exporting"
                @click="emit('configure')"
              >
                <PhGearSix :size="13" aria-hidden="true" />设置
              </button>
            </div>
            <div v-if="hasProviderSelect" class="excel-fill-template-item excel-fill-provider-item">
              <span>使用 AI</span>
              <AppSelect
                id="excel-fill-provider-select"
                class="excel-fill-select"
                :model-value="providerId ?? ''"
                :options="providerOptions"
                placeholder="选择本次使用的 AI"
                aria-label="选择填充 Excel 使用的 AI"
                :disabled="preparing || exporting"
                @update:model-value="emit('update:providerId', $event)"
              />
              <button
                type="button"
                class="text-action ai-overview-action excel-overview-action"
                title="打开 AI 模型设置"
                aria-label="打开 AI 设置"
                :disabled="preparing || exporting"
                @click="emit('configure-ai')"
              >
                <PhGearSix :size="13" aria-hidden="true" />设置
              </button>
            </div>
          </div>
        </div>
        <footer class="excel-generation-actions">
          <button type="button" class="text-action excel-edit-content" @click="emit('edit-content')">
            <PhArrowClockwise :size="14" aria-hidden="true" />返回内容生成
          </button>
          <div class="ai-dialog-confirm-actions">
            <div ref="footerCloseAnchor" class="summary-close-anchor">
              <md-text-button
                class="dialog-button dialog-button-secondary"
                data-window-close
                :aria-expanded="closePopoverAnchor === 'footer'"
                :disabled="exporting"
                @click="requestClose('footer')"
                >取消</md-text-button
              >
              <CloseConfirmPopover
                :open="closePopoverAnchor === 'footer'"
                anchor="footer"
                placement="top"
                id-prefix="excel-close-confirm"
                :title="closeConfirmCopy.title"
                :description="closeConfirmCopy.description"
                :cancel-label="closeConfirmCopy.cancelLabel"
                :confirm-label="closeConfirmCopy.confirmLabel"
                :danger="isGenerating"
                :disabled="exporting"
                @cancel="cancelCloseConfirm"
                @confirm="confirmClose"
              />
            </div>
            <md-filled-button
              class="dialog-button dialog-button-primary excel-confirm-content"
              :disabled="
                !!blockedReason || !!contentError || !!promptError || missingFillPrompt || preparing || exporting
              "
              @click="emit('fill')"
              >{{ activeTemplateLabel ? '确认内容并填充 Excel' : '选择模板并填充 Excel' }}</md-filled-button
            >
          </div>
        </footer>
      </template>
      <details v-else-if="session" class="excel-session-prompt">
        <summary>本次提示词</summary>
        <template v-if="twoStep"
          ><strong>内容生成提示词</strong>
          <pre>{{ contentPrompt || '使用默认内容生成规则' }}</pre>
          <strong>Excel 填充提示词</strong></template
        >
        <pre>{{ prompt }}</pre>
      </details>
      <template v-if="!configuring && preparing">
        <div class="excel-generation-progress" :aria-busy="true">
          <p v-if="scopeLabel" class="excel-generation-scope">{{ scopeLabel }}</p>
          <div class="ai-progress" role="status" aria-live="polite">
            <div class="ai-progress-head">
              <PhCircleNotch class="spin" :size="18" aria-hidden="true" />
              <strong>{{ generatingContent ? 'AI 正在生成报告内容…' : 'AI 正在填充 Excel 模板…' }}</strong>
              <span class="ai-progress-time">已用时 {{ elapsedSeconds ?? 0 }} 秒</span>
            </div>
            <div class="ai-progress-track" role="progressbar" aria-label="Excel报告生成进度"><span /></div>
            <p class="ai-progress-hint">
              {{
                generatingContent
                  ? '完成后将显示报告正文供你核对，不会自动填充 Excel。'
                  : '仅将已确认的内容映射到模板，完成后可核对工作表预览。'
              }}
            </p>
          </div>
        </div>
        <footer class="excel-generation-actions">
          <div v-if="outputDirectory" class="excel-preview-directory" :title="outputDirectory">
            <PhFolderOpen :size="15" aria-hidden="true" /><span>{{ outputDirectory || '确认输出时选择目录' }}</span>
          </div>
          <div class="ai-dialog-confirm-actions">
            <div ref="footerCloseAnchor" class="summary-close-anchor">
              <md-text-button
                class="dialog-button dialog-button-secondary"
                data-window-close
                :aria-expanded="closePopoverAnchor === 'footer'"
                :disabled="exporting"
                @click="requestClose('footer')"
                >取消生成</md-text-button
              >
              <CloseConfirmPopover
                :open="closePopoverAnchor === 'footer'"
                anchor="footer"
                placement="top"
                id-prefix="excel-close-confirm"
                :title="closeConfirmCopy.title"
                :description="closeConfirmCopy.description"
                :cancel-label="closeConfirmCopy.cancelLabel"
                :confirm-label="closeConfirmCopy.confirmLabel"
                :danger="isGenerating"
                :disabled="exporting"
                @cancel="cancelCloseConfirm"
                @confirm="confirmClose"
              />
            </div>
          </div>
        </footer>
      </template>
      <template v-else-if="!configuring && displayed">
        <div class="excel-preview-meta">
          <strong :title="displayed.templateName">{{ displayed.templateName }}</strong
          ><span>{{ rangeLabel }}</span
          ><span>{{ displayed.cells.length }} 个填充单元格 · {{ displayed.styles.length }} 处格式设置</span>
        </div>
        <div class="excel-preview-tabs island-tabs" role="group" aria-label="Excel 预览方式">
          <button
            type="button"
            :aria-pressed="view === 'sheet'"
            :disabled="!displayed.sheets?.length"
            @click="view = 'sheet'"
          >
            工作表</button
          ><button type="button" :aria-pressed="view === 'changes'" @click="view = 'changes'">填充明细</button>
        </div>
        <div class="excel-preview-stage" :aria-busy="exporting">
          <Transition name="excel-preview-view"
            ><div v-show="view === 'sheet'" class="excel-preview-view excel-preview-workbook" :inert="view !== 'sheet'">
              <ExcelSheetPreview :sheets="displayed.sheets ?? []" :preview-id="displayed.id" /></div
          ></Transition>
          <Transition name="excel-preview-view"
            ><div
              v-show="view === 'changes'"
              class="excel-preview-view excel-preview-content"
              :inert="view !== 'changes'"
              tabindex="0"
              aria-label="Excel 填充内容预览"
            >
              <section
                v-for="sheet in sheets"
                :key="sheet.name"
                class="excel-preview-sheet"
                :aria-label="`工作表 ${sheet.name}`"
              >
                <h3>{{ sheet.name }}</h3>
                <table v-if="sheet.cells.length" class="excel-preview-table">
                  <caption class="sr-only">
                    {{
                      sheet.name
                    }}
                    的填充内容
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">单元格</th>
                      <th scope="col">填充内容</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="cell in sheet.cells" :key="cell.cell">
                      <th scope="row">
                        <span>{{ cell.cell }}</span
                        ><small v-if="cell.replacesFormula" class="excel-preview-formula">替换原公式</small>
                      </th>
                      <td>
                        <div
                          class="excel-preview-value"
                          :class="{ 'is-empty': cell.value === null || cell.value === '' }"
                        >
                          {{ valueText(cell.value) }}
                        </div>
                        <details v-if="cell.previousValue" class="excel-preview-previous">
                          <summary>原内容</summary>
                          <p>{{ cell.previousValue }}</p>
                        </details>
                      </td>
                    </tr>
                  </tbody>
                </table>
                <ul v-if="sheet.styles.length" class="excel-preview-styles" aria-label="格式设置">
                  <li v-for="(style, index) in sheet.styles" :key="index">
                    <strong>{{ style.range }}</strong
                    ><span>{{ styleText(style) }}</span>
                  </li>
                </ul>
              </section>
            </div>
          </Transition>
        </div>
        <footer class="ai-dialog-actions excel-preview-actions">
          <div class="excel-preview-directory" :title="displayed.outputDirectory">
            <PhFolderOpen :size="15" aria-hidden="true" /><span>{{
              displayed.outputDirectory || '确认输出时选择目录'
            }}</span>
          </div>
          <div class="ai-dialog-confirm-actions">
            <button type="button" class="text-action" :disabled="exporting" @click="emit('regenerate')">
              <PhArrowClockwise :size="14" aria-hidden="true" />{{
                twoStep ? '返回修改内容与填充规则' : session ? '修改提示词并重新生成' : '重新生成'
              }}
            </button>
            <div ref="footerCloseAnchor" class="summary-close-anchor">
              <md-text-button
                class="dialog-button dialog-button-secondary"
                :data-window-close="session ? undefined : ''"
                :aria-expanded="session ? undefined : closePopoverAnchor === 'footer'"
                :disabled="exporting"
                @click="session ? emit('regenerate') : requestClose('footer')"
                >返回</md-text-button
              >
              <CloseConfirmPopover
                :open="!session && closePopoverAnchor === 'footer'"
                anchor="footer"
                placement="top"
                id-prefix="excel-close-confirm"
                :title="closeConfirmCopy.title"
                :description="closeConfirmCopy.description"
                :cancel-label="closeConfirmCopy.cancelLabel"
                :confirm-label="closeConfirmCopy.confirmLabel"
                :danger="isGenerating"
                :disabled="exporting"
                @cancel="cancelCloseConfirm"
                @confirm="confirmClose"
              />
            </div>
            <md-filled-button
              class="dialog-button dialog-button-primary"
              data-window-close
              :disabled="exporting || !preview"
              @click="emit('confirm')"
              ><PhCircleNotch v-if="exporting" slot="icon" class="spin" :size="14" aria-hidden="true" />{{
                exporting ? '正在输出…' : '确认输出'
              }}</md-filled-button
            >
          </div>
        </footer>
      </template>
      <div v-else-if="!configuring && !reviewingContent && error" class="excel-generation-progress">
        <div class="ai-dialog-confirm-actions">
          <div ref="footerCloseAnchor" class="summary-close-anchor">
            <md-text-button
              class="dialog-button dialog-button-secondary"
              data-window-close
              :aria-expanded="closePopoverAnchor === 'footer'"
              :disabled="exporting"
              @click="requestClose('footer')"
              >返回</md-text-button
            >
            <CloseConfirmPopover
              :open="closePopoverAnchor === 'footer'"
              anchor="footer"
              placement="top"
              id-prefix="excel-close-confirm"
              :title="closeConfirmCopy.title"
              :description="closeConfirmCopy.description"
              :cancel-label="closeConfirmCopy.cancelLabel"
              :confirm-label="closeConfirmCopy.confirmLabel"
              :danger="isGenerating"
              :disabled="exporting"
              @cancel="cancelCloseConfirm"
              @confirm="confirmClose"
            />
          </div>
          <md-filled-button class="dialog-button dialog-button-primary" @click="emit('regenerate')"
            >重新生成</md-filled-button
          >
        </div>
      </div>
    </dialog>
  </Teleport>
</template>

<style src="./excelWorkflow.css"></style>
