// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'

const { invoke, desktop } = vi.hoisted(() => ({ invoke: vi.fn(), desktop: { value: true } }))
vi.mock('@tauri-apps/api/core', () => {
  class MockChannel {
    onmessage: (chunk: unknown) => void = () => {}
  }
  return { invoke, isTauri: () => desktop.value, Channel: MockChannel }
})

import { useGitWorkbench, type GitHistoryCommit, type GitRepositoryState } from '../src/lib/useGitWorkbench'
import type { GitStatusResult } from '../src/lib/gitApi'
import GitWorkbench from '../src/components/GitWorkbench.vue'
import type { GitRepository } from '../src/lib/useGit'
import { clearMessages, dismissMessage, messages } from '../src/lib/messages'

const repositories: GitRepository[] = [
  { id: 'one', name: '项目一', path: '/tmp/project-one', author: '', branch: '' },
  { id: 'two', name: '项目二', path: '/tmp/project-two', author: '', branch: '' },
]

function state(overrides: Partial<GitRepositoryState> = {}): GitRepositoryState {
  return {
    root: '/tmp/project-one',
    branch: 'main',
    detached: false,
    branches: [
      { name: 'main', remote: false, current: true, upstream: 'origin/main' },
      { name: 'feature', remote: false, current: false, upstream: null },
      { name: 'origin/release', remote: true, current: false, upstream: null },
    ],
    tags: ['v1.0.0'],
    ...overrides,
  }
}

function toStatusResult(repoId: string, repo: GitRepositoryState): GitStatusResult {
  const files = repo.files ?? []
  return {
    root: `/tmp/project-${repoId}`,
    branch: repoId === 'two' ? 'develop' : repo.branch,
    detached: repo.detached,
    upstream: repo.upstream ?? null,
    ahead: repo.ahead ?? 0,
    behind: repo.behind ?? 0,
    remotes: repo.remotes ?? [],
    staged: files
      .filter((f) => !f.conflicted && ![' ', '?', '!'].includes(f.indexStatus))
      .map((f) => ({
        path: f.path,
        originalPath: f.originalPath,
        status: f.indexStatus,
        additions: 1,
        deletions: 0,
        binary: false,
      })),
    unstaged: files
      .filter((f) => !f.conflicted && ![' ', '?', '!'].includes(f.worktreeStatus))
      .map((f) => ({
        path: f.path,
        originalPath: f.originalPath,
        status: f.worktreeStatus,
        additions: 2,
        deletions: 1,
        binary: false,
      })),
    untracked: files
      .filter((f) => f.indexStatus === '?' && f.worktreeStatus === '?')
      .map((f) => ({
        path: f.path,
        originalPath: f.originalPath,
        status: '?',
        additions: 1,
        deletions: 0,
        binary: false,
      })),
    conflicted: files
      .filter((f) => f.conflicted)
      .map((f) => ({
        path: f.path,
        originalPath: f.originalPath,
        status: 'U',
        additions: 0,
        deletions: 0,
        binary: false,
      })),
  }
}

function commit(hash: string): GitHistoryCommit {
  return {
    hash,
    parents: [],
    author: '开发者',
    email: 'developer@example.test',
    committedAt: '2026-10-29T12:00:00+08:00',
    message: `提交 ${hash}`,
    refs: 'HEAD -> main',
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const sampleFile: NonNullable<GitRepositoryState['files']>[number] = {
  path: 'src/App.vue',
  originalPath: null,
  indexStatus: ' ',
  worktreeStatus: 'M',
  conflicted: false,
}

const sampleStagedFile: NonNullable<GitRepositoryState['files']>[number] = {
  path: 'src/main.ts',
  originalPath: null,
  indexStatus: 'M',
  worktreeStatus: ' ',
  conflicted: false,
}

function mockBackend(repository = state()) {
  invoke.mockImplementation(
    async (
      command: string,
      args?: {
        repositoryId?: string
        skip?: number
        query?: string | { query?: string; skip?: number }
        path?: string
        commit?: string
      },
    ) => {
      const repoId = args?.repositoryId ?? 'one'
      if (command === 'get_git_status') return toStatusResult(repoId, repository)
      if (command === 'list_branches') {
        return {
          current: repoId === 'two' ? 'develop' : repository.branch,
          detached: repository.detached,
          branches: repository.branches.map((b) => ({
            ...b,
            ahead: 0,
            behind: 0,
            lastCommitHash: 'abc1234',
            lastCommitSubject: '提交 abc1234',
          })),
          tags: repository.tags ?? [],
        }
      }
      if (command === 'stash_list') {
        return (repository.stashes ?? []).map((s, idx) => ({
          reference: s.reference,
          index: idx,
          branch: 'main',
          message: s.message,
          timestamp: 1700000000,
        }))
      }
      if (command === 'read_git_repository')
        return state({
          ...repository,
          root: `/tmp/project-${repoId}`,
          branch: repoId === 'two' ? 'develop' : repository.branch,
        })
      if (command === 'get_git_log') {
        const qObj = typeof args?.query === 'object' ? args.query : undefined
        const textQuery = qObj?.query ?? ''
        const skip = qObj?.skip ?? 0
        const items = textQuery
          ? [commit('filtered')]
          : skip
            ? [commit('next')]
            : [commit('abc1234'), commit('second'), commit('third')]
        return {
          commits: items.map((c) => ({
            hash: c.hash,
            shortHash: c.hash.slice(0, 7),
            parents: c.parents,
            author: c.author,
            email: c.email,
            timestamp: 1730174400,
            committedAt: c.committedAt,
            subject: c.message,
            body: '',
            rawRefs: c.refs,
            refs: [{ name: 'main', kind: 'head' }],
          })),
          hasMore: !skip && !textQuery,
        }
      }
      if (command === 'read_git_history') {
        const textQuery = typeof args?.query === 'string' ? args.query : ''
        return {
          commits: textQuery
            ? [commit('filtered')]
            : args?.skip
              ? [commit('next')]
              : [commit('abc1234'), commit('second'), commit('third')],
          hasMore: !args?.skip && !textQuery,
        }
      }
      if (command === 'get_file_diff') {
        return {
          path: args?.path ?? '',
          staged: false,
          commit: args?.commit ?? '',
          isBinary: false,
          truncated: false,
          rawDiff:
            'diff --git a/src/App.vue b/src/App.vue\n--- a/src/App.vue\n+++ b/src/App.vue\n@@ -1 +1 @@\n-old\n+new\n',
          originalContent: 'old\n',
          modifiedContent: 'new\n',
          hunks: [
            {
              header: '@@ -1 +1 @@',
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              patch:
                'diff --git a/src/App.vue b/src/App.vue\n--- a/src/App.vue\n+++ b/src/App.vue\n@@ -1 +1 @@\n-old\n+new\n',
              lines: [
                { kind: 'remove', oldLine: 1, newLine: null, content: 'old' },
                { kind: 'add', oldLine: null, newLine: 1, content: 'new' },
              ],
            },
          ],
        }
      }
      if (command === 'read_git_diff') return { text: '@@ -1 +1 @@\n+selected diff', truncated: false }
      if (command === 'get_commit_detail') {
        return {
          hash: args?.commit ?? 'abc1234',
          shortHash: (args?.commit ?? 'abc1234').slice(0, 7),
          parents: [],
          author: '开发者',
          email: 'developer@example.test',
          timestamp: 1730174400,
          committedAt: '2026-10-29T12:00:00+08:00',
          subject: `提交 ${args?.commit ?? 'abc1234'}`,
          body: '',
          rawRefs: 'HEAD -> main',
          refs: [{ name: 'main', kind: 'head' }],
          files: [{ path: 'src/App.vue', originalPath: null, status: 'M', additions: 1, deletions: 1, binary: false }],
        }
      }
      if (command === 'read_git_commit_files') return [{ path: 'src/App.vue', originalPath: null, status: 'M' }]
      if (command === 'commit_changes') return { hash: 'new1234', output: 'committed', pushed: true, pushError: null }
      if (
        command === 'stage_files' ||
        command === 'unstage_files' ||
        command === 'checkout_branch' ||
        command === 'rebase_branch' ||
        command === 'cherry_pick' ||
        command === 'git_fetch' ||
        command === 'git_pull' ||
        command === 'git_push' ||
        command === 'git_repository_action'
      ) {
        return '操作已完成'
      }
      if (command === 'summarize_entries') return '### 今日提交进展\n- 完成核心逻辑开发'
      return undefined
    },
  )
}

function actionCalls() {
  return invoke.mock.calls.filter(([command]) =>
    [
      'git_repository_action',
      'read_git_uncommitted_source',
      'stage_files',
      'commit_changes',
      'checkout_branch',
    ].includes(command as string),
  )
}

function button(wrapper: VueWrapper, text: string) {
  const result = wrapper.findAll('button').find((item) => (item.attributes('aria-label') ?? item.text()) === text)
  if (!result) throw new Error(`找不到按钮：${text}`)
  return result
}

function menuItem(label: string) {
  const element = [...document.querySelectorAll<HTMLButtonElement>('.git-context-menu [role="menuitem"]')].find(
    (item) => item.textContent?.trim() === label,
  )
  if (!element) throw new Error(`找不到菜单项：${label}`)
  return new DOMWrapper(element)
}

async function mountReady(repository = state(), extraProps: Partial<InstanceType<typeof GitWorkbench>['$props']> = {}) {
  mockBackend(repository)
  const wrapper = mount(GitWorkbench, {
    attachTo: document.body,
    props: { repositories, disabled: false, ...extraProps },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  invoke.mockReset()
  desktop.value = true
  clearMessages()
})

describe('OpenIDEA Git workbench tabs and scope', () => {
  it('defaults to history tab when working tree is clean and switches to commit tab when changes exist', async () => {
    const cleanWrapper = await mountReady()
    try {
      const tabLabels = cleanWrapper.findAll('.workbench-tabs button').map((b) => b.text().replace(/\d+$/, '').trim())
      expect(tabLabels).toEqual(['提交', '提交历史'])
      expect(cleanWrapper.find('.history-view').exists()).toBe(true)
      expect(cleanWrapper.find('.commit-view').exists()).toBe(false)
      expect(invoke).toHaveBeenCalledWith('get_git_log', expect.objectContaining({ repositoryId: 'one' }))
      expect(actionCalls()).toHaveLength(0)
    } finally {
      cleanWrapper.unmount()
    }

    invoke.mockReset()
    const dirtyWrapper = await mountReady(
      state({
        files: [sampleFile],
        upstream: 'origin/main',
        ahead: 1,
        behind: 2,
        remotes: ['origin'],
      }),
    )
    try {
      expect(dirtyWrapper.find('.commit-view').exists()).toBe(true)
      expect(dirtyWrapper.find('.history-view').exists()).toBe(false)
      expect(dirtyWrapper.get('.toolbar-branch').text()).toContain('main')
      expect(dirtyWrapper.get('.toolbar-branch').text()).toContain('↑1')
      expect(dirtyWrapper.get('.toolbar-branch').text()).toContain('↓2')
      expect(invoke).toHaveBeenCalledWith('get_file_diff', {
        repositoryId: 'one',
        path: 'src/App.vue',
        staged: false,
        commit: undefined,
      })
    } finally {
      dirtyWrapper.unmount()
    }
  })

  it('provides repository management even before any repositories are configured', async () => {
    const wrapper = mount(GitWorkbench, { props: { repositories: [], disabled: false } })
    try {
      expect(wrapper.text()).toContain('添加 Git 仓库')
      await button(wrapper, '添加 Git 仓库').trigger('click')
      expect(wrapper.emitted('configureRepositories')).toHaveLength(1)
      expect(invoke).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})

describe('commit history and collection', () => {
  it('collects multiple commits across repositories without issuing any Git mutations', async () => {
    const wrapper = await mountReady()
    try {
      await wrapper.get('[aria-label="选择提交 abc1234"]').setValue(true)
      await wrapper.get('[aria-label="选择提交 second"]').setValue(true)
      expect(
        invoke.mock.calls.filter(([command]) => command === 'read_git_diff' || command === 'get_file_diff'),
      ).toHaveLength(0)
      await wrapper.get('[aria-label="切换到仓库 项目二"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-label="选择提交 abc1234"]').setValue(true)
      expect(wrapper.get('.commit-selection-bar').text()).toContain('已选 3 条 · 2 个仓库')
      await button(wrapper, '获取提交信息').trigger('click')
      expect(wrapper.findAll('.workbench-tabs button').map((b) => b.text().replace(/\d+$/, '').trim())).toEqual([
        '提交',
        '提交历史',
        '提交信息',
      ])
      const information = wrapper.get<HTMLTextAreaElement>('[aria-label="完整提交信息"]').element.value
      expect(information).toContain('项目一')
      expect(information).toContain('项目二')
      expect(information.match(/提交：abc1234/g)).toHaveLength(2)
      await button(wrapper, '复制').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('copy_content', { content: information })
      expect(actionCalls()).toHaveLength(0)
      await button(wrapper, '清空选择').trigger('click')
      expect(wrapper.find('[aria-label="完整提交信息"]').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('supports modifier toggles, range selection, single-click diff, splitter resize, search and clear', async () => {
    const wrapper = await mountReady()
    try {
      const rows = wrapper.findAll('.history-entry')
      await rows[0]!.trigger('click', { ctrlKey: true })
      await rows[2]!.trigger('click', { shiftKey: true })
      expect(wrapper.findAll<HTMLInputElement>('.history-row input').every((input) => input.element.checked)).toBe(true)
      await rows[1]!.trigger('click', { metaKey: true })
      expect(wrapper.get('.commit-selection-bar').text()).toContain('已选 2 条')
      await rows[1]!.trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('read_git_diff', {
        repositoryId: 'one',
        path: '',
        staged: false,
        commit: 'second',
      })
      expect(wrapper.get('.history-split').classes()).toContain('show-diff')
      await wrapper.get('[aria-label="返回提交列表"]').trigger('click')
      expect(wrapper.get('.history-split').classes()).not.toContain('show-diff')

      const gutter = wrapper.get('[role="separator"]')
      await gutter.trigger('keydown', { key: 'ArrowRight' })
      expect(gutter.attributes('aria-valuenow')).toBe('40')
      await gutter.trigger('keydown', { key: 'End' })
      expect(gutter.attributes('aria-valuenow')).toBe('60')
      await gutter.trigger('keydown', { key: 'Home' })
      expect(gutter.attributes('aria-valuenow')).toBe('24')

      await wrapper.get('[aria-label="搜索提交说明"]').setValue('过滤')
      await button(wrapper, '搜索').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-label="全选当前列表提交"]').setValue(true)
      expect(wrapper.get('.commit-selection-bar').text()).toContain('已选 3 条')

      await button(wrapper, '清除提交筛选').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith(
        'get_git_log',
        expect.objectContaining({
          repositoryId: 'one',
          query: expect.objectContaining({ query: '', branch: '', skip: 0 }),
        }),
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('copies commit hash via context menu or Shift+F10 and appends edited work record', async () => {
    const appendReport = vi.fn().mockResolvedValue(true)
    const wrapper = await mountReady()
    try {
      await wrapper.setProps({ appendDateLabel: '2026年12月11日', appendReport })
      const entry = wrapper.get<HTMLButtonElement>('.history-entry')
      entry.element.focus()
      await entry.trigger('keydown', { key: 'F10', shiftKey: true })
      await flushPromises()
      const items = [...document.querySelectorAll('.git-context-menu [role="menuitem"]')].map((el) =>
        el.textContent?.trim(),
      )
      expect(items).toEqual([
        '查看提交差异',
        '选择此提交',
        '获取选中提交信息',
        'Cherry-pick 到当前分支',
        '基于此提交新建分支…',
        '复制提交哈希',
        '复制提交说明',
      ])
      await menuItem('复制提交哈希').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('copy_content', { content: 'abc1234' })

      await wrapper.get('[aria-label="选择提交 abc1234"]').setValue(true)
      await button(wrapper, '获取提交信息').trigger('click')
      await button(wrapper, '工作记录').trigger('click')
      await wrapper.get('[aria-label="选中提交的工作记录"]').setValue('人工确认的工作记录')
      await button(wrapper, '追加工作记录到日报').trigger('click')
      await flushPromises()
      expect(appendReport).toHaveBeenCalledExactlyOnceWith('人工确认的工作记录')
    } finally {
      wrapper.unmount()
    }
  })
})

describe('Git workbench usability and AI summary collection', () => {
  it('shows active branch status in toolbar, toggles streamlined help guide, and surfaces refresh errors via toast', async () => {
    const wrapper = await mountReady()
    try {
      expect(wrapper.get('.toolbar-branch').text()).toContain('main')
      await button(wrapper, '工作台使用说明').trigger('click')
      const help = wrapper.get('.workbench-help-panel')
      expect(help.text()).toContain('提交 (Commit)')
      expect(help.text()).toContain('分支弹窗与变基')
      await button(wrapper, '关闭使用说明').trigger('click')
      expect(wrapper.find('.workbench-help-panel').exists()).toBe(false)

      invoke.mockRejectedValue(new Error('仓库目录不存在'))
      await button(wrapper, '刷新 Git 仓库').trigger('click')
      await flushPromises()
      const errToast = messages.value.find((m) => m.tone === 'error' && m.text.includes('仓库目录不存在'))
      expect(errToast).toBeDefined()
      errToast!.actions!.find((a) => a.label === '仓库配置')!.run()
      expect(wrapper.emitted('configureRepositories')).toHaveLength(1)
      dismissMessage(errToast!.id)
      expect(messages.value.some((m) => m.text.includes('仓库目录不存在'))).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('allows cancelling AI summary, resetting edited records, and returning to history in GitCommitCollection', async () => {
    const appendReport = vi.fn().mockResolvedValue(true)
    const pendingAi = deferred<string>()
    const wrapper = await mountReady(state(), {
      appendDateLabel: '2026年12月12日',
      appendReport,
    })
    const baseImpl = invoke.getMockImplementation()!
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'summarize_entries') return pendingAi.promise
      return baseImpl(command, args)
    })

    try {
      await wrapper.get('[aria-label="选择提交 abc1234"]').setValue(true)
      await button(wrapper, '获取提交信息').trigger('click')
      await button(wrapper, '工作记录').trigger('click')

      const editor = wrapper.get<HTMLTextAreaElement>('[aria-label="选中提交的工作记录"]')
      const initial = editor.element.value
      await editor.setValue('临时修改内容')
      await button(wrapper, '恢复原始提取').trigger('click')
      expect(editor.element.value).toBe(initial)

      await button(wrapper, 'AI 归纳追加到日报').trigger('click')
      await flushPromises()
      const cancelCall = invoke.mock.calls.find(([cmd]) => cmd === 'summarize_entries')![1].requestId
      await button(wrapper, '停止归纳').trigger('click')
      expect(invoke).toHaveBeenCalledWith('cancel_ai', { requestId: cancelCall })
      expect(messages.value.some((m) => m.text.includes('已停止 AI 归纳'))).toBe(true)
      pendingAi.resolve('迟到的结果')
      await flushPromises()
      expect(appendReport).not.toHaveBeenCalled()

      await button(wrapper, '返回列表').trigger('click')
      expect(wrapper.find('.history-view').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })
})

describe('useGitWorkbench request lifecycle', () => {
  it('drops an older repository refresh after a newer repository is selected', async () => {
    const first = deferred<GitStatusResult>()
    const second = deferred<GitStatusResult>()
    invoke.mockImplementation(async (command: string, args?: { repositoryId?: string }) => {
      if (command === 'get_git_status') {
        return args?.repositoryId === 'one' ? first.promise : second.promise
      }
      if (command === 'list_branches') {
        return { current: 'feature', detached: false, branches: [], tags: [] }
      }
      if (command === 'stash_list') return []
      return undefined
    })
    let scope = { repositoryId: 'one' }
    const git = useGitWorkbench(() => scope)
    const oldRead = git.refresh()
    scope = { repositoryId: 'two' }
    const newRead = git.refresh()
    second.resolve(toStatusResult('two', state({ root: '/tmp/project-two', branch: 'feature' })))
    expect(await newRead).toBe(true)
    first.resolve(toStatusResult('one', state()))
    expect(await oldRead).toBe(false)
    expect(git.repository.value?.root).toBe('/tmp/project-two')
    expect(git.repository.value?.branch).toBe('develop')
  })

  it('invalidates pending diff and history responses when cleared', async () => {
    const diff = deferred<{ text: string; truncated: boolean }>()
    const history = deferred<{ commits: GitHistoryCommit[]; hasMore: boolean }>()
    invoke.mockImplementation((command: string) => {
      if (command === 'read_git_diff') return diff.promise
      if (command === 'read_git_history') return history.promise
      return Promise.resolve(undefined)
    })
    const git = useGitWorkbench(() => ({ repositoryId: 'one' }))
    const diffRead = git.showDiff({ commit: 'abc1234' })
    const historyRead = git.loadHistory({ query: '', reference: '', skip: 0 })
    git.clear()
    diff.resolve({ text: 'old content', truncated: false })
    history.resolve({ commits: [commit('old')], hasMore: false })
    expect(await diffRead).toBe(false)
    expect(await historyRead).toBe(false)
    expect(git.diff.value).toBeNull()
    expect(git.history.value).toBeNull()
  })

  it('explains desktop requirement outside Tauri', async () => {
    const git = useGitWorkbench(() => ({ repositoryId: 'one' }))
    desktop.value = false
    expect(await git.refresh()).toBe(false)
    expect(git.error.value).toContain('桌面')
    expect(await git.loadHistory({ query: '', reference: '', skip: 0 })).toBe(false)
    expect(git.error.value).toContain('桌面')
  })
})

describe('OpenIDEA commit, branch popover, diff viewer, and sync workflows', () => {
  it('stages files, switches to side-by-side diff, generates AI commit message, and commits with push', async () => {
    const wrapper = await mountReady(
      state({
        files: [sampleFile, sampleStagedFile],
        upstream: 'origin/main',
        remotes: ['origin'],
      }),
    )
    try {
      await wrapper.get('[aria-label="并排对比视图"]').trigger('click')
      expect(wrapper.find('.diff-side-by-side').exists()).toBe(true)

      await wrapper.get('[aria-label="暂存 src/App.vue"]').setValue(true)
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('stage_files', {
        repositoryId: 'one',
        paths: ['src/App.vue'],
      })

      const baseImpl = invoke.getMockImplementation()!
      invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
        if (command === 'generate_git_commit_message') return 'feat: 完成工作流集成'
        return baseImpl(command, args)
      })

      await wrapper.get('[aria-label="AI 生成提交说明"]').trigger('click')
      await flushPromises()
      const textarea = wrapper.get<HTMLTextAreaElement>('[aria-label="Git 提交说明"]')
      expect(textarea.element.value).toBe('feat: 完成工作流集成')

      await button(wrapper, '提交并推送').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('commit_changes', {
        repositoryId: 'one',
        message: 'feat: 完成工作流集成',
        amend: false,
        noVerify: false,
        push: true,
      })
    } finally {
      wrapper.unmount()
    }
  })

  it('expands branch submenu to checkout/rebase, manages stashes, and triggers fetch/pull', async () => {
    const wrapper = await mountReady(
      state({
        files: [],
        upstream: 'origin/main',
        remotes: ['origin'],
        stashes: [{ reference: 'stash@{0}', message: 'WIP on main' }],
      }),
    )
    try {
      await wrapper.get('[aria-label="分支与 Stash 管理"]').trigger('click')
      await flushPromises()
      const popover = document.querySelector('.git-branch-popover')!
      expect(popover.textContent).toContain('feature')
      expect(popover.textContent).toContain('WIP on main')

      const featureBtn = [...popover.querySelectorAll<HTMLButtonElement>('.branch-main-btn')].find((b) =>
        b.textContent?.includes('feature'),
      )!
      featureBtn.click()
      await flushPromises()

      const checkoutBtn = [...popover.querySelectorAll<HTMLButtonElement>('.submenu-item')].find((b) =>
        b.textContent?.includes('Checkout'),
      )!
      checkoutBtn.click()
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('checkout_branch', {
        repositoryId: 'one',
        reference: 'feature',
      })

      await wrapper.get('[aria-label="获取远端更新 (Fetch)"]').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('git_fetch', {
        repositoryId: 'one',
        remote: undefined,
        prune: true,
      })

      await wrapper.get('[aria-label="拉取更新 (Pull)"]').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('git_pull', {
        repositoryId: 'one',
        rebase: false,
      })
    } finally {
      wrapper.unmount()
    }
  })

  it('shows commit detail, changed files list, and single-file diff in 3-pane history view', async () => {
    const wrapper = await mountReady()
    try {
      await wrapper.get('.history-entry').trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('get_commit_detail', {
        repositoryId: 'one',
        commit: 'abc1234',
      })
      const fileChip = wrapper.findAll('.commit-file-chip').find((b) => b.text().includes('App.vue'))!
      await fileChip.trigger('click')
      await flushPromises()
      expect(invoke).toHaveBeenCalledWith('get_file_diff', {
        repositoryId: 'one',
        path: 'src/App.vue',
        staged: false,
        commit: 'abc1234',
      })
    } finally {
      wrapper.unmount()
    }
  })
})
