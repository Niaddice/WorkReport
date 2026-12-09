// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { computed, ref, type Component } from 'vue'
import CalendarModuleSettings from '../src/components/moduleSettings/CalendarModuleSettings.vue'
import EditorModuleSettings from '../src/components/moduleSettings/EditorModuleSettings.vue'
import ExcelModuleSettings from '../src/components/moduleSettings/ExcelModuleSettings.vue'
import GitModuleSettings from '../src/components/moduleSettings/GitModuleSettings.vue'
import SummaryModuleSettings from '../src/components/moduleSettings/SummaryModuleSettings.vue'
import { MODULE_SETTINGS_CONTEXT, type ModuleSettingsContext } from '../src/modules/settingsContext'
import {
  cloneAppSettings,
  cloneEditorSettings,
  DEFAULT_EDITOR_SETTINGS,
  type AppSettings,
} from '../src/lib/settingsDraft'
import { cloneDatabaseSettings, DEFAULT_DATABASE_SETTINGS } from '../src/lib/database'
import { emptyHolidayState } from '../src/lib/holidays'
import { cloneGitSettings } from '../src/lib/useGit'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => null }))

const wrappers: { unmount(): void }[] = []
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
})

function createContext(overrides: Partial<AppSettings> = {}): ModuleSettingsContext {
  const base: AppSettings = {
    appearance: { scale: 100, rail: 'right' },
    git: cloneGitSettings(),
    database: cloneDatabaseSettings(DEFAULT_DATABASE_SETTINGS),
    ai: {
      providers: [
        {
          id: 'p1',
          name: 'OpenAI',
          kind: 'http',
          executable: '',
          model: 'gpt-4o-mini',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: '',
        },
      ],
      defaultProviderId: 'p1',
      generationPreference: '',
      summaryPrompt: '',
    },
    excel: {
      enabled: true,
      templatePath: '/tmp/template.xlsx',
      prompt: '填充提示词',
      outputDirectory: '/tmp/out',
      filenameTemplate: '{start_date}_to_{end_date}',
    },
    editor: cloneEditorSettings(DEFAULT_EDITOR_SETTINGS),
  }
  const draft = ref(cloneAppSettings(Object.assign(base, overrides)))
  return {
    draft,
    busy: computed(() => false),
    aiReady: computed(() => true),
    holidays: {
      state: computed(() => emptyHolidayState()),
      currentYear: computed(() => 2026),
      loading: computed(() => false),
      syncing: computed(() => false),
      error: computed(() => ''),
    },
    openGlobalSettings: vi.fn(),
    syncHolidays: vi.fn(),
  }
}

function mountModule(component: Component, context: ModuleSettingsContext): VueWrapper {
  const wrapper = mount(component, {
    global: {
      plugins: [
        {
          install(app) {
            app.provide(MODULE_SETTINGS_CONTEXT, context)
          },
        },
      ],
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

describe('Module settings label:form-item 12/24 and 24/24 grid layout', () => {
  it('renders Holiday/Calendar settings in 12/24 settings-form-grid', async () => {
    const wrapper = mountModule(CalendarModuleSettings, createContext())
    await flushPromises()
    const items = wrapper.findAll('.settings-form-grid > .settings-form-item')
    expect(items).toHaveLength(2)
    expect(items.every((item) => !item.classes('is-full'))).toBe(true)
    expect(items.every((item) => item.find('.settings-form-label').exists())).toBe(true)
  })

  it('keeps Summary fields and includes complete Excel sections in the same settings layout', async () => {
    const wrapper = mountModule(SummaryModuleSettings, createContext())
    await flushPromises()
    const aiItems = wrapper.findAll('[aria-labelledby="summary-default-ai-title"] .settings-form-item')
    const promptItems = wrapper.findAll('[aria-labelledby="summary-prompt-title"] .settings-form-item')
    expect(aiItems).toHaveLength(1)
    expect(aiItems[0]!.classes('is-full')).toBe(false)
    expect(promptItems).toHaveLength(1)
    expect(promptItems[0]!.classes('is-full')).toBe(true)
    expect(wrapper.find('[aria-labelledby="excel-output-title"]').exists()).toBe(true)
    expect(wrapper.find('[aria-labelledby="excel-directory-title"]').exists()).toBe(true)
    expect(wrapper.find('#excel-content-prompt').exists()).toBe(true)
    expect(wrapper.find('#excel-output-prompt').exists()).toBe(true)
    expect(wrapper.find('#excel-output-directory').exists()).toBe(true)
    expect(wrapper.find('#excel-filename-template').exists()).toBe(true)
    const items = wrapper.findAll('.settings-form-item')
    expect(items.every((item) => item.find('.settings-form-label').exists())).toBe(true)
  })

  it('renders Editor settings with 12/24 compact items and 24/24 card/editor items', async () => {
    const wrapper = mountModule(EditorModuleSettings, createContext())
    await flushPromises()
    const items = wrapper.findAll('.settings-form-item')
    expect(items.length).toBeGreaterThanOrEqual(5)
    expect(items.every((item) => item.find('.settings-form-label').exists())).toBe(true)
    expect(items.some((item) => !item.classes('is-full'))).toBe(true)
    expect(items.some((item) => item.classes('is-full'))).toBe(true)
  })

  it('renders Excel settings and directory settings in 12/24 + 24/24 grids', async () => {
    const wrapper = mountModule(ExcelModuleSettings, createContext())
    await flushPromises()
    const allItems = wrapper.findAll('.settings-form-item')
    expect(allItems.length).toBeGreaterThanOrEqual(7)
    expect(allItems.every((item) => item.find('.settings-form-label').exists())).toBe(true)
    expect(allItems.some((item) => !item.classes('is-full'))).toBe(true)
    expect(allItems.some((item) => item.classes('is-full'))).toBe(true)
  })

  it('renders Git repository, commit prompt, and advanced settings in 12/24 + 24/24 grids', async () => {
    const ctx = createContext()
    ctx.draft.value.git.repositories = [{ id: 'r1', name: 'WorkReport', path: '/tmp/repo', author: '', branch: '' }]
    const wrapper = mountModule(GitModuleSettings, ctx)
    await flushPromises()
    const items = wrapper.findAll('.settings-form-item')
    expect(items.length).toBeGreaterThanOrEqual(5)
    expect(items.every((item) => item.find('.settings-form-label').exists())).toBe(true)
    expect(items.some((item) => !item.classes('is-full'))).toBe(true)
    expect(items.some((item) => item.classes('is-full'))).toBe(true)
  })
})
