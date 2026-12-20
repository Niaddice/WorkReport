// @vitest-environment happy-dom
import { promptStyleKey } from '../src/lib/promptStyles'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import dayjs from 'dayjs'

const { invoke, pickDirectory, saveDialog } = vi.hoisted(() => ({
  invoke: vi.fn(),
  pickDirectory: vi.fn(),
  saveDialog: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => {
  class MockChannel {
    onmessage: (chunk: unknown) => void = () => {}
  }
  return { invoke, isTauri: () => true, Channel: MockChannel }
})
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: async () => {} }),
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: pickDirectory, save: saveDialog }))

import App from '../src/App.vue'
import SettingsDialog from '../src/components/SettingsDialog.vue'
import AiSummaryDialog from '../src/components/AiSummaryDialog.vue'
import JournalEditor from '../src/components/JournalEditor.vue'
import AppSelect from '../src/components/AppSelect.vue'
import CliModelPicker from '../src/components/CliModelPicker.vue'
import { flattenLayout } from '../src/modules/layout'
import { DEFAULT_DATABASE_SETTINGS } from '../src/lib/database'
import type { AppSettings } from '../src/lib/settingsDraft'
import type { Document } from '../src/lib/workspace'
import type { SummaryRecord } from '../src/lib/summary'

const leaf = (id: string) => ({ type: 'leaf', id })
const initialLayout = {
  layout: {
    type: 'split',
    direction: 'row',
    ratio: 0.5,
    first: leaf('calendar'),
    second: leaf('editor'),
  },
  skin: 'islands-light',
}

function commandResult(command: string): unknown {
  switch (command) {
    case 'get_app_info':
      return {
        configDir: '/tmp/workreport-config',
        installDir: '/tmp/workreport-app',
        defaultSqlitePath: '/tmp/workreport-app/workreport.sqlite',
        activeSqlitePath: '/tmp/workreport-app/workreport.sqlite',
        databaseEngine: 'sqlite',
        databaseError: null,
      }
    case 'list_entries':
    case 'list_previews':
    case 'list_summaries':
      return []
    case 'load_holiday_data':
      return { years: [], failures: [] }
    case 'list_entry_history':
      return []
    case 'read_entry_history':
      return ''
    case 'load_ai_settings':
      return { providers: [], defaultProviderId: null, generationPreference: '', summaryPrompt: '' }
    case 'load_appearance_settings':
      return { scale: 100, moduleToolsMode: 'floating' }
    case 'load_excel_settings':
      return {
        templatePath: '',
        prompt: '',
        outputDirectory: '',
        filenameTemplate: '{start_date}_to_{end_date}',
      }
    case 'load_database_settings':
      return { ...DEFAULT_DATABASE_SETTINGS }
    case 'load_ui_preferences':
      return initialLayout
    default:
      return undefined
  }
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('module-board') ? 1200 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('module-board') ? 800 : 0
  })
})

beforeEach(() => {
  localStorage.removeItem(promptStyleKey('summary'))
  localStorage.removeItem(promptStyleKey('excel-content'))
  localStorage.removeItem(promptStyleKey('excel-fill'))
  invoke.mockReset()
  pickDirectory.mockReset()
  pickDirectory.mockResolvedValue(null)
  invoke.mockImplementation(async (command: string) => commandResult(command))
})

async function openDemoWorkspace() {
  const wrapper = mount(App, { attachTo: document.body, global: { stubs: { teleport: true } } })
  await flushPromises()
  return wrapper
}

function panel(wrapper: VueWrapper, id: string) {
  return wrapper.get(`.module-panel[data-module-id="${id}"]`)
}

/** 模块设置现在从模块标题栏的齿轮按钮打开，不再占用全局设置页分类。 */
async function openModuleSettings(wrapper: VueWrapper, id: string) {
  await panel(wrapper, id).get('.module-settings-button').trigger('click')
  await flushPromises()
  await flushPromises()
}

async function addModule(wrapper: VueWrapper, label: string) {
  await wrapper.get(`.app-rail [aria-label="${label}"]`).trigger('click')
  await flushPromises()
}

async function openSummaryTool(wrapper: VueWrapper, label: string) {
  await panel(wrapper, 'summary').get('.module-tools-button').trigger('click')
  await flushPromises()
  const item = wrapper
    .get('.module-tools-menu')
    .findAll('.module-tools-option')
    .find((button) => button.text() === label)
  expect(item, `总结功能菜单应包含「${label}」`).toBeDefined()
  await item!.trigger('click')
  await flushPromises()
}

describe('additional local AI integrations', () => {
  it('adds a detected Cursor CLI, fetches its models and keeps a desktop-only Grok Bot out of saved providers', async () => {
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'detect_ai_clis')
        return [
          { kind: 'cursor', name: 'Cursor', executable: '/tools/cursor-agent', version: 'test', cliAvailable: true },
          {
            kind: 'grok',
            name: 'Grok Bot',
            executable: '',
            version: '0.78.1',
            cliAvailable: false,
            appPath: '/Applications/Grok Bot.app',
            message: '已安装桌面应用；自动调用需另行安装并登录 Grok Build CLI。',
          },
        ]
      if (command === 'list_cli_models') return [{ id: 'composer-2', name: 'Composer 2' }]
      if (command === 'save_app_settings') return args!.settings
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-controls="settings-panel-ai"]').trigger('click')
      await wrapper.get('#settings-panel-ai .settings-section-heading button').trigger('click')
      await flushPromises()
      const rows = wrapper.findAll('.detected-row')
      expect(rows).toHaveLength(2)
      expect(rows[1]!.get('button').attributes('disabled')).toBeDefined()
      expect(rows[1]!.text()).toContain('Grok Build CLI')
      await rows[0]!.get('button').trigger('click')
      const picker = wrapper.getComponent(CliModelPicker)
      await picker.get('button').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('list_cli_models', { kind: 'cursor', executable: '/tools/cursor-agent' })
      picker.getComponent(AppSelect).vm.$emit('update:modelValue', 'composer-2')
      await wrapper.get('input[name="default-ai"]').setValue(true)
      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      const saved = invoke.mock.calls.find(([command]) => command === 'save_app_settings')![1].settings as AppSettings
      expect(saved.ai.providers).toHaveLength(1)
      expect(saved.ai.providers[0]).toMatchObject({
        kind: 'cursor',
        executable: '/tools/cursor-agent',
        model: 'composer-2',
      })
      expect(saved.ai.defaultProviderId).toBe(saved.ai.providers[0]!.id)
    } finally {
      wrapper.unmount()
    }
  })

  it('detects a bundled Codex desktop client without standalone CLI and launches it on demand', async () => {
    invoke.mockImplementation(async (command, args) => {
      if (command === 'detect_ai_clis')
        return [
          {
            kind: 'codex',
            name: 'Codex（ChatGPT 客户端）',
            executable: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
            version: 'codex-cli 0.171.0',
            cliAvailable: true,
            appPath: '/Applications/ChatGPT.app',
            message: '已识别桌面客户端内置 Codex 引擎，无需单独安装 CLI，可直接复用客户端登录状态。',
          },
        ]
      if (command === 'open_ai_client_app') return undefined
      if (command === 'save_app_settings') return args!.settings
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-controls="settings-panel-ai"]').trigger('click')
      await wrapper.get('#settings-panel-ai .settings-section-heading button').trigger('click')
      await flushPromises()
      const row = wrapper.get('.detected-row')
      expect(row.text()).toContain('桌面客户端')
      expect(row.text()).toContain('Codex（ChatGPT 客户端）')
      await row.get('button').trigger('click')
      expect(wrapper.get('.provider-card').text()).toContain('桌面客户端内置')
      const buttons = row.findAll('button')
      expect(buttons).toHaveLength(2)
      await buttons[1]!.trigger('click')
      expect(invoke).toHaveBeenCalledWith('open_ai_client_app', { target: '/Applications/ChatGPT.app' })
    } finally {
      wrapper.unmount()
    }
  })

  it('allows manually adding Cursor and Grok CLI paths when detection cannot find them', async () => {
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) =>
      command === 'save_app_settings' ? args!.settings : commandResult(command),
    )
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-controls="settings-panel-ai"]').trigger('click')
      const select = wrapper.findAllComponents(AppSelect).find((item) => item.props('id') === 'ai-preset')!
      for (const kind of ['cursor', 'grok']) {
        select.vm.$emit('update:modelValue', kind)
        await flushPromises()
        await wrapper.get('.custom-ai-add > button').trigger('click')
        const card = wrapper.findAll('.provider-card').at(-1)!
        await card
          .findAll('label')
          .find((label) => label.text().startsWith('CLI 路径'))!
          .get('input')
          .setValue(`/tools/${kind}`)
      }
      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      const saved = invoke.mock.calls.find(([command]) => command === 'save_app_settings')![1].settings as AppSettings
      expect(saved.ai.providers.map(({ kind, executable }) => ({ kind, executable }))).toEqual([
        { kind: 'cursor', executable: '/tools/cursor' },
        { kind: 'grok', executable: '/tools/grok' },
      ])
    } finally {
      wrapper.unmount()
    }
  })
})

async function replaceJournalText(wrapper: VueWrapper, content: string) {
  const input = wrapper.get<HTMLTextAreaElement>('.markdown-editor')
  input.element.focus()
  await input.setValue(content)
  await flushPromises()
}

describe('previous journal integration', () => {
  it.each(['md', 'txt'] as const)(
    'confirms, autosaves and undoes previous content in TXT despite a legacy %s default',
    async (legacyFormat) => {
      const format = 'txt'
      const date = dayjs().format('YYYYMMDD')
      const previous: Document = {
        date: dayjs().subtract(3, 'day').format('YYYYMMDD'),
        filename: 'previous.md',
        format: 'md',
        content: '# 上次工作\n\n- 完成接口联调\n',
        revision: 'old',
      }
      let saved: Document | null = null
      invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
        if (command === 'load_database_settings') return { ...DEFAULT_DATABASE_SETTINGS, defaultFormat: legacyFormat }
        if (command === 'list_entries') return saved ? [previous, saved] : [previous]
        if (command === 'read_entry') return previous
        if (command === 'create_entry' || command === 'save_entry') {
          saved = { date, filename: `${date}.${format}`, format, content: args!.content as string, revision: 'saved' }
          return saved
        }
        return commandResult(command)
      })
      const wrapper = await openDemoWorkspace()
      try {
        const editor = wrapper.getComponent(JournalEditor)
        expect(editor.props('document')?.format).toBe(format)
        await wrapper.get('.editor-body-tools .previous-journal-trigger').trigger('click')
        await flushPromises()
        expect(editor.props('content')).toBe('')
        expect(invoke.mock.calls.some(([command]) => command === 'create_entry')).toBe(false)
        const confirm = wrapper
          .get('.previous-journal-popover')
          .findAll('button')
          .find((button) => button.text() === '确认带入')!
        await confirm.trigger('click')
        await flushPromises()
        expect(editor.props('content')).toBe(previous.content)
        expect(editor.props('canUndo')).toBe(true)
        // Wait for the normal debounce, rather than forcing a manual save.
        await vi.waitFor(
          () => expect(invoke).toHaveBeenCalledWith('create_entry', { date, format, content: previous.content }),
          { timeout: 2000 },
        )
        await flushPromises()
        expect(editor.props('dirty')).toBe(false)
        editor.vm.$emit('undo')
        await flushPromises()
        expect(editor.props('content')).toBe('')
        expect(editor.props('canRedo')).toBe(true)
        editor.vm.$emit('save')
        await flushPromises()
        expect(invoke).toHaveBeenCalledWith('save_entry', { date, content: '', expectedRevision: 'saved', format })
        expect(invoke.mock.calls.some(([command]) => command === 'switch_entry_format')).toBe(false)
      } finally {
        wrapper.unmount()
      }
    },
  )
})

describe('Git journal integration', () => {
  it('opens the multi-repository workbench by default and appends only the explicitly selected commits', async () => {
    const date = dayjs().format('YYYYMMDD')
    const entry = { date, filename: `${date}.txt`, format: 'txt', content: '已有会议记录', revision: 'v1' }
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'load_git_settings')
        return {
          executable: 'git',
          includeMerges: false,
          repositories: [
            { id: 'one', name: '前端项目', path: '/tmp/frontend', author: '', branch: '' },
            { id: 'two', name: '服务项目', path: '/tmp/backend', author: '', branch: '' },
          ],
        }
      if (command === 'list_entries') return [entry]
      if (command === 'read_entry') return entry
      if (command === 'save_entry') return { ...entry, content: args!.content, revision: 'v2' }
      if (command === 'read_git_repository')
        return {
          root: `/tmp/${args!.repositoryId}`,
          branch: 'main',
          detached: false,
          upstream: null,
          ahead: 0,
          behind: 0,
          files: [],
          branches: [],
          stashes: [],
          remotes: [],
        }
      if (command === 'read_git_history')
        return {
          commits: ['selected', 'excluded'].map((hash) => ({
            hash,
            parents: [],
            author: '开发者',
            email: 'dev@example.test',
            committedAt: dayjs().toISOString(),
            message: `${args!.repositoryId} ${hash} 工作`,
            refs: '',
          })),
          hasMore: false,
        }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="Git"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('.git-views').exists()).toBe(false)
      expect(wrapper.get('.git-module').text()).not.toContain('提交日报')
      await wrapper
        .findAll('.workbench-tabs button')
        .find((item) => item.text() === '提交历史')!
        .trigger('click')
      await flushPromises()
      await wrapper.get('[aria-label="选择提交 selected"]').setValue(true)
      await wrapper.get('[aria-label="切换到仓库 服务项目"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-label="选择提交 selected"]').setValue(true)
      await wrapper
        .findAll('.commit-selection-bar button')
        .find((item) => item.text() === '获取提交信息')!
        .trigger('click')
      await wrapper
        .findAll('.collection-modes button')
        .find((item) => item.text() === '工作记录')!
        .trigger('click')
      expect(invoke.mock.calls.some(([command]) => command === 'save_entry')).toBe(false)
      await wrapper
        .findAll('.collection-actions button')
        .find((item) => item.text() === '追加工作记录到日报')!
        .trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith(
        'save_entry',
        expect.objectContaining({
          date,
          content: '已有会议记录\n\n前端项目\n1、one selected 工作\n\n服务项目\n1、two selected 工作',
          expectedRevision: 'v1',
        }),
      )
      expect(
        invoke.mock.calls.some(([command]) => command === 'read_git_daily_log' || command === 'git_repository_action'),
      ).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('shows the conflicting repository names and keeps the draft when duplicate identity validation rejects a save', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'save_app_settings')
        throw new Error('仓库“项目克隆”与“项目仓库”指向同一 Git 仓库，不能重复添加，请只保留一个')
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, 'Git')
      await openModuleSettings(wrapper, 'git')
      const dialog = wrapper.get('.module-settings-dialog')
      expect(dialog.text()).toContain('Git 设置')
      for (const [name, path] of [
        ['项目仓库', '/tmp/project'],
        ['项目克隆', '/tmp/clone'],
      ]) {
        await dialog.get('.git-repositories-heading button').trigger('click')
        const fields = dialog.findAll('.git-repository-form').at(-1)!.findAll('input')
        await fields[0]!.setValue(name)
        await fields[1]!.setValue(path)
      }
      await dialog.get('.module-settings-save').trigger('click')
      await flushPromises()
      await flushPromises()
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(true)
      expect(
        wrapper.findAll('.app-message').some((m) => m.text().includes('仓库“项目克隆”与“项目仓库”指向同一 Git 仓库')),
      ).toBe(true)
      expect(wrapper.findAll('.git-repository-form')).toHaveLength(2)
      expect(invoke.mock.calls.filter(([command]) => command === 'save_app_settings')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('saves Git configuration in the unified settings transaction and applies it to the module', async () => {
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) =>
      command === 'save_app_settings' ? args!.settings : commandResult(command),
    )
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, 'Git')
      await openModuleSettings(wrapper, 'git')
      const dialog = wrapper.get('.module-settings-dialog')
      await dialog.get('.git-repositories-heading button').trigger('click')
      const fields = dialog.findAll('.git-repository-form input')
      await fields[0]!.setValue('项目仓库')
      await fields[1]!.setValue('/tmp/project')
      expect(invoke.mock.calls.some(([command]) => command === 'save_app_settings')).toBe(false)
      await dialog.get('.module-settings-save').trigger('click')
      await flushPromises()
      await flushPromises()
      const saves = invoke.mock.calls.filter(([command]) => command === 'save_app_settings')
      expect(saves).toHaveLength(1)
      expect(saves[0]![1]).toMatchObject({
        settings: {
          git: {
            executable: 'git',
            includeMerges: false,
            repositories: [{ name: '项目仓库', path: '/tmp/project', author: '', branch: '' }],
          },
        },
      })
      // 保存成功后模块设置弹窗关闭，但 Git 模块保持打开并立即使用新配置。
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(false)
      expect(wrapper.find('.git-module').exists()).toBe(true)
      expect(wrapper.find('.git-workbench').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })
})

function savedPreferences() {
  const calls = invoke.mock.calls.filter(([command]) => command === 'save_ui_preferences')
  expect(calls.length).toBeGreaterThan(0)
  return calls.at(-1)![1]!.preferences as {
    layout: Parameters<typeof flattenLayout>[0]
    skin: string
  }
}

function savedIds() {
  return flattenLayout(savedPreferences().layout).map((item) => item.id)
}

describe('modular home integration', () => {
  it('saves summary style edits locally and cancels a confirmation while AI settings are still loading', async () => {
    const date = dayjs().format('YYYYMMDD')
    const aiSettings = {
      providers: [
        {
          id: 'ai',
          name: '默认 AI',
          kind: 'http',
          model: 'example',
          executable: '',
          baseUrl: 'https://example.test',
          apiKey: '',
        },
      ],
      defaultProviderId: 'ai',
      generationPreference: '',
      summaryPrompt: '设置中的总结规则',
    }
    let delayLoad = false
    let finishLoad!: (value: typeof aiSettings) => void
    invoke.mockImplementation(async (command: string) => {
      if (command === 'load_ai_settings')
        return delayLoad
          ? new Promise((resolve) => {
              finishLoad = resolve
            })
          : aiSettings
      if (command === 'list_entries') return [{ date, filename: `${date}.md`, format: 'md' }]
      if (command === 'read_entry')
        return { date, filename: `${date}.md`, format: 'md', content: '完成项目任务', revision: 'v1' }
      if (command === 'summarize_entries') return '## 项目成果\n\n完成任务'
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="总结"]').trigger('click')
      await flushPromises()
      await wrapper.get('.summary-run-button').trigger('click')
      expect(wrapper.get<HTMLTextAreaElement>('#summary-session-prompt').element.value).toBe(aiSettings.summaryPrompt)
      await wrapper.get('#summary-session-prompt').setValue('仅本次按项目总结')
      delayLoad = true
      await wrapper.get('.summary-start-generation').trigger('click')
      await flushPromises()
      await wrapper.get('#summary-generation-dialog [aria-label="关闭 AI 总结"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('.summary-close-popover[data-anchor="header"]').exists()).toBe(true)
      await wrapper.get('.summary-close-confirm-ok').trigger('click')
      await flushPromises()
      finishLoad(aiSettings)
      await flushPromises()
      expect(invoke.mock.calls.some(([command]) => command === 'summarize_entries')).toBe(false)
      delayLoad = false
      await wrapper.get('.summary-run-button').trigger('click')
      expect(wrapper.get<HTMLTextAreaElement>('#summary-session-prompt').element.value).toBe('仅本次按项目总结')
      await wrapper.get('#summary-session-prompt').setValue('本次突出交付成果')
      await wrapper.get('.summary-start-generation').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('summarize_entries', {
        content: expect.stringContaining('完成项目任务'),
        requestId: expect.any(String),
        prompt: '本次突出交付成果',
        onChunk: expect.any(Object),
      })
      expect(wrapper.get('.summary-generation-result').text()).toContain('完成任务')
      await wrapper.get('#summary-generation-dialog [aria-label="关闭 AI 总结"]').trigger('click')
      await wrapper.get('.summary-close-confirm-ok').trigger('click')
      await flushPromises()
      expect(invoke.mock.calls.some(([command]) => command === 'save_summary')).toBe(false)
      expect(wrapper.get<HTMLTextAreaElement>('.summary-editor-input').element.value).toContain('完成项目任务')
      expect(invoke.mock.calls.some(([command]) => command === 'save_workspace_settings')).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('supports per-session AI provider selection and AI settings shortcut in Summary generation', async () => {
    const date = dayjs().format('YYYYMMDD')
    const aiSettings = {
      providers: [
        {
          id: 'ai',
          name: '默认 AI',
          kind: 'http',
          model: 'gpt-4.1',
          executable: '',
          baseUrl: 'https://example.test',
          apiKey: '',
        },
        {
          id: 'alt',
          name: '备用 AI',
          kind: 'http',
          model: 'gpt-4.1-mini',
          executable: '',
          baseUrl: 'https://example.test',
          apiKey: '',
        },
      ],
      defaultProviderId: 'ai',
      generationPreference: '',
      summaryPrompt: '设置中的总结规则',
    }
    invoke.mockImplementation(async (command: string) => {
      if (command === 'load_ai_settings') return aiSettings
      if (command === 'list_entries') return [{ date, filename: `${date}.md`, format: 'md' }]
      if (command === 'read_entry')
        return { date, filename: `${date}.md`, format: 'md', content: '完成项目任务', revision: 'v1' }
      if (command === 'summarize_entries') return '## 备用模型总结\n\n完成关键交付'
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="总结"]').trigger('click')
      await flushPromises()
      await wrapper.get('.summary-run-button').trigger('click')
      await flushPromises()

      const providerSelect = wrapper
        .findAllComponents(AppSelect)
        .find((item) => item.props('id') === 'summary-session-provider')!
      providerSelect.vm.$emit('update:modelValue', 'alt')
      await flushPromises()

      await wrapper.get('.summary-start-generation').trigger('click')
      await flushPromises()

      expect(invoke).toHaveBeenCalledWith('summarize_entries', {
        content: expect.stringContaining('完成项目任务'),
        requestId: expect.any(String),
        prompt: aiSettings.summaryPrompt,
        providerId: 'alt',
        onChunk: expect.any(Object),
      })
      expect(wrapper.get('.summary-generation-result').text()).toContain('完成关键交付')
      expect(invoke.mock.calls.some(([command]) => command === 'save_workspace_settings')).toBe(false)

      await wrapper.get('.summary-edit-generation').trigger('click')
      await flushPromises()
      await wrapper.get('.summary-configure-ai').trigger('click')
      await flushPromises()
      expect(wrapper.find('[aria-controls="settings-panel-ai"]').attributes('aria-current')).toBe('page')
      await wrapper.get('#summary-generation-dialog[open] .dialog-stack-collapsed-close').trigger('click')
      await flushPromises()
      expect(
        wrapper.find('#summary-generation-dialog[open] .summary-close-popover[data-anchor="header"]').exists(),
      ).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps Excel settings and output-directory access in the summary menu without listing or refreshing exports', async () => {
    invoke.mockImplementation(async (command: string, args?: { settings: AppSettings }) => {
      if (command === 'load_appearance_settings') return { scale: 100, moduleToolsMode: 'header' }
      if (command === 'load_excel_settings')
        return { ...(commandResult(command) as AppSettings['excel']), outputDirectory: '/tmp/excel-out' }
      if (command === 'save_app_settings') return args!.settings
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, '总结')
      expect(wrapper.find('.app-rail [aria-label="Excel报告"]').exists()).toBe(false)
      expect(wrapper.find('[data-module-id="excel"]').exists()).toBe(false)
      expect(wrapper.find('.excel-exports').exists()).toBe(false)

      await panel(wrapper, 'summary').get('.module-tools-button').trigger('click')
      await flushPromises()
      const labels = wrapper
        .get('.module-tools-menu')
        .findAll('.module-tools-option')
        .map((item) => item.text())
      expect(labels).toEqual(expect.arrayContaining(['AI 总结', '生成 Excel 报告', '打开输出目录', 'Excel 设置']))
      expect(labels.some((label) => label.includes('刷新已导出报告'))).toBe(false)
      await wrapper
        .get('.module-tools-menu')
        .findAll('.module-tools-option')
        .find((item) => item.text() === '打开输出目录')!
        .trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('open_excel_output_directory')

      await openSummaryTool(wrapper, 'Excel 设置')
      expect(wrapper.get('.module-settings-sidebar-title').text()).toBe('总结设置')
      expect(wrapper.get('.module-settings-nav-item[aria-current="page"]').text()).toContain('Excel 输出')
      await wrapper.get('#excel-output-directory').setValue('/tmp/updated-reports')
      await wrapper.get('.module-settings-save').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('save_app_settings', {
        settings: expect.objectContaining({
          excel: expect.objectContaining({ outputDirectory: '/tmp/updated-reports' }),
        }),
      })
      expect(invoke.mock.calls.some(([command]) => command === 'list_excel_exports')).toBe(false)
      await panel(wrapper, 'summary').get('.module-settings-button').trigger('click')
      await flushPromises()
      expect(wrapper.get('.module-settings-sidebar-title').text()).toBe('总结设置')
      expect(wrapper.find('#summary-prompt').exists()).toBe(false)
      expect(wrapper.find('#excel-output-directory').exists()).toBe(true)
      await wrapper.get('.module-settings-close').trigger('click')
      await flushPromises()

      await openSummaryTool(wrapper, '生成 Excel 报告')
      await wrapper.get('.excel-preview-dialog[open] .excel-configure-excel').trigger('click')
      await flushPromises()
      expect(wrapper.get('.module-settings-sidebar-title').text()).toBe('总结设置')
      expect(wrapper.get('.module-settings-nav-item[aria-current="page"]').text()).toContain('Excel 输出')
      // 从 Excel 生成弹窗跳转设置时，原弹窗收缩为左侧标题条，新设置弹窗在右侧展示。
      expect(wrapper.get('.excel-preview-dialog[open]').attributes('data-dialog-stack-state')).toBe('collapsed')
      expect(wrapper.get('.excel-preview-dialog[open] .dialog-stack-collapsed-title').text()).toContain('Excel')
      expect(wrapper.get('.module-settings-dialog').attributes('data-dialog-stack-state')).toBe('active')
      await wrapper.get('.excel-preview-dialog[open] .dialog-stack-collapsed-close').trigger('click')
      await flushPromises()
      expect(wrapper.find('.excel-preview-dialog[open]').exists()).toBe(false)
      expect(wrapper.get('.module-settings-dialog').attributes('data-dialog-stack-state')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it.each([false, true])(
    'confirms Excel content without changing preferences (preconfigured paths: %s)',
    async (preset) => {
      const configured = {
        templatePath: preset ? '/templates/report.xlsx' : '',
        outputDirectory: preset ? '/tmp/excel-out' : '',
        filenameTemplate: '{start_date}_to_{end_date}',
        contentPrompt: '设置中的内容规则',
        prompt: '设置中的填充规则',
      }
      invoke.mockImplementation(async (command: string) => {
        if (command === 'load_appearance_settings') return { scale: 100, moduleToolsMode: 'header' }
        if (command === 'load_excel_settings') return configured
        if (command === 'load_ai_settings')
          return {
            providers: [
              {
                id: 'ai',
                name: '默认 AI',
                kind: 'http',
                model: 'example',
                executable: '',
                baseUrl: 'https://example.test',
                apiKey: '',
              },
            ],
            defaultProviderId: 'ai',
            generationPreference: '',
            summaryPrompt: '',
          }
        if (command === 'generate_excel_content') return '项目成果：已完成日报中的任务。'
        if (command === 'confirm_excel') return { path: '/tmp/new/report.xlsx', filename: 'report.xlsx', cells: 1 }
        if (command === 'prepare_excel')
          return {
            id: 'temporary-preview',
            templateName: 'report.xlsx',
            outputDirectory: preset ? '/tmp/excel-out' : '',
            start: dayjs().format('YYYYMMDD'),
            end: dayjs().format('YYYYMMDD'),
            cells: [],
            styles: [],
            sheets: [],
          }
        return commandResult(command)
      })
      const wrapper = await openDemoWorkspace()
      try {
        await addModule(wrapper, '总结')
        await openSummaryTool(wrapper, '生成 Excel 报告')
        expect(invoke.mock.calls.some(([command]) => command === 'prepare_excel')).toBe(false)
        await wrapper.get('#excel-session-content-prompt').setValue('本次只提炼项目成果')
        await wrapper.get('.excel-start-generation').trigger('click')
        await flushPromises()
        expect(invoke).toHaveBeenCalledWith('generate_excel_content', {
          dates: [dayjs().format('YYYYMMDD')],
          requestId: expect.any(String),
          prompt: '本次只提炼项目成果',
        })
        expect(invoke.mock.calls.some(([command]) => command === 'prepare_excel')).toBe(false)
        expect(wrapper.get<HTMLTextAreaElement>('#excel-confirmed-content').element.value).toBe(
          '项目成果：已完成日报中的任务。',
        )
        await wrapper.get('#excel-confirmed-content').setValue('用户已确认：完成客户检索和日报导出。')
        await wrapper.get('#excel-session-prompt').setValue('将确认正文写入工作表 B5')
        if (!preset) {
          expect(pickDirectory).not.toHaveBeenCalled()
          pickDirectory.mockResolvedValueOnce(null).mockResolvedValueOnce('/templates/session.xlsx')
          await wrapper.get('.excel-confirm-content').trigger('click')
          await flushPromises()
          expect(invoke.mock.calls.some(([command]) => command === 'prepare_excel')).toBe(false)
          expect(wrapper.get<HTMLTextAreaElement>('#excel-confirmed-content').element.value).toContain('用户已确认')
        }
        await wrapper.get('.excel-confirm-content').trigger('click')
        await flushPromises()
        expect(invoke).toHaveBeenCalledWith('prepare_excel', {
          dates: [dayjs().format('YYYYMMDD')],
          requestId: expect.any(String),
          prompt: '将确认正文写入工作表 B5',
          content: '用户已确认：完成客户检索和日报导出。',
          ...(!preset ? { templatePath: '/templates/session.xlsx' } : {}),
        })
        expect(invoke.mock.calls.filter(([command]) => command === 'generate_excel_content')).toHaveLength(1)
        expect(invoke.mock.calls.some(([command]) => command === 'confirm_excel')).toBe(false)
        expect(invoke.mock.calls.some(([command]) => command === 'save_app_settings')).toBe(false)
        if (preset) {
          await wrapper.get('.excel-preview-dialog[open] [aria-label="关闭 Excel报告"]').trigger('click')
          await wrapper.get('.excel-preview-dialog .summary-close-confirm-ok').trigger('click')
        } else {
          const confirm = wrapper.get('.excel-preview-actions md-filled-button')
          pickDirectory.mockResolvedValueOnce(null).mockResolvedValueOnce('/tmp/new')
          await confirm.trigger('click')
          await flushPromises()
          expect(invoke.mock.calls.some(([command]) => command === 'confirm_excel')).toBe(false)
          await confirm.trigger('click')
          await flushPromises()
          expect(invoke).toHaveBeenCalledWith('confirm_excel', {
            previewId: 'temporary-preview',
            outputDirectory: '/tmp/new',
          })
          expect(invoke.mock.calls.some(([command]) => command === 'save_app_settings')).toBe(false)
          await openSummaryTool(wrapper, '打开输出目录')
          expect(invoke).toHaveBeenCalledWith('open_excel_output_directory', { outputDirectory: '/tmp/new' })
        }
        await flushPromises()
        await openSummaryTool(wrapper, '生成 Excel 报告')
        expect(wrapper.get<HTMLTextAreaElement>('#excel-session-content-prompt').element.value).toBe(
          '本次只提炼项目成果',
        )
      } finally {
        localStorage.removeItem('work-report.excel-recent-templates')
        wrapper.unmount()
      }
    },
  )

  it('supports session AI/template quick selection, template picking and settings shortcuts in Excel generation', async () => {
    localStorage.removeItem('work-report.excel-recent-templates')
    const configured = {
      templatePath: '/templates/weekly.xlsx',
      contentPrompt: '设置中的内容规则',
      prompt: '设置中的填充规则',
      outputDirectory: '/tmp/excel-out',
      filenameTemplate: '{start_date}_to_{end_date}',
    }
    invoke.mockImplementation(async (command: string) => {
      if (command === 'load_appearance_settings') return { scale: 100, moduleToolsMode: 'header' }
      if (command === 'load_excel_settings') return configured
      if (command === 'load_ai_settings')
        return {
          providers: [
            {
              id: 'ai',
              name: '默认 AI',
              kind: 'http',
              model: 'gpt-4.1',
              executable: '',
              baseUrl: 'https://example.test',
              apiKey: '',
            },
            {
              id: 'alt',
              name: '备用 AI',
              kind: 'http',
              model: 'gpt-4.1-mini',
              executable: '',
              baseUrl: 'https://example.test',
              apiKey: '',
            },
          ],
          defaultProviderId: 'ai',
          generationPreference: '',
          summaryPrompt: '',
        }
      if (command === 'generate_excel_content') return '已整理项目周报成果。'
      if (command === 'prepare_excel')
        return {
          id: 'override-preview',
          templateName: 'monthly.xlsx',
          outputDirectory: '/tmp/excel-out',
          start: dayjs().format('YYYYMMDD'),
          end: dayjs().format('YYYYMMDD'),
          cells: [],
          styles: [],
          sheets: [],
        }
      return commandResult(command)
    })
    pickDirectory.mockResolvedValueOnce('/templates/monthly.xlsx')
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, '总结')
      await openSummaryTool(wrapper, '生成 Excel 报告')
      await flushPromises()

      const providerSelect = wrapper
        .findAllComponents(AppSelect)
        .find((item) => item.props('id') === 'excel-session-provider')!
      providerSelect.vm.$emit('update:modelValue', 'alt')
      await flushPromises()

      await wrapper.get('.excel-pick-template').trigger('click')
      await flushPromises()
      const templateSelect = wrapper
        .findAllComponents(AppSelect)
        .find((item) => item.props('id') === 'excel-session-template')!
      expect(templateSelect.props('modelValue')).toBe('/templates/monthly.xlsx')
      expect(
        (templateSelect.props('options') as Array<{ value: string; label: string }>).map((item) => item.label),
      ).toContain('monthly.xlsx')

      await wrapper.get('.excel-start-generation').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('generate_excel_content', {
        dates: [dayjs().format('YYYYMMDD')],
        requestId: expect.any(String),
        prompt: configured.contentPrompt,
        providerId: 'alt',
        templatePath: '/templates/monthly.xlsx',
      })

      await wrapper.get('.excel-confirm-content').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('prepare_excel', {
        dates: [dayjs().format('YYYYMMDD')],
        requestId: expect.any(String),
        prompt: configured.prompt,
        content: '已整理项目周报成果。',
        providerId: 'alt',
        templatePath: '/templates/monthly.xlsx',
      })
      expect(invoke.mock.calls.some(([command]) => command === 'save_app_settings')).toBe(false)

      await wrapper.get('.excel-preview-dialog .excel-preview-actions .text-action').trigger('click')
      await flushPromises()
      await wrapper.get('.excel-edit-content').trigger('click')
      await flushPromises()
      await wrapper.get('.excel-configure-ai').trigger('click')
      await flushPromises()
      expect(wrapper.find('[aria-controls="settings-panel-ai"]').attributes('aria-current')).toBe('page')
    } finally {
      localStorage.removeItem('work-report.excel-recent-templates')
      wrapper.unmount()
    }
  })

  it('does not start content generation after closing the Excel dialog while the journal save is still pending', async () => {
    const date = dayjs().format('YYYYMMDD')
    const entry = { date, filename: `${date}.txt`, format: 'txt', content: '原始日报', revision: 'v1' }
    let finishSave!: (value: typeof entry) => void
    invoke.mockImplementation(async (command: string) => {
      if (command === 'list_entries') return [entry]
      if (command === 'read_entry') return entry
      if (command === 'save_entry')
        return new Promise<typeof entry>((resolve) => {
          finishSave = resolve
        })
      if (command === 'load_appearance_settings') return { scale: 100, moduleToolsMode: 'header' }
      if (command === 'load_excel_settings')
        return {
          templatePath: '/templates/report.xlsx',
          outputDirectory: '/tmp/excel-out',
          filenameTemplate: '{start_date}_to_{end_date}',
          contentPrompt: '归纳项目成果',
          prompt: '写入 B5',
        }
      if (command === 'load_ai_settings')
        return {
          providers: [
            {
              id: 'ai',
              name: '默认 AI',
              kind: 'http',
              model: 'example',
              executable: '',
              baseUrl: 'https://example.test',
              apiKey: '',
            },
          ],
          defaultProviderId: 'ai',
          generationPreference: '',
          summaryPrompt: '',
        }
      if (command === 'generate_excel_content') return '不应生成的内容'
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, '总结')
      wrapper.getComponent(JournalEditor).vm.$emit('edit', '尚未保存的新日报内容')
      await openSummaryTool(wrapper, '生成 Excel 报告')
      await wrapper.get('.excel-start-generation').trigger('click')
      await flushPromises()
      expect(finishSave).toBeTypeOf('function')
      expect(invoke.mock.calls.some(([command]) => command === 'generate_excel_content')).toBe(false)

      await wrapper.get('.excel-preview-dialog[open] [aria-label="关闭 Excel报告"]').trigger('click')
      expect(wrapper.get('.excel-preview-dialog[open] .summary-close-popover').text()).toContain('停止生成内容并关闭')
      await wrapper.get('.excel-preview-dialog[open] .summary-close-confirm-ok').trigger('click')
      finishSave({ ...entry, content: '尚未保存的新日报内容', revision: 'v2' })
      await flushPromises()
      expect(invoke.mock.calls.some(([command]) => command === 'generate_excel_content')).toBe(false)
      expect(invoke.mock.calls.some(([command]) => command === 'prepare_excel')).toBe(false)
      expect(wrapper.get('.excel-preview-dialog').attributes('open')).toBeUndefined()
    } finally {
      wrapper.unmount()
    }
  })

  it('exports a summary with the complete selected range, including empty boundary days', async () => {
    const start = dayjs().startOf('month').date(10)
    const middle = start.add(1, 'day')
    const end = start.add(2, 'day')
    const date = middle.format('YYYYMMDD')
    const entry = { date, filename: `${date}.md`, format: 'md' }
    saveDialog.mockResolvedValueOnce('/tmp/总结_export.txt')
    invoke.mockImplementation(async (command: string) => {
      if (command === 'list_entries') return [entry]
      if (command === 'read_entry') return { ...entry, content: '完成范围内的任务', revision: 'v1' }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="总结"]').trigger('click')
      await flushPromises()
      const day = (value: ReturnType<typeof dayjs>) =>
        wrapper.get(`.calendar-panel .day-cell[aria-label^="${value.format('YYYY年M月D日 ')}"]`)
      await day(start).trigger('pointerdown', { button: 0 })
      await day(end).trigger('pointerenter')
      window.dispatchEvent(new Event('pointerup'))
      await flushPromises()
      expect(wrapper.get<HTMLTextAreaElement>('.summary-module .summary-editor-input').element.value).toContain(
        '完成范围内的任务',
      )
      expect(wrapper.get('.summary-module .summary-export-icon').attributes('disabled')).toBeUndefined()
      wrapper.getComponent(AiSummaryDialog).vm.$emit('export', 'txt')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('export_text_file', {
        path: '/tmp/总结_export.txt',
        content: expect.stringContaining('完成范围内的任务'),
      })
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['calendar', 'overview'] as const)(
    'keeps the last clicked module %s active after a delayed calendar selection',
    async (lastClicked) => {
      const today = dayjs()
      const target = today.startOf('month').date(today.date() === 5 ? 6 : 5)
      const makeDocument = (date: ReturnType<typeof dayjs>) => ({
        date: date.format('YYYYMMDD'),
        filename: `${date.format('YYYYMMDD')}.md`,
        format: 'md',
        content: `日报 ${date.format('YYYYMMDD')}`,
        revision: date.format('YYYYMMDD'),
      })
      const currentDocument = makeDocument(today)
      const targetDocument = makeDocument(target)
      let completeRead!: (document: typeof targetDocument) => void
      const nextRead = new Promise<typeof targetDocument>((resolve) => {
        completeRead = resolve
      })
      invoke.mockImplementation(async (command: string, args?: { date?: string }) => {
        if (command === 'list_entries') return [currentDocument, targetDocument]
        if (command === 'read_entry') return args?.date === targetDocument.date ? nextRead : currentDocument
        return commandResult(command)
      })
      const wrapper = await openDemoWorkspace()
      const activeIds = () =>
        wrapper.findAll('.module-panel.is-active').map((panel) => panel.attributes('data-module-id'))
      try {
        expect(activeIds()).toEqual(['editor'])
        if (lastClicked === 'overview') {
          await wrapper.get('.app-rail [aria-label="数据概览"]').trigger('click')
          await flushPromises()
        }
        wrapper.get<HTMLElement>('.markdown-editor').element.focus()
        await wrapper.vm.$nextTick()
        expect(activeIds()).toEqual(['editor'])
        const day = wrapper.get<HTMLButtonElement>(
          `.calendar-panel .day-cell[aria-label^="${target.format('YYYY年M月D日 ')}"]`,
        )
        await day.trigger('pointerdown', { button: 0 })
        expect(activeIds()).toEqual(['calendar'])
        day.element.focus()
        await wrapper.vm.$nextTick()
        expect(activeIds()).toEqual(['calendar'])
        window.dispatchEvent(new Event('pointerup'))
        await day.trigger('click')
        await flushPromises()
        expect(invoke).toHaveBeenCalledWith('read_entry', { date: targetDocument.date, format: 'txt' })
        expect(wrapper.get<HTMLTextAreaElement>('.markdown-editor').element.disabled).toBe(true)
        expect(activeIds()).toEqual(['calendar'])

        if (lastClicked === 'overview') {
          const overview = wrapper.get('[data-module-id="overview"]')
          await overview.get('.module-panel-header').trigger('pointerdown', { button: 0 })
          overview.get<HTMLButtonElement>('.module-maximize-button').element.focus()
          await wrapper.vm.$nextTick()
          expect(activeIds()).toEqual(['overview'])
        }

        completeRead(targetDocument)
        await flushPromises()
        const editor = wrapper.get<HTMLTextAreaElement>('.markdown-editor').element
        expect(editor.value).toBe(targetDocument.content)
        expect(document.activeElement).not.toBe(editor)
        expect(activeIds()).toEqual([lastClicked])

        await wrapper.get('.markdown-editor').trigger('pointerdown', { button: 0 })
        editor.focus()
        await wrapper.vm.$nextTick()
        expect(document.activeElement).toBe(editor)
        expect(activeIds()).toEqual(['editor'])
      } finally {
        completeRead(targetDocument)
        wrapper.unmount()
      }
    },
  )

  it.each(['current', 'missing'] as const)('keeps calendar navigation active for a %s report', async (kind) => {
    const today = dayjs()
    const target = kind === 'current' ? today : today.startOf('month').date(today.date() === 5 ? 6 : 5)
    const wrapper = await openDemoWorkspace()
    try {
      const editor = wrapper.get<HTMLTextAreaElement>('.markdown-editor').element
      editor.focus()
      await wrapper.vm.$nextTick()
      const day = wrapper.get<HTMLButtonElement>(
        `.calendar-panel .day-cell[aria-label^="${target.format('YYYY年M月D日 ')}"]`,
      )
      day.element.focus()
      await day.trigger('click')
      await flushPromises()

      expect(wrapper.get('.module-panel.is-active').attributes('data-module-id')).toBe('calendar')
      expect(document.activeElement).not.toBe(editor)
      expect(invoke.mock.calls.some(([command]) => command === 'create_entry')).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('opens a legacy Markdown journal as literal TXT and saves edits without a format or preview control', async () => {
    const date = dayjs().format('YYYYMMDD')
    const legacy = { date, filename: `${date}.md`, format: 'md', content: '# 原始标题\n\n**保留原文**', revision: '1' }
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'list_entries') return [legacy]
      if (command === 'read_entry') return legacy
      if (command === 'save_entry') return { ...legacy, content: args!.content, revision: '2' }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      const journal = wrapper.get('[data-module-id="editor"]')
      const input = journal.get<HTMLTextAreaElement>('textarea.markdown-editor')
      expect(input.element.value).toBe(legacy.content)
      expect(wrapper.getComponent(JournalEditor).props('document')).toMatchObject({
        format: 'txt',
        filename: `${date}.txt`,
      })
      expect(journal.find('.format-toggle').exists()).toBe(false)
      expect(journal.find('.journal-split-toggle').exists()).toBe(false)
      expect(journal.find('.format-actions').exists()).toBe(false)
      expect(journal.find('.markdown-preview').exists()).toBe(false)
      await input.setValue('# 原始标题\n\n**保留原文**\n新增正文')
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenCalledWith('save_entry', {
          date,
          format: 'txt',
          content: '# 原始标题\n\n**保留原文**\n新增正文',
          expectedRevision: '1',
          automatic: true,
        }),
      )
    } finally {
      wrapper.unmount()
    }
  })

  it.each([true, false])(
    'merges old standalone previews into one journal when an editor exists=%s',
    async (editorExists) => {
      invoke.mockImplementation(async (command: string) =>
        command === 'load_ui_preferences'
          ? {
              layout: {
                type: 'split',
                direction: 'row',
                ratio: 0.5,
                first: leaf('editor-9'),
                second: editorExists ? initialLayout.layout : leaf('calendar'),
              },
            }
          : commandResult(command),
      )
      const wrapper = await openDemoWorkspace()
      try {
        expect(wrapper.findAll('.module-panel')).toHaveLength(2)
        expect(wrapper.find('[data-module-id="editor-9"]').exists()).toBe(false)
        expect(wrapper.get('[data-module-id="editor"] .markdown-editor').isVisible()).toBe(true)
        expect(wrapper.find('.app-rail [aria-label="日报预览"]').exists()).toBe(false)
        expect(wrapper.find('[data-module-id="editor"] .format-toggle').exists()).toBe(false)
        expect(wrapper.find('[data-module-id="editor"] .journal-split-toggle').exists()).toBe(false)
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('shows selected journal ranges as literal text without a rendered split pane', async () => {
    const current = dayjs()
    const first = current.startOf('month').date(current.date() === 5 ? 6 : 5)
    const last = first.add(1, 'day')
    const documents = [
      { date: current.format('YYYYMMDD'), content: '# 当前日期' },
      { date: first.format('YYYYMMDD'), content: '# 另一天的内容' },
    ].map((record) => ({ ...record, filename: `${record.date}.md`, format: 'md', revision: '1' }))
    invoke.mockImplementation(async (command: string, args?: { date: string }) => {
      if (command === 'list_entries') return documents
      if (command === 'read_entry') return documents.find((record) => record.date === args?.date)
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      const start = wrapper.get(`.calendar-panel .day-cell[aria-label^="${first.format('YYYY年M月D日 ')}"]`)
      const end = wrapper.get(`.calendar-panel .day-cell[aria-label^="${last.format('YYYY年M月D日 ')}"]`)
      await start.trigger('pointerdown', { button: 0 })
      await end.trigger('pointerenter')
      window.dispatchEvent(new Event('pointerup'))
      await flushPromises()
      const journal = wrapper.get('[data-module-id="editor"]')
      expect(journal.get('.range-text').text()).toContain('# 另一天的内容')
      expect(journal.find('.range-preview-pane').exists()).toBe(false)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(journal.get('textarea.markdown-editor').isVisible()).toBe(true)
      expect(wrapper.findAll('.module-panel')).toHaveLength(2)
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['missing', 'blank'])('silently disables summary actions for %s journal content', async (kind) => {
    const date = dayjs().format('YYYYMMDD')
    invoke.mockImplementation(async (command: string) => {
      if (kind === 'blank' && command === 'list_entries') return [{ date, filename: `${date}.md`, format: 'md' }]
      if (command === 'read_entry')
        return { date, filename: `${date}.md`, format: 'md', content: ' \n\t ', revision: 'blank' }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    await wrapper.find('.app-rail [aria-label="总结"]').trigger('click')
    await flushPromises()

    const summary = wrapper.find('.summary-module')
    expect(summary.find('.summary-result').text()).toBe('')
    expect(summary.find('.summary-error').exists()).toBe(false)
    expect(wrapper.find('.app-message').exists()).toBe(false)
    const runButton = summary.find('.summary-run-button')
    expect((runButton.element as HTMLButtonElement).disabled).toBe(true)
    await runButton.trigger('click')
    await flushPromises()
    expect(summary.find('.summary-confirm-menu').exists()).toBe(false)
    expect(summary.find('.summary-result').text()).toBe('')
    expect(wrapper.find('.app-message').exists()).toBe(false)
    expect(invoke.mock.calls.some(([command]) => command === 'summarize_entries')).toBe(false)
    wrapper.unmount()
  })

  it('opens the modular home directly after database initialization', async () => {
    const wrapper = mount(App)
    await flushPromises()
    expect(wrapper.find('.module-board').exists()).toBe(true)
    expect(wrapper.find('.workspace-loading').exists()).toBe(false)
    wrapper.unmount()
  })

  it('opens with a non-default persisted module layout', async () => {
    const persisted = {
      // Rust 返回的新载荷同时含 layout 与旧 columns/modules 回填字段，layout 必须优先。
      columns: 2,
      modules: [{ id: 'calendar' }, { id: 'editor' }],
      layout: {
        type: 'split',
        direction: 'column',
        ratio: 0.5,
        first: leaf('editor'),
        second: leaf('calendar'),
      },
      skin: 'default',
    }
    invoke.mockImplementation(async (command: string) =>
      command === 'load_ui_preferences' ? persisted : commandResult(command),
    )
    const wrapper = await openDemoWorkspace()
    expect(wrapper.find('.module-board').exists()).toBe(true)
    expect(wrapper.findAll('.module-panel')).toHaveLength(2)
    // 恢复的是保存的单列顺序，而不是默认的 calendar/editor。
    const titles = wrapper.findAll('.module-panel-title').map((title) => title.text())
    expect(titles).toEqual(['编辑', '日历'])
    expect(wrapper.find('.module-gutter.is-column').exists()).toBe(true)
    expect(wrapper.find('.app-rail [aria-label="布局"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('adds overview and summary while keeping the legacy history and Excel modules out of the rail', async () => {
    const wrapper = await openDemoWorkspace()
    expect(wrapper.find('.app-rail [aria-label="历史记录"]').exists()).toBe(false)
    for (const label of ['数据概览', '总结']) {
      await wrapper.find(`.app-rail [aria-label="${label}"]`).trigger('click')
      await flushPromises()
    }
    expect(wrapper.findAll('.module-panel')).toHaveLength(4)
    expect(savedIds()).toEqual(['calendar', 'editor', 'overview', 'summary'])
    expect(wrapper.find('.history-module').exists()).toBe(false)
    expect(wrapper.find('.overview-module').exists()).toBe(true)
    expect(wrapper.find('.summary-module').exists()).toBe(true)
    expect(wrapper.find('.app-rail [aria-label="Excel报告"]').exists()).toBe(false)
    expect(wrapper.find('.excel-module').exists()).toBe(false)
    expect(wrapper.find('.app-rail [aria-label="总结"]').attributes('aria-pressed')).toBe('true')
    wrapper.unmount()
  })

  it('hides the workspace directory and legacy history rail entries and strips them from persisted layouts', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'load_ui_preferences')
        return {
          skin: 'default',
          layout: {
            type: 'split',
            direction: 'row',
            ratio: 0.5,
            first: leaf('directory'),
            second: { type: 'split', direction: 'row', ratio: 0.5, first: leaf('history'), second: leaf('editor') },
          },
        }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      expect(wrapper.find('.app-rail [aria-label="工作空间目录"]').exists()).toBe(false)
      expect(wrapper.find('.app-rail [aria-label="历史记录"]').exists()).toBe(false)
      expect(wrapper.find('[data-module-id="directory"]').exists()).toBe(false)
      expect(wrapper.find('[data-module-id="history"]').exists()).toBe(false)
      expect(wrapper.find('[data-module-id="editor"]').exists()).toBe(true)
      expect(wrapper.findAll('.module-panel').map((item) => item.attributes('data-module-id'))).toEqual(['editor'])
    } finally {
      wrapper.unmount()
    }
  })

  it('shows summary history header action only for single-date selection, previews history, and preserves replaced summary', async () => {
    const todayStr = dayjs().format('YYYYMMDD')
    const first = dayjs().startOf('month').date(5)
    const last = first.add(2, 'day')
    const storedSummaries = [
      {
        id: 'sum-current',
        startDate: todayStr,
        endDate: todayStr,
        dates: [todayStr],
        mode: 'ai',
        prompt: '当前提示词',
        providerName: 'OpenAI',
        content: '当前正在展示的总结',
        createdAt: 2_000,
        updatedAt: 2_000,
      },
      {
        id: 'sum-older',
        startDate: todayStr,
        endDate: todayStr,
        dates: [todayStr],
        mode: 'ai',
        prompt: '旧提示词',
        providerName: 'Claude',
        content: '早期生成的历史总结内容',
        createdAt: 1_000,
        updatedAt: 1_000,
      },
    ]
    invoke.mockImplementation(async (command: string, args?: { record?: (typeof storedSummaries)[number] }) => {
      if (command === 'list_summaries') return [...storedSummaries].sort((a, b) => b.updatedAt - a.updatedAt)
      if (command === 'save_summary' && args?.record) {
        const idx = storedSummaries.findIndex((item) => item.id === args.record!.id)
        if (idx >= 0) storedSummaries[idx] = args.record
        else storedSummaries.push(args.record)
        return args.record
      }
      if (command === 'get_summary_storage_stats') return { usedBytes: 256, count: storedSummaries.length }
      return commandResult(command)
    })

    const wrapper = await openDemoWorkspace()
    await wrapper.find('.app-rail [aria-label="总结"]').trigger('click')
    await flushPromises()

    const summaryPanel = wrapper.get('[data-module-id="summary"]')
    expect(summaryPanel.find('[data-header-action-id="summary-history"]').exists()).toBe(true)

    // 框选多日后，标题栏历史功能保持可用（查看当前日期区间的历史）
    const cells = wrapper.findAll('.calendar-panel .day-cell')
    const start = cells.find((cell) => cell.attributes('aria-label')?.startsWith(first.format('YYYY年M月D日 ')))!
    const end = cells.find((cell) => cell.attributes('aria-label')?.startsWith(last.format('YYYY年M月D日 ')))!
    await start.trigger('pointerdown', { button: 0 })
    await end.trigger('pointerenter')
    window.dispatchEvent(new Event('pointerup'))
    await flushPromises()
    expect(summaryPanel.find('[data-header-action-id="summary-history"]').exists()).toBe(true)

    // 取消框选回到单日后，打开当前日期区间的历史弹窗
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    const historyBtn = summaryPanel.get('[data-header-action-id="summary-history"]')
    await historyBtn.trigger('click')
    await flushPromises()

    const dialog = document.body.querySelector('.summary-history-dialog')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('早期生成的历史总结内容')
    const items = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.summary-history-item'))
    expect(items).toHaveLength(2)
    items[1]!.click()
    await flushPromises()
    expect(dialog.querySelector('.summary-history-content')?.textContent).toContain('早期生成的历史总结内容')

    const replaceBtn = dialog.querySelector<HTMLElement>('.summary-history-replace-btn')!
    replaceBtn.click()
    await flushPromises()

    expect(storedSummaries).toHaveLength(2)
    expect(storedSummaries.some((item) => item.id === 'sum-current' && item.content === '当前正在展示的总结')).toBe(
      true,
    )
    expect(wrapper.get('.summary-module').text()).toContain('早期生成的历史总结内容')
    wrapper.unmount()
  })

  it.each(['direct', 'ai'])(
    'summarizes a partially populated date range through the %s module action',
    async (mode) => {
      const first = dayjs().startOf('month').date(5)
      const last = first.add(2, 'day')
      const outside = last.add(1, 'day')
      const documents = [
        { date: first.format('YYYYMMDD'), content: '完成选中任务 A' },
        { date: last.format('YYYYMMDD'), content: '完成选中任务 B' },
        { date: outside.format('YYYYMMDD'), content: '未选中内容，不应参与总结' },
      ].map((document) => ({ ...document, filename: `${document.date}.md`, format: 'md', revision: document.date }))
      saveDialog.mockClear()
      const pool: SummaryRecord[] = []
      let failSave = true
      invoke.mockImplementation(async (command: string, args?: { date?: string; record?: SummaryRecord }) => {
        if (command === 'list_summaries') return [...pool]
        if (command === 'save_summary' && args?.record) {
          if (failSave) throw new Error('写入失败')
          pool.push(args.record)
          return args.record
        }
        if (command === 'list_entries')
          return documents.map(({ date, filename, format }) => ({ date, filename, format }))
        if (command === 'read_entry') return documents.find((document) => document.date === args?.date)
        if (command === 'summarize_entries') return '# 框选 AI 总结结果'
        if (command === 'load_ai_settings' && mode === 'ai')
          return {
            providers: [
              {
                id: 'p1',
                name: '测试 AI',
                kind: 'http',
                executable: '',
                model: 'test',
                baseUrl: 'https://example.com/v1',
                apiKey: '',
              },
            ],
            defaultProviderId: 'p1',
            generationPreference: '',
            summaryPrompt: '',
          }
        return commandResult(command)
      })
      const wrapper = await openDemoWorkspace()
      await wrapper.find('.app-rail [aria-label="总结"]').trigger('click')
      await flushPromises()

      const cells = wrapper.findAll('.calendar-panel .day-cell')
      const start = cells.find((cell) => cell.attributes('aria-label')?.startsWith(first.format('YYYY年M月D日 ')))!
      const end = cells.find((cell) => cell.attributes('aria-label')?.startsWith(last.format('YYYY年M月D日 ')))!
      await start.trigger('pointerdown', { button: 0 })
      await end.trigger('pointerenter')
      window.dispatchEvent(new Event('pointerup'))
      await flushPromises()

      const range = wrapper.find('.range-overview')
      expect(range.find('.range-heading').text()).toBe(`${first.format('M 月 D 日')} – ${last.format('D 日')}`)
      expect(range.findAll('button').map((button) => button.attributes('aria-label'))).toEqual(['导出所选日报'])
      expect(range.find('.journal-split-toggle').exists()).toBe(false)
      expect(range.findAll('.range-text')).toHaveLength(2)
      expect(range.find('.editor-text-actions').exists()).toBe(false)
      const summary = wrapper.find('.summary-module')
      if (mode === 'ai') {
        const runButton = summary.find('.summary-run-button')
        expect((runButton.element as HTMLButtonElement).disabled).toBe(false)
        await runButton.trigger('click')
        await wrapper.get('#summary-generation-dialog .summary-start-generation').trigger('click')
      }
      await flushPromises()

      const requests = invoke.mock.calls.filter(([command]) => command === 'summarize_entries')
      if (mode === 'ai') {
        expect(requests).toHaveLength(1)
        expect(requests[0]![1].content).toContain('完成选中任务 A')
        expect(requests[0]![1].content).toContain('完成选中任务 B')
        expect(requests[0]![1].content).not.toContain('未选中内容')
        const saves = () => invoke.mock.calls.filter(([command]) => command === 'save_summary')
        const dialog = () => wrapper.get<HTMLDialogElement>('#summary-generation-dialog')
        const editor = () => summary.get<HTMLTextAreaElement>('.summary-editor-input').element.value
        expect(dialog().get('.summary-generation-result').text()).toContain('框选 AI 总结结果')
        expect(editor()).toContain('完成选中任务 A')
        expect(saves()).toHaveLength(0)
        await dialog().get('.summary-confirm-result').trigger('click')
        await flushPromises()
        expect(dialog().element.open).toBe(true)
        expect(dialog().get('.summary-generation-result').text()).toContain('框选 AI 总结结果')
        expect(pool).toHaveLength(0)
        expect(editor()).toContain('完成选中任务 A')

        failSave = false
        const confirm = dialog().get('.summary-confirm-result')
        await Promise.all([confirm.trigger('click'), confirm.trigger('click')])
        await flushPromises()
        expect(saves()).toHaveLength(2)
        expect(pool).toHaveLength(1)
        expect(pool[0]).toMatchObject({
          dates: [first.format('YYYYMMDD'), last.format('YYYYMMDD')],
          mode: 'ai',
          providerName: '测试 AI',
          content: '# 框选 AI 总结结果',
        })
        expect(dialog().element.open).toBe(false)
        expect(editor()).toContain('框选 AI 总结结果')
        expect(summary.get('.summary-drawer-count').text()).toBe('1')
        expect(saveDialog).not.toHaveBeenCalled()
      } else {
        expect(requests).toHaveLength(0)
        const editedValue = summary.get<HTMLTextAreaElement>('.summary-editor-input').element.value
        expect(editedValue).toContain('完成选中任务 A')
        expect(editedValue).toContain('完成选中任务 B')
        expect(editedValue).not.toContain('未选中内容')
      }
      wrapper.unmount()
    },
  )

  it('keeps settings at the bottom of the rail and returns home on a second click without changes', async () => {
    const wrapper = await openDemoWorkspace()
    await wrapper.find('.app-rail [aria-label="设置"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('.settings-viewport').exists()).toBe(true)
    expect(wrapper.get('.settings-dialog').isVisible()).toBe(true)
    expect(wrapper.get('.settings-dialog').attributes('role')).toBe('dialog')
    expect(wrapper.get('.home').isVisible()).toBe(true)
    expect(wrapper.get('.home').attributes('inert')).toBeDefined()
    expect(wrapper.find('.app-rail').exists()).toBe(true)
    const buttons = wrapper.findAll('.app-rail .rail-button')
    const last = buttons[buttons.length - 1]!
    expect(last.attributes('aria-label')).toBe('设置')
    expect(last.classes()).toContain('is-active')
    expect(last.attributes('title')).toBe('保存设置并返回首页')

    await last.trigger('click')
    await flushPromises()
    expect(last.classes()).not.toContain('is-active')
    expect(wrapper.find('.home').attributes('inert')).toBeUndefined()
    expect(wrapper.find('.settings-viewport').attributes('inert')).toBeDefined()
    expect(wrapper.get('.settings-dialog').isVisible()).toBe(false)
    expect(invoke.mock.calls.some(([command]) => command === 'save_workspace_settings')).toBe(false)
    expect(wrapper.find('.settings-leave-popover').exists()).toBe(false)
    wrapper.unmount()
  })

  it('confirms unsaved settings when closing the maximized window or pressing Escape', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-controls="settings-panel-appearance"]').trigger('click')
      await wrapper.get('#settings-panel-appearance [aria-label="放大字体"]').trigger('click')
      await wrapper.get('[aria-label="关闭设置"]').trigger('click')
      await flushPromises()
      expect(wrapper.getComponent(SettingsDialog).props('closeTarget')).toBe('close')
      expect(wrapper.find('.settings-dialog .settings-leave-popover').exists()).toBe(true)
      expect(wrapper.find('dialog[open]:not(.is-inline)').exists()).toBe(false)
      expect(wrapper.get('.settings-dialog').attributes('data-dialog-stack-state')).toBeUndefined()
      expect(wrapper.get('.settings-dialog').isVisible()).toBe(true)

      await wrapper.get('.settings-leave-popover .summary-close-confirm-cancel').trigger('click')
      await flushPromises()
      expect(wrapper.find('.settings-dialog .settings-leave-popover').exists()).toBe(false)
      expect(wrapper.get('.appearance-scale-value').text()).toBe('110%')
      expect(wrapper.getComponent(SettingsDialog).props('closeTarget')).toBe('settings')
      expect(document.activeElement).toBe(wrapper.get('.settings-dialog-close').element)
      await wrapper.get('.settings-dialog-close').trigger('click')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.find('.settings-leave-popover').exists()).toBe(false)
      expect(wrapper.get('.settings-dialog').isVisible()).toBe(true)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.find('.settings-dialog .settings-leave-popover').exists()).toBe(true)
      await wrapper.get('.settings-leave-discard').trigger('click')
      await flushPromises()
      expect(wrapper.get('.settings-dialog').isVisible()).toBe(false)
      expect(wrapper.get('.home').attributes('inert')).toBeUndefined()
      expect(invoke.mock.calls.some(([command]) => command === 'save_app_settings')).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it.each([false, true])(
    'keeps the window close button as the shrink target after confirming save=%s',
    async (save) => {
      invoke.mockImplementation(async (command: string, args?: { settings: AppSettings }) =>
        command === 'save_app_settings' ? args!.settings : commandResult(command),
      )
      const wrapper = await openDemoWorkspace()
      try {
        await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
        await flushPromises()
        await wrapper.get('[aria-controls="settings-panel-appearance"]').trigger('click')
        await wrapper.get('#settings-panel-appearance [aria-label="放大字体"]').trigger('click')
        await wrapper.get('[aria-label="关闭设置"]').trigger('click')
        await flushPromises()
        if (save) await wrapper.get('.settings-leave-popover .summary-close-confirm-ok').trigger('click')
        else await wrapper.get('.settings-leave-discard').trigger('click')
        await flushPromises()
        expect(wrapper.get('.settings-dialog').isVisible()).toBe(false)
        expect(wrapper.getComponent(SettingsDialog).props('closeTarget')).toBe('close')
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('keeps the calendar selection when Escape closes the settings window', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      const first = dayjs().startOf('month').date(5)
      const last = first.add(1, 'day')
      await wrapper
        .get(`.day-cell[aria-label^="${first.format('YYYY年M月D日 ')}"]`)
        .trigger('pointerdown', { button: 0 })
      await wrapper.get(`.day-cell[aria-label^="${last.format('YYYY年M月D日 ')}"]`).trigger('pointerenter')
      window.dispatchEvent(new Event('pointerup'))
      await flushPromises()
      expect(wrapper.find('.range-overview').exists()).toBe(true)

      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.get('.settings-dialog').isVisible()).toBe(false)
      expect(wrapper.find('.range-overview').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('saves the settings draft once and waits for success before returning home from the rail', async () => {
    let finishSave!: () => void
    invoke.mockImplementation(async (command: string, args?: { settings: AppSettings }) => {
      if (command === 'load_appearance_settings') return { scale: 100 }
      if (command === 'save_app_settings') {
        return new Promise<AppSettings>((resolve) => {
          finishSave = () => resolve(args!.settings)
        })
      }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    const settings = wrapper.find('.app-rail [aria-label="设置"]')
    await settings.trigger('click')
    await flushPromises()
    await wrapper.find('[aria-controls="settings-panel-appearance"]').trigger('click')
    await wrapper.find('#settings-panel-appearance [aria-label="放大字体"]').trigger('click')

    await settings.trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenCalledWith('save_app_settings', {
      settings: expect.objectContaining({
        appearance: {
          scale: 110,
          rail: 'right',
          moduleToolsMode: 'header',
          fontFamily: 'system',
        },
      }),
    })
    expect(wrapper.find('.settings-viewport').attributes('inert')).toBeUndefined()
    expect((settings.element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.find('.settings-leave-popover').exists()).toBe(false)
    await settings.trigger('click')
    expect(invoke.mock.calls.filter(([command]) => command === 'save_app_settings')).toHaveLength(1)

    finishSave()
    await flushPromises()
    expect(wrapper.find('.home').attributes('inert')).toBeUndefined()
    expect(wrapper.find('.settings-viewport').attributes('inert')).toBeDefined()
    expect(settings.classes()).not.toContain('is-active')
    expect((settings.element as HTMLButtonElement).disabled).toBe(false)
    wrapper.unmount()
  })

  it('preserves the settings draft after a failed rail save and allows retrying', async () => {
    let failSave = true
    invoke.mockImplementation(async (command: string, args?: { settings: AppSettings }) => {
      if (command === 'save_app_settings') {
        if (failSave) throw new Error('写入失败')
        return args!.settings
      }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    const settings = wrapper.find('.app-rail [aria-label="设置"]')
    await settings.trigger('click')
    await flushPromises()
    await wrapper.find('[aria-controls="settings-panel-appearance"]').trigger('click')
    await wrapper.find('#settings-panel-appearance [aria-label="放大字体"]').trigger('click')

    await settings.trigger('click')
    await flushPromises()
    expect(wrapper.find('.settings-viewport').attributes('inert')).toBeUndefined()
    expect(wrapper.find('.appearance-scale-value').text()).toBe('110%')
    expect(wrapper.findAll('.app-message').some((m) => m.text().includes('保存设置失败'))).toBe(true)
    expect(settings.classes()).toContain('is-active')
    expect((settings.element as HTMLButtonElement).disabled).toBe(false)

    failSave = false
    await settings.trigger('click')
    await flushPromises()
    expect(invoke.mock.calls.filter(([command]) => command === 'save_app_settings')).toHaveLength(2)
    expect(wrapper.find('.home').attributes('inert')).toBeUndefined()
    expect(settings.classes()).not.toContain('is-active')
    wrapper.unmount()
  })

  it('toggles modules directly by clicking the rail buttons, including the last module', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      const calendar = wrapper.get('.app-rail [aria-label="日历"]')
      await calendar.trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-module-id="calendar"]').exists()).toBe(false)
      expect(savedIds()).toEqual(['editor'])
      expect(calendar.attributes('aria-pressed')).toBe('false')
      expect(wrapper.find('.module-context-menu').exists()).toBe(false)

      await wrapper.get('.app-rail [aria-label="编辑"]').trigger('click')
      await flushPromises()
      expect(savedIds()).toEqual([])
      expect(savedPreferences().layout).toEqual({ type: 'empty' })
      expect(wrapper.findAll('.module-panel')).toHaveLength(0)
      expect(wrapper.get('.module-board-empty').text()).toContain('暂无打开的模块')
      await wrapper.get('.app-rail [aria-label="编辑"]').trigger('click')
      await flushPromises()
      expect(savedIds()).toEqual(['editor'])

      await calendar.trigger('click')
      await flushPromises()
      expect(savedIds()).toEqual(['editor', 'calendar'])
      expect(wrapper.get('.module-panel.is-active').attributes('data-module-id')).toBe('calendar')

      await wrapper.get('[data-module-id="calendar"] .module-maximize-button').trigger('click')
      expect(wrapper.find('.module-panel.is-maximized').exists()).toBe(true)
      await calendar.trigger('click')
      await flushPromises()
      expect(savedIds()).toEqual(['editor'])
      expect(wrapper.find('.module-maximize-backdrop').exists()).toBe(false)
      expect(document.body.classList.contains('is-module-maximized')).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('allows closing every module with the title bar buttons', async () => {
    const wrapper = await openDemoWorkspace()
    const calendarPanel = wrapper.findAll('.module-panel').find((panel) => panel.text().includes('日历'))!
    await calendarPanel.find('.module-panel-remove').trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.module-panel')).toHaveLength(1)
    expect(savedIds()).toEqual(['editor'])
    await wrapper.get('.module-panel-remove').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.module-panel')).toHaveLength(0)
    expect(savedIds()).toEqual([])
    expect(wrapper.get('.app-rail [aria-label="编辑"]').attributes('aria-pressed')).toBe('false')
    wrapper.unmount()
  })
  it('restores an empty workspace layout and opens the editor from the rail', async () => {
    invoke.mockImplementation(async (command) =>
      command === 'load_ui_preferences' ? { layout: { type: 'empty' }, skin: 'default' } : commandResult(command),
    )
    const wrapper = await openDemoWorkspace()
    try {
      expect(wrapper.findAll('.module-panel')).toHaveLength(0)
      expect(wrapper.get('.module-board').attributes('data-module-count')).toBe('0')
      await wrapper.get('.app-rail [aria-label="编辑"]').trigger('click')
      await flushPromises()
      expect(savedIds()).toEqual(['editor'])
      expect(wrapper.find('.module-board-empty').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })
  it('keeps autosaving the current draft after all modules are closed', async () => {
    invoke.mockImplementation(async (command, args) => {
      if (command === 'create_entry' || command === 'save_entry')
        return {
          date: args!.date,
          filename: `${args!.date}.md`,
          format: 'md',
          content: args!.content,
          revision: 'saved',
        }
      if (command === 'load_database_settings') return { ...DEFAULT_DATABASE_SETTINGS }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await replaceJournalText(wrapper, '关闭模块后继续保存的草稿')
      for (const button of wrapper.findAll('.module-panel-remove')) {
        await button.trigger('click')
        await flushPromises()
      }
      expect(wrapper.findAll('.module-panel')).toHaveLength(0)
      await vi.waitFor(
        () =>
          expect(
            invoke.mock.calls.some(
              ([command, args]) => command === 'create_entry' && String(args?.content).includes('关闭模块后继续保存'),
            ),
          ).toBe(true),
        { timeout: 1500 },
      )
      await wrapper.get('.app-rail [aria-label="编辑"]').trigger('click')
      await flushPromises()
      expect(wrapper.getComponent(JournalEditor).props('content')).toContain('关闭模块后继续保存的草稿')
    } finally {
      wrapper.unmount()
    }
  })

  it('adds and removes modules from the right rail and supports maximizing panels', async () => {
    const wrapper = await openDemoWorkspace()
    expect(wrapper.get('.module-panel.is-active').attributes('data-module-id')).toBe('editor')

    // 1. 点击右侧“数据概览”功能，模块追加到分栏树最右侧并持久化。
    await wrapper.find('.app-rail [aria-label="数据概览"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.module-panel')).toHaveLength(3)
    expect(savedIds().at(-1)).toBe('overview')
    expect(wrapper.get('.module-panel.is-active').attributes('data-module-id')).toBe('overview')

    // 2. 模块可以从面板关闭。
    const overviewPanel = wrapper.findAll('.module-panel').find((panel) => panel.text().includes('数据概览'))!
    expect(overviewPanel.find('.overview-module').findAll('button, md-text-button')).toHaveLength(0)
    await overviewPanel.find('.module-panel-remove').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.module-panel')).toHaveLength(2)
    expect(savedIds()).not.toContain('overview')
    expect(wrapper.get('.module-panel.is-active').attributes('data-module-id')).toBe('editor')

    // 3. 右侧边栏不再提供布局按钮。
    expect(wrapper.find('.app-rail [aria-label="布局"]').exists()).toBe(false)
    expect(wrapper.find('.layout-dialog').exists()).toBe(false)

    // 4. 放大为浮层后可用 Esc 或遮罩还原，不影响布局数据。
    await wrapper.find('.module-maximize-button').trigger('click')
    expect(wrapper.find('.module-maximize-backdrop').exists()).toBe(true)
    expect(wrapper.find('.module-panel.is-maximized').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('.module-maximize-backdrop').exists()).toBe(false)
    expect(wrapper.find('.module-panel.is-maximized').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('rail side preference', () => {
  it('keeps the rail on the right by default', async () => {
    const wrapper = await openDemoWorkspace()
    expect(wrapper.find('.app-shell').classes()).not.toContain('rail-left')
    expect(wrapper.find('.app-rail').exists()).toBe(true)
    wrapper.unmount()
  })

  it('moves the rail to the left when the saved appearance says so', async () => {
    invoke.mockImplementation(async (command: string) =>
      command === 'load_appearance_settings' ? { scale: 100, rail: 'left' } : commandResult(command),
    )
    const wrapper = await openDemoWorkspace()
    expect(wrapper.find('.app-shell').classes()).toContain('rail-left')
    expect(wrapper.find('.app-rail').exists()).toBe(true)
    wrapper.unmount()
  })

  it('toggles Light/Dark modes within the active skin family from the main toolbar', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      expect(wrapper.find('[aria-label="切换紧凑模式"]').exists()).toBe(false)
      expect(document.documentElement.dataset.skin).toBe('islands-light')
      await wrapper.get('[aria-label="切换明暗主题"]').trigger('click')
      await flushPromises()
      expect(document.documentElement.dataset.skin).toBe('islands-dark')
      await wrapper.get('[aria-label="切换明暗主题"]').trigger('click')
      await flushPromises()
      expect(document.documentElement.dataset.skin).toBe('islands-light')

      await wrapper.get('.app-rail [aria-label="切换皮肤"]').trigger('click')
      await flushPromises()
      await wrapper.get('.skin-card[data-skin-id="frosted-glass"]').trigger('click')
      await flushPromises()
      expect(document.documentElement.dataset.skin).toBe('frosted-glass')
      await wrapper.get('[aria-label="切换明暗主题"]').trigger('click')
      await flushPromises()
      expect(document.documentElement.dataset.skin).toBe('frosted-glass-dark')
      await wrapper.get('[aria-label="切换明暗主题"]').trigger('click')
      await flushPromises()
      expect(document.documentElement.dataset.skin).toBe('frosted-glass')
    } finally {
      wrapper.unmount()
    }
  })

  it('switches module floating tools between floating mode and header dropdown mode in general settings', async () => {
    invoke.mockImplementation(async (command: string, args?: { settings: AppSettings }) => {
      if (command === 'load_appearance_settings') return { scale: 100 }
      return command === 'save_app_settings' ? args!.settings : commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      const editorPanel = panel(wrapper, 'editor')
      expect(editorPanel.find('.editor-body-tools').exists()).toBe(false)
      const actions = editorPanel.findAll('.module-panel-actions > button')
      const toolsIdx = actions.findIndex((btn) => btn.classes('module-tools-button'))
      const gearIdx = actions.findIndex((btn) => btn.classes('module-settings-button'))
      expect(toolsIdx).toBeGreaterThanOrEqual(0)
      expect(gearIdx).toBe(-1)

      await actions[toolsIdx]!.trigger('click')
      await flushPromises()
      const menu = wrapper.get('.module-tools-menu')
      expect(menu.text()).not.toContain('Markdown')
      expect(menu.text()).toContain('带入上次日报')
      expect(editorPanel.find('.format-actions').exists()).toBe(false)
      expect(wrapper.get('.app-statusbar').text()).toContain('纯文本')
      await menu.trigger('keydown', { key: 'Escape' })

      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-controls="settings-panel-appearance"]').trigger('click')

      const modeGroup = wrapper.get('[aria-labelledby="appearance-module-tools-label"]')
      const floatingOption = modeGroup.findAll('button').find((btn) => btn.text() === '悬浮显示')!
      await floatingOption.trigger('click')
      await wrapper.get('.settings-savebar .settings-save-button').trigger('click')
      await flushPromises()

      expect(invoke).toHaveBeenCalledWith('save_app_settings', {
        settings: expect.objectContaining({
          appearance: expect.objectContaining({ moduleToolsMode: 'floating' }),
        }),
      })

      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()

      expect(editorPanel.find('.editor-body-tools').exists()).toBe(true)
      expect(editorPanel.find('.module-tools-button').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('opens GitDraftPopover from header tools menu without marking the menu trigger checked', async () => {
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'load_appearance_settings') return { scale: 100 }
      if (command === 'load_git_settings') {
        return {
          executable: 'git',
          includeMerges: false,
          repositories: [
            { id: 'one', name: '前端项目', path: '/tmp/frontend', author: '', branch: '' },
            { id: 'two', name: '服务项目', path: '/tmp/backend', author: '', branch: '' },
          ],
        }
      }
      return command === 'save_app_settings' ? args!.settings : commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      const editorPanel = panel(wrapper, 'editor')
      const toolsButton = editorPanel.get('.module-tools-button')
      await toolsButton.trigger('click')
      await flushPromises()

      const menu = wrapper.get('.module-tools-menu')
      const gitOption = menu
        .findAll('.module-tools-option')
        .find((btn) => btn.text().includes('从今日 Git 提交生成日报'))!
      expect(gitOption.classes()).not.toContain('is-active')
      expect(gitOption.find('.module-tools-option-check').exists()).toBe(false)

      await gitOption.trigger('click')
      await flushPromises()

      const popover = document.querySelector<HTMLElement>('.git-draft-popover')
      expect(popover).not.toBeNull()
      expect(popover?.style.visibility).toBe('visible')
      expect(popover?.textContent).toContain('选择 Git 仓库（2/2）')
      expect(popover?.querySelector('.repo-dropdown-trigger')?.textContent).toContain('全部仓库（2）')

      toolsButton.element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      await toolsButton.trigger('click')
      await flushPromises()

      expect(document.querySelector('.git-draft-popover')).toBeNull()
      const reopenedOption = wrapper
        .get('.module-tools-menu')
        .findAll('.module-tools-option')
        .find((btn) => btn.text().includes('从今日 Git 提交生成日报'))!
      expect(reopenedOption.classes()).not.toContain('is-active')
      expect(reopenedOption.find('.module-tools-option-check').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('directly inserts daily Git commits into journal without AI configured', async () => {
    const date = dayjs().format('YYYYMMDD')
    const entry = { date, filename: `${date}.txt`, format: 'txt', content: '', revision: 'v1' }
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'load_git_settings') {
        return {
          executable: 'git',
          includeMerges: false,
          repositories: [
            { id: 'one', name: '前端项目', path: '/tmp/frontend', author: '', branch: '' },
            { id: 'two', name: '服务项目', path: '/tmp/backend', author: '', branch: '' },
          ],
        }
      }
      if (command === 'list_entries') return [entry]
      if (command === 'read_entry') return entry
      if (command === 'read_git_daily_log') {
        return {
          date,
          startDate: date,
          endDate: date,
          repositories: [
            {
              id: 'one',
              name: '前端项目',
              truncated: false,
              duplicateCommits: 0,
              commits: [
                {
                  hash: '111111111111',
                  author: 'Dev',
                  email: 'dev@test.com',
                  committedAt: `${dayjs().format('YYYY-MM-DD')}T10:00:00Z`,
                  message: 'feat: 支持非 AI 直接带入提交',
                },
              ],
            },
          ],
        }
      }
      if (command === 'save_entry') return { ...entry, content: args!.content, revision: 'v2' }
      return commandResult(command)
    })

    const wrapper = await openDemoWorkspace()
    try {
      const editorPanel = panel(wrapper, 'editor')
      await editorPanel.get('.git-draft-button').trigger('click')
      await flushPromises()

      const popover = document.querySelector<HTMLElement>('.git-draft-popover')!
      expect(popover).not.toBeNull()
      const footerButtonLabels = [...popover.querySelectorAll<HTMLButtonElement>('.footer-actions button')].map((btn) =>
        btn.textContent?.trim(),
      )
      expect(footerButtonLabels).toEqual(['取消', '直接生成', 'AI生成'])
      const directBtn = popover.querySelector<HTMLButtonElement>('.popover-btn-direct')!
      directBtn.click()
      await flushPromises()

      expect(invoke).toHaveBeenCalledWith('read_git_daily_log', {
        date,
        endDate: null,
        repositoryIds: ['one', 'two'],
      })
      expect(invoke).not.toHaveBeenCalledWith('summarize_entries', expect.anything())
      expect(invoke).toHaveBeenCalledWith(
        'save_entry',
        expect.objectContaining({
          content: '前端项目\n1、feat: 支持非 AI 直接带入提交',
        }),
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('runs 3-step AI polish dialog and backfills polished content into that day journal', async () => {
    const date = dayjs().format('YYYYMMDD')
    const entry = { date, filename: `${date}.txt`, format: 'txt', content: '今天修复了两个bug', revision: 'v1' }
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'load_ai_settings') {
        return {
          providers: [
            {
              id: 'ai-1',
              name: '测试模型',
              kind: 'http',
              executable: '',
              model: 'gpt-test',
              baseUrl: 'https://example.com',
              apiKey: 'secret',
            },
          ],
          defaultProviderId: 'ai-1',
          generationPreference: '',
          summaryPrompt: '',
        }
      }
      if (command === 'list_entries') return [entry]
      if (command === 'read_entry') return entry
      if (command === 'polish_entry') return '1、今天定位并修复了 2 个线上缺陷。'
      if (command === 'save_entry') return { ...entry, content: args!.content, revision: 'v2' }
      return commandResult(command)
    })

    const wrapper = await openDemoWorkspace()
    try {
      const editorPanel = panel(wrapper, 'editor')
      await editorPanel.get('.ai-polish-button').trigger('click')
      await flushPromises()

      const dialog = wrapper.get<HTMLDialogElement>('#polish-generation-dialog')
      expect(dialog.element.open).toBe(true)
      expect(dialog.text()).toContain('测试模型')

      await wrapper.get('#polish-generation-dialog .polish-start-generation').trigger('click')
      await flushPromises()
      await flushPromises()

      expect(invoke).toHaveBeenCalledWith(
        'polish_entry',
        expect.objectContaining({
          content: '今天修复了两个bug',
          format: 'txt',
        }),
      )
      const resultDialog = wrapper.get<HTMLDialogElement>('#polish-generation-dialog')
      expect(resultDialog.text()).toContain('1、今天定位并修复了 2 个线上缺陷。')

      await resultDialog.get('.polish-apply-button').trigger('click')
      await flushPromises()

      expect(invoke).toHaveBeenCalledWith(
        'save_entry',
        expect.objectContaining({
          date,
          content: '1、今天定位并修复了 2 个线上缺陷。',
        }),
      )
      expect(wrapper.get<HTMLDialogElement>('#polish-generation-dialog').element.open).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('allows overriding AI provider per polish session without changing global default AI', async () => {
    const date = dayjs().format('YYYYMMDD')
    const entry = { date, filename: `${date}.txt`, format: 'txt', content: '完成权限模块优化', revision: 'v1' }
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'load_ai_settings') {
        return {
          providers: [
            {
              id: 'ai-1',
              name: '默认模型',
              kind: 'http',
              executable: '',
              model: 'gpt-default',
              baseUrl: 'https://default.example.com',
              apiKey: 'secret-1',
            },
            {
              id: 'ai-2',
              name: '专用润色模型',
              kind: 'http',
              executable: '',
              model: 'gpt-polish',
              baseUrl: 'https://polish.example.com',
              apiKey: 'secret-2',
            },
          ],
          defaultProviderId: 'ai-1',
          generationPreference: '',
          summaryPrompt: '',
        }
      }
      if (command === 'list_entries') return [entry]
      if (command === 'read_entry') return entry
      if (command === 'polish_entry') return '1、完成权限模块性能优化。'
      if (command === 'save_entry') return { ...entry, content: args!.content, revision: 'v2' }
      return commandResult(command)
    })

    const wrapper = await openDemoWorkspace()
    try {
      const editorPanel = panel(wrapper, 'editor')
      await editorPanel.get('.ai-polish-button').trigger('click')
      await flushPromises()

      const dialog = wrapper.get<HTMLDialogElement>('#polish-generation-dialog')
      const trigger = dialog.get<HTMLButtonElement>('#polish-session-provider')
      expect(trigger.text()).toContain('默认模型（默认）')

      await trigger.trigger('click')
      await flushPromises()
      const options = dialog.findAll('.app-select-option')
      expect(options.map((o) => o.text())).toEqual(['默认模型（默认）', '专用润色模型'])
      await options[1]!.trigger('click')
      await flushPromises()
      expect(wrapper.get('#polish-generation-dialog #polish-session-provider').text()).toContain('专用润色模型')

      await wrapper.get('#polish-generation-dialog .polish-start-generation').trigger('click')
      await flushPromises()
      await flushPromises()

      expect(invoke).toHaveBeenCalledWith(
        'polish_entry',
        expect.objectContaining({
          content: '完成权限模块优化',
          format: 'txt',
          providerId: 'ai-2',
        }),
      )
      expect(
        invoke.mock.calls.some(([command]) => command === 'save_ai_settings' || command === 'save_app_settings'),
      ).toBe(false)

      const resultDialog = wrapper.get<HTMLDialogElement>('#polish-generation-dialog')
      expect(resultDialog.text()).toContain('使用 AI：专用润色模型')

      // Closing before applying requires popover confirmation and preserves Step 3 result & chosen AI upon reopen
      await wrapper.get('#polish-generation-dialog [aria-label="关闭 AI 润色"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('#polish-generation-dialog .summary-close-popover').text()).toContain('确认关闭 AI 润色')
      await wrapper.get('#polish-generation-dialog .summary-close-confirm-ok').trigger('click')
      await flushPromises()
      expect(wrapper.get<HTMLDialogElement>('#polish-generation-dialog').element.open).toBe(false)

      await editorPanel.get('.ai-polish-button').trigger('click')
      await flushPromises()
      const resumedDialog = wrapper.get<HTMLDialogElement>('#polish-generation-dialog')
      expect(resumedDialog.element.open).toBe(true)
      expect(resumedDialog.text()).toContain('使用 AI：专用润色模型')
      expect(resumedDialog.text()).toContain('1、完成权限模块性能优化。')

      await resumedDialog.get('.polish-apply-button').trigger('click')
      await flushPromises()

      // Reopening polish dialog after applying restores the global default AI
      await editorPanel.get('.ai-polish-button').trigger('click')
      await flushPromises()
      expect(wrapper.get('#polish-generation-dialog #polish-session-provider').text()).toContain('默认模型（默认）')
    } finally {
      wrapper.unmount()
    }
  })

  it('automatically checks cloud sync on startup when enabled, shows diff details, and restores after secondary confirmation', async () => {
    let restored = false
    const date = dayjs().format('YYYYMMDD')
    invoke.mockImplementation(async (command: string) => {
      if (command === 'load_database_settings') {
        return {
          ...DEFAULT_DATABASE_SETTINGS,
          cloudBackupEnabled: true,
          cloudBackupProvider: 'icloud',
        }
      }
      if (command === 'check_cloud_sync_diff') {
        return {
          enabled: true,
          provider: 'icloud',
          ready: true,
          reason: '',
          hasCloudBackup: true,
          inSync: false,
          cloudFilename: 'workreport-backup.sqlite',
          cloudModifiedAt: 1_766_000_000_000,
          localModifiedAt: 1_766_010_000_000,
          localCounts: { journals: 2, summaries: 0, history: 1 },
          cloudCounts: { journals: 2, summaries: 0, history: 1 },
          diffCount: 2,
          diffs: [
            {
              id: `journal:${date}`,
              category: 'journal',
              status: 'modified',
              key: date,
              title: `${dayjs(date).format('YYYY-MM-DD')} 日报`,
              summary: '本地 8 字 · 云端 8 字',
              localUpdatedAt: 1_766_010_000_000,
              cloudUpdatedAt: 1_766_000_000_000,
              localContent: '本地版本日报正文',
              cloudContent: '云端版本日报正文',
            },
            {
              id: 'settings:ai',
              category: 'settings',
              status: 'modified',
              key: 'ai',
              title: 'AI 设置',
              summary: '本地与云端配置不一致',
              localUpdatedAt: null,
              cloudUpdatedAt: null,
              localContent: '{"summaryPrompt":"local"}',
              cloudContent: '{"summaryPrompt":"cloud"}',
            },
          ],
        }
      }
      if (command === 'restore_from_cloud') {
        restored = true
        return {
          provider: 'icloud',
          filename: 'workreport-backup.sqlite',
          counts: { journals: 2, summaries: 0, history: 1 },
        }
      }
      if (command === 'list_entries') {
        return [{ date, filename: `${date}.txt`, format: 'txt' }]
      }
      if (command === 'read_entry') {
        return {
          date,
          filename: `${date}.txt`,
          format: 'txt',
          content: restored ? '云端版本日报正文' : '本地版本日报正文',
          revision: restored ? 'v2' : 'v1',
        }
      }
      return commandResult(command)
    })

    const wrapper = await openDemoWorkspace()
    try {
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('check_cloud_sync_diff', {})
      const dialog = wrapper.get<HTMLDialogElement>('#cloud-sync-diff-dialog')
      expect(dialog.element.open).toBe(true)
      expect(dialog.text()).toContain('共 2 处不一致')
      expect(dialog.text()).toContain('云端版本日报正文')

      // Clicking cloud-overwrite-local opens secondary confirmation popover before restoring
      await wrapper.get('#cloud-sync-diff-dialog .cloud-diff-restore-button').trigger('click')
      await flushPromises()
      expect(invoke).not.toHaveBeenCalledWith('restore_from_cloud', expect.anything())
      expect(wrapper.get('#cloud-sync-diff-dialog .summary-close-popover').text()).toContain('确认用云端覆盖本地')

      await wrapper.get('#cloud-sync-diff-dialog .summary-close-confirm-ok').trigger('click')
      await flushPromises()
      await flushPromises()

      expect(invoke).toHaveBeenCalledWith('restore_from_cloud', {})
      expect(wrapper.get<HTMLDialogElement>('#cloud-sync-diff-dialog').element.open).toBe(false)
      expect(wrapper.get<HTMLTextAreaElement>('.markdown-editor').element.value).toBe('云端版本日报正文')
    } finally {
      wrapper.unmount()
    }
  })

  it('skips startup cloud sync check when cloud backup is disabled', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      await flushPromises()
      expect(invoke).not.toHaveBeenCalledWith('check_cloud_sync_diff', expect.anything())
      expect(wrapper.get<HTMLDialogElement>('#cloud-sync-diff-dialog').element.open).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })
})
