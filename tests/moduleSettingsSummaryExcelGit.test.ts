// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { computed, nextTick, ref, type Component } from 'vue'
import SummaryModuleSettings from '../src/components/moduleSettings/SummaryModuleSettings.vue'
import ExcelModuleSettings from '../src/components/moduleSettings/ExcelModuleSettings.vue'
import GitModuleSettings from '../src/components/moduleSettings/GitModuleSettings.vue'
import { MODULE_SETTINGS_CONTEXT, type ModuleSettingsContext } from '../src/modules/settingsContext'
import { cloneAppSettings, type AppSettings } from '../src/lib/settingsDraft'
import { cloneGitSettings } from '../src/lib/useGit'
import { cloneDatabaseSettings, DEFAULT_DATABASE_SETTINGS } from '../src/lib/database'
import { emptyHolidayState } from '../src/lib/holidays'
import { clearMessages, messages } from '../src/lib/messages'

const { openDialog } = vi.hoisted(() => ({ openDialog: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: openDialog }))

const wrappers: { unmount(): void }[] = []
beforeEach(() => clearMessages())
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  clearMessages()
  openDialog.mockReset()
})

/** 完整的应用设置；模块组件只读取其中的字段，保持结构与真实保存一致。 */
function bundle(overrides: Partial<AppSettings> = {}): AppSettings {
  const base: AppSettings = {
    appearance: { scale: 100, rail: 'right' },
    git: cloneGitSettings(),
    database: cloneDatabaseSettings(DEFAULT_DATABASE_SETTINGS),
    ai: { providers: [], defaultProviderId: null, generationPreference: '', summaryPrompt: '' },
    excel: {
      enabled: false,
      templatePath: '',
      prompt: '',
      outputDirectory: '',
      filenameTemplate: '{start_date}_to_{end_date}',
    },
  }
  return Object.assign(base, overrides)
}

function createContext(overrides: Partial<AppSettings> = {}) {
  const draft = ref(cloneAppSettings(bundle(overrides)))
  const openGlobalSettings = vi.fn()
  const syncHolidays = vi.fn()
  const context: ModuleSettingsContext = {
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
    openGlobalSettings,
    syncHolidays,
  }
  return { context, draft, openGlobalSettings, syncHolidays }
}

function mountSettings(component: Component, context: ModuleSettingsContext, attachToBody = false): VueWrapper {
  const wrapper = mount(component, {
    attachTo: attachToBody ? document.body : undefined,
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

type Exposed = { validate: () => boolean; focusInvalid: () => void }

function exposed(wrapper: VueWrapper): Exposed {
  return wrapper.vm as unknown as Exposed
}

/** 默认 AI 已配置时的 provider，用于展示与 Excel 前置条件。 */
function configuredProvider() {
  return {
    id: 'provider-1',
    name: '本机 Claude',
    kind: 'claude' as const,
    executable: 'claude',
    model: 'claude-sonnet',
    baseUrl: '',
    apiKey: '',
  }
}

describe('SummaryModuleSettings', () => {
  it('把框选总结提示词写回草稿，超长时校验失败并给出提示', async () => {
    const { context, draft } = createContext()
    const wrapper = mountSettings(SummaryModuleSettings, context)

    await wrapper.get('#summary-prompt').setValue('按项目归纳成果')
    expect(draft.value.ai.summaryPrompt).toBe('按项目归纳成果')
    expect(wrapper.get('.preference-count').text()).toBe('7 / 2000')

    draft.value.ai.summaryPrompt = 'x'.repeat(2001)
    await nextTick()
    expect(messages.value.some((m) => m.tone === 'error' && m.text.includes('不能超过 2000 字'))).toBe(true)
    expect(exposed(wrapper).validate()).toBe(false)
  })

  it('未配置默认 AI 时展示提示并打开模型配置', async () => {
    const { context, openGlobalSettings } = createContext()
    const wrapper = mountSettings(SummaryModuleSettings, context)

    expect(wrapper.text()).toContain('尚未配置默认 AI')
    const button = wrapper.findAll('button').find((item) => item.text() === '前往模型配置')
    expect(button).toBeTruthy()
    await button!.trigger('click')
    expect(openGlobalSettings).toHaveBeenCalledWith('ai')
  })

  it('已配置默认 AI 时展示名称，不再显示模型配置按钮', () => {
    const provider = configuredProvider()
    const { context } = createContext({
      ai: { providers: [provider], defaultProviderId: provider.id, generationPreference: '', summaryPrompt: '' },
    })
    const wrapper = mountSettings(SummaryModuleSettings, context)

    expect(wrapper.text()).toContain('使用默认 AI：本机 Claude')
    expect(wrapper.findAll('button').some((item) => item.text() === '前往模型配置')).toBe(false)
  })

  it('点击场景预设胶囊快速填充对应的总结提示词', async () => {
    const { context, draft } = createContext()
    const wrapper = mountSettings(SummaryModuleSettings, context)

    const standupBtn = wrapper.findAll('.summary-preset-pill').find((item) => item.text() === '站会简报')
    expect(standupBtn).toBeDefined()

    await standupBtn!.trigger('click')
    await nextTick()
    expect(draft.value.ai.summaryPrompt).toContain('站会/晨会发言要点')
  })

  it('提示词超长时 focusInvalid 聚焦提示词输入框', async () => {
    const { context, draft } = createContext()
    const wrapper = mountSettings(SummaryModuleSettings, context, true)
    draft.value.ai.summaryPrompt = 'x'.repeat(2001)
    await nextTick()

    exposed(wrapper).focusInvalid()
    expect(document.activeElement).toBe(wrapper.get('#summary-prompt').element)
  })

  it('在总结设置中编辑全部 Excel 配置，内容与填充提示词分别写入草稿', async () => {
    const { context, draft } = createContext()
    const wrapper = mountSettings(SummaryModuleSettings, context)

    expect(wrapper.find('#summary-prompt').exists()).toBe(true)
    expect(wrapper.get('.excel-enable-switch').attributes('aria-checked')).toBe('false')
    expect(wrapper.find('#excel-template').exists()).toBe(false)
    await wrapper.get('.excel-enable-switch').trigger('click')
    expect(draft.value.excel.enabled).toBe(true)

    openDialog.mockResolvedValueOnce('/tmp/summary-report-template.xlsx')
    const chooseTemplate = wrapper.findAll('button').find((item) => item.text() === '选择模板')!
    await chooseTemplate.trigger('click')
    await flushPromises()
    expect(openDialog).toHaveBeenCalledWith(
      expect.objectContaining({ filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }] }),
    )
    expect(wrapper.get<HTMLInputElement>('#excel-template').element.value).toBe('/tmp/summary-report-template.xlsx')
    await wrapper.get('#excel-output-directory').setValue('/tmp/summary-excel-reports')
    await wrapper.get('#excel-filename-template').setValue('项目周报_{start_date}_{end_date}')
    await wrapper.get('#summary-prompt').setValue('总结按项目组织')
    await wrapper.get('#excel-content-prompt').setValue('提取已经验收的项目成果')
    expect(draft.value.excel.prompt).toBe('')
    await wrapper.get('#excel-output-prompt').setValue('将确认正文逐项填写在 B5 单元格')

    expect(draft.value.ai.summaryPrompt).toBe('总结按项目组织')
    expect(draft.value.excel).toEqual({
      enabled: true,
      templatePath: '/tmp/summary-report-template.xlsx',
      outputDirectory: '/tmp/summary-excel-reports',
      filenameTemplate: '项目周报_{start_date}_{end_date}',
      contentPrompt: '提取已经验收的项目成果',
      prompt: '将确认正文逐项填写在 B5 单元格',
    })
    expect(exposed(wrapper).validate()).toBe(true)
    await wrapper.get('.excel-enable-switch').trigger('click')
    expect(draft.value.excel.enabled).toBe(false)
    expect(draft.value.excel.contentPrompt).toBe('提取已经验收的项目成果')
    expect(draft.value.excel.prompt).toBe('将确认正文逐项填写在 B5 单元格')
  })

  it('总结与 Excel 同时无效时先聚焦总结，修正后继续校验并聚焦 Excel', async () => {
    const { context, draft } = createContext({
      excel: {
        enabled: true,
        templatePath: '',
        contentPrompt: '生成正文',
        prompt: '填入 B5',
        outputDirectory: '/tmp/reports',
        filenameTemplate: '{start_date}_to_{end_date}',
      },
    })
    const wrapper = mountSettings(SummaryModuleSettings, context, true)
    draft.value.ai.summaryPrompt = '字'.repeat(2001)
    await nextTick()
    expect(exposed(wrapper).validate()).toBe(false)
    exposed(wrapper).focusInvalid()
    expect(document.activeElement).toBe(wrapper.get('#summary-prompt').element)

    await wrapper.get('#summary-prompt').setValue('已修正的总结规则')
    expect(exposed(wrapper).validate()).toBe(false)
    exposed(wrapper).focusInvalid()
    expect(document.activeElement).toBe(wrapper.get('#excel-template').element)
    expect(
      messages.value.some((m) => m.tone === 'error' && m.text.includes('请选择一个 .xlsx 格式的 Excel 模板')),
    ).toBe(true)
  })

  it.each([
    { field: 'contentPrompt', value: '字'.repeat(6001), selector: '#excel-content-prompt' },
    { field: 'prompt', value: '', selector: '#excel-output-prompt' },
    { field: 'outputDirectory', value: '', selector: '#excel-output-directory' },
    { field: 'filenameTemplate', value: '../报告', selector: '#excel-output-directory' },
  ])('透传 Excel $field 校验失败与聚焦', async ({ field, value, selector }) => {
    const { context } = createContext({
      excel: {
        enabled: true,
        templatePath: '/tmp/template.xlsx',
        contentPrompt: '生成项目成果',
        prompt: '填入 B5',
        outputDirectory: '/tmp/reports',
        filenameTemplate: '{start_date}_to_{end_date}',
        [field]: value,
      },
    })
    const wrapper = mountSettings(SummaryModuleSettings, context, true)
    expect(exposed(wrapper).validate()).toBe(false)
    exposed(wrapper).focusInvalid()
    expect(document.activeElement).toBe(wrapper.get(selector).element)
  })
})

describe('ExcelModuleSettings', () => {
  const excelBundle = {
    enabled: true,
    templatePath: '/tmp/workreport-template.xlsx',
    prompt: '旧提示词',
    outputDirectory: '/tmp/excel-out',
    filenameTemplate: '{start_date}_to_{end_date}',
  }

  it('把 Excel 输出提示词写回草稿', async () => {
    const { context, draft } = createContext({ excel: excelBundle })
    const wrapper = mountSettings(ExcelModuleSettings, context)

    await wrapper.get('#excel-output-prompt').setValue('按项目汇总工时，填入 A2 单元格')
    expect(draft.value.excel.prompt).toBe('按项目汇总工时，填入 A2 单元格')
  })

  it('分别保存内容生成规则与 Excel 填充规则，编辑其中一个不会覆盖另一个', async () => {
    const { context, draft } = createContext({ excel: excelBundle })
    const wrapper = mountSettings(ExcelModuleSettings, context)

    await wrapper.get('#excel-content-prompt').setValue('按项目提炼已完成事项，保留具体成果')
    expect(draft.value.excel.contentPrompt).toBe('按项目提炼已完成事项，保留具体成果')
    expect(draft.value.excel.prompt).toBe(excelBundle.prompt)
    await wrapper.get('#excel-output-prompt').setValue('将确认后的正文写入 B5 单元格')
    expect(draft.value.excel.prompt).toBe('将确认后的正文写入 B5 单元格')
    expect(draft.value.excel.contentPrompt).toBe('按项目提炼已完成事项，保留具体成果')
    expect(exposed(wrapper).validate()).toBe(true)
  })

  it('把 Excel 输出目录写回 excel 草稿，合法时校验通过', async () => {
    const { context, draft } = createContext({ excel: excelBundle })
    const wrapper = mountSettings(ExcelModuleSettings, context)

    await wrapper.get('#excel-output-directory').setValue('/tmp/reports/excel')
    expect(draft.value.excel.outputDirectory).toBe('/tmp/reports/excel')
    expect(exposed(wrapper).validate()).toBe(true)
  })

  it('Excel 输出不合法时校验失败，focusInvalid 聚焦模板选择', async () => {
    const { context } = createContext({ excel: { ...excelBundle, templatePath: '' } })
    const wrapper = mountSettings(ExcelModuleSettings, context, true)

    expect(exposed(wrapper).validate()).toBe(false)
    exposed(wrapper).focusInvalid()
    expect(document.activeElement).toBe(wrapper.get('#excel-template').element)
  })
})

describe('GitModuleSettings', () => {
  it('添加仓库后写回草稿，名称为空时校验失败', async () => {
    const { context, draft } = createContext()
    const wrapper = mountSettings(GitModuleSettings, context, true)

    const addButton = wrapper.findAll('button').find((item) => item.text().includes('添加仓库'))
    expect(addButton).toBeTruthy()
    await addButton!.trigger('click')
    await flushPromises()

    expect(draft.value.git.repositories).toHaveLength(1)
    expect(exposed(wrapper).validate()).toBe(false)
    exposed(wrapper).focusInvalid()
    expect(document.activeElement).toBe(wrapper.get('[data-repository-id] input').element)
  })

  it('填写仓库名称和目录后校验通过', async () => {
    const { context, draft } = createContext({
      git: cloneGitSettings({
        executable: 'git',
        repositories: [{ id: 'repo-1', name: '', path: '', author: '', branch: '' }],
        includeMerges: false,
      }),
    })
    const wrapper = mountSettings(GitModuleSettings, context)
    const repository = wrapper.get('[data-repository-id]')
    const [nameInput, pathInput] = repository.findAll('input')

    await nameInput!.setValue('客户管理平台')
    await pathInput!.setValue('/tmp/repos/customer')
    expect(draft.value.git.repositories[0]).toMatchObject({ name: '客户管理平台', path: '/tmp/repos/customer' })
    expect(exposed(wrapper).validate()).toBe(true)
  })
})
