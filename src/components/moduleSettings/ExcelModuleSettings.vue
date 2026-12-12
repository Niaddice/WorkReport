<script setup lang="ts">
import { computed, ref } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { PhFolderOpen } from '@phosphor-icons/vue'
import ExcelSettings from '../ExcelSettings.vue'
import SettingHint from '../SettingHint.vue'
import ModuleSettingsSection from './ModuleSettingsSection.vue'
import { useModuleSettingsContext } from '../../modules/settingsContext'
import { cloneExcelSettings } from '../../lib/useExcel'
import { pushMessage, watchToast } from '../../lib/messages'

const context = useModuleSettingsContext()
const { draft, busy, aiReady } = context
const openGlobalSettings = context.openGlobalSettings
const root = ref<HTMLElement>()
const excelForm = ref<InstanceType<typeof ExcelSettings>>()
const directorySection = ref<InstanceType<typeof ModuleSettingsSection>>()
const pickingDir = ref(false)
const dirError = ref('')
let excelInvalid = false
let directoryInvalid = false
watchToast(
  () => dirError.value,
  (text) => ({ tone: 'error', text }),
  { immediate: true, dismissOnClear: true },
)

const filenameTemplate = computed({
  get: () => draft.value.excel.filenameTemplate ?? '{start_date}_to_{end_date}',
  set: (val: string) => {
    draft.value.excel = cloneExcelSettings({ ...draft.value.excel, filenameTemplate: val })
  },
})

function updateOutputDirectory(dir: string) {
  dirError.value = ''
  draft.value.excel = cloneExcelSettings({ ...draft.value.excel, outputDirectory: dir })
}

async function pickOutputDirectory() {
  if (busy.value || pickingDir.value) return
  if (!isTauri()) {
    dirError.value = '请在桌面应用中选择输出目录。'
    return
  }
  pickingDir.value = true
  dirError.value = ''
  try {
    const selected = await open({
      title: '选择 Excel 报告输出目录',
      directory: true,
      multiple: false,
      defaultPath: draft.value.excel.outputDirectory.trim() || undefined,
    })
    if (typeof selected === 'string' && selected.trim()) {
      updateOutputDirectory(selected.trim())
    }
  } catch (cause) {
    dirError.value = `选择输出目录失败：${String(cause)}`
  } finally {
    pickingDir.value = false
  }
}

function scrollToDirectory() {
  const sectionEl = directorySection.value?.$el as HTMLElement | undefined
  if (!sectionEl) return
  const container = sectionEl.closest<HTMLElement>('.module-settings-body')
  if (container) {
    const containerRect = container.getBoundingClientRect()
    const targetRect = sectionEl.getBoundingClientRect()
    const top = Math.max(0, container.scrollTop + (targetRect.top - containerRect.top) - 12)
    container.scrollTo({ top, behavior: 'smooth' })
  }
}

function validate(): boolean {
  dirError.value = ''
  excelInvalid = !(excelForm.value?.validate() ?? true)
  const dir = draft.value.excel.outputDirectory.trim()
  const tpl = (draft.value.excel.filenameTemplate ?? '').trim()
  if (draft.value.excel.enabled && !dir) {
    dirError.value = '启用 Excel 输出前，请先选定输出目录。'
    directoryInvalid = true
  } else if (tpl.includes('/') || tpl.includes('\\') || tpl.includes('..')) {
    dirError.value = '文件名模板不能包含路径分隔符或 ..。'
    directoryInvalid = true
  } else {
    directoryInvalid = false
  }
  if (dirError.value) pushMessage({ tone: 'error', text: dirError.value })
  return !excelInvalid && !directoryInvalid
}

function focusInvalid() {
  if (excelInvalid) {
    const form = excelForm.value as unknown as { focusInvalid?: () => void } | undefined
    if (form?.focusInvalid) {
      form.focusInvalid()
      return
    }
    const templatePath = draft.value.excel.templatePath.trim()
    const templateInvalid = !templatePath || !/\.xlsx$/i.test(templatePath)
    const selector = templateInvalid || !aiReady.value ? '#excel-template' : '#excel-output-prompt'
    root.value?.querySelector<HTMLElement>(selector)?.focus()
    return
  }
  if (directoryInvalid) {
    root.value?.querySelector<HTMLElement>('#excel-output-directory')?.focus()
  }
}

defineExpose({ validate, focusInvalid })
</script>

<template>
  <div ref="root" class="module-settings-stack">
    <ModuleSettingsSection
      title="Excel 输出"
      heading-id="excel-output-title"
      description="先生成并确认报告内容，再按填充规则写入 Excel 模板。"
    >
      <ExcelSettings
        ref="excelForm"
        :model-value="draft.excel"
        :busy="busy || pickingDir"
        :ai-ready="aiReady"
        @update:model-value="draft.excel = $event"
        @configure-ai="openGlobalSettings('ai')"
        @configure-directories="scrollToDirectory"
      />
    </ModuleSettingsSection>
    <ModuleSettingsSection
      ref="directorySection"
      title="输出目录与文件名"
      heading-id="excel-directory-title"
      description="Excel 报告不会存入数据库，使用前需指定本地保存目录，扩展名 .xlsx 自动添加。"
    >
      <div class="settings-form-grid">
        <div class="settings-form-item is-full is-top">
          <div class="settings-form-label">
            <label for="excel-output-directory">输出目录</label>
            <SettingHint
              text="生成的 Excel 报告保存到此目录，可从总结的功能下拉菜单打开目录查看。必须为有效本地目录。"
            />
          </div>
          <div class="settings-form-control">
            <div class="excel-path-control">
              <input
                id="excel-output-directory"
                :value="draft.excel.outputDirectory"
                type="text"
                placeholder="尚未选定输出目录"
                spellcheck="false"
                :disabled="busy || pickingDir"
                @input="updateOutputDirectory(($event.target as HTMLInputElement).value)"
              /><button type="button" class="text-action" :disabled="busy || pickingDir" @click="pickOutputDirectory">
                <PhFolderOpen :size="17" aria-hidden="true" />选择目录…
              </button>
            </div>
          </div>
        </div>
        <div class="settings-form-item">
          <div class="settings-form-label">
            <label for="excel-filename-template">文件名模板</label>
            <SettingHint text="支持占位符 {start_date}、{end_date}、{date}；留空默认 {start_date}_to_{end_date}。" />
          </div>
          <div class="settings-form-control">
            <input
              id="excel-filename-template"
              v-model="filenameTemplate"
              type="text"
              placeholder="{start_date}_to_{end_date}"
              spellcheck="false"
              :disabled="busy || pickingDir"
            />
          </div>
        </div>
      </div>
    </ModuleSettingsSection>
  </div>
</template>
