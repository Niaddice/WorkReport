// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import dayjs from 'dayjs'

const { invoke, pickDirectory } = vi.hoisted(() => ({ invoke: vi.fn(), pickDirectory: vi.fn() }))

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
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: pickDirectory }))

import App from '../src/App.vue'
import ModuleBoard from '../src/components/ModuleBoard.vue'
import SettingsDialog from '../src/components/SettingsDialog.vue'
import AiSummaryDialog from '../src/components/AiSummaryDialog.vue'
import RichMarkdownEditor from '../src/components/RichMarkdownEditor.vue'
import JournalEditor from '../src/components/JournalEditor.vue'
import AppSelect from '../src/components/AppSelect.vue'
import CliModelPicker from '../src/components/CliModelPicker.vue'
import { flattenLayout } from '../src/modules/layout'
import { DEFAULT_DATABASE_SETTINGS } from '../src/lib/database'
import { cloneFileSettings, type FileChangesPlan } from '../src/lib/fileSettings'
import { cloneEditorSettings, DEFAULT_EDITOR_SETTINGS, type WorkspaceSettings } from '../src/lib/settingsDraft'
import type { Document } from '../src/lib/workspace'

const DEMO_WORKSPACE = '/tmp/workreport-module-demo'

const leaf = (id: string) => ({ type: 'leaf', id })
const initialLayout = {
  layout: {
    type: 'split',
    direction: 'row',
    ratio: 0.5,
    first: leaf('calendar'),
    second: leaf('editor'),
  },
  skin: 'default',
}

function commandResult(command: string): unknown {
  switch (command) {
    case 'recent_workspace':
      return DEMO_WORKSPACE
    case 'open_workspace':
      return { path: DEMO_WORKSPACE, name: 'workreport-module-demo' }
    case 'list_entries':
    case 'list_previews':
    case 'list_workspace_files':
      return []
    case 'database_backup_warning':
      return null
    case 'load_holiday_data':
      return { years: [], failures: [] }
    case 'list_entry_history':
      return []
    case 'read_entry_history':
      return ''
    case 'load_ai_settings':
      return { providers: [], defaultProviderId: null, generationPreference: '', summaryPrompt: '' }
    case 'load_appearance_settings':
      return { scale: 100 }
    case 'load_excel_settings':
      return { enabled: false, templatePath: '', prompt: '' }
    case 'list_excel_exports':
      return []
    case 'load_summary_settings':
      return { outputDirectory: 'summary' }
    case 'load_database_settings':
      return { ...DEFAULT_DATABASE_SETTINGS }
    case 'load_editor_settings':
      return cloneEditorSettings(DEFAULT_EDITOR_SETTINGS)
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
      if (command === 'save_workspace_settings') return args!.settings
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
      const saved = invoke.mock.calls.find(([command]) => command === 'save_workspace_settings')![1]
        .settings as WorkspaceSettings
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
      if (command === 'save_workspace_settings') return args!.settings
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
      command === 'save_workspace_settings' ? args!.settings : commandResult(command),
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
      const saved = invoke.mock.calls.find(([command]) => command === 'save_workspace_settings')![1]
        .settings as WorkspaceSettings
      expect(saved.ai.providers.map(({ kind, executable }) => ({ kind, executable }))).toEqual([
        { kind: 'cursor', executable: '/tools/cursor' },
        { kind: 'grok', executable: '/tools/grok' },
      ])
    } finally {
      wrapper.unmount()
    }
  })
})

async function replaceRichMarkdown(wrapper: VueWrapper, markdown: string) {
  const editor = wrapper.getComponent(RichMarkdownEditor)
  editor.vm.focus()
  editor.vm.getEditableElement()!.focus()
  editor.vm.selectAll()
  editor.vm.replaceSelection(markdown)
  await flushPromises()
}

describe('previous journal integration', () => {
  it.each(['md', 'txt'] as const)(
    'confirms, autosaves and undoes previous content in a new %s journal',
    async (format) => {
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
        if (command === 'load_database_settings') return { ...DEFAULT_DATABASE_SETTINGS, defaultFormat: format }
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
      if (command === 'save_workspace_settings')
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
      expect(wrapper.get('.module-settings-footer').text()).toContain('仓库“项目克隆”与“项目仓库”指向同一 Git 仓库')
      expect(wrapper.findAll('.git-repository-form')).toHaveLength(2)
      expect(invoke.mock.calls.filter(([command]) => command === 'save_workspace_settings')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('saves Git configuration in the unified settings transaction and applies it to the module', async () => {
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) =>
      command === 'save_workspace_settings' ? args!.settings : commandResult(command),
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
      expect(invoke.mock.calls.some(([command]) => command === 'save_workspace_settings')).toBe(false)
      await dialog.get('.module-settings-save').trigger('click')
      await flushPromises()
      await flushPromises()
      const saves = invoke.mock.calls.filter(([command]) => command === 'save_workspace_settings')
      expect(saves).toHaveLength(1)
      expect(saves[0]![1]).toMatchObject({
        workspacePath: DEMO_WORKSPACE,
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
  // 每次布局保存都带工作空间路径，后端据此拒绝迟到的旧空间写入。
  expect((calls.at(-1)![1] as { workspacePath: string }).workspacePath).toBe(DEMO_WORKSPACE)
  return calls.at(-1)![1]!.preferences as {
    layout: Parameters<typeof flattenLayout>[0]
    skin: string
  }
}

function savedIds() {
  return flattenLayout(savedPreferences().layout).map((item) => item.id)
}

async function chooseAnotherWorkspace(wrapper: Awaited<ReturnType<typeof openDemoWorkspace>>, path: string | null) {
  await wrapper.find('.app-rail [aria-label="设置"]').trigger('click')
  await flushPromises()
  pickDirectory.mockResolvedValueOnce(path)
  await wrapper.find('#settings-panel-workspace .text-action').trigger('click')
  await flushPromises()
}

function mockWorkspaceSwitch() {
  invoke.mockImplementation(async (command: string, args?: { path: string; syncSettingsFrom?: string }) =>
    command === 'open_workspace' ? { path: args!.path, name: args!.path.split('/').at(-1) } : commandResult(command),
  )
}

describe('workspace settings sync confirmation', () => {
  const target = '/tmp/workreport-next'

  it('asks before switching and passes the source only after sync is confirmed', async () => {
    mockWorkspaceSwitch()
    const wrapper = await openDemoWorkspace()
    await chooseAnotherWorkspace(wrapper, target)
    expect((wrapper.find('.workspace-switch-dialog').element as HTMLDialogElement).open).toBe(true)
    expect(wrapper.find('.workspace-switch-path').text()).toBe(target)
    expect(invoke.mock.calls.filter(([command]) => command === 'open_workspace')).toHaveLength(1)
    expect(wrapper.getComponent(ModuleBoard).props('workspacePath')).toBe(DEMO_WORKSPACE)

    await wrapper.find('.workspace-switch-dialog md-filled-button').trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenCalledWith('open_workspace', { path: target, syncSettingsFrom: DEMO_WORKSPACE })
    expect(wrapper.getComponent(ModuleBoard).props('workspacePath')).toBe(target)
    expect((wrapper.find('.workspace-switch-dialog').element as HTMLDialogElement).open).toBe(false)
    wrapper.unmount()
  })

  it('switches without importing settings when only switching is selected', async () => {
    mockWorkspaceSwitch()
    const wrapper = await openDemoWorkspace()
    await chooseAnotherWorkspace(wrapper, target)
    await wrapper.findAll('.workspace-switch-dialog md-text-button')[1]!.trigger('click')
    await flushPromises()
    expect(invoke.mock.calls.filter(([command]) => command === 'open_workspace').at(-1)).toEqual([
      'open_workspace',
      { path: target },
    ])
    expect(wrapper.getComponent(ModuleBoard).props('workspacePath')).toBe(target)
    wrapper.unmount()
  })

  it('keeps the original workspace when the confirmation is cancelled', async () => {
    const wrapper = await openDemoWorkspace()
    await chooseAnotherWorkspace(wrapper, target)
    await wrapper.findAll('.workspace-switch-dialog md-text-button')[0]!.trigger('click')
    await flushPromises()
    expect(invoke.mock.calls.filter(([command]) => command === 'open_workspace')).toHaveLength(1)
    expect(wrapper.getComponent(ModuleBoard).props('workspacePath')).toBe(DEMO_WORKSPACE)
    expect((wrapper.find('.workspace-switch-dialog').element as HTMLDialogElement).open).toBe(false)
    wrapper.unmount()
  })

  it.each([null, DEMO_WORKSPACE])('does not prompt or reopen after choosing %s', async (path) => {
    const wrapper = await openDemoWorkspace()
    await chooseAnotherWorkspace(wrapper, path)
    expect(invoke.mock.calls.filter(([command]) => command === 'open_workspace')).toHaveLength(1)
    expect((wrapper.find('.workspace-switch-dialog').element as HTMLDialogElement).open).toBe(false)
    wrapper.unmount()
  })

  it('keeps a failed sync reviewable and allows switching without syncing instead', async () => {
    invoke.mockImplementation(async (command: string, args?: { path: string; syncSettingsFrom?: string }) => {
      if (command !== 'open_workspace') return commandResult(command)
      if (args?.syncSettingsFrom) throw new Error('目标设置无法写入')
      return { path: args!.path, name: args!.path.split('/').at(-1) }
    })
    const wrapper = await openDemoWorkspace()
    await chooseAnotherWorkspace(wrapper, target)
    await wrapper.find('.workspace-switch-dialog md-filled-button').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(ModuleBoard).props('workspacePath')).toBe(DEMO_WORKSPACE)
    expect(wrapper.find('.workspace-switch-dialog .dialog-error').text()).toContain('目标设置无法写入')
    expect((wrapper.find('.workspace-switch-dialog').element as HTMLDialogElement).open).toBe(true)
    await wrapper.findAll('.workspace-switch-dialog md-text-button')[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(ModuleBoard).props('workspacePath')).toBe(target)
    wrapper.unmount()
  })
})

describe('modular home integration', () => {
  it('keeps summary prompt edits temporary and cancels a confirmation while AI settings are still loading', async () => {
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
      finishLoad(aiSettings)
      await flushPromises()
      expect(invoke.mock.calls.some(([command]) => command === 'summarize_entries')).toBe(false)
      delayLoad = false
      await wrapper.get('.summary-run-button').trigger('click')
      expect(wrapper.get<HTMLTextAreaElement>('#summary-session-prompt').element.value).toBe(aiSettings.summaryPrompt)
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
    } finally {
      wrapper.unmount()
    }
  })

  it('confirms generated Excel content before filling and keeps the two temporary prompts out of saved settings', async () => {
    const configured = {
      enabled: true,
      templatePath: '/templates/report.xlsx',
      contentPrompt: '设置中的内容规则',
      prompt: '设置中的填充规则',
    }
    invoke.mockImplementation(async (command: string) => {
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
      if (command === 'prepare_excel')
        return {
          id: 'temporary-preview',
          templateName: 'report.xlsx',
          outputDirectory: `${DEMO_WORKSPACE}/excel`,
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
      await wrapper.get('.app-rail [aria-label="Excel报告"]').trigger('click')
      await flushPromises()
      await wrapper.get('.excel-generate-button').trigger('click')
      expect(invoke.mock.calls.some(([command]) => command === 'prepare_excel')).toBe(false)
      await wrapper.get('#excel-session-content-prompt').setValue('本次只提炼项目成果')
      await wrapper.get('.excel-start-generation').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('generate_excel_content', {
        workspacePath: DEMO_WORKSPACE,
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
      await wrapper.get('.excel-confirm-content').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('prepare_excel', {
        workspacePath: DEMO_WORKSPACE,
        dates: [dayjs().format('YYYYMMDD')],
        requestId: expect.any(String),
        prompt: '将确认正文写入工作表 B5',
        content: '用户已确认：完成客户检索和日报导出。',
      })
      expect(invoke.mock.calls.filter(([command]) => command === 'generate_excel_content')).toHaveLength(1)
      expect(invoke.mock.calls.some(([command]) => command === 'confirm_excel')).toBe(false)
      expect(invoke.mock.calls.some(([command]) => command === 'save_workspace_settings')).toBe(false)
      await wrapper.get('.excel-preview-dialog [aria-label="关闭 Excel报告"]').trigger('click')
      await flushPromises()
      await wrapper.get('.excel-generate-button').trigger('click')
      expect(wrapper.get<HTMLTextAreaElement>('#excel-session-content-prompt').element.value).toBe(
        configured.contentPrompt,
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('supports session AI/template quick selection, template picking and settings shortcuts in Excel generation', async () => {
    localStorage.removeItem('work-report.excel-recent-templates')
    const configured = {
      enabled: true,
      templatePath: '/templates/weekly.xlsx',
      contentPrompt: '设置中的内容规则',
      prompt: '设置中的填充规则',
    }
    invoke.mockImplementation(async (command: string) => {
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
          outputDirectory: `${DEMO_WORKSPACE}/excel`,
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
      await wrapper.get('.app-rail [aria-label="Excel报告"]').trigger('click')
      await flushPromises()
      await wrapper.get('.excel-generate-button').trigger('click')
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
        workspacePath: DEMO_WORKSPACE,
        dates: [dayjs().format('YYYYMMDD')],
        requestId: expect.any(String),
        prompt: configured.contentPrompt,
        providerId: 'alt',
        templatePath: '/templates/monthly.xlsx',
      })

      await wrapper.get('.excel-confirm-content').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('prepare_excel', {
        workspacePath: DEMO_WORKSPACE,
        dates: [dayjs().format('YYYYMMDD')],
        requestId: expect.any(String),
        prompt: configured.prompt,
        content: '已整理项目周报成果。',
        providerId: 'alt',
        templatePath: '/templates/monthly.xlsx',
      })
      expect(invoke.mock.calls.some(([command]) => command === 'save_workspace_settings')).toBe(false)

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
      if (command === 'load_excel_settings')
        return {
          enabled: true,
          templatePath: '/templates/report.xlsx',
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
      await addModule(wrapper, 'Excel报告')
      wrapper.getComponent(JournalEditor).vm.$emit('edit', '尚未保存的新日报内容')
      await wrapper.get('.excel-generate-button').trigger('click')
      await wrapper.get('.excel-start-generation').trigger('click')
      await flushPromises()
      expect(finishSave).toBeTypeOf('function')
      expect(invoke.mock.calls.some(([command]) => command === 'generate_excel_content')).toBe(false)

      await wrapper.get('.excel-preview-dialog [aria-label="关闭 Excel报告"]').trigger('click')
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
    invoke.mockImplementation(async (command: string) => {
      if (command === 'list_entries') return [entry]
      if (command === 'read_entry') return { ...entry, content: '完成范围内的任务', revision: 'v1' }
      if (command === 'export_summary')
        return { filename: '总结_export.md', path: `${DEMO_WORKSPACE}/summary/总结_export.md` }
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
      expect(wrapper.get('.summary-module .summary-result').text()).toContain('完成范围内的任务')
      expect(wrapper.get('.summary-module .summary-export-icon').attributes('disabled')).toBeUndefined()
      wrapper.getComponent(AiSummaryDialog).vm.$emit('export', 'md')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('export_summary', {
        workspacePath: DEMO_WORKSPACE,
        dates: [start, middle, end].map((value) => value.format('YYYYMMDD')),
        content: expect.stringContaining('完成范围内的任务'),
        format: 'md',
      })
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['single', 'range', 'same-day'] as const)(
    'reloads Excel reports from disk after a %s calendar selection without manual refresh',
    async (selection) => {
      const target = selection === 'same-day' ? dayjs() : dayjs().startOf('month').date(10)
      const end = target.add(2, 'day')
      const filename = `总结_${target.format('YYYYMMDD')}-${end.format('YYYYMMDD')}_calendar.xlsx`
      let diskReports: { filename: string; path: string; modified: number; size: number }[] = []
      invoke.mockImplementation(async (command: string) =>
        command === 'list_excel_exports' ? [...diskReports] : commandResult(command),
      )
      const wrapper = await openDemoWorkspace()
      try {
        await wrapper.get('.app-rail [aria-label="Excel报告"]').trigger('click')
        await flushPromises()
        expect(wrapper.findAll('.excel-export-name')).toHaveLength(0)
        const reads = invoke.mock.calls.filter(([command]) => command === 'list_excel_exports').length
        diskReports = [{ filename, path: `${DEMO_WORKSPACE}/excel/${filename}`, modified: 0, size: 100 }]
        const day = (date: ReturnType<typeof dayjs>) =>
          wrapper.get(`.calendar-panel .day-cell[aria-label^="${date.format('YYYY年M月D日 ')}"]`)
        if (selection === 'range') {
          await day(target).trigger('pointerdown', { button: 0 })
          await day(end).trigger('pointerenter')
          window.dispatchEvent(new Event('pointerup'))
        } else await day(target).trigger('click')
        await flushPromises()
        expect(wrapper.findAll('.excel-export-name').map((item) => item.text())).toEqual([filename])
        expect(invoke.mock.calls.filter(([command]) => command === 'list_excel_exports').length).toBeGreaterThan(reads)
      } finally {
        wrapper.unmount()
      }
    },
  )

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
        expect(invoke).toHaveBeenCalledWith('read_entry', { date: targetDocument.date, format: 'md' })
        expect(wrapper.get('.markdown-editor').attributes('contenteditable')).toBe('false')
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
        const editor = wrapper.get<HTMLElement>('.markdown-editor').element
        expect(editor.textContent).toBe(targetDocument.content)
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

  it('toggles a split preview inside the journal without adding modules or changing the layout', async () => {
    const date = dayjs().format('YYYYMMDD')
    const document = { date, filename: `${date}.md`, format: 'md', content: '# 初始标题', revision: '1' }
    invoke.mockImplementation(async (command: string) => {
      if (command === 'list_entries') return [document]
      if (command === 'read_entry') return document
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      const journal = wrapper.get('[data-module-id="editor"]')
      expect(wrapper.find('.app-rail [aria-label="日报预览"]').exists()).toBe(false)
      expect(journal.get('.markdown-editor').isVisible()).toBe(true)
      expect(journal.get('.markdown-preview').isVisible()).toBe(false)
      const toggle = journal.get('.editor-body-tools .journal-split-toggle')
      await toggle.trigger('click')
      expect(journal.get('.editor-body').classes()).toContain('is-split-preview')
      expect(journal.get('.markdown-editor').isVisible()).toBe(true)
      expect(journal.get('.markdown-preview').isVisible()).toBe(true)
      await replaceRichMarkdown(wrapper, '# 未保存标题\n\n**实时草稿**')
      expect(journal.get('.markdown-editor h1').text()).toBe('未保存标题')
      expect(journal.get('.markdown-editor strong').text()).toBe('实时草稿')
      expect(journal.get('.markdown-preview strong').text()).toBe('实时草稿')
      expect(invoke.mock.calls.some(([command]) => command === 'save_entry')).toBe(false)
      for (let index = 0; index < 5; index++) await toggle.trigger('click')
      expect(journal.get('.markdown-editor').isVisible()).toBe(true)
      expect(journal.get('.markdown-preview').isVisible()).toBe(false)
      expect(wrapper.findAll('.module-panel')).toHaveLength(2)
      expect(invoke.mock.calls.some(([command]) => command === 'save_ui_preferences')).toBe(false)
      await journal.get('.module-maximize-button').trigger('click')
      await toggle.trigger('click')
      expect(journal.classes()).toContain('is-maximized')
      expect(journal.get('.markdown-preview').isVisible()).toBe(true)
      expect(wrapper.findAll('.module-panel')).toHaveLength(2)
    } finally {
      wrapper.unmount()
    }
  })

  it('renders editable Markdown tables and saves their edits before switching dates', async () => {
    const current = dayjs()
    const other = current.startOf('month').date(current.date() === 5 ? 6 : 5)
    const date = current.format('YYYYMMDD')
    const original = '## 工作记录\n\n| 项目 | 内容 |\n| --- | --- |\n| 日报 | 原始内容 |'
    const documents = new Map<string, Document>([
      [date, { date, filename: `${date}.md`, format: 'md', content: original, revision: '1' }],
      [
        other.format('YYYYMMDD'),
        {
          date: other.format('YYYYMMDD'),
          filename: `${other.format('YYYYMMDD')}.md`,
          format: 'md',
          content: '# 另一天',
          revision: '1',
        },
      ],
    ])
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'list_entries') return [...documents.values()]
      if (command === 'read_entry') return documents.get(String(args!.date))
      if (command === 'save_entry') {
        const saved = { ...documents.get(String(args!.date))!, content: String(args!.content), revision: '2' }
        documents.set(saved.date, saved)
        return saved
      }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      const journal = wrapper.get('[data-module-id="editor"]')
      expect(journal.get('.markdown-editor').attributes('contenteditable')).toBe('true')
      expect(journal.get('.markdown-editor h2').text()).toBe('工作记录')
      expect(journal.findAll('.markdown-editor th').map((cell) => cell.text())).toEqual(['项目', '内容'])
      expect(journal.findAll('.markdown-editor td').map((cell) => cell.text())).toEqual(['日报', '原始内容'])
      expect(invoke.mock.calls.some(([command]) => command === 'save_entry')).toBe(false)

      await journal.get('.journal-split-toggle').trigger('click')
      await replaceRichMarkdown(wrapper, original.replace('原始内容', '更新内容'))
      expect(journal.findAll('.markdown-editor td').map((cell) => cell.text())).toEqual(['日报', '更新内容'])
      expect(journal.get('.markdown-preview table').text()).toContain('更新内容')
      await wrapper.get(`.calendar-panel .day-cell[aria-label^="${other.format('YYYY年M月D日 ')}"]`).trigger('click')
      await flushPromises()

      expect(invoke).toHaveBeenCalledWith(
        'save_entry',
        expect.objectContaining({ date, format: 'md', content: expect.stringContaining('更新内容') }),
      )
      const saved = documents.get(date)!.content
      expect(saved).toContain('## 工作记录')
      expect(saved).toMatch(/\|\s*项目\s*\|\s*内容\s*\|/)
      expect(saved).not.toContain('<table')
      expect(journal.get('.markdown-editor h1').text()).toBe('另一天')

      await wrapper.get(`.calendar-panel .day-cell[aria-label^="${current.format('YYYY年M月D日 ')}"]`).trigger('click')
      await flushPromises()
      expect(journal.findAll('.markdown-editor td').map((cell) => cell.text())).toEqual(['日报', '更新内容'])
      expect(journal.get('.markdown-preview table').text()).toContain('更新内容')
    } finally {
      wrapper.unmount()
    }
  })

  it('synchronizes the two md panes in both directions without scroll echoes', async () => {
    const current = dayjs()
    const other = current.startOf('month').date(current.date() === 5 ? 6 : 5)
    const documents = [current, other].map((date) => ({
      date: date.format('YYYYMMDD'),
      filename: `${date.format('YYYYMMDD')}.md`,
      format: 'md' as const,
      content: '# 标题\n\n' + Array.from({ length: 80 }, (_, index) => `第 ${index} 段`).join('\n\n'),
      revision: '1',
    }))
    invoke.mockImplementation(async (command: string, args?: { date: string }) => {
      if (command === 'list_entries') return documents
      if (command === 'read_entry') return documents.find((document) => document.date === args?.date)
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      const journal = wrapper.get('[data-module-id="editor"]')
      await journal.get('.journal-split-toggle').trigger('click')
      const scrollSelector = '.rich-markdown-scroll'
      const input = journal.get<HTMLElement>(scrollSelector)
      const preview = journal.get<HTMLElement>('.markdown-preview')
      Object.defineProperties(input.element, {
        clientWidth: { value: 300 },
        clientHeight: { value: 200 },
        scrollHeight: { value: 1000 },
      })
      Object.defineProperties(preview.element, { clientHeight: { value: 200 }, scrollHeight: { value: 1600 } })
      input.element.scrollTop = 400
      await input.trigger('scroll')
      expect(preview.element.scrollTop).toBe(700)
      await preview.trigger('scroll')
      await preview.trigger('scroll')
      expect(input.element.scrollTop).toBe(400)
      preview.element.scrollTop = 1050
      await preview.trigger('scroll')
      expect(input.element.scrollTop).toBe(600)
      await input.trigger('scroll')
      expect(preview.element.scrollTop).toBe(1050)
      input.element.scrollTop = 800
      await input.trigger('scroll')
      expect(preview.element.scrollTop).toBe(1400)
      preview.element.scrollTop = 0
      await preview.trigger('scroll')
      expect(journal.get<HTMLElement>(scrollSelector).element.scrollTop).toBe(0)
      preview.element.scrollTop = 700
      await preview.trigger('scroll')
      await wrapper.get(`.calendar-panel .day-cell[aria-label^="${other.format('YYYY年M月D日 ')}"]`).trigger('click')
      await flushPromises()
      expect(journal.get<HTMLElement>(scrollSelector).element.scrollTop).toBe(0)
      expect(preview.element.scrollTop).toBe(0)
      expect(journal.get('.markdown-editor').isVisible()).toBe(true)
      expect(journal.get('.markdown-preview').isVisible()).toBe(true)
      expect(wrapper.findAll('.module-panel')).toHaveLength(2)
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
        await wrapper.get('[data-module-id="editor"] .format-toggle').trigger('click')
        await flushPromises()
        await wrapper.get('[data-module-id="editor"] .journal-split-toggle').trigger('click')
        expect(wrapper.get('[data-module-id="editor"] .markdown-preview').isVisible()).toBe(true)
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('hides the split toggle and closes split preview when switching from MD to TXT', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      const journal = wrapper.get('[data-module-id="editor"]')
      expect(journal.get('.format-toggle').text()).toBe('TXT')
      expect(journal.find('.journal-split-toggle').exists()).toBe(false)
      await journal.get('.format-toggle').trigger('click')
      await flushPromises()
      expect(journal.get('.format-toggle').text()).toBe('MD')
      expect(journal.find('.journal-split-toggle').exists()).toBe(true)
      await journal.get('.journal-split-toggle').trigger('click')
      expect(journal.get('.markdown-editor').isVisible()).toBe(true)
      expect(journal.get('.markdown-preview').isVisible()).toBe(true)
      await journal.get('.format-toggle').trigger('click')
      await flushPromises()
      expect(journal.get('.format-toggle').text()).toBe('TXT')
      expect(journal.find('.journal-split-toggle').exists()).toBe(false)
      expect(journal.get('.markdown-preview').isVisible()).toBe(false)
      expect(invoke.mock.calls.some(([command]) => command === 'create_entry')).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps a split range inside the journal and synchronizes its original and rendered contents', async () => {
    const current = dayjs()
    const first = current.startOf('month').date(current.date() === 5 ? 6 : 5)
    const last = first.add(1, 'day')
    const documents = [
      { date: current.format('YYYYMMDD'), content: '# 当前日期' },
      { date: first.format('YYYYMMDD'), content: '# 另一天的内容' },
    ].map((document) => ({ ...document, filename: `${document.date}.md`, format: 'md', revision: '1' }))
    invoke.mockImplementation(async (command: string, args?: { date: string }) => {
      if (command === 'list_entries') return documents
      if (command === 'read_entry') return documents.find((document) => document.date === args?.date)
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      const journal = wrapper.get('[data-module-id="editor"]')
      await journal.get('.journal-split-toggle').trigger('click')
      const start = wrapper.get(`.calendar-panel .day-cell[aria-label^="${first.format('YYYY年M月D日 ')}"]`)
      const end = wrapper.get(`.calendar-panel .day-cell[aria-label^="${last.format('YYYY年M月D日 ')}"]`)
      await start.trigger('click')
      await flushPromises()
      expect(journal.get('.markdown-preview').text()).toContain('另一天的内容')
      await start.trigger('pointerdown', { button: 0 })
      await end.trigger('pointerenter')
      window.dispatchEvent(new Event('pointerup'))
      await flushPromises()
      const raw = journal.get<HTMLElement>('.range-overview-body:not(.range-preview-pane)')
      const rendered = journal.get<HTMLElement>('.range-preview-pane')
      expect(raw.get('.range-text').text()).toContain('# 另一天的内容')
      expect(rendered.get('.journal-prose').text()).toContain('另一天的内容')
      Object.defineProperties(raw.element, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } })
      Object.defineProperties(rendered.element, { clientHeight: { value: 200 }, scrollHeight: { value: 1600 } })
      raw.element.scrollTop = 400
      await raw.trigger('scroll')
      expect(rendered.element.scrollTop).toBe(700)
      rendered.element.scrollTop = 350
      await rendered.trigger('scroll')
      expect(raw.element.scrollTop).toBe(200)
      await raw.trigger('scroll')
      expect(rendered.element.scrollTop).toBe(350)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(journal.get('.markdown-editor').isVisible()).toBe(true)
      expect(journal.get('.markdown-preview').isVisible()).toBe(true)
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

  it('automatically restores the saved workspace without flashing the welcome screen', async () => {
    let resolveRecent!: (path: string) => void
    const recent = new Promise<string>((resolve) => {
      resolveRecent = resolve
    })
    invoke.mockImplementation(async (command: string) =>
      command === 'recent_workspace' ? recent : commandResult(command),
    )
    const wrapper = mount(App)
    expect(wrapper.find('.workspace-gate').exists()).toBe(false)
    expect(wrapper.find('.workspace-loading').exists()).toBe(true)
    expect(invoke.mock.calls.some(([command]) => command === 'open_workspace')).toBe(false)

    resolveRecent(DEMO_WORKSPACE)
    await flushPromises()
    expect(invoke.mock.calls.filter(([command]) => command === 'open_workspace')).toEqual([
      ['open_workspace', { path: DEMO_WORKSPACE }],
    ])
    expect(wrapper.find('.module-board').exists()).toBe(true)
    expect(wrapper.find('.workspace-gate').exists()).toBe(false)
    expect(wrapper.find('.workspace-loading').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows the workspace picker on the first launch', async () => {
    invoke.mockImplementation(async (command: string) =>
      command === 'recent_workspace' ? null : commandResult(command),
    )
    const wrapper = mount(App)
    await flushPromises()
    expect(wrapper.find('.workspace-gate').exists()).toBe(true)
    expect(wrapper.find('.workspace-loading').exists()).toBe(false)
    expect(invoke.mock.calls.some(([command]) => command === 'open_workspace')).toBe(false)
    wrapper.unmount()
  })

  it('returns to the workspace picker when the saved directory cannot be opened', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'open_workspace') throw new Error('工作空间目录已不存在')
      return commandResult(command)
    })
    const wrapper = mount(App)
    await flushPromises()
    expect(wrapper.find('.workspace-gate').exists()).toBe(true)
    expect(wrapper.find('.workspace-loading').exists()).toBe(false)
    expect(wrapper.find('.app-message').text()).toContain('工作空间目录已不存在')
    expect(wrapper.find('.workspace-gate .gate-error').text()).toContain('工作空间目录已不存在')
    expect(wrapper.find('.recent-workspace').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('keeps the workspace failure visible and reports the same error again after retrying', async () => {
    let attempts = 0
    let rejectOpen!: (error: Error) => void
    invoke.mockImplementation(async (command: string) => {
      if (command !== 'open_workspace') return commandResult(command)
      if (++attempts === 1) throw new Error('工作空间目录已不存在')
      return new Promise<never>((_, reject) => {
        rejectOpen = reject
      })
    })
    const wrapper = await openDemoWorkspace()
    await wrapper.find('.app-message-close').trigger('click')
    await flushPromises()
    expect(wrapper.find('.app-message').exists()).toBe(false)
    expect(wrapper.find('.workspace-gate .gate-error').text()).toContain('工作空间目录已不存在')

    await wrapper.find('.recent-workspace').trigger('click')
    await flushPromises()
    expect(wrapper.find('.recent-workspace').text()).toContain('正在打开工作空间')
    expect(wrapper.find('.workspace-gate .gate-error').exists()).toBe(false)
    expect(wrapper.find('.recent-workspace').attributes('disabled')).toBeDefined()
    expect(wrapper.find('.workspace-gate md-filled-button').attributes('disabled')).toBeDefined()
    await wrapper.find('.recent-workspace').trigger('click')
    expect(attempts).toBe(2)

    rejectOpen(new Error('工作空间目录已不存在'))
    await flushPromises()
    expect(wrapper.find('.workspace-gate .gate-error').text()).toContain('工作空间目录已不存在')
    expect(wrapper.find('.app-message').text()).toContain('工作空间目录已不存在')
    expect(wrapper.find('.recent-workspace').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it.each(['retry', 'choose'])('recovers from an unavailable recent workspace by %s', async (action) => {
    let attempts = 0
    invoke.mockImplementation(async (command: string, args?: { path: string }) => {
      if (command !== 'open_workspace') return commandResult(command)
      if (++attempts === 1) throw new Error('工作空间目录已不存在')
      return { path: args!.path, name: args!.path.split('/').at(-1) }
    })
    const wrapper = await openDemoWorkspace()
    const target = action === 'retry' ? DEMO_WORKSPACE : '/tmp/workreport-recovered'
    if (action === 'choose') pickDirectory.mockResolvedValueOnce(target)
    await wrapper.find(action === 'retry' ? '.recent-workspace' : '.workspace-gate md-filled-button').trigger('click')
    await flushPromises()

    expect(invoke.mock.calls.filter(([command]) => command === 'open_workspace')).toEqual([
      ['open_workspace', { path: DEMO_WORKSPACE }],
      ['open_workspace', { path: target }],
    ])
    expect(wrapper.getComponent(ModuleBoard).props('workspacePath')).toBe(target)
    expect(wrapper.find('.module-board').exists()).toBe(true)
    expect(wrapper.find('.workspace-gate').exists()).toBe(false)
    wrapper.unmount()
  })

  it('does not open a late workspace after the app has unmounted', async () => {
    let resolveRecent!: (path: string) => void
    const recent = new Promise<string>((resolve) => {
      resolveRecent = resolve
    })
    invoke.mockImplementation(async (command: string) =>
      command === 'recent_workspace' ? recent : commandResult(command),
    )
    const wrapper = mount(App)
    await flushPromises()
    wrapper.unmount()
    resolveRecent(DEMO_WORKSPACE)
    await flushPromises()
    expect(invoke.mock.calls.some(([command]) => command === 'open_workspace')).toBe(false)
  })

  it('opens a workspace with a non-default persisted module layout', async () => {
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
    expect(wrapper.find('.app-rail [aria-label="布局"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('adds history, AI summary and Excel modules from the right rail', async () => {
    const wrapper = await openDemoWorkspace()
    for (const label of ['历史记录', '总结', 'Excel报告']) {
      await wrapper.find(`.app-rail [aria-label="${label}"]`).trigger('click')
      await flushPromises()
    }
    expect(wrapper.findAll('.module-panel')).toHaveLength(5)
    expect(savedIds()).toEqual(['calendar', 'editor', 'history', 'summary', 'excel'])
    expect(wrapper.find('.history-module').exists()).toBe(true)
    expect(wrapper.find('.summary-module').exists()).toBe(true)
    expect(wrapper.find('.excel-module').exists()).toBe(true)
    expect(wrapper.find('.app-rail [aria-label="总结"]').attributes('aria-pressed')).toBe('true')
    wrapper.unmount()
  })

  it('hides the workspace directory rail entry and strips persisted directory modules from layouts', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'load_ui_preferences')
        return {
          skin: 'default',
          layout: { type: 'split', direction: 'row', ratio: 0.5, first: leaf('directory'), second: leaf('editor') },
        }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      expect(wrapper.find('.app-rail [aria-label="工作空间目录"]').exists()).toBe(false)
      expect(wrapper.find('[data-module-id="directory"]').exists()).toBe(false)
      expect(wrapper.find('[data-module-id="editor"]').exists()).toBe(true)
      expect(wrapper.findAll('.module-panel').map((item) => item.attributes('data-module-id'))).toEqual(['editor'])
    } finally {
      wrapper.unmount()
    }
  })

  it('groups history for the dates selected by dragging in the calendar', async () => {
    const first = dayjs().startOf('month').date(5)
    const middle = first.add(1, 'day')
    const last = first.add(2, 'day')
    const versions = [
      { id: 'last-new', date: last.format('YYYYMMDD'), savedAt: Date.now(), format: 'md', bytes: 300 },
      { id: 'last-old', date: last.format('YYYYMMDD'), savedAt: Date.now() - 1000, format: 'txt', bytes: 200 },
      { id: 'first', date: first.format('YYYYMMDD'), savedAt: Date.now() - 2000, format: 'md', bytes: 100 },
      { id: 'outside', date: last.add(1, 'day').format('YYYYMMDD'), savedAt: Date.now(), format: 'md', bytes: 400 },
    ]
    invoke.mockImplementation(async (command: string, args?: { date?: string }) => {
      if (command === 'list_entry_history')
        return args?.date ? versions.filter((version) => version.date === args.date) : versions
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    await wrapper.find('.app-rail [aria-label="历史记录"]').trigger('click')
    await flushPromises()

    const cells = wrapper.findAll('.calendar-panel .day-cell')
    const start = cells.find((cell) => cell.attributes('aria-label')?.startsWith(first.format('YYYY年M月D日 ')))!
    const end = cells.find((cell) => cell.attributes('aria-label')?.startsWith(last.format('YYYY年M月D日 ')))!
    await start.trigger('pointerdown', { button: 0 })
    await end.trigger('pointerenter')
    window.dispatchEvent(new Event('pointerup'))
    await flushPromises()

    const groups = wrapper.findAll('.history-module-group')
    expect(groups).toHaveLength(3)
    expect(groups.map((group) => group.find('.history-module-group-title > span').text())).toEqual(
      [last, middle, first].map((date) => date.format('YYYY 年 M 月 D 日 dddd')),
    )
    expect(groups[0]!.findAll('.history-module-item')).toHaveLength(2)
    expect(groups[1]!.find('.history-module-group-empty').exists()).toBe(true)
    expect(groups[2]!.findAll('.history-module-item')).toHaveLength(1)
    expect(wrapper.findAll('.history-module-item')).toHaveLength(3)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('.history-module-group-title').exists()).toBe(false)
    expect(invoke.mock.calls.filter(([command]) => command === 'list_entry_history').at(-1)).toEqual([
      'list_entry_history',
      { date: dayjs().format('YYYYMMDD') },
    ])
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
      invoke.mockImplementation(async (command: string, args?: { date?: string }) => {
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
      expect(range.findAll('button').map((button) => button.attributes('aria-label'))).toEqual(['左右分栏预览'])
      const preview = range.find('.editor-body-tools .journal-split-toggle')
      expect(preview.text()).toBe('')
      await preview.trigger('click')
      expect(preview.attributes('aria-pressed')).toBe('true')
      expect(preview.attributes('aria-label')).toBe('收起日报预览')
      expect(range.findAll('.journal-prose')).toHaveLength(2)
      await preview.trigger('click')
      expect(preview.attributes('aria-pressed')).toBe('false')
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
        expect(summary.find('.summary-result').text()).toContain('框选 AI 总结结果')
      } else {
        expect(requests).toHaveLength(0)
        expect(summary.find('.summary-result').text()).toContain('完成选中任务 A')
        expect(summary.find('.summary-result').text()).toContain('完成选中任务 B')
        expect(summary.find('.summary-result').text()).not.toContain('未选中内容')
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
    expect((wrapper.find('.settings-leave-dialog').element as HTMLDialogElement).open).toBe(false)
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
      expect(wrapper.get<HTMLDialogElement>('.settings-leave-dialog').element.open).toBe(true)
      expect(wrapper.get('.settings-dialog').isVisible()).toBe(true)

      await wrapper.get('.settings-leave-dialog md-text-button').trigger('click')
      await flushPromises()
      expect(wrapper.get<HTMLDialogElement>('.settings-leave-dialog').element.open).toBe(false)
      expect(wrapper.get('.appearance-scale-value').text()).toBe('110%')
      expect(wrapper.getComponent(SettingsDialog).props('closeTarget')).toBe('settings')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(wrapper.get<HTMLDialogElement>('.settings-leave-dialog').element.open).toBe(true)
      await wrapper.findAll('.settings-leave-dialog md-text-button')[1]!.trigger('click')
      await flushPromises()
      expect(wrapper.get('.settings-dialog').isVisible()).toBe(false)
      expect(wrapper.get('.home').attributes('inert')).toBeUndefined()
      expect(invoke.mock.calls.some(([command]) => command === 'save_workspace_settings')).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it.each([false, true])(
    'keeps the window close button as the shrink target after confirming save=%s',
    async (save) => {
      invoke.mockImplementation(async (command: string, args?: { settings: WorkspaceSettings }) =>
        command === 'save_workspace_settings' ? args!.settings : commandResult(command),
      )
      const wrapper = await openDemoWorkspace()
      try {
        await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
        await flushPromises()
        await wrapper.get('[aria-controls="settings-panel-appearance"]').trigger('click')
        await wrapper.get('#settings-panel-appearance [aria-label="放大字体"]').trigger('click')
        await wrapper.get('[aria-label="关闭设置"]').trigger('click')
        await flushPromises()
        if (save) await wrapper.get('.settings-leave-dialog md-filled-button').trigger('click')
        else await wrapper.findAll('.settings-leave-dialog md-text-button')[1]!.trigger('click')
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

  it('applies loaded file rules after slow feature settings finish without invalidating the load', async () => {
    let excelLoads = 0
    let fileLoads = 0
    let finishExcel!: () => void
    const custom = cloneFileSettings()
    custom.journal.filenameTemplate = '加载_{date}'
    custom.excel.directory = '报表'
    invoke.mockImplementation(async (command: string, args?: { settings: WorkspaceSettings }) => {
      if (command === 'load_excel_settings' && ++excelLoads === 3) {
        return new Promise((resolve) => {
          finishExcel = () => resolve(commandResult(command))
        })
      }
      if (command === 'load_file_settings') return ++fileLoads === 1 ? cloneFileSettings() : custom
      if (command === 'save_workspace_settings') return args!.settings
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      expect(finishExcel).toBeTypeOf('function')
      finishExcel()
      await flushPromises()
      expect(wrapper.find('.settings-save-error').exists()).toBe(false)
      await wrapper.get('[aria-controls="settings-panel-appearance"]').trigger('click')
      await wrapper.get('#settings-panel-appearance [aria-label="放大字体"]').trigger('click')
      await wrapper.get('.settings-savebar .settings-save-button').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('save_workspace_settings', {
        workspacePath: DEMO_WORKSPACE,
        settings: expect.objectContaining({ files: custom }),
      })
      expect(wrapper.find('.settings-save-error').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it.each([false, true])(
    'asks whether existing filenames should change and saves the chosen decision: %s',
    async (rename) => {
      const plan: FileChangesPlan = {
        token: 'approved-snapshot',
        directories: [],
        warnings: [],
        filenames: [
          { feature: 'journal', label: '日报', from: '{date}', to: '工作_{date}', fileCount: 2, unrecognizedCount: 0 },
        ],
      }
      invoke.mockImplementation(async (command: string, args?: { settings: WorkspaceSettings }) => {
        if (command === 'load_file_settings') return cloneFileSettings()
        if (command === 'preview_file_settings') return plan
        if (command === 'save_workspace_settings') return args!.settings
        return commandResult(command)
      })
      const wrapper = await openDemoWorkspace()
      try {
        await openModuleSettings(wrapper, 'editor')
        const dialog = wrapper.get('.module-settings-dialog')
        await dialog.get('#journal-filename-template').setValue('工作_{date}')
        expect(wrapper.get<HTMLButtonElement>('.module-settings-save').element.disabled).toBe(false)
        await wrapper.get('.module-settings-save').trigger('click')
        await flushPromises()
        expect(invoke.mock.calls.map(([command]) => command)).toContain('preview_file_settings')
        expect(wrapper.get<HTMLDialogElement>('.file-changes-dialog').element.open).toBe(true)
        expect(invoke.mock.calls.some(([command]) => command === 'save_workspace_settings')).toBe(false)
        if (rename) await wrapper.findAll('.file-change-choices input')[1]!.setValue(true)
        await wrapper.get('.file-changes-dialog md-filled-button').trigger('click')
        await flushPromises()
        await flushPromises()
        expect(invoke).toHaveBeenCalledWith('save_workspace_settings', {
          workspacePath: DEMO_WORKSPACE,
          settings: expect.objectContaining({
            files: expect.objectContaining({ journal: { directory: '', filenameTemplate: '工作_{date}' } }),
          }),
          fileChanges: {
            token: 'approved-snapshot',
            renameExisting: { journal: rename, excel: false, summary: false },
          },
        })
        expect(wrapper.get<HTMLDialogElement>('.file-changes-dialog').element.open).toBe(false)
        expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(false)
        expect(wrapper.find('.settings-error').exists()).toBe(false)
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('cancels a populated-directory change without saving or reporting an error, and preserves the draft', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'load_file_settings') return cloneFileSettings()
      if (command === 'preview_file_settings')
        return {
          token: 'directory-snapshot',
          filenames: [],
          warnings: [],
          directories: [
            { feature: 'excel', label: 'Excel 报告', from: 'excel', to: '表格', fileCount: 0, targetFileCount: 3 },
          ],
        }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, 'Excel报告')
      await openModuleSettings(wrapper, 'excel')
      const dialog = wrapper.get('.module-settings-dialog')
      await dialog.get('#excel-save-directory').setValue('表格')
      await dialog.get('.module-settings-save').trigger('click')
      await flushPromises()
      expect(wrapper.get('.file-changes-dialog').text()).toContain('目标目录已有 3 个文件')
      await wrapper.get('.file-changes-dialog md-text-button').trigger('click')
      await flushPromises()
      expect(invoke.mock.calls.some(([command]) => command === 'save_workspace_settings')).toBe(false)
      expect(wrapper.get<HTMLInputElement>('#excel-save-directory').element.value).toBe('表格')
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(true)
      expect(wrapper.get('.module-settings-footer').find('.settings-error').exists()).toBe(false)
      expect(wrapper.get<HTMLButtonElement>('.module-settings-save').element.disabled).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('saves the settings draft once and waits for success before returning home from the rail', async () => {
    let finishSave!: () => void
    invoke.mockImplementation(async (command: string, args?: { settings: WorkspaceSettings }) => {
      if (command === 'save_workspace_settings') {
        return new Promise<WorkspaceSettings>((resolve) => {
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
    expect(invoke).toHaveBeenCalledWith('save_workspace_settings', {
      workspacePath: DEMO_WORKSPACE,
      settings: expect.objectContaining({
        appearance: {
          scale: 110,
          rail: 'right',
          railHoldDelayMs: 2000,
          railHoldDurationMs: 2000,
          moduleToolsMode: 'floating',
        },
      }),
    })
    expect(wrapper.find('.settings-viewport').attributes('inert')).toBeUndefined()
    expect((settings.element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('.settings-leave-dialog').element as HTMLDialogElement).open).toBe(false)
    await settings.trigger('click')
    expect(invoke.mock.calls.filter(([command]) => command === 'save_workspace_settings')).toHaveLength(1)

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
    invoke.mockImplementation(async (command: string, args?: { settings: WorkspaceSettings }) => {
      if (command === 'save_workspace_settings') {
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
    expect(wrapper.find('.settings-save-error').text()).toContain('保存设置失败')
    expect(settings.classes()).toContain('is-active')
    expect((settings.element as HTMLButtonElement).disabled).toBe(false)

    failSave = false
    await settings.trigger('click')
    await flushPromises()
    expect(invoke.mock.calls.filter(([command]) => command === 'save_workspace_settings')).toHaveLength(2)
    expect(wrapper.find('.home').attributes('inert')).toBeUndefined()
    expect(settings.classes()).not.toContain('is-active')
    wrapper.unmount()
  })

  it('closes modules from the rail menu, including the last module, and reopens from an empty layout', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      const calendar = wrapper.get('.app-rail [aria-label="日历"]')
      await calendar.trigger('contextmenu', { clientX: 100, clientY: 200 })
      await flushPromises()
      expect(wrapper.findAll('.module-panel')).toHaveLength(2)
      expect(invoke.mock.calls.some(([command]) => command === 'save_ui_preferences')).toBe(false)
      await wrapper.get('.module-context-menu [role="menuitem"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-module-id="calendar"]').exists()).toBe(false)
      expect(savedIds()).toEqual(['editor'])
      expect(calendar.attributes('aria-pressed')).toBe('false')
      expect(wrapper.find('.module-context-menu').exists()).toBe(false)

      await calendar.trigger('contextmenu')
      await flushPromises()
      expect(wrapper.get('.module-context-menu [role="menuitem"]').attributes('disabled')).toBeDefined()
      await wrapper.get('.module-context-menu').trigger('keydown', { key: 'Escape' })
      await wrapper.get('.app-rail [aria-label="编辑"]').trigger('contextmenu')
      await flushPromises()
      const lastItem = wrapper.get('.module-context-menu [role="menuitem"]')
      expect(lastItem.attributes('disabled')).toBeUndefined()
      await lastItem.trigger('click')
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
      await calendar.trigger('contextmenu')
      await flushPromises()
      await wrapper.get('.module-context-menu').trigger('keydown', { key: 'Escape' })
      expect(wrapper.find('.module-context-menu').exists()).toBe(false)
      expect(wrapper.find('.module-panel.is-maximized').exists()).toBe(true)
      await calendar.trigger('contextmenu')
      await flushPromises()
      await wrapper.get('.module-context-menu [role="menuitem"]').trigger('click')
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
      command === 'load_ui_preferences'
        ? { layout: { type: 'empty' }, skin: 'default', savedLayouts: [] }
        : commandResult(command),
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
      if (command === 'load_database_settings') return { ...DEFAULT_DATABASE_SETTINGS, defaultFormat: 'md' }
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await replaceRichMarkdown(wrapper, '关闭模块后继续保存的草稿')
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

  it('adds and removes modules and resets the split layout from the right rail', async () => {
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

    // 3. 布局菜单可以恢复默认分栏。
    await wrapper.find('.app-rail [aria-label="布局"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.layout-dialog').exists()).toBe(true)
    await wrapper.find('.layout-dialog-actions .text-action').trigger('click')
    await flushPromises()
    expect(savedIds()).toEqual(['calendar', 'editor'])
    await wrapper.find('.layout-dialog .layout-dialog-actions .text-action:last-child').trigger('click')
    await flushPromises()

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
  it('edits the two hold sliders as a draft and applies both only after saving', async () => {
    invoke.mockImplementation(async (command: string, args?: { settings: WorkspaceSettings }) =>
      command === 'save_workspace_settings' ? args!.settings : commandResult(command),
    )
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-controls="settings-panel-appearance"]').trigger('click')
      const delay = wrapper.get<HTMLInputElement>('#railHoldDelayMs')
      const duration = wrapper.get<HTMLInputElement>('#railHoldDurationMs')
      expect(delay.element.type).toBe('range')
      expect(delay.element.value).toBe('2')
      expect(duration.element.value).toBe('2')
      await delay.setValue('0.7')
      await duration.setValue('3.8')
      expect(wrapper.findAll('.rail-hold-slider output').map((output) => output.text())).toEqual(['0.7 秒', '3.8 秒'])
      expect(wrapper.getComponent({ name: 'AppRail' }).props('holdDelayMs')).toBe(2000)
      expect(invoke.mock.calls.some(([command]) => command === 'save_workspace_settings')).toBe(false)
      await wrapper.get('.settings-savebar .settings-save-button').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('save_workspace_settings', {
        workspacePath: DEMO_WORKSPACE,
        settings: expect.objectContaining({
          appearance: {
            scale: 100,
            rail: 'right',
            railHoldDelayMs: 700,
            railHoldDurationMs: 3800,
            moduleToolsMode: 'floating',
          },
        }),
      })
      expect(wrapper.getComponent({ name: 'AppRail' }).props('holdDelayMs')).toBe(700)
      expect(wrapper.getComponent({ name: 'AppRail' }).props('holdDurationMs')).toBe(3800)
    } finally {
      wrapper.unmount()
    }
  })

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

  it('switches module floating tools between floating mode and header dropdown mode in general settings', async () => {
    invoke.mockImplementation(async (command: string, args?: { settings: WorkspaceSettings }) =>
      command === 'save_workspace_settings' ? args!.settings : commandResult(command),
    )
    const wrapper = await openDemoWorkspace()
    try {
      const editorPanel = panel(wrapper, 'editor')
      expect(editorPanel.find('.editor-body-tools').exists()).toBe(true)
      expect(editorPanel.find('.module-tools-button').exists()).toBe(false)

      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-controls="settings-panel-appearance"]').trigger('click')

      const modeGroup = wrapper.get('[aria-labelledby="appearance-module-tools-label"]')
      const headerOption = modeGroup.findAll('button').find((btn) => btn.text() === '标题栏收起')!
      await headerOption.trigger('click')
      await wrapper.get('.settings-savebar .settings-save-button').trigger('click')
      await flushPromises()

      expect(invoke).toHaveBeenCalledWith('save_workspace_settings', {
        workspacePath: DEMO_WORKSPACE,
        settings: expect.objectContaining({
          appearance: expect.objectContaining({ moduleToolsMode: 'header' }),
        }),
      })

      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()

      expect(editorPanel.find('.editor-body-tools').exists()).toBe(false)
      const actions = editorPanel.findAll('.module-panel-actions > button')
      const toolsIdx = actions.findIndex((btn) => btn.classes('module-tools-button'))
      const gearIdx = actions.findIndex((btn) => btn.classes('module-settings-button'))
      expect(toolsIdx).toBeGreaterThanOrEqual(0)
      expect(gearIdx).toBe(toolsIdx + 1)

      await actions[toolsIdx]!.trigger('click')
      await flushPromises()
      const menu = wrapper.get('.module-tools-menu')
      expect(menu.text()).toContain('切换为 Markdown')
      const formatItem = menu.findAll('.module-tools-option').find((btn) => btn.text().includes('切换为 Markdown'))!
      await formatItem.trigger('click')
      await flushPromises()

      expect(editorPanel.find('.format-actions').exists()).toBe(true)
      expect(wrapper.get('.app-statusbar').text()).toContain('Markdown')
    } finally {
      wrapper.unmount()
    }
  })

  it('opens GitDraftPopover from header tools menu without marking the menu trigger checked', async () => {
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
      return command === 'save_workspace_settings' ? args!.settings : commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-controls="settings-panel-appearance"]').trigger('click')
      const modeGroup = wrapper.get('[aria-labelledby="appearance-module-tools-label"]')
      const headerOption = modeGroup.findAll('button').find((btn) => btn.text() === '标题栏收起')!
      await headerOption.trigger('click')
      await wrapper.get('.settings-savebar .settings-save-button').trigger('click')
      await flushPromises()
      await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
      await flushPromises()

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
        workspacePath: DEMO_WORKSPACE,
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
        invoke.mock.calls.some(([command]) => command === 'save_ai_settings' || command === 'save_workspace_settings'),
      ).toBe(false)

      const resultDialog = wrapper.get<HTMLDialogElement>('#polish-generation-dialog')
      expect(resultDialog.text()).toContain('使用 AI：专用润色模型')

      // Closing before applying preserves Step 3 result & chosen AI upon reopen
      await resultDialog.get('[aria-label="关闭 AI 润色"]').trigger('click')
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
})
