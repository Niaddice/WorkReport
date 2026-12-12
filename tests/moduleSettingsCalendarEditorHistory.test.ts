// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, nextTick, ref, type App, type Component } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import CalendarModuleSettings from '../src/components/moduleSettings/CalendarModuleSettings.vue'
import EditorModuleSettings from '../src/components/moduleSettings/EditorModuleSettings.vue'
import { cloneDatabaseSettings, DEFAULT_DATABASE_SETTINGS } from '../src/lib/database'
import { emptyHolidayState, type HolidayState } from '../src/lib/holidays'
import { cloneAppSettings, type AppSettings } from '../src/lib/settingsDraft'
import { cloneGitSettings } from '../src/lib/useGit'
import { clearMessages, messages } from '../src/lib/messages'
import { MODULE_SETTINGS_CONTEXT, type ModuleSettingsContext } from '../src/modules/settingsContext'

const wrappers: { unmount(): void }[] = []

beforeAll(() => {
  // AppSelect（放假年份选择）用 ResizeObserver 跟随触发按钮定位，happy-dom 未实现。
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => clearMessages())
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  clearMessages()
})

function bundle(): AppSettings {
  return {
    appearance: { scale: 100, rail: 'right' },
    ai: { providers: [], defaultProviderId: null, generationPreference: '', summaryPrompt: '' },
    excel: {
      enabled: false,
      templatePath: '',
      prompt: '',
      outputDirectory: '',
      filenameTemplate: '{start_date}_to_{end_date}',
    },
    database: cloneDatabaseSettings(DEFAULT_DATABASE_SETTINGS),
    git: cloneGitSettings(),
  }
}

function syncedHolidays(): HolidayState {
  return {
    years: [
      {
        year: 2026,
        days: [
          { date: '2026-01-01', name: '元旦', isOffDay: true },
          { date: '2026-02-14', name: '春节调休上班', isOffDay: false },
        ],
        syncedAt: '2026-01-02T08:00:00.000Z',
        sourceUrl: 'https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/2026.json',
      },
    ],
    failures: [],
  }
}

function createContext(holidays: HolidayState = emptyHolidayState()) {
  const draft = ref<AppSettings>(cloneAppSettings(bundle()))
  const holidayState = ref<HolidayState>(holidays)
  const syncHolidays = vi.fn()
  const openGlobalSettings = vi.fn()
  const context: ModuleSettingsContext = {
    draft,
    busy: computed(() => false),
    aiReady: computed(() => false),
    holidays: {
      state: computed(() => holidayState.value),
      currentYear: computed(() => 2026),
      loading: computed(() => false),
      syncing: computed(() => false),
      error: computed(() => ''),
    },
    openGlobalSettings,
    syncHolidays,
  }
  return { context, draft, holidayState, syncHolidays, openGlobalSettings }
}

function mountWithContext<T extends Component>(component: T, context: ModuleSettingsContext) {
  const wrapper = mount(component, {
    global: {
      plugins: [
        {
          install(app: App) {
            app.provide(MODULE_SETTINGS_CONTEXT, context)
          },
        },
      ],
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

describe('日历模块设置', () => {
  it('同步按钮按当前年份调用同步动作，并展示该年度的同步状态', async () => {
    const { context, syncHolidays } = createContext(syncedHolidays())
    const wrapper = mountWithContext(CalendarModuleSettings, context)
    await flushPromises()
    expect(wrapper.text()).toContain('2026 年 · 已同步到日历')
    expect(wrapper.text()).toContain('1 天放假 · 1 天调休上班')
    const syncButton = wrapper.findAll('button').find((button) => button.text().includes('同步放假信息'))
    expect(syncButton).toBeDefined()
    await syncButton!.trigger('click')
    expect(syncHolidays).toHaveBeenCalledTimes(1)
    expect(syncHolidays).toHaveBeenCalledWith(2026)
    expect(wrapper.vm.validate()).toBe(true)
  })
})

describe('编辑模块设置', () => {
  it('编辑润色提示词写回草稿，不再提供格式选择', async () => {
    const { context, draft } = createContext()
    const wrapper = mountWithContext(EditorModuleSettings, context)
    await flushPromises()
    expect(wrapper.find('input[name="default-entry-format"]').exists()).toBe(false)
    await wrapper.get('#polish-prompt').setValue('简洁客观，突出下一步计划。')
    expect(draft.value.ai.generationPreference).toBe('简洁客观，突出下一步计划。')
  })

  it('提示词超过 2000 字时校验失败并展示错误', async () => {
    const { context, draft } = createContext()
    const wrapper = mountWithContext(EditorModuleSettings, context)
    await flushPromises()
    draft.value.ai.generationPreference = '字'.repeat(2001)
    await nextTick()
    expect(messages.value.some((m) => m.tone === 'error' && m.text.includes('日报润色提示词不能超过 2000 字。'))).toBe(
      true,
    )
    expect(wrapper.vm.validate()).toBe(false)
  })

  it('未配置默认 AI 时提供前往模型配置的入口', async () => {
    const { context, openGlobalSettings } = createContext()
    const wrapper = mountWithContext(EditorModuleSettings, context)
    await flushPromises()
    expect(wrapper.text()).toContain('尚未配置默认 AI')
    const configureButton = wrapper.findAll('button').find((button) => button.text() === '前往模型配置')
    expect(configureButton).toBeDefined()
    await configureButton!.trigger('click')
    expect(openGlobalSettings).toHaveBeenCalledWith('ai')
  })

  it('已选择默认 AI 时展示其名称', async () => {
    const { context, draft } = createContext()
    draft.value.ai.providers = [
      {
        id: 'main',
        name: 'DeepSeek',
        kind: 'http',
        executable: '',
        model: 'deepseek-chat',
        baseUrl: 'https://example.test/v1',
        apiKey: '',
      },
    ]
    draft.value.ai.defaultProviderId = 'main'
    const wrapper = mountWithContext(EditorModuleSettings, context)
    await flushPromises()
    expect(wrapper.text()).toContain('使用默认 AI：DeepSeek')
  })

  it('只提供日报润色设置，不再提供格式选择或每日预设骨架', async () => {
    const { context } = createContext()
    const wrapper = mountWithContext(EditorModuleSettings, context)
    await flushPromises()

    expect(wrapper.findAll('.settings-section-heading h3').map((heading) => heading.text())).toEqual(['日报润色'])
    expect(wrapper.find('#editor-skeleton-title').exists()).toBe(false)
    expect(wrapper.find('input[name="editor-default-template"]').exists()).toBe(false)
    expect(wrapper.find('.skeleton-switch-input').exists()).toBe(false)
    expect(wrapper.find('#custom-template-input').exists()).toBe(false)
  })
})
