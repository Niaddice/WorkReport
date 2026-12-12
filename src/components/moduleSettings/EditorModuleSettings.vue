<script setup lang="ts">
import { computed, ref } from 'vue'
import ModuleSettingsSection from './ModuleSettingsSection.vue'
import SettingHint from '../SettingHint.vue'
import { useModuleSettingsContext } from '../../modules/settingsContext'
import { pushMessage, watchToast } from '../../lib/messages'

/** 编辑模块设置：AI 润色提示词。 */
const context = useModuleSettingsContext()
const { draft, busy } = context
const openGlobalSettings = context.openGlobalSettings
const promptInput = ref<HTMLTextAreaElement>()
const defaultProvider = computed(() =>
  draft.value.ai.providers.find((provider) => provider.id === draft.value.ai.defaultProviderId),
)
const promptError = computed(() =>
  draft.value.ai.generationPreference.length > 2000 ? '日报润色提示词不能超过 2000 字。' : '',
)
watchToast(
  () => promptError.value,
  (text) => ({ tone: 'error', text }),
  { immediate: true, dismissOnClear: true },
)

function validate() {
  if (promptError.value) pushMessage({ tone: 'error', text: promptError.value })
  return !promptError.value
}
function focusInvalid() {
  if (promptError.value) promptInput.value?.focus()
}
defineExpose({ validate, focusInvalid })
</script>

<template>
  <ModuleSettingsSection
    title="日报润色"
    heading-id="editor-prompt-title"
    description="自定义 AI 润色方式，留空时使用默认规则。"
  >
    <div class="settings-form-grid">
      <div class="settings-form-item">
        <div class="settings-form-label">
          <span>默认 AI</span>
        </div>
        <div class="settings-form-control">
          <div class="module-settings-ai-status" :class="{ 'is-ready': !!defaultProvider }">
            <span>{{
              defaultProvider ? `使用默认 AI：${defaultProvider.name || '未命名 AI'}` : '尚未配置默认 AI'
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
      <div class="settings-form-item is-full is-top">
        <div class="settings-form-label">
          <label for="polish-prompt">润色提示词</label>
          <SettingHint text="追加在固定的事实、安全和格式规则之后；留空时使用默认润色规则。" />
        </div>
        <div class="settings-form-control generation-preference">
          <textarea
            id="polish-prompt"
            ref="promptInput"
            v-model="draft.ai.generationPreference"
            :disabled="busy"
            maxlength="2000"
            rows="4"
            placeholder="例如：简洁客观，突出已完成事项和下一步计划，保留原有条目结构。"
            spellcheck="false"
          ></textarea>
          <span class="preference-count">{{ draft.ai.generationPreference.length }} / 2000</span>
        </div>
      </div>
    </div>
  </ModuleSettingsSection>
</template>
