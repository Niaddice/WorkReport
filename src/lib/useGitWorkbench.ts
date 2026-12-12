import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { ref } from 'vue'
import {
  gitApi,
  type CommitResult,
  type FileDiffPayload,
  type GitBranchItem,
  type GitCommitDetail,
  type GitCommitDetailFile,
  type GitLogCommit,
  type GitLogQuery,
  type GitStatusResult,
  type GitStashEntry,
} from './gitApi'

export interface GitFileStatus {
  path: string
  originalPath: string | null
  indexStatus: string
  worktreeStatus: string
  conflicted: boolean
}

export interface GitBranch {
  name: string
  remote: boolean
  current: boolean
  upstream: string | null
  ahead?: number
  behind?: number
  lastCommitHash?: string
  lastCommitSubject?: string
}

export interface GitStash {
  reference: string
  message: string
  branch?: string
  timestamp?: number
}

export interface GitRepositoryState {
  root: string
  branch: string
  detached: boolean
  upstream?: string | null
  ahead?: number
  behind?: number
  files?: GitFileStatus[]
  status?: GitStatusResult
  branches: GitBranch[]
  tags?: string[]
  stashes?: GitStash[]
  remotes?: string[]
}

export interface GitHistoryCommit {
  hash: string
  shortHash?: string
  parents: string[]
  author: string
  email: string
  timestamp?: number
  committedAt: string
  message: string
  subject?: string
  body?: string
  refs: string
}

export interface GitHistoryResult {
  commits: GitHistoryCommit[]
  hasMore: boolean
}

export interface GitDiffResult {
  text: string
  truncated: boolean
  payload?: FileDiffPayload
}

export interface GitCommitFile {
  path: string
  originalPath: string | null
  status: string
  additions?: number
  deletions?: number
  binary?: boolean
}

export interface GitWorkbenchScope {
  repositoryId: string
}

function toLegacyFiles(status: GitStatusResult): GitFileStatus[] {
  const result: GitFileStatus[] = []
  const byPath = new Map<string, GitFileStatus>()

  for (const item of status.conflicted) {
    byPath.set(item.path, {
      path: item.path,
      originalPath: item.originalPath,
      indexStatus: 'U',
      worktreeStatus: 'U',
      conflicted: true,
    })
  }
  for (const item of status.staged) {
    byPath.set(item.path, {
      path: item.path,
      originalPath: item.originalPath,
      indexStatus: item.status,
      worktreeStatus: ' ',
      conflicted: false,
    })
  }
  for (const item of status.unstaged) {
    const existing = byPath.get(item.path)
    if (existing) {
      existing.worktreeStatus = item.status
    } else {
      byPath.set(item.path, {
        path: item.path,
        originalPath: item.originalPath,
        indexStatus: ' ',
        worktreeStatus: item.status,
        conflicted: false,
      })
    }
  }
  for (const item of status.untracked) {
    byPath.set(item.path, {
      path: item.path,
      originalPath: item.originalPath,
      indexStatus: '?',
      worktreeStatus: '?',
      conflicted: false,
    })
  }
  for (const entry of byPath.values()) {
    result.push(entry)
  }
  return result
}

function logCommitToHistoryCommit(commit: GitLogCommit): GitHistoryCommit {
  return {
    hash: commit.hash,
    shortHash: commit.shortHash,
    parents: commit.parents,
    author: commit.author,
    email: commit.email,
    timestamp: commit.timestamp,
    committedAt: commit.committedAt,
    message: commit.body ? `${commit.subject}\n\n${commit.body}` : commit.subject,
    subject: commit.subject,
    body: commit.body,
    refs: commit.rawRefs,
  }
}

/** Each view has its own revision; late responses never replace a newer selection. */
export function useGitWorkbench(scope: () => GitWorkbenchScope) {
  const repository = ref<GitRepositoryState | null>(null)
  const status = ref<GitStatusResult | null>(null)
  const history = ref<GitHistoryResult | null>(null)
  const diff = ref<GitDiffResult | null>(null)
  const commitDetail = ref<GitCommitDetail | null>(null)
  const commitFiles = ref<GitCommitFile[]>([])
  const recentMessages = ref<string[]>([])
  const loading = ref(false)
  const historyLoading = ref(false)
  const diffLoading = ref(false)
  const commitFilesLoading = ref(false)
  const actionLoading = ref(false)
  const actionProgressLabel = ref('')
  const generatingCommitMessage = ref(false)
  const error = ref('')
  let scopeRevision = 0
  let repositoryRevision = 0
  let historyRevision = 0
  let diffRevision = 0
  let commitFilesRevision = 0
  let commitMessageRevision = 0
  let activeCommitMessageRequestId = ''

  function context() {
    const value = { ...scope() }
    const revision = scopeRevision
    return {
      value,
      valid: () => revision === scopeRevision && value.repositoryId === scope().repositoryId,
    }
  }

  function assertDesktop(value: GitWorkbenchScope) {
    if (!isTauri()) throw new Error('请在桌面应用中管理本地 Git 仓库。')
    if (!value.repositoryId) throw new Error('请先选择 Git 仓库。')
  }

  function clear() {
    scopeRevision++
    repositoryRevision++
    historyRevision++
    diffRevision++
    commitFilesRevision++
    commitMessageRevision++
    if (activeCommitMessageRequestId) {
      const requestId = activeCommitMessageRequestId
      activeCommitMessageRequestId = ''
      if (isTauri()) void invoke('cancel_git_commit_message', { requestId }).catch(() => {})
    }
    repository.value = null
    status.value = null
    history.value = null
    diff.value = null
    commitDetail.value = null
    commitFiles.value = []
    loading.value = false
    historyLoading.value = false
    diffLoading.value = false
    commitFilesLoading.value = false
    actionLoading.value = false
    actionProgressLabel.value = ''
    generatingCommitMessage.value = false
    error.value = ''
  }

  function recordCommitMessage(message: string) {
    const trimmed = message.trim()
    if (!trimmed) return
    recentMessages.value = [trimmed, ...recentMessages.value.filter((item) => item !== trimmed)].slice(0, 12)
  }

  async function refresh(): Promise<boolean> {
    const target = context()
    const revision = ++repositoryRevision
    loading.value = true
    error.value = ''
    try {
      assertDesktop(target.value)
      const [statusRes, branchesRes, stashesRes] = await Promise.all([
        gitApi.getStatus(target.value.repositoryId).catch(() => undefined),
        gitApi.listBranches(target.value.repositoryId).catch(() => undefined),
        gitApi.stashList(target.value.repositoryId).catch(() => undefined),
      ])
      if (!target.valid() || revision !== repositoryRevision) return false

      if (statusRes) {
        status.value = statusRes
        const branches: GitBranch[] = (branchesRes?.branches ?? []).map((b: GitBranchItem) => ({
          name: b.name,
          remote: b.remote,
          current: b.current,
          upstream: b.upstream,
          ahead: b.ahead,
          behind: b.behind,
          lastCommitHash: b.lastCommitHash,
          lastCommitSubject: b.lastCommitSubject,
        }))
        const stashes: GitStash[] = (stashesRes ?? []).map((s: GitStashEntry) => ({
          reference: s.reference,
          message: s.message,
          branch: s.branch,
          timestamp: s.timestamp,
        }))
        repository.value = {
          root: statusRes.root,
          branch: statusRes.branch,
          detached: statusRes.detached,
          upstream: statusRes.upstream,
          ahead: statusRes.ahead,
          behind: statusRes.behind,
          files: toLegacyFiles(statusRes),
          status: statusRes,
          branches,
          tags: branchesRes?.tags ?? [],
          stashes,
          remotes: statusRes.remotes,
        }
        return true
      }

      // Fallback for legacy mocks / compatibility
      const value = await invoke<GitRepositoryState>('read_git_repository', target.value)
      if (!target.valid() || revision !== repositoryRevision) return false
      status.value = null
      repository.value = value
      return true
    } catch (cause) {
      if (target.valid() && revision === repositoryRevision) error.value = `读取仓库失败：${String(cause)}`
      return false
    } finally {
      if (target.valid() && revision === repositoryRevision) loading.value = false
    }
  }

  async function loadHistory(
    options: { query: string; reference: string; skip: number } & Partial<GitLogQuery>,
  ): Promise<boolean> {
    const target = context()
    const revision = ++historyRevision
    historyLoading.value = true
    error.value = ''
    if (!options.skip) history.value = null
    try {
      assertDesktop(target.value)
      const logQuery: GitLogQuery = {
        branch: options.branch ?? options.reference,
        author: options.author,
        query: options.query,
        path: options.path,
        since: options.since,
        until: options.until,
        skip: options.skip,
        limit: options.limit,
      }
      const page = await gitApi.getLog(target.value.repositoryId, logQuery).catch(() => undefined)
      if (!target.valid() || revision !== historyRevision) return false

      if (page) {
        const mapped = page.commits.map(logCommitToHistoryCommit)
        history.value = options.skip
          ? { commits: [...(history.value?.commits ?? []), ...mapped], hasMore: page.hasMore }
          : { commits: mapped, hasMore: page.hasMore }
        return true
      }

      const value = await invoke<GitHistoryResult>('read_git_history', {
        repositoryId: target.value.repositoryId,
        query: options.query,
        reference: options.reference,
        skip: options.skip,
      })
      if (!target.valid() || revision !== historyRevision) return false
      history.value = options.skip
        ? { commits: [...(history.value?.commits ?? []), ...value.commits], hasMore: value.hasMore }
        : value
      return true
    } catch (cause) {
      if (target.valid() && revision === historyRevision) error.value = `读取历史失败：${String(cause)}`
      return false
    } finally {
      if (target.valid() && revision === historyRevision) historyLoading.value = false
    }
  }

  async function showDiff(options: { commit?: string; path?: string; staged?: boolean }): Promise<boolean> {
    const target = context()
    const revision = ++diffRevision
    diff.value = null
    diffLoading.value = true
    error.value = ''
    try {
      assertDesktop(target.value)
      if (options.path) {
        const payload = await gitApi
          .getFileDiff(target.value.repositoryId, options.path, !!options.staged, options.commit || undefined)
          .catch(() => undefined)
        if (!target.valid() || revision !== diffRevision) return false
        if (payload) {
          diff.value = {
            text: payload.rawDiff,
            truncated: payload.truncated,
            payload,
          }
          return true
        }
      }

      const value = await invoke<GitDiffResult>('read_git_diff', {
        ...target.value,
        path: options.path ?? '',
        staged: !!options.staged,
        commit: options.commit ?? '',
      })
      if (!target.valid() || revision !== diffRevision) return false
      diff.value = value
      return true
    } catch (cause) {
      if (target.valid() && revision === diffRevision) error.value = `读取差异失败：${String(cause)}`
      return false
    } finally {
      if (target.valid() && revision === diffRevision) diffLoading.value = false
    }
  }

  async function loadCommitDetail(commit: string): Promise<GitCommitFile[]> {
    const target = context()
    const revision = ++commitFilesRevision
    commitDetail.value = null
    commitFiles.value = []
    commitFilesLoading.value = true
    try {
      assertDesktop(target.value)
      const detail = await gitApi.getCommitDetail(target.value.repositoryId, commit).catch(() => undefined)
      if (!target.valid() || revision !== commitFilesRevision) return []
      if (detail) {
        commitDetail.value = detail
        commitFiles.value = detail.files.map((file: GitCommitDetailFile) => ({
          path: file.path,
          originalPath: file.originalPath,
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
          binary: file.binary,
        }))
        return commitFiles.value
      }

      const files = await invoke<GitCommitFile[] | undefined>('read_git_commit_files', {
        ...target.value,
        commit,
      }).catch(() => undefined)
      if (!target.valid() || revision !== commitFilesRevision) return []
      commitFiles.value = Array.isArray(files) ? files : []
      return commitFiles.value
    } catch {
      if (target.valid() && revision === commitFilesRevision) {
        commitDetail.value = null
        commitFiles.value = []
      }
      return []
    } finally {
      if (target.valid() && revision === commitFilesRevision) commitFilesLoading.value = false
    }
  }

  async function executeOp<T>(label: string, fn: (repositoryId: string) => Promise<T>): Promise<T | null> {
    const target = context()
    actionLoading.value = true
    actionProgressLabel.value = label
    error.value = ''
    try {
      assertDesktop(target.value)
      const result = await fn(target.value.repositoryId)
      if (!target.valid()) return null
      return result
    } catch (cause) {
      if (target.valid()) error.value = String(cause)
      return null
    } finally {
      if (target.valid()) {
        actionLoading.value = false
        actionProgressLabel.value = ''
      }
    }
  }

  async function commitWithOptions(options: {
    message: string
    amend?: boolean
    noVerify?: boolean
    push?: boolean
    forceWithLease?: boolean
  }): Promise<CommitResult | null> {
    recordCommitMessage(options.message)
    return executeOp(options.push ? '正在提交并推送…' : '正在提交更改…', async (repoId) => {
      const result = await gitApi.commitChanges(repoId, {
        message: options.message,
        amend: options.amend,
        noVerify: options.noVerify,
        push: options.push && !options.forceWithLease,
      })
      if (options.push && options.forceWithLease) {
        try {
          await gitApi.push(repoId, { forceWithLease: true })
          return { ...result, pushed: true, pushError: null }
        } catch (err) {
          return { ...result, pushed: false, pushError: String(err) }
        }
      }
      return result
    })
  }

  async function generateCommitMessage(onChunk?: (partial: string) => void): Promise<string | null> {
    const target = context()
    if (generatingCommitMessage.value) return null
    const revision = ++commitMessageRevision
    const requestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `git-msg-${Date.now()}`
    activeCommitMessageRequestId = requestId
    generatingCommitMessage.value = true
    error.value = ''
    let accumulated = ''
    try {
      assertDesktop(target.value)
      const onChunkChannel = new Channel<string>()
      onChunkChannel.onmessage = (chunk) => {
        if (!target.valid() || revision !== commitMessageRevision || activeCommitMessageRequestId !== requestId) return
        accumulated += chunk
        onChunk?.(accumulated)
      }
      const message = await invoke<string>('generate_git_commit_message', {
        ...target.value,
        requestId,
        onChunk: onChunkChannel,
      })
      if (!target.valid() || revision !== commitMessageRevision || activeCommitMessageRequestId !== requestId) {
        return null
      }
      return message
    } catch (cause) {
      if (target.valid() && revision === commitMessageRevision && activeCommitMessageRequestId === requestId) {
        error.value = `生成提交说明失败：${String(cause)}`
      }
      return null
    } finally {
      if (activeCommitMessageRequestId === requestId) {
        activeCommitMessageRequestId = ''
        generatingCommitMessage.value = false
      }
    }
  }

  function cancelCommitMessage() {
    const requestId = activeCommitMessageRequestId
    commitMessageRevision++
    activeCommitMessageRequestId = ''
    generatingCommitMessage.value = false
    if (requestId && isTauri()) {
      void invoke('cancel_git_commit_message', { requestId }).catch(() => {})
    }
  }

  function clearDiff() {
    diffRevision++
    commitFilesRevision++
    diff.value = null
    commitDetail.value = null
    commitFiles.value = []
    diffLoading.value = false
    commitFilesLoading.value = false
  }

  return {
    repository,
    status,
    history,
    diff,
    commitDetail,
    commitFiles,
    recentMessages,
    loading,
    historyLoading,
    diffLoading,
    commitFilesLoading,
    actionLoading,
    actionProgressLabel,
    generatingCommitMessage,
    error,
    refresh,
    loadHistory,
    showDiff,
    loadCommitDetail,
    executeOp,
    commitWithOptions,
    generateCommitMessage,
    cancelCommitMessage,
    clearDiff,
    clear,
  }
}
