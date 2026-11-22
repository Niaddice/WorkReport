import { invoke, isTauri } from '@tauri-apps/api/core'
import { ref } from 'vue'
import { aiApi } from './ai'

export interface GitCommitItem {
  hash: string
  author: string
  email: string
  committedAt: string
  message: string
}

export interface GitRepositoryLogItem {
  id: string
  name: string
  commits: GitCommitItem[]
  truncated: boolean
  error?: string | null
  duplicateCommits: number
}

export interface GitDailyLogResult {
  date: string
  startDate: string
  endDate: string
  repositories: GitRepositoryLogItem[]
}

export const DEFAULT_GIT_JOURNAL_PROMPT =
  '你是一名专业的工作总结与日报助理。请根据以下 Git 提交记录，整理并生成一份清晰、条理分明、重点突出的中文工作日报草稿（Markdown 格式）。\n\n' +
  '输出结构要求：\n' +
  '### 今日工作进展与成果\n' +
  '- 按项目或业务模块分类归纳，概括具体的业务功能与改进，突出实际成果，不要简单堆砌提交说明；\n' +
  '### 技术攻关与问题修复\n' +
  '- 归纳关键的缺陷修复、性能调优或代码重构；\n' +
  '### 明日计划与待办事项\n' +
  '- 根据今日提交内容合理推导未完结事项或后续计划。\n\n' +
  '原则：\n' +
  '- 只基于提供的 Git 提交事实，不要凭空编造不存在的功能或测试结果；\n' +
  '- 语言简练专业，直接输出 Markdown 内容，不加任何前言或客套话。'

export type GitJournalGenerationMode = 'ai' | 'direct'

function filterRepositoriesForJournalDraft(
  dailyLog: GitDailyLogResult,
  repositoryIds?: string[],
): GitRepositoryLogItem[] {
  const selectedIds = repositoryIds ? new Set(repositoryIds) : null
  return dailyLog.repositories.filter(
    (repo) => (!selectedIds || selectedIds.has(repo.id)) && repo.commits && repo.commits.length > 0,
  )
}

function formatCommitMessageLines(commit: GitCommitItem, index: number, delimiter: string): string {
  const rawLines = (commit.message.trim() || '未填写提交说明').split(/\r?\n/)
  const subject = rawLines[0]!.trim() || '未填写提交说明'
  const body = rawLines
    .slice(1)
    .map((line) => line.trimEnd())
    .filter((line, lineIdx, arr) => line.trim() !== '' || (lineIdx > 0 && lineIdx < arr.length - 1))
  return `${index + 1}${delimiter}${subject}${body.length ? `\n${body.map((line) => `   ${line}`).join('\n')}` : ''}`
}

export function formatCommitsForJournalDraft(
  dailyLog: GitDailyLogResult,
  repositoryIds?: string[],
): { text: string; commitCount: number } {
  const parts: string[] = []
  let totalCommits = 0

  for (const repo of filterRepositoriesForJournalDraft(dailyLog, repositoryIds)) {
    totalCommits += repo.commits.length

    const commitLines = repo.commits.map((c, idx) => {
      const msg = c.message.trim() || '未填写提交说明'
      return `  ${idx + 1}. [${c.hash.slice(0, 7)}] ${msg}`
    })

    parts.push(`【项目：${repo.name}】\n${commitLines.join('\n')}`)
  }

  return {
    text: parts.join('\n\n'),
    commitCount: totalCommits,
  }
}

export function formatCommitsForDirectJournal(
  dailyLog: GitDailyLogResult,
  repositoryIds?: string[],
  format: 'md' | 'txt' = 'md',
): { text: string; commitCount: number } {
  const parts: string[] = []
  let totalCommits = 0
  const delimiter = format === 'txt' ? '、' : '. '

  for (const repo of filterRepositoriesForJournalDraft(dailyLog, repositoryIds)) {
    totalCommits += repo.commits.length
    const commitLines = repo.commits.map((commit, idx) => formatCommitMessageLines(commit, idx, delimiter))
    const heading = format === 'txt' ? repo.name : `### ${repo.name}`
    parts.push(`${heading}\n${commitLines.join('\n')}`)
  }

  return {
    text: parts.join('\n\n'),
    commitCount: totalCommits,
  }
}

export function useGitJournalDraft() {
  const generating = ref(false)
  const error = ref('')
  let currentRequestId = ''
  let currentGenerationMode: GitJournalGenerationMode = 'ai'

  function cancel() {
    if (currentRequestId && currentGenerationMode === 'ai' && isTauri()) {
      void aiApi.cancel(currentRequestId).catch(() => {})
    }
    currentRequestId = ''
    generating.value = false
  }

  async function generate(
    workspacePath: string,
    date: string,
    customPrompt?: string,
    repositoryIds?: string[],
    options?: { mode?: GitJournalGenerationMode; format?: 'md' | 'txt' },
  ): Promise<{ content: string; commitCount: number } | null> {
    if (generating.value || !workspacePath || !date) return null
    cancel()

    const generationMode: GitJournalGenerationMode = options?.mode ?? 'ai'
    const format = options?.format ?? 'md'
    error.value = ''
    generating.value = true
    const requestId = crypto.randomUUID()
    currentRequestId = requestId
    currentGenerationMode = generationMode

    try {
      if (!isTauri()) {
        throw new Error('桌面环境下可用，浏览器预览模式暂不支持。')
      }
      if (repositoryIds && repositoryIds.length === 0) {
        throw new Error('请至少选择一个 Git 仓库。')
      }

      const log = await invoke<GitDailyLogResult>('read_git_daily_log', {
        workspacePath,
        date,
        endDate: null,
        repositoryIds: repositoryIds ?? null,
      })

      if (currentRequestId !== requestId) return null

      if (generationMode === 'direct') {
        const { text, commitCount } = formatCommitsForDirectJournal(log, repositoryIds, format)
        if (commitCount === 0) {
          throw new Error('在所选 Git 仓库中未找到选定日期的提交记录。请先确认是否已提交代码或调整仓库选择。')
        }
        return {
          content: text,
          commitCount,
        }
      }

      const { text, commitCount } = formatCommitsForJournalDraft(log, repositoryIds)
      if (commitCount === 0) {
        throw new Error('在所选 Git 仓库中未找到选定日期的提交记录。请先确认是否已提交代码或调整仓库选择。')
      }

      const prompt = customPrompt || DEFAULT_GIT_JOURNAL_PROMPT
      const content = await aiApi.summarize(text, requestId, prompt)

      if (currentRequestId !== requestId) return null
      if (!content?.trim()) {
        throw new Error('AI 未返回生成内容，请重试。')
      }

      return {
        content: content.trim(),
        commitCount,
      }
    } catch (cause) {
      if (currentRequestId === requestId) {
        error.value = String(cause)
      }
      return null
    } finally {
      if (currentRequestId === requestId) {
        generating.value = false
        currentRequestId = ''
      }
    }
  }

  return {
    generating,
    error,
    generate,
    cancel,
  }
}
