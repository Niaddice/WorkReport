// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { computed, ref, type Component } from 'vue'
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

describe('总结设置中的 Excel 表单', () => {
  it('在总结设置中编辑模板和输出路径时保留旧版提示词', async () => {
    const { context, draft } = createContext()
    const previous = { ...draft.value.excel }
    const wrapper = mountSettings(ExcelModuleSettings, context)

    expect(wrapper.find('#summary-prompt').exists()).toBe(false)
    expect(wrapper.find('[role="switch"]').exists()).toBe(false)
    expect(wrapper.find('#excel-template').exists()).toBe(true)
    expect(exposed(wrapper).validate()).toBe(true)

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
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(draft.value.ai.summaryPrompt).toBe('')
    expect(draft.value.excel).toEqual({
      ...previous,
      templatePath: '/tmp/summary-report-template.xlsx',
      outputDirectory: '/tmp/summary-excel-reports',
      filenameTemplate: '项目周报_{start_date}_{end_date}',
    })
    expect(exposed(wrapper).validate()).toBe(true)
    await wrapper.get('[aria-label="清除默认 Excel 模板"]').trigger('click')
    await wrapper.get('#excel-output-directory').setValue('')
    expect(draft.value.excel.templatePath).toBe('')
    expect(draft.value.excel.outputDirectory).toBe('')
    expect(exposed(wrapper).validate()).toBe(true)
    expect(draft.value.excel.contentPrompt).toBe(previous.contentPrompt)
    expect(draft.value.excel.prompt).toBe(previous.prompt)
  })

  it('模板格式错误时聚焦 Excel 模板选择框', async () => {
    const { context } = createContext({
      excel: {
        templatePath: '/tmp/legacy.xls',
        contentPrompt: '生成正文',
        prompt: '填入 B5',
        outputDirectory: '/tmp/reports',
        filenameTemplate: '{start_date}_to_{end_date}',
      },
    })
    const wrapper = mountSettings(ExcelModuleSettings, context, true)
    expect(exposed(wrapper).validate()).toBe(false)
    exposed(wrapper).focusInvalid()
    expect(document.activeElement).toBe(wrapper.get('#excel-template').element)
    expect(
      messages.value.some((m) => m.tone === 'error' && m.text.includes('请选择一个 .xlsx 格式的 Excel 模板')),
    ).toBe(true)
  })

  it('透传 Excel 文件名校验失败与聚焦', () => {
    const { context } = createContext({
      excel: {
        templatePath: '/tmp/template.xlsx',
        contentPrompt: '生成项目成果',
        prompt: '填入 B5',
        outputDirectory: '/tmp/reports',
        filenameTemplate: '../报告',
      },
    })
    const wrapper = mountSettings(ExcelModuleSettings, context, true)
    expect(exposed(wrapper).validate()).toBe(false)
    exposed(wrapper).focusInvalid()
    expect(document.activeElement).toBe(wrapper.get('#excel-output-directory').element)
  })
})

describe('ExcelModuleSettings', () => {
  const excelBundle = {
    templatePath: '/tmp/workreport-template.xlsx',
    prompt: '旧提示词',
    outputDirectory: '/tmp/excel-out',
    filenameTemplate: '{start_date}_to_{end_date}',
  }

  it('把 Excel 输出目录写回 excel 草稿，合法时校验通过', async () => {
    const { context, draft } = createContext({ excel: excelBundle })
    const wrapper = mountSettings(ExcelModuleSettings, context)

    await wrapper.get('#excel-output-directory').setValue('/tmp/reports/excel')
    expect(draft.value.excel.outputDirectory).toBe('/tmp/reports/excel')
    expect(exposed(wrapper).validate()).toBe(true)
  })

  it('Excel 输出不合法时校验失败，focusInvalid 聚焦模板选择', async () => {
    const { context } = createContext({ excel: { ...excelBundle, templatePath: '/tmp/report.xlsm' } })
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
