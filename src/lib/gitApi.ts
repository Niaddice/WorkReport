import { invoke } from '@tauri-apps/api/core'

export interface GitStatusEntry {
  path: string
  originalPath: string | null
  status: string
  additions: number
  deletions: number
  binary: boolean
}

export interface GitStatusResult {
  root: string
  branch: string
  detached: boolean
  upstream: string | null
  ahead: number
  behind: number
  remotes: string[]
  staged: GitStatusEntry[]
  unstaged: GitStatusEntry[]
  untracked: GitStatusEntry[]
  conflicted: GitStatusEntry[]
}

export interface DiffLineItem {
  kind: 'context' | 'add' | 'remove'
  oldLine: number | null
  newLine: number | null
  content: string
}

export interface DiffHunk {
  header: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  patch: string
  lines: DiffLineItem[]
}

export interface FileDiffPayload {
  path: string
  staged: boolean
  commit: string
  isBinary: boolean
  truncated: boolean
  rawDiff: string
  originalContent: string
  modifiedContent: string
  hunks: DiffHunk[]
}

export interface CommitResult {
  hash: string
  output: string
  pushed: boolean
  pushError: string | null
}

export interface GitLogQuery {
  branch?: string
  author?: string
  query?: string
  path?: string
  since?: string
  until?: string
  skip?: number
  limit?: number
}

export interface GitRefDecoration {
  name: string
  kind: 'head' | 'local' | 'remote' | 'tag'
}

export interface GitLogCommit {
  hash: string
  shortHash: string
  parents: string[]
  author: string
  email: string
  timestamp: number
  committedAt: string
  subject: string
  body: string
  rawRefs: string
  refs: GitRefDecoration[]
}

export interface GitLogPage {
  commits: GitLogCommit[]
  hasMore: boolean
}

export interface GitCommitDetailFile {
  path: string
  originalPath: string | null
  status: string
  additions: number
  deletions: number
  binary: boolean
}

export interface GitCommitDetail {
  hash: string
  shortHash: string
  parents: string[]
  author: string
  email: string
  timestamp: number
  committedAt: string
  subject: string
  body: string
  rawRefs: string
  refs: GitRefDecoration[]
  files: GitCommitDetailFile[]
}

export interface GitBranchItem {
  name: string
  remote: boolean
  current: boolean
  upstream: string | null
  ahead: number
  behind: number
  lastCommitHash: string
  lastCommitSubject: string
}

export interface GitBranchesResult {
  current: string
  detached: boolean
  branches: GitBranchItem[]
  tags: string[]
}

export interface GitStashEntry {
  reference: string
  index: number
  branch: string
  message: string
  timestamp: number
}

export const gitApi = {
  getStatus: (repositoryId: string) => invoke<GitStatusResult>('get_git_status', { repositoryId }),

  stageFiles: (repositoryId: string, paths: string[]) => invoke<string>('stage_files', { repositoryId, paths }),

  unstageFiles: (repositoryId: string, paths: string[]) => invoke<string>('unstage_files', { repositoryId, paths }),

  rollbackFiles: (repositoryId: string, paths: string[]) => invoke<string>('rollback_files', { repositoryId, paths }),

  getFileDiff: (repositoryId: string, path: string, staged: boolean, commit?: string) =>
    invoke<FileDiffPayload>('get_file_diff', { repositoryId, path, staged, commit }),

  stageHunk: (repositoryId: string, patch: string) => invoke<string>('stage_hunk', { repositoryId, patch }),

  unstageHunk: (repositoryId: string, patch: string) => invoke<string>('unstage_hunk', { repositoryId, patch }),

  rollbackHunk: (repositoryId: string, patch: string) => invoke<string>('rollback_hunk', { repositoryId, patch }),

  commitChanges: (
    repositoryId: string,
    options: { message: string; amend?: boolean; noVerify?: boolean; push?: boolean },
  ) =>
    invoke<CommitResult>('commit_changes', {
      repositoryId,
      message: options.message,
      amend: !!options.amend,
      noVerify: !!options.noVerify,
      push: !!options.push,
    }),

  getLog: (repositoryId: string, query?: GitLogQuery) => invoke<GitLogPage>('get_git_log', { repositoryId, query }),

  getCommitDetail: (repositoryId: string, commit: string) =>
    invoke<GitCommitDetail>('get_commit_detail', { repositoryId, commit }),

  listBranches: (repositoryId: string) => invoke<GitBranchesResult>('list_branches', { repositoryId }),

  checkoutBranch: (repositoryId: string, reference: string) =>
    invoke<string>('checkout_branch', { repositoryId, reference }),

  createBranch: (repositoryId: string, options: { name: string; startPoint?: string; checkout?: boolean }) =>
    invoke<string>('create_branch', {
      repositoryId,
      name: options.name,
      startPoint: options.startPoint,
      checkout: options.checkout ?? true,
    }),

  mergeBranch: (repositoryId: string, reference: string, mode?: 'default' | 'ff-only' | 'no-ff') =>
    invoke<string>('merge_branch', { repositoryId, reference, mode }),

  rebaseBranch: (
    repositoryId: string,
    options: { onto?: string; actionMode?: 'start' | 'continue' | 'abort' | 'skip' },
  ) => invoke<string>('rebase_branch', { repositoryId, onto: options.onto, actionMode: options.actionMode }),

  cherryPick: (
    repositoryId: string,
    options: { commit?: string; actionMode?: 'pick' | 'continue' | 'abort' | 'skip' },
  ) => invoke<string>('cherry_pick', { repositoryId, commit: options.commit, actionMode: options.actionMode }),

  deleteBranch: (repositoryId: string, name: string, force = false) =>
    invoke<string>('delete_branch', { repositoryId, name, force }),

  renameBranch: (repositoryId: string, oldName: string, newName: string) =>
    invoke<string>('rename_branch', { repositoryId, oldName, newName }),

  fetch: (repositoryId: string, options?: { remote?: string; prune?: boolean }) =>
    invoke<string>('git_fetch', {
      repositoryId,
      remote: options?.remote,
      prune: options?.prune ?? true,
    }),

  pull: (repositoryId: string, rebase = false) => invoke<string>('git_pull', { repositoryId, rebase }),

  push: (repositoryId: string, options?: { forceWithLease?: boolean; setUpstream?: boolean }) =>
    invoke<string>('git_push', {
      repositoryId,
      forceWithLease: !!options?.forceWithLease,
      setUpstream: !!options?.setUpstream,
    }),

  stashSave: (repositoryId: string, options?: { message?: string; includeUntracked?: boolean }) =>
    invoke<string>('stash_save', {
      repositoryId,
      message: options?.message,
      includeUntracked: options?.includeUntracked ?? true,
    }),

  stashList: (repositoryId: string) => invoke<GitStashEntry[]>('stash_list', { repositoryId }),

  stashApply: (repositoryId: string, reference: string) => invoke<string>('stash_apply', { repositoryId, reference }),

  stashPop: (repositoryId: string, reference: string) => invoke<string>('stash_pop', { repositoryId, reference }),

  stashDrop: (repositoryId: string, reference: string) => invoke<string>('stash_drop', { repositoryId, reference }),
}
