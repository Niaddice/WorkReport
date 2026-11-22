import { computed, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { cloneAiSettings, type AiSettings } from './ai'
import { cloneExcelSettings, type ExcelSettings } from './useExcel'
import { cloneDatabaseSettings, type DatabaseSettings } from './database'
import { normalizeAppearanceSettings, type AppearanceSettings } from './useAppearance'
import { cloneGitSettings, type GitSettings } from './useGit'

export interface EditorSettings {
  defaultTemplateId: string
  customTemplate: string
  autoApplyTemplate: boolean
}

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  defaultTemplateId: 'none',
  customTemplate: '',
  autoApplyTemplate: false,
}

export function cloneEditorSettings(value?: Partial<EditorSettings> | null): EditorSettings {
  return {
    defaultTemplateId: value?.defaultTemplateId ?? 'none',
    customTemplate: value?.customTemplate ?? '',
    autoApplyTemplate: !!value?.autoApplyTemplate,
  }
}

export interface AppSettings {
  appearance: AppearanceSettings
  ai: AiSettings
  excel: ExcelSettings
  database: DatabaseSettings
  git: GitSettings
  editor: EditorSettings
}

export type WorkspaceSettings = AppSettings

export function cloneAppSettings(value: AppSettings): AppSettings {
  return {
    appearance: normalizeAppearanceSettings(value.appearance),
    ai: cloneAiSettings(value.ai),
    excel: cloneExcelSettings(value.excel),
    database: cloneDatabaseSettings(value.database),
    git: cloneGitSettings(value.git),
    editor: cloneEditorSettings(value.editor),
  }
}

export const cloneWorkspaceSettings = cloneAppSettings

export const settingsApi = {
  load: () => invoke<AppSettings>('load_app_settings'),
  save: (settings: AppSettings) =>
    invoke<AppSettings>('save_app_settings', {
      settings: cloneAppSettings(settings),
    }),
}

/** Editing never persists; only save() submits the complete draft. */
export function useSettingsDraft(source: () => AppSettings, persist: (settings: AppSettings) => Promise<boolean>) {
  const baseline = ref(cloneAppSettings(source()))
  const draft = ref(cloneAppSettings(source()))
  const unchanged = computed(() => JSON.stringify(draft.value) === JSON.stringify(baseline.value))
  const saving = ref(false)
  const saved = ref(false)
  const error = ref('')
  let pending: Promise<boolean> | undefined
  let scope = 0

  watch(
    source,
    (value) => {
      if (pending || !unchanged.value) return
      baseline.value = cloneAppSettings(value)
      draft.value = cloneAppSettings(value)
    },
    { deep: true },
  )
  watch(
    draft,
    () => {
      saved.value = false
      error.value = ''
    },
    { deep: true, flush: 'sync' },
  )

  function reset() {
    scope++
    baseline.value = cloneAppSettings(source())
    draft.value = cloneAppSettings(source())
    saved.value = false
    error.value = ''
  }

  function save(): Promise<boolean> {
    if (pending) return pending
    if (unchanged.value) return Promise.resolve(true)
    const currentScope = scope
    const snapshot = cloneAppSettings(draft.value)
    const sourceBefore = JSON.stringify(source())
    saving.value = true
    saved.value = false
    error.value = ''
    pending = (async () => {
      try {
        if (!(await persist(snapshot))) {
          if (scope === currentScope) error.value = '保存设置失败，请检查设置内容后重试。'
          return false
        }
        if (scope !== currentScope) return false
        const committed = JSON.stringify(source()) === sourceBefore ? snapshot : cloneAppSettings(source())
        const editedWhileSaving = JSON.stringify(draft.value) !== JSON.stringify(snapshot)
        baseline.value = cloneAppSettings(committed)
        if (!editedWhileSaving) draft.value = cloneAppSettings(committed)
        saved.value = unchanged.value
        if (!unchanged.value) error.value = '还有未保存的修改，请再次保存。'
        return unchanged.value
      } catch (cause) {
        if (scope === currentScope) error.value = `保存设置失败：${String(cause)}`
        return false
      } finally {
        saving.value = false
        pending = undefined
      }
    })()
    return pending
  }

  return { draft, unchanged, save, reset, saving, saved, error }
}
