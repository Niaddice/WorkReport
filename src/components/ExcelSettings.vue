<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { PhFileXls, PhSparkle } from '@phosphor-icons/vue'
import SettingHint from './SettingHint.vue'
import { pushMessage, watchToast } from '../lib/messages'
import {
  cloneExcelSettings,
  RECOMMENDED_EXCEL_CONTENT_PROMPT,
  RECOMMENDED_EXCEL_PROMPT,
  type ExcelSettings,
} from '../lib/useExcel'

const props = defineProps<{
  modelValue: ExcelSettings
  busy: boolean
  aiReady: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [settings: ExcelSettings]
  configureAi: []
  configureDirectories: []
}>()
const draft = computed(() => props.modelValue)
const contentPrompt = computed(() => draft.value.contentPrompt ?? RECOMMENDED_EXCEL_CONTENT_PROMPT)
const root = ref<HTMLElement>()
const picking = ref(false)
const localError = ref('')
const formBusy = computed(() => props.busy || picking.value)
const nativeApp = isTauri()
watchToast(
  () => localError.value,
  (text) => ({ tone: 'error', text }),
  { immediate: true, dismissOnClear: true },
)
watch(
  () => props.modelValue,
  () => {
    localError.value = ''
  },
)

function update(value: Partial<ExcelSettings>) {
  if (props.busy) return
  localError.value = ''
  emit('update:modelValue', cloneExcelSettings({ ...draft.value, ...value }))
}

function toggle() {
  if (formBusy.value || (!draft.value.enabled && !props.aiReady)) return
  update({ enabled: !draft.value.enabled })
}

function applyRecommendedPrompt() {
  if (formBusy.value) return
  update({ prompt: RECOMMENDED_EXCEL_PROMPT })
}
function applyRecommendedContentPrompt() {
  if (formBusy.value) return
  update({ contentPrompt: RECOMMENDED_EXCEL_CONTENT_PROMPT })
}

async function chooseTemplate() {
  if (formBusy.value) return
  if (!nativeApp) {
    localError.value = '请在桌面应用中选择 Excel 模板。'
    return
  }
  picking.value = true
  localError.value = ''
  try {
    const path = await open({
      title: '选择 Excel 输出模板',
      multiple: false,
      directory: false,
      filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
    })
    if (typeof path === 'string') update({ templatePath: path })
  } catch (cause) {
    localError.value = `选择模板失败：${String(cause)}`
  } finally {
    picking.value = false
  }
}

function validate(): boolean {
  localError.value = ''
  if (picking.value) {
    localError.value = '请先完成模板选择。'
    pushMessage({ tone: 'error', text: localError.value })
    return false
  }
  if (draft.value.enabled) {
    if (!props.aiReady) {
      localError.value = '请先配置并选择默认 AI。'
      pushMessage({ tone: 'error', text: localError.value })
      return false
    }
    if (!draft.value.templatePath.trim() || !/\.xlsx$/i.test(draft.value.templatePath.trim())) {
      localError.value = '请选择一个 .xlsx 格式的 Excel 模板。'
      pushMessage({ tone: 'error', text: localError.value })
      return false
    }
    if (contentPrompt.value.length > 6000) {
      localError.value = '内容生成提示词不能超过 6000 字。'
      pushMessage({ tone: 'error', text: localError.value })
      return false
    }
    if (!draft.value.prompt.trim()) {
      localError.value = '请填写 Excel 填充提示词，说明如何填入模板。'
      pushMessage({ tone: 'error', text: localError.value })
      return false
    }
    if (draft.value.prompt.length > 6000) {
      localError.value = 'Excel 填充提示词不能超过 6000 字。'
      pushMessage({ tone: 'error', text: localError.value })
      return false
    }
  }
  return true
}

function focusInvalid() {
  const selector = localError.value.includes('内容生成提示词')
    ? '#excel-content-prompt'
    : localError.value.includes('填充提示词')
      ? '#excel-output-prompt'
      : '#excel-template'
  root.value?.querySelector<HTMLElement>(selector)?.focus()
}
defineExpose({ validate, focusInvalid })
</script>

<template>
  <div ref="root" class="excel-settings">
    <div class="settings-form-grid">
      <div class="settings-form-item">
        <div class="settings-form-label">
          <span id="excel-enable-label">启用 Excel 输出</span>
          <SettingHint text="先用内容生成提示词整理日报，核对并确认正文后，再按 Excel 填充提示词填入模板并预览。" />
        </div>
        <div class="settings-form-control-inline">
          <button
            type="button"
            class="excel-enable-switch"
            role="switch"
            :aria-checked="draft.enabled"
            aria-labelledby="excel-enable-label"
            :disabled="formBusy || (!draft.enabled && !aiReady)"
            @click="toggle"
          >
            <span aria-hidden="true"></span>
          </button>
          <span class="field-hint">{{ draft.enabled ? '已启用' : '未启用' }}</span>
        </div>
      </div>

      <div class="settings-form-item">
        <div class="settings-form-label">
          <span>前置条件</span>
        </div>
        <div class="settings-form-control">
          <p v-if="!aiReady" class="settings-muted">
            启用前请配置并选择默认 AI。<button type="button" class="text-action" @click="emit('configureAi')">
              前往模型配置
            </button>
          </p>
          <p class="field-hint">
            {{
              draft.outputDirectory.trim()
                ? `输出目录：${draft.outputDirectory.trim()}`
                : '使用前请先在下方选定输出目录。'
            }}<button type="button" class="text-action" :disabled="formBusy" @click="emit('configureDirectories')">
              {{ draft.outputDirectory.trim() ? '调整目录与文件名' : '选择输出目录' }}
            </button>
          </p>
        </div>
      </div>
    </div>

    <Transition name="settings-reveal">
      <div v-if="draft.enabled" class="settings-reveal-shell">
        <div class="settings-reveal-inner">
          <div class="excel-settings-fields settings-form-grid">
            <div class="settings-form-item is-full is-top">
              <div class="settings-form-label">
                <label for="excel-template">Excel 模板</label>
                <SettingHint
                  text="生成新文件，默认沿用模板样式，按提示词调整指定区域。需要填写的公式单元格会直接替换为 AI 结果，原模板保持不变。"
                />
              </div>
              <div class="settings-form-control">
                <div class="excel-path-control">
                  <input
                    id="excel-template"
                    :value="draft.templatePath"
                    type="text"
                    placeholder="选择 .xlsx 模板文件"
                    readonly
                    :disabled="formBusy"
                    spellcheck="false"
                  /><button type="button" class="text-action" :disabled="formBusy" @click="chooseTemplate">
                    <PhFileXls :size="17" aria-hidden="true" />选择模板
                  </button>
                </div>
              </div>
            </div>
            <div class="settings-form-item is-full is-top">
              <div class="settings-form-label">
                <label for="excel-content-prompt">内容提示词</label>
                <SettingHint text="第一步：说明如何归纳日报、组织报告内容。此时不填写 Excel；留空使用默认内容规则。" />
              </div>
              <div class="settings-form-control generation-preference excel-prompt-field excel-content-prompt-field">
                <div class="excel-prompt-heading">
                  <button
                    type="button"
                    class="text-action"
                    aria-label="使用推荐内容生成提示词"
                    :disabled="formBusy || contentPrompt === RECOMMENDED_EXCEL_CONTENT_PROMPT"
                    @click="applyRecommendedContentPrompt"
                  >
                    <PhSparkle :size="16" aria-hidden="true" />使用推荐设置
                  </button>
                  <span class="preference-count">{{ contentPrompt.length }} / 6000</span>
                </div>
                <textarea
                  id="excel-content-prompt"
                  :value="contentPrompt"
                  :disabled="formBusy"
                  maxlength="6000"
                  rows="4"
                  placeholder="例如：按项目归类，整理已完成事项、成果和工时；只使用日报中已有的事实。"
                  spellcheck="false"
                  @input="update({ contentPrompt: ($event.target as HTMLTextAreaElement).value })"
                ></textarea>
              </div>
            </div>
            <div class="settings-form-item is-full is-top">
              <div class="settings-form-label">
                <label for="excel-output-prompt">填充提示词</label>
                <SettingHint
                  text="第二步：指定已确认内容应填入的工作表、单元格、固定字段和样式。只填写已确认的报告内容，不重新归纳日报。"
                />
              </div>
              <div class="settings-form-control generation-preference excel-prompt-field excel-fill-prompt-field">
                <div class="excel-prompt-heading">
                  <button
                    type="button"
                    class="text-action"
                    aria-label="使用推荐 Excel 填充提示词"
                    :disabled="formBusy || draft.prompt === RECOMMENDED_EXCEL_PROMPT"
                    @click="applyRecommendedPrompt"
                  >
                    <PhSparkle :size="16" aria-hidden="true" />使用推荐设置
                  </button>
                  <span class="preference-count">{{ draft.prompt.length }} / 6000</span>
                </div>
                <textarea
                  id="excel-output-prompt"
                  :value="draft.prompt"
                  :disabled="formBusy"
                  maxlength="6000"
                  rows="5"
                  placeholder="例如：将确认的项目明细从 A14 开始填写，日期写入 F2，保留模板其余内容和格式。"
                  spellcheck="false"
                  @input="update({ prompt: ($event.target as HTMLTextAreaElement).value })"
                ></textarea>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>
