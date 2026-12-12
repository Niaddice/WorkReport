import type { GitStatusEntry, GitStatusResult } from './gitApi'
import type { GitBranch, GitCommitFile, GitFileStatus } from './useGitWorkbench'

export type ChangeSectionId = 'conflicts' | 'staged' | 'unstaged' | 'untracked'

export interface ChangeEntry {
  key: string
  section: ChangeSectionId
  path: string
  originalPath: string | null
  statusCode: string
  statusTone: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict'
  staged: boolean
  conflicted: boolean
  additions: number
  deletions: number
  binary: boolean
}

export interface ChangeGroup {
  id: ChangeSectionId
  label: string
  entries: ChangeEntry[]
}

export interface ChangeTreeFolder {
  kind: 'folder'
  key: string
  name: string
  path: string
  entries: ChangeEntry[]
  children: Array<ChangeTreeFolder | ChangeTreeFile>
}

export interface ChangeTreeFile {
  kind: 'file'
  key: string
  name: string
  dir: string
  entry: ChangeEntry
}

export type ChangeTreeNode = ChangeTreeFolder | ChangeTreeFile

function statusPresentation(
  code: string,
  conflicted: boolean,
): { statusCode: string; statusTone: ChangeEntry['statusTone'] } {
  if (conflicted || code === 'U') return { statusCode: 'U', statusTone: 'conflict' }
  if (code === '?') return { statusCode: '?', statusTone: 'untracked' }
  if (code === 'A') return { statusCode: 'A', statusTone: 'added' }
  if (code === 'D') return { statusCode: 'D', statusTone: 'deleted' }
  if (code === 'R' || code === 'C') return { statusCode: code, statusTone: 'renamed' }
  return { statusCode: code === ' ' ? 'M' : code, statusTone: 'modified' }
}

function mapStatusEntries(entries: readonly GitStatusEntry[], section: ChangeSectionId): ChangeEntry[] {
  return entries.map((item) => ({
    key: `${section}:${item.path}`,
    section,
    path: item.path,
    originalPath: item.originalPath,
    ...statusPresentation(item.status, section === 'conflicts'),
    staged: section === 'staged',
    conflicted: section === 'conflicts',
    additions: item.additions,
    deletions: item.deletions,
    binary: item.binary,
  }))
}

/** Partition structured GitStatusResult into IDEA-style groups. */
export function partitionGitStatusResult(
  status: Pick<GitStatusResult, 'conflicted' | 'staged' | 'unstaged' | 'untracked'>,
): ChangeGroup[] {
  const groups: ChangeGroup[] = []
  const conflicts = mapStatusEntries(status.conflicted, 'conflicts')
  if (conflicts.length) groups.push({ id: 'conflicts', label: '合并冲突', entries: conflicts })
  groups.push({ id: 'staged', label: '已暂存更改', entries: mapStatusEntries(status.staged, 'staged') })
  groups.push({ id: 'unstaged', label: '未暂存更改', entries: mapStatusEntries(status.unstaged, 'unstaged') })
  const untracked = mapStatusEntries(status.untracked, 'untracked')
  if (untracked.length) groups.push({ id: 'untracked', label: '未跟踪文件', entries: untracked })
  return groups
}

/** Partition repository file statuses into IDEA-style staging & worktree groups. */
export function partitionGitChanges(files: readonly GitFileStatus[] = []): ChangeGroup[] {
  const conflicts: ChangeEntry[] = []
  const staged: ChangeEntry[] = []
  const unstaged: ChangeEntry[] = []
  const untracked: ChangeEntry[] = []

  for (const file of files) {
    if (file.conflicted) {
      conflicts.push({
        key: `conflicts:${file.path}`,
        section: 'conflicts',
        path: file.path,
        originalPath: file.originalPath,
        ...statusPresentation('U', true),
        staged: false,
        conflicted: true,
        additions: 0,
        deletions: 0,
        binary: false,
      })
      continue
    }

    if (file.indexStatus === '?' && file.worktreeStatus === '?') {
      untracked.push({
        key: `untracked:${file.path}`,
        section: 'untracked',
        path: file.path,
        originalPath: file.originalPath,
        ...statusPresentation('?', false),
        staged: false,
        conflicted: false,
        additions: 0,
        deletions: 0,
        binary: false,
      })
      continue
    }

    if (file.indexStatus !== ' ' && file.indexStatus !== '?' && file.indexStatus !== '!') {
      staged.push({
        key: `staged:${file.path}`,
        section: 'staged',
        path: file.path,
        originalPath: file.originalPath,
        ...statusPresentation(file.indexStatus, false),
        staged: true,
        conflicted: false,
        additions: 0,
        deletions: 0,
        binary: false,
      })
    }

    if (file.worktreeStatus !== ' ' && file.worktreeStatus !== '?' && file.worktreeStatus !== '!') {
      unstaged.push({
        key: `unstaged:${file.path}`,
        section: 'unstaged',
        path: file.path,
        originalPath: file.originalPath,
        ...statusPresentation(file.worktreeStatus, false),
        staged: false,
        conflicted: false,
        additions: 0,
        deletions: 0,
        binary: false,
      })
    }
  }

  const groups: ChangeGroup[] = []
  if (conflicts.length) groups.push({ id: 'conflicts', label: '合并冲突', entries: conflicts })
  groups.push({ id: 'staged', label: '已暂存更改', entries: staged })
  groups.push({ id: 'unstaged', label: '未暂存更改', entries: unstaged })
  if (untracked.length) groups.push({ id: 'untracked', label: '未跟踪文件', entries: untracked })
  return groups
}

function splitPath(path: string): { dir: string; name: string } {
  const index = path.lastIndexOf('/')
  if (index < 0) return { dir: '', name: path }
  return { dir: path.slice(0, index), name: path.slice(index + 1) }
}

interface MutableFolder {
  name: string
  path: string
  folders: Map<string, MutableFolder>
  files: ChangeEntry[]
}

function compactAndSortFolder(folder: MutableFolder, section: ChangeSectionId): ChangeTreeFolder {
  const childFolders: ChangeTreeFolder[] = []
  for (const child of folder.folders.values()) {
    let current = child
    let compactedName = child.name
    // Collapse intermediate directories that only hold a single subfolder (IDEA Compact Middle Packages)
    while (current.files.length === 0 && current.folders.size === 1) {
      const onlyChild = current.folders.values().next().value as MutableFolder
      compactedName = `${compactedName}/${onlyChild.name}`
      current = onlyChild
    }
    const built = compactAndSortFolder(current, section)
    built.name = compactedName
    childFolders.push(built)
  }

  childFolders.sort((a, b) => a.name.localeCompare(b.name))
  const childFiles: ChangeTreeFile[] = [...folder.files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((entry) => {
      const { dir, name } = splitPath(entry.path)
      return {
        kind: 'file',
        key: entry.key,
        name,
        dir,
        entry,
      }
    })

  const entries = [...childFolders.flatMap((node) => node.entries), ...childFiles.map((node) => node.entry)]
  return {
    kind: 'folder',
    key: `${section}:dir:${folder.path}`,
    name: folder.name,
    path: folder.path,
    entries,
    children: [...childFolders, ...childFiles],
  }
}

/** Build a directory tree with compacted middle folders from flat change entries. */
export function buildChangeTree(entries: readonly ChangeEntry[], section: ChangeSectionId): ChangeTreeNode[] {
  const root: MutableFolder = {
    name: '',
    path: '',
    folders: new Map(),
    files: [],
  }

  for (const entry of entries) {
    const segments = entry.path.split('/').filter(Boolean)
    if (segments.length <= 1) {
      root.files.push(entry)
      continue
    }
    let cursor = root
    let currentPath = ''
    for (let i = 0; i < segments.length - 1; i++) {
      const segment = segments[i]!
      currentPath = currentPath ? `${currentPath}/${segment}` : segment
      let next = cursor.folders.get(segment)
      if (!next) {
        next = { name: segment, path: currentPath, folders: new Map(), files: [] }
        cursor.folders.set(segment, next)
      }
      cursor = next
    }
    cursor.files.push(entry)
  }

  return compactAndSortFolder(root, section).children
}

export interface ParsedCommitRef {
  label: string
  kind: 'head' | 'local' | 'remote' | 'tag'
}

/** Parse git `%D` ref decorations into IDEA-style colored badges. */
export function parseCommitRefs(refs: string, branches: readonly GitBranch[] = []): ParsedCommitRef[] {
  if (!refs.trim()) return []
  const remoteBranchNames = new Set(branches.filter((b) => b.remote).map((b) => b.name))
  const localBranchNames = new Set(branches.filter((b) => !b.remote).map((b) => b.name))
  const result: ParsedCommitRef[] = []
  for (const raw of refs.split(',')) {
    const token = raw.trim()
    if (!token) continue
    if (token.startsWith('HEAD -> ')) {
      result.push({ label: token.slice('HEAD -> '.length), kind: 'head' })
    } else if (token === 'HEAD') {
      result.push({ label: 'HEAD', kind: 'head' })
    } else if (token.startsWith('tag: ')) {
      result.push({ label: token.slice('tag: '.length), kind: 'tag' })
    } else if (remoteBranchNames.has(token) || (!localBranchNames.has(token) && /^(?:origin|upstream)\//.test(token))) {
      result.push({ label: token, kind: 'remote' })
    } else {
      result.push({ label: token, kind: 'local' })
    }
  }
  return result
}

/** Fallback commit file parser from unified diff text when dedicated file list isn't loaded. */
export function parseCommitFilesFromDiff(diffText: string): GitCommitFile[] {
  if (!diffText) return []
  const files: GitCommitFile[] = []
  const seen = new Set<string>()
  for (const line of diffText.split('\n')) {
    const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
    if (!match) continue
    const oldPath = match[1]!
    const newPath = match[2]!
    if (seen.has(newPath)) continue
    seen.add(newPath)
    files.push({
      path: newPath,
      originalPath: oldPath !== newPath ? oldPath : null,
      status: oldPath !== newPath ? 'R' : 'M',
    })
  }
  return files
}
