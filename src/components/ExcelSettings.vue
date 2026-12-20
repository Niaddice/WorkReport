<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { PhFileXls } from '@phosphor-icons/vue'
import SettingHint from './SettingHint.vue'
import { pushMessage, watchToast } from '../lib/messages'
import { cloneExcelSettings, type ExcelSettings } from '../lib/useExcel'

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
  const template = draft.value.templatePath.trim()
  if (template && !/\.xlsx$/i.test(template)) {
    localError.value = '请选择一个 .xlsx 格式的 Excel 模板。'
  }
  if (localError.value) {
    pushMessage({ tone: 'error', text: localError.value })
    return false
  }
  return true
}

function focusInvalid() {
  root.value?.querySelector<HTMLElement>('#excel-template')?.focus()
}
defineExpose({ validate, focusInvalid })
</script>

<template>
  <div ref="root" class="excel-settings">
    <div class="settings-form-grid">
      <div class="settings-form-item is-full">
        <div class="settings-form-label">
          <span>生成报告</span>
        </div>
        <div class="settings-form-control">
          <p v-if="!aiReady" class="settings-muted">
            生成报告前请配置并选择默认 AI。<button type="button" class="text-action" @click="emit('configureAi')">
              前往模型配置
            </button>
          </p>
          <p class="field-hint">
            {{
              draft.outputDirectory.trim()
                ? `输出目录：${draft.outputDirectory.trim()}`
                : '未设置默认目录，确认输出时选择。'
            }}<button type="button" class="text-action" :disabled="formBusy" @click="emit('configureDirectories')">
              {{ draft.outputDirectory.trim() ? '调整目录与文件名' : '选择输出目录' }}
            </button>
          </p>
        </div>
      </div>
    </div>

    <div class="excel-settings-fields settings-form-grid">
      <div class="settings-form-item is-full is-top">
        <div class="settings-form-label">
          <label for="excel-template">Excel 模板</label>
          <SettingHint
            text="生成新文件时默认沿用模板样式。需要填写的公式单元格会直接替换为 AI 结果，原模板保持不变。"
          />
        </div>
        <div class="settings-form-control">
          <div class="excel-path-control">
            <input
              id="excel-template"
              :value="draft.templatePath"
              type="text"
              placeholder="可选，填充时可选择 .xlsx 模板"
              readonly
              :disabled="formBusy"
              spellcheck="false"
            /><button type="button" class="text-action" :disabled="formBusy" @click="chooseTemplate">
              <PhFileXls :size="17" aria-hidden="true" />选择模板
            </button>
            <button
              v-if="draft.templatePath"
              type="button"
              class="text-action"
              :disabled="formBusy"
              aria-label="清除默认 Excel 模板"
              @click="update({ templatePath: '' })"
            >
              清除
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
