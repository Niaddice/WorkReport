// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
})
import { ref } from 'vue'
import SettingsView from '../src/components/SettingsView.vue'
import { cloneDatabaseSettings, DEFAULT_DATABASE_SETTINGS } from '../src/lib/database'
import { cloneGitSettings } from '../src/lib/useGit'
import type { AppSettings } from '../src/lib/settingsDraft'
import { cloneProxySettings } from '../src/lib/proxy'
import type { AppUpdater } from '../src/lib/useUpdater'
import { clearMessages } from '../src/lib/messages'

const { invoke, saveDialog, openDialog } = vi.hoisted(() => ({
  invoke: vi.fn(),
  saveDialog: vi.fn(),
  openDialog: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: openDialog,
  save: saveDialog,
}))

const wrappers: { unmount(): void }[] = []

function createBundle(): AppSettings {
  return {
    appearance: { scale: 100, rail: 'right' },
    git: cloneGitSettings(),
    database: cloneDatabaseSettings(DEFAULT_DATABASE_SETTINGS),
    ai: {
      providers: [
        {
          id: 'p-http',
          name: 'OpenAI',
          kind: 'http',
          executable: '',
          model: 'gpt-4o-mini',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: '',
        },
      ],
      defaultProviderId: 'p-http',
      generationPreference: '',
      summaryPrompt: '',
    },
    excel: {
      enabled: false,
      templatePath: '',
      prompt: '',
      outputDirectory: '',
      filenameTemplate: '{start_date}_to_{end_date}',
    },
  }
}

function createUpdaterStub(): AppUpdater {
  return {
    supported: true,
    currentVersion: '0.1.8',
    channel: ref('main'),
    status: ref('idle'),
    release: ref(null),
    error: ref(''),
    visible: ref(false),
    checking: ref(false),
    installing: ref(false),
    busy: ref(false),
    lastChecked: ref<number | null>(null),
    progress: ref(0),
    downloadedBytes: ref(0),
    contentLength: ref<number | null>(null),
    manualDownloadAvailable: ref(false),
    manualDownloadUrl: ref(''),
    setChannel: vi.fn(async () => {}),
    checkForUpdates: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
    open: vi.fn(),
    close: vi.fn(),
    openDownloadPage: vi.fn(async () => {}),
    dispose: vi.fn(),
  } as unknown as AppUpdater
}

beforeEach(() => {
  invoke.mockReset()
  saveDialog.mockReset()
  openDialog.mockReset()
  saveDialog.mockResolvedValue('/tmp/workreport-export.zip')
  openDialog.mockResolvedValue('/Users/demo/old-workreport')
  invoke.mockImplementation(async (command: string) => {
    if (command === 'load_proxy_settings') return cloneProxySettings()
    if (command === 'export_all_to_zip')
      return { journals: 2, summaries: 1, history: 5, path: '/tmp/workreport-export.zip' }
    if (command === 'inspect_legacy_workspace')
      return {
        sourcePath: '/Users/demo/old-workreport',
        journalsFound: 10,
        journalsNew: 8,
        journalsConflicting: 2,
        journalsIdentical: 0,
        summariesFound: 3,
        summariesNew: 2,
        summariesExisting: 1,
        historyFound: 15,
        historyNew: 15,
        historyExisting: 0,
        hasLegacySqlite: false,
        warnings: [],
      }
    if (command === 'import_legacy_workspace')
      return {
        sourcePath: '/Users/demo/old-workreport',
        journalsImported: 8,
        journalsOverwritten: 2,
        journalsSkipped: 0,
        summariesImported: 2,
        summariesSkipped: 1,
        historyImported: 15,
        historySkipped: 0,
      }
    if (command === 'get_sqlite_icloud_status')
      return {
        supportedPlatform: true,
        icloudAvailable: false,
        defaultDirectory: '/Users/demo/Library/Mobile Documents/com~apple~CloudDocs/WorkReport',
        resolvedDirectory: '/Users/demo/Library/Mobile Documents/com~apple~CloudDocs/WorkReport',
        usingCustomDirectory: false,
        ready: false,
        reason: '未检测到 iCloud Drive',
      }
    if (command === 'list_sqlite_icloud_backups') return []
    return undefined
  })
})

afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()))

describe('Global settings label:form-item 12/24 and 24/24 grid layout', () => {
  it('renders 12/24 and 24/24 form items across all global settings panels', async () => {
    const wrapper = mount(SettingsView, {
      props: {
        bundle: createBundle(),
        loading: false,
        saving: false,
        databaseBusy: false,
        error: '',
        save: async () => true,
        updater: createUpdaterStub(),
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    const appearancePanel = wrapper.get('#settings-panel-appearance')
    const appearanceItems = appearancePanel.findAll('.settings-form-grid > .settings-form-item')
    expect(appearanceItems).toHaveLength(5)
    expect(appearanceItems.slice(0, 4).every((item) => !item.classes('is-full'))).toBe(true)
    expect(appearanceItems[4]!.classes('is-full')).toBe(true)
    expect(appearanceItems.every((item) => item.find('.settings-form-label').exists())).toBe(true)
    expect(appearancePanel.text()).toContain('界面字体')
    expect(appearancePanel.find('#appearance-font-family').exists()).toBe(true)

    const databasePanel = wrapper.get('#settings-panel-database')
    const dbItems = databasePanel.findAll('.settings-form-item')
    expect(dbItems).toHaveLength(5)
    expect(dbItems.every((item) => !item.classes('is-full'))).toBe(true)
    expect(databasePanel.text()).not.toContain('JSON 全量备份')
    expect(databasePanel.text()).not.toContain('模块独立配置')
    expect(databasePanel.text()).not.toContain('数据库引擎')
    expect(databasePanel.text()).not.toContain('连接检测')
    expect(databasePanel.text()).not.toContain('SQLite 路径')
    expect(databasePanel.text()).not.toContain('历史存储上限')
    expect(databasePanel.find('#history-limit').exists()).toBe(false)
    expect(databasePanel.text()).toContain('数据存储位置')
    expect(databasePanel.text()).toContain('打开数据存储位置')
    expect(databasePanel.text()).toContain('导出数据')
    expect(databasePanel.text()).toContain('历史数据导入')
    expect(databasePanel.text()).toContain('云端备份')
    expect(databasePanel.text()).toContain('备份方式')
    clearMessages()

    const proxyPanel = wrapper.get('#settings-panel-proxy')
    expect(proxyPanel.findAll('.settings-form-item').every((item) => !item.classes('is-full'))).toBe(true)

    const updatesPanel = wrapper.get('#settings-panel-updates')
    expect(updatesPanel.findAll('.settings-form-item')).toHaveLength(2)
    expect(updatesPanel.findAll('.settings-form-item').every((item) => !item.classes('is-full'))).toBe(true)

    const aiPanel = wrapper.get('#settings-panel-ai')
    await aiPanel.get('.provider-actions button').trigger('click')
    await flushPromises()
    const providerItems = aiPanel.findAll('.provider-fields .settings-form-item')
    expect(providerItems.some((item) => !item.classes('is-full'))).toBe(true)
    expect(providerItems.some((item) => item.classes('is-full'))).toBe(true)
  })

  it('lets the user select journals, summaries, or history when exporting data to zip', async () => {
    const wrapper = mount(SettingsView, {
      props: {
        bundle: createBundle(),
        loading: false,
        saving: false,
        databaseBusy: false,
        error: '',
        save: async () => true,
        updater: createUpdaterStub(),
      },
      attachTo: document.body,
    })
    wrappers.push(wrapper)
    await flushPromises()

    const exportButton = wrapper.get('#export-data-button')
    expect(exportButton.text()).toContain('导出数据')
    await exportButton.trigger('click')
    await flushPromises()

    const exportDialog = new DOMWrapper(document.body).get('.export-options-dialog')
    const checkboxes = exportDialog.findAll('input[type="checkbox"]')
    expect(checkboxes).toHaveLength(3)
    // Uncheck history so user chooses journals + summaries only
    await checkboxes[2]!.setValue(false)

    const confirmBtn = exportDialog.findAll('md-filled-button').find((btn) => btn.text().includes('导出 ZIP'))!
    await confirmBtn.trigger('click')
    await flushPromises()

    expect(saveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
      }),
    )
    expect(invoke).toHaveBeenCalledWith('export_all_to_zip', {
      path: '/tmp/workreport-export.zip',
      includeJournals: true,
      includeSummaries: true,
      includeHistory: false,
    })
  })

  it('scans a legacy workspace directory and imports selected data with conflict policy', async () => {
    const wrapper = mount(SettingsView, {
      props: {
        bundle: createBundle(),
        loading: false,
        saving: false,
        databaseBusy: false,
        error: '',
        save: async () => true,
        updater: createUpdaterStub(),
      },
      attachTo: document.body,
    })
    wrappers.push(wrapper)
    await flushPromises()

    await wrapper.get('#import-legacy-button').trigger('click')
    await flushPromises()

    expect(openDialog).toHaveBeenCalledWith({
      title: '选择旧工作空间目录',
      directory: true,
      multiple: false,
    })
    expect(invoke).toHaveBeenCalledWith('inspect_legacy_workspace', {
      path: '/Users/demo/old-workreport',
    })

    const importDialog = new DOMWrapper(document.body).get('.legacy-import-dialog')
    expect(importDialog.text()).toContain('/Users/demo/old-workreport')
    expect(importDialog.text()).toContain('冲突 2')

    const overwriteRadio = importDialog.findAll('input[type="radio"]')[1]!
    await overwriteRadio.setValue(true)

    const confirmBtn = importDialog.findAll('md-filled-button').find((btn) => btn.text().includes('开始导入'))!
    await confirmBtn.trigger('click')
    await flushPromises()

    expect(invoke).toHaveBeenCalledWith('import_legacy_workspace', {
      path: '/Users/demo/old-workreport',
      options: {
        includeJournals: true,
        includeSummaries: true,
        includeHistory: true,
        overwriteExisting: true,
      },
    })
    expect(wrapper.emitted('restored')).toHaveLength(1)
  })

  it('opens sqlite storage directory without showing removed history storage limit', async () => {
    const save = vi.fn(async () => true)
    const wrapper = mount(SettingsView, {
      props: {
        bundle: createBundle(),
        loading: false,
        saving: false,
        databaseBusy: false,
        error: '',
        save,
        updater: createUpdaterStub(),
      },
      attachTo: document.body,
    })
    wrappers.push(wrapper)
    await flushPromises()

    const databasePanel = wrapper.get('#settings-panel-database')
    expect(databasePanel.find('#history-limit').exists()).toBe(false)
    await databasePanel.get('#open-sqlite-directory-button').trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenCalledWith('open_sqlite_directory')
  })
})
