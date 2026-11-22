import { describe, expect, it, vi } from 'vitest'
import {
  formatCommitsForDirectJournal,
  formatCommitsForJournalDraft,
  useGitJournalDraft,
  type GitDailyLogResult,
} from '../src/lib/useGitJournalDraft'

const { invoke, isTauri } = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => true),
}))

vi.mock('@tauri-apps/api/core', () => {
  class MockChannel {
    onmessage: (chunk: unknown) => void = () => {}
  }
  return {
    invoke,
    isTauri,
    Channel: MockChannel,
  }
})

describe('useGitJournalDraft', () => {
  it('formats commits from multiple repositories into readable text', () => {
    const dailyLog: GitDailyLogResult = {
      date: '20261108',
      startDate: '20261108',
      endDate: '20261108',
      repositories: [
        {
          id: 'repo1',
          name: '前端项目',
          truncated: false,
          duplicateCommits: 0,
          commits: [
            {
              hash: 'abcdef123456',
              author: 'Alice',
              email: 'alice@example.com',
              committedAt: '2026-11-08T10:00:00Z',
              message: 'feat: 支持从 Git 提交生成日报',
            },
          ],
        },
        {
          id: 'repo2',
          name: '后端项目',
          truncated: false,
          duplicateCommits: 0,
          commits: [
            {
              hash: '789012345678',
              author: 'Bob',
              email: 'bob@example.com',
              committedAt: '2026-11-08T10:30:00Z',
              message: 'fix: 优化 Git Diff 降噪管道',
            },
          ],
        },
      ],
    }

    const { text, commitCount } = formatCommitsForJournalDraft(dailyLog)
    expect(commitCount).toBe(2)
    expect(text).toContain('【项目：前端项目】')
    expect(text).toContain('[abcdef1] feat: 支持从 Git 提交生成日报')
    expect(text).toContain('【项目：后端项目】')
    expect(text).toContain('[7890123] fix: 优化 Git Diff 降噪管道')
  })

  it('generates structured journal using read_git_daily_log and summarize_entries', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'read_git_daily_log') {
        return {
          date: '20261108',
          startDate: '20261108',
          endDate: '20261108',
          repositories: [
            {
              id: 'repo1',
              name: 'WorkReport',
              truncated: false,
              duplicateCommits: 0,
              commits: [
                {
                  hash: '111111111111',
                  author: 'Dev',
                  email: 'dev@test.com',
                  committedAt: '2026-11-08T09:00:00Z',
                  message: 'feat: 完成第二阶段开发',
                },
              ],
            },
          ],
        }
      }
      if (command === 'summarize_entries') {
        return '### 今日工作进展与成果\n- 完成第二阶段开发'
      }
      return null
    })

    const { generate, generating, error } = useGitJournalDraft()
    expect(generating.value).toBe(false)

    const result = await generate('/path/to/workspace', '20261108')
    expect(result).not.toBeNull()
    expect(result?.commitCount).toBe(1)
    expect(result?.content).toContain('### 今日工作进展与成果')
    expect(error.value).toBe('')
    expect(generating.value).toBe(false)
    expect(invoke).toHaveBeenCalledWith(
      'summarize_entries',
      expect.objectContaining({
        content: expect.any(String),
        requestId: expect.any(String),
        prompt: expect.any(String),
        onChunk: expect.anything(),
      }),
    )
  })

  it('reports error when no commits are found', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'read_git_daily_log') {
        return {
          date: '20261108',
          startDate: '20261108',
          endDate: '20261108',
          repositories: [
            {
              id: 'repo1',
              name: 'EmptyRepo',
              truncated: false,
              duplicateCommits: 0,
              commits: [],
            },
          ],
        }
      }
      return null
    })

    const { generate, error } = useGitJournalDraft()
    const result = await generate('/path/to/workspace', '20261108')
    expect(result).toBeNull()
    expect(error.value).toContain('未找到选定日期的提交记录')
  })

  it('filters formatted commits and passes repositoryIds when specific repositories are selected', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'read_git_daily_log') {
        return {
          date: '20261108',
          startDate: '20261108',
          endDate: '20261108',
          repositories: [
            {
              id: 'repo1',
              name: '前端项目',
              truncated: false,
              duplicateCommits: 0,
              commits: [
                {
                  hash: 'abcdef123456',
                  author: 'Alice',
                  email: 'alice@example.com',
                  committedAt: '2026-11-08T10:00:00Z',
                  message: 'feat: 前端优化',
                },
              ],
            },
            {
              id: 'repo2',
              name: '后端项目',
              truncated: false,
              duplicateCommits: 0,
              commits: [
                {
                  hash: '789012345678',
                  author: 'Bob',
                  email: 'bob@example.com',
                  committedAt: '2026-11-08T10:30:00Z',
                  message: 'fix: 后端修复',
                },
              ],
            },
          ],
        }
      }
      if (command === 'summarize_entries') {
        return '### 今日工作进展与成果\n- 后端修复'
      }
      return null
    })

    const { generate } = useGitJournalDraft()
    const result = await generate('/path/to/workspace', '20261108', undefined, ['repo2'])
    expect(result?.commitCount).toBe(1)
    expect(invoke).toHaveBeenCalledWith('read_git_daily_log', {
      workspacePath: '/path/to/workspace',
      date: '20261108',
      endDate: null,
      repositoryIds: ['repo2'],
    })
    expect(invoke).toHaveBeenCalledWith(
      'summarize_entries',
      expect.objectContaining({
        content: expect.stringContaining('【项目：后端项目】'),
      }),
    )
    expect(invoke).toHaveBeenCalledWith(
      'summarize_entries',
      expect.objectContaining({
        content: expect.not.stringContaining('【项目：前端项目】'),
      }),
    )
  })

  it('formats commits directly for md and txt journals without calling AI', async () => {
    const dailyLog: GitDailyLogResult = {
      date: '20261122',
      startDate: '20261122',
      endDate: '20261122',
      repositories: [
        {
          id: 'repo1',
          name: '前端项目',
          truncated: false,
          duplicateCommits: 0,
          commits: [
            {
              hash: 'abcdef123456',
              author: 'Alice',
              email: 'alice@example.com',
              committedAt: '2026-11-22T10:00:00Z',
              message: 'feat: 新增直接带入逻辑\n补充单元测试',
            },
          ],
        },
        {
          id: 'repo2',
          name: '后端项目',
          truncated: false,
          duplicateCommits: 0,
          commits: [
            {
              hash: '789012345678',
              author: 'Bob',
              email: 'bob@example.com',
              committedAt: '2026-11-22T10:30:00Z',
              message: 'fix: 修复查询参数',
            },
          ],
        },
      ],
    }

    const mdFormatted = formatCommitsForDirectJournal(dailyLog, ['repo1'], 'md')
    expect(mdFormatted).toEqual({
      commitCount: 1,
      text: '### 前端项目\n1. feat: 新增直接带入逻辑\n   补充单元测试',
    })

    const txtFormatted = formatCommitsForDirectJournal(dailyLog, undefined, 'txt')
    expect(txtFormatted).toEqual({
      commitCount: 2,
      text: '前端项目\n1、feat: 新增直接带入逻辑\n   补充单元测试\n\n后端项目\n1、fix: 修复查询参数',
    })

    invoke.mockClear()
    invoke.mockImplementation(async (command: string) => {
      if (command === 'read_git_daily_log') return dailyLog
      return null
    })

    const { generate, error } = useGitJournalDraft()
    const directResult = await generate('/path/to/workspace', '20261122', 'ignored prompt', ['repo2'], {
      mode: 'direct',
      format: 'txt',
    })
    expect(error.value).toBe('')
    expect(directResult).toEqual({
      commitCount: 1,
      content: '后端项目\n1、fix: 修复查询参数',
    })
    expect(invoke).not.toHaveBeenCalledWith('summarize_entries', expect.anything())
  })
})
