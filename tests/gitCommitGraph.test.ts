import { describe, expect, it } from 'vitest'
import { buildCommitGraph, formatCommitRelativeTime, fuzzyMatch } from '../src/lib/gitCommitGraph'

describe('gitCommitGraph helpers', () => {
  it('computes stable lanes and merge edges for commit DAGs', () => {
    const rows = buildCommitGraph([
      { hash: 'c4', parents: ['c3', 'c2'] }, // merge commit
      { hash: 'c3', parents: ['c1'] },
      { hash: 'c2', parents: ['c1'] },
      { hash: 'c1', parents: [] },
    ])
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({ hash: 'c4', lane: 0, isMerge: true, laneCount: 2 })
    expect(rows[1]).toMatchObject({ hash: 'c3', lane: 0, isMerge: false })
    expect(rows[2]).toMatchObject({ hash: 'c2', lane: 1, isMerge: false })
    expect(rows[3]).toMatchObject({ hash: 'c1', lane: 0, isMerge: false })
  })

  it('matches substrings and fuzzy initials for branch/file Speed Search', () => {
    expect(fuzzyMatch('feat/openidea-git', 'openidea')).toBe(true)
    expect(fuzzyMatch('feat/openidea-git', 'fog')).toBe(true)
    expect(fuzzyMatch('src/components/GitWorkbench.vue', 'gwv')).toBe(true)
    expect(fuzzyMatch('main', 'dev')).toBe(false)
  })

  it('formats relative commit timestamps cleanly', () => {
    const now = new Date('2026-12-12T15:00:00+08:00').getTime()
    expect(formatCommitRelativeTime(Math.floor((now - 20_000) / 1000), now)).toBe('刚刚')
    expect(formatCommitRelativeTime(Math.floor((now - 15 * 60_000) / 1000), now)).toBe('15 分钟前')
    expect(formatCommitRelativeTime(Math.floor((now - 3 * 3600_000) / 1000), now)).toBe('3 小时前')
    expect(formatCommitRelativeTime(Math.floor((now - 26 * 3600_000) / 1000), now)).toBe('昨天')
  })
})
