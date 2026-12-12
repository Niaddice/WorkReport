<script setup lang="ts">
import { computed, ref } from 'vue'
import ModuleSettingsSection from './ModuleSettingsSection.vue'
import ExcelModuleSettings from './ExcelModuleSettings.vue'
import SettingHint from '../SettingHint.vue'
import { useModuleSettingsContext } from '../../modules/settingsContext'
import { SUMMARY_PRESETS, matchSummaryPreset } from '../../lib/summaryPresets'
import { pushMessage, watchToast } from '../../lib/messages'

const context = useModuleSettingsContext()
const { draft, busy } = context
const openGlobalSettings = context.openGlobalSettings
const promptInput = ref<HTMLTextAreaElement>()
const excelForm = ref<InstanceType<typeof ExcelModuleSettings>>()
let excelInvalid = false

/** 默认 AI 只用于展示，修改仍集中在全局设置的模型配置里。 */
const defaultProvider = computed(() =>
  draft.value.ai.providers.find((provider) => provider.id === draft.value.ai.defaultProviderId),
)
const activePresetId = computed(() => matchSummaryPreset(draft.value.ai.summaryPrompt)?.id ?? 'custom')
const promptTooLong = computed(() => draft.value.ai.summaryPrompt.length > 2000)
const promptError = computed(() => (promptTooLong.value ? '框选总结提示词不能超过 2000 字。' : ''))
watchToast(
  () => promptError.value,
  (text) => ({ tone: 'error', text }),
  { immediate: true, dismissOnClear: true },
)

function validate(): boolean {
  if (promptError.value) pushMessage({ tone: 'error', text: promptError.value })
  excelInvalid = !(excelForm.value?.validate() ?? true)
  return !promptTooLong.value && !excelInvalid
}

function focusInvalid() {
  if (promptTooLong.value) {
    promptInput.value?.focus()
  } else if (excelInvalid) {
    excelForm.value?.focusInvalid()
  }
}

defineExpose({ validate, focusInvalid })
</script>

<template>
  <ModuleSettingsSection
    title="默认 AI"
    heading-id="summary-default-ai-title"
    description="模型与 API 密钥在全局设置中统一管理。"
  >
    <div class="settings-form-grid">
      <div class="settings-form-item">
        <div class="settings-form-label">
          <span>默认 AI</span>
        </div>
        <div class="settings-form-control">
          <div class="module-settings-ai-status" :class="{ 'is-ready': !!defaultProvider }">
            <span>{{
              defaultProvider ? `使用默认 AI：${defaultProvider.name}` : '尚未配置默认 AI，生成总结前请先配置。'
            }}</span>
            <button
              v-if="!defaultProvider"
              type="button"
              class="text-action"
              :disabled="busy"
              @click="openGlobalSettings('ai')"
            >
              前往模型配置
            </button>
          </div>
        </div>
      </div>
    </div>
  </ModuleSettingsSection>
  <ModuleSettingsSection
    title="总结提示词"
    heading-id="summary-prompt-title"
    description="用于选中日期内的日报，留空时使用默认总结规则。"
  >
    <div class="settings-form-grid">
      <div class="settings-form-item is-full is-top">
        <div class="settings-form-label">
          <label for="summary-prompt">总结提示词</label>
          <SettingHint
            text="在总结窗口中临时修改提示词只影响本次生成，不会写回这里的设置。追加在固定的事实、安全、Markdown 结构规则之后；留空时使用默认总结规则。"
          />
        </div>
        <div class="settings-form-control generation-preference">
          <div class="summary-presets-bar" role="group" aria-label="设置默认总结场景预设">
            <span class="summary-presets-label">预设快选：</span>
            <div class="summary-presets-list">
              <button
                v-for="preset in SUMMARY_PRESETS"
                :key="preset.id"
                type="button"
                class="summary-preset-pill"
                :class="{ active: activePresetId === preset.id }"
                :disabled="busy"
                :title="preset.description"
                @click="draft.ai.summaryPrompt = preset.prompt"
              >
                {{ preset.label }}
              </button>
            </div>
          </div>
          <textarea
            id="summary-prompt"
            ref="promptInput"
            v-model="draft.ai.summaryPrompt"
            :disabled="busy"
            maxlength="2000"
            rows="4"
            aria-describedby="summary-prompt-hint"
            placeholder="例如：按项目归类，提炼成果、风险和下一步计划，控制在 500 字内。"
            spellcheck="false"
          ></textarea>
          <span class="preference-count">{{ draft.ai.summaryPrompt.length }} / 2000</span>
        </div>
      </div>
    </div>
  </ModuleSettingsSection>
  <ExcelModuleSettings ref="excelForm" class="summary-excel-settings" />
</template>
