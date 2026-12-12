import { describe, expect, it } from 'vitest'
import {
  buildChangeTree,
  parseCommitFilesFromDiff,
  parseCommitRefs,
  partitionGitChanges,
} from '../src/lib/gitChangesTree'
import type { GitFileStatus } from '../src/lib/useGitWorkbench'

describe('gitChangesTree helpers', () => {
  it('partitions staged, unstaged, untracked, and conflicted files into IDEA groups', () => {
    const files: GitFileStatus[] = [
      { path: 'src/a.ts', originalPath: null, indexStatus: 'M', worktreeStatus: 'M', conflicted: false },
      { path: 'src/new.ts', originalPath: null, indexStatus: 'A', worktreeStatus: ' ', conflicted: false },
      { path: 'README.md', originalPath: null, indexStatus: '?', worktreeStatus: '?', conflicted: false },
      { path: 'merge.txt', originalPath: null, indexStatus: 'U', worktreeStatus: 'U', conflicted: true },
    ]
    const groups = partitionGitChanges(files)
    expect(groups.map((g) => [g.id, g.entries.map((e) => e.path)])).toEqual([
      ['conflicts', ['merge.txt']],
      ['staged', ['src/a.ts', 'src/new.ts']],
      ['unstaged', ['src/a.ts']],
      ['untracked', ['README.md']],
    ])
  })

  it('compacts middle folders in directory tree mode', () => {
    const files: GitFileStatus[] = [
      {
        path: 'src/components/git/GitWorkbench.vue',
        originalPath: null,
        indexStatus: ' ',
        worktreeStatus: 'M',
        conflicted: false,
      },
      {
        path: 'src/components/git/GitBranchPopover.vue',
        originalPath: null,
        indexStatus: ' ',
        worktreeStatus: 'M',
        conflicted: false,
      },
      {
        path: 'package.json',
        originalPath: null,
        indexStatus: ' ',
        worktreeStatus: 'M',
        conflicted: false,
      },
    ]
    const unstaged = partitionGitChanges(files).find((g) => g.id === 'unstaged')!
    const tree = buildChangeTree(unstaged.entries, 'unstaged')
    expect(tree[0]).toMatchObject({
      kind: 'folder',
      name: 'src/components/git',
      path: 'src/components/git',
    })
    expect(tree[1]).toMatchObject({
      kind: 'file',
      name: 'package.json',
    })
  })

  it('parses commit refs into typed pills and extracts fallback files from unified diffs', () => {
    expect(parseCommitRefs('HEAD -> main, origin/main, tag: v1.0.0, feat/ui')).toEqual([
      { label: 'main', kind: 'head' },
      { label: 'origin/main', kind: 'remote' },
      { label: 'v1.0.0', kind: 'tag' },
      { label: 'feat/ui', kind: 'local' },
    ])

    const parsed = parseCommitFilesFromDiff(
      'diff --git a/src/a.ts b/src/a.ts\nindex 1..2 100644\n--- a/src/a.ts\n+++ b/src/a.ts\ndiff --git a/old.ts b/new.ts\n',
    )
    expect(parsed).toEqual([
      { path: 'src/a.ts', originalPath: null, status: 'M' },
      { path: 'new.ts', originalPath: 'old.ts', status: 'R' },
    ])
  })
})
