import { invoke } from '@tauri-apps/api/core'
import dayjs from 'dayjs'
import { marked, type Token, type Tokens } from 'marked'
import 'dayjs/locale/zh-cn'

dayjs.locale('zh-cn')

export interface ReportDocument {
  date: string
  content: string
}

export interface SummaryRecord {
  id: string
  startDate: string
  endDate: string
  dates: string[]
  mode: 'ai' | 'direct' | string
  prompt: string
  providerName: string
  content: string
  createdAt: number
  updatedAt: number
}

export interface SummaryStorageStats {
  usedBytes: number
  limitBytes: number
  count: number
  nearLimit: boolean
}

export interface CleanupSummaryResult {
  deletedCount: number
  freedBytes: number
  stats: SummaryStorageStats
}

export const summaryApi = {
  list: (startDate?: string, endDate?: string) =>
    invoke<SummaryRecord[]>('list_summaries', {
      startDate: startDate ?? null,
      endDate: endDate ?? null,
    }),
  save: (record: SummaryRecord) => invoke<SummaryRecord>('save_summary', { record }),
  delete: (id: string) => invoke<void>('delete_summary', { id }),
  storageStats: (limitBytes?: number) =>
    invoke<SummaryStorageStats>('get_summary_storage_stats', {
      limitBytes: limitBytes ?? null,
    }),
  cleanupOldest: (limitBytes?: number) =>
    invoke<CleanupSummaryResult>('cleanup_oldest_summary_history', {
      limitBytes: limitBytes ?? null,
    }),
}

const LIST_PREFIX = /^([-*+]|\d+[.)])\s+/
const DATE_HEADING = /^\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日(\s*日报)?$/

/** AI 输入：日期带星期，使用 Markdown 标题与分隔线，便于模型区分不同日期。 */
export function aiSummarySource(documents: ReportDocument[]) {
  return documents
    .map((document) => `### ${dayjs(document.date).format('YYYY年M月D日 dddd')}\n\n${document.content.trim()}`)
    .join('\n\n---\n\n')
}

/**
 * 把一天日报拆成若干条目：跳过 Markdown 标题与日期行，
 * 每个列表项独立成条，普通段落的多行合并为同一条。
 */
export function reportItems(content: string): string[][] {
  const items: string[][] = []
  let current: string[] = []
  const flush = () => {
    if (current.length) {
      items.push(current)
      current = []
    }
  }
  for (const raw of content.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || DATE_HEADING.test(line)) {
      flush()
      continue
    }
    const match = line.match(LIST_PREFIX)
    if (match) {
      flush()
      current = [line.slice(match[0].length).trim()]
    } else {
      current.push(line)
    }
  }
  flush()
  return items
}

/** 直接合并输出：纯文本，日期不带星期与 Markdown 标记，条目按 1、2、3 编号，不同日期之间空一行。 */
export function plainTextSummary(documents: ReportDocument[]) {
  return documents
    .map((document) => {
      const items = reportItems(document.content)
      const blocks = items.length ? items : [[document.content.trim()]]
      const lines = [dayjs(document.date).format('YYYY年M月D日'), '']
      blocks.forEach((item, index) => {
        if (!item[0]) return
        lines.push(`${index + 1}. ${item[0]}`)
        for (const extra of item.slice(1)) lines.push(`   ${extra}`)
      })
      return lines.join('\n')
    })
    .join('\n\n')
}

type DirectCategory = 'done' | 'inProgress' | 'issues' | 'todo'

interface DirectExtractedItem {
  category: DirectCategory
  topic: string
  text: string
  dateLabel: string
  dedupKey: string
}

const HEADING_LINE = /^#{1,6}\s+(.+)$/
const DIVIDER_LINE = /^(-{3,}|\*{3,}|_{3,})$/
const TASK_DONE_PREFIX = /^\[[xX]\]\s*/
const TASK_OPEN_PREFIX = /^\[\s?\]\s*/
const CATEGORY_HEADING_TODO = /计划|明日|明天|下周|后续|待办|todo|安排|目标/i
const CATEGORY_HEADING_ISSUES = /问题|风险|阻塞|困难|异常|故障|复盘|会议|沟通|协调|对齐/i
const CATEGORY_HEADING_PROGRESS = /进行中|推进中|跟进中|在途/i
const CATEGORY_HEADING_DONE = /完成|成果|产出|交付|上线|已做|工作内容|今日工作|本日工作|总结/i

const ITEM_TODO_PATTERN =
  /^(?:明日|明天|下周|后续|待办|todo|计划|准备|预计|接下来|需|需要)[:：\s]|(?:待确认|待联调|待测试|待发布|待上线|待补充|待处理|待跟进)/i
const ITEM_ISSUES_PATTERN =
  /^(?:问题|风险|阻塞|卡点|异常|故障|bug|沟通|协调|会议|评审)[:：\s]|(?:报错|异常|卡顿|阻塞|风险|bug|故障|排查|会议|评审|对齐|讨论)/i
const ITEM_PROGRESS_PATTERN =
  /^(?:进行中|推进中|跟进)[:：\s]|(?:继续|推进|跟进|调试中|开发中|联调中|测试中|处理中|完善中|筹备中)/i
const ITEM_DONE_VERBS =
  /完成|实现|新增|开发|搭建|重构|修复|解决|优化|上线|发布|部署|联调|验收|整理|编写|补充|提交|合并|升级|支持|接入/
const TOPIC_BRACKET_PREFIX = /^(?:【([^【】]{1,20})】|\[([^[\]]{1,20})\])\s*(.+)$/
const TOPIC_COLON_PREFIX = /^([A-Za-z0-9\u4e00-\u9fa5_-]{2,14})[:：]\s*(.+)$/
const NON_TOPIC_PREFIXES = new Set([
  '今日',
  '今天',
  '明日',
  '明天',
  '下周',
  '后续',
  '计划',
  '待办',
  '问题',
  '风险',
  '阻塞',
  '卡点',
  '进行中',
  '推进中',
  '已完成',
  '完成',
  '注意',
  '备注',
  '说明',
  '会议',
  '沟通',
  '协调',
  'todo',
  'TODO',
])

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[，。；、])/g, '$1$2')
    .replace(/^>\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function classifyHeading(heading: string): DirectCategory | null {
  if (CATEGORY_HEADING_TODO.test(heading)) return 'todo'
  if (CATEGORY_HEADING_ISSUES.test(heading)) return 'issues'
  if (CATEGORY_HEADING_PROGRESS.test(heading)) return 'inProgress'
  if (CATEGORY_HEADING_DONE.test(heading)) return 'done'
  return null
}

function extractTopicAndText(raw: string): { topic: string; text: string } {
  const bracketMatch = raw.match(TOPIC_BRACKET_PREFIX)
  if (bracketMatch) {
    const topic = (bracketMatch[1] || bracketMatch[2] || '').trim()
    const rest = (bracketMatch[3] || '').trim()
    if (topic && rest) return { topic, text: rest }
  }
  const colonMatch = raw.match(TOPIC_COLON_PREFIX)
  if (colonMatch) {
    const candidate = colonMatch[1]!.trim()
    const rest = colonMatch[2]!.trim()
    if (candidate && rest && !NON_TOPIC_PREFIXES.has(candidate)) {
      return { topic: candidate, text: rest }
    }
  }
  return { topic: '', text: raw }
}

function classifyItem(
  text: string,
  checkboxState: 'done' | 'open' | null,
  sectionCategory: DirectCategory | null,
): DirectCategory {
  if (checkboxState === 'open') return 'todo'
  if (checkboxState === 'done') return 'done'
  if (sectionCategory === 'todo') return 'todo'
  if (sectionCategory === 'issues') return 'issues'
  if (sectionCategory === 'inProgress') return 'inProgress'
  if (ITEM_TODO_PATTERN.test(text)) return 'todo'
  if (ITEM_ISSUES_PATTERN.test(text) && !ITEM_DONE_VERBS.test(text)) return 'issues'
  if (ITEM_PROGRESS_PATTERN.test(text) && !/^已完成/.test(text)) return 'inProgress'
  if (ITEM_ISSUES_PATTERN.test(text) && /问题|风险|异常|阻塞|故障/.test(text) && !/修复|解决/.test(text)) {
    return 'issues'
  }
  return 'done'
}

function extractDocumentItems(document: ReportDocument): DirectExtractedItem[] {
  const dateLabel = dayjs(document.date).format('M/D')
  const blocks: { lines: string[]; sectionCategory: DirectCategory | null }[] = []
  let sectionCategory: DirectCategory | null = null
  let current: string[] = []

  const flush = () => {
    if (current.length) {
      blocks.push({ lines: current, sectionCategory })
      current = []
    }
  }

  for (const rawLine of document.content.split('\n')) {
    const trimmed = rawLine.trim()
    if (!trimmed || DIVIDER_LINE.test(trimmed) || DATE_HEADING.test(trimmed)) {
      flush()
      continue
    }
    const headingMatch = trimmed.match(HEADING_LINE)
    if (headingMatch) {
      flush()
      const headingText = stripInlineMarkdown(headingMatch[1]!)
      if (!DATE_HEADING.test(headingText)) {
        const nextCat = classifyHeading(headingText)
        if (nextCat) sectionCategory = nextCat
      }
      continue
    }
    const listMatch = trimmed.match(LIST_PREFIX)
    if (listMatch) {
      flush()
      current = [trimmed.slice(listMatch[0].length).trim()]
    } else {
      current.push(trimmed)
    }
  }
  flush()

  const extracted: DirectExtractedItem[] = []
  for (const block of blocks) {
    const joined = block.lines.join(' ').trim()
    if (!joined) continue
    let checkboxState: 'done' | 'open' | null = null
    let body = joined
    if (TASK_DONE_PREFIX.test(body)) {
      checkboxState = 'done'
      body = body.replace(TASK_DONE_PREFIX, '')
    } else if (TASK_OPEN_PREFIX.test(body)) {
      checkboxState = 'open'
      body = body.replace(TASK_OPEN_PREFIX, '')
    }
    const cleaned = stripInlineMarkdown(body)
    if (!cleaned) continue
    const category = classifyItem(cleaned, checkboxState, block.sectionCategory)
    const { topic, text } = extractTopicAndText(cleaned)
    const display = topic ? `[${topic}] ${text}` : text
    const dedupKey = `${category}:${display.toLowerCase().replace(/[\s，。；、,.!;！?？:：'"“”‘’]/g, '')}`
    extracted.push({ category, topic, text, dateLabel, dedupKey })
  }
  return extracted
}

/**
 * 不调用 AI 的本地自动归纳整理：
 * 1. 按章节、复选框与工作语义将内容归类为「已完成」「进行中」「问题与协作」「待办与计划」；
 * 2. 提取「【主题】 / [主题] / 主题：」标签并汇总涉及主题；
 * 3. 跨日期合并重复事项并标注对应日期，生成结构化可读的直接总结文本。
 */
export function organizeDirectSummary(documents: ReportDocument[]): string {
  const nonEmpty = [...documents]
    .filter((doc) => doc.content.trim().length > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (!nonEmpty.length) return ''

  const mergedByKey = new Map<string, { category: DirectCategory; topic: string; text: string; dates: string[] }>()
  const topicCounts = new Map<string, number>()

  for (const doc of nonEmpty) {
    const items = extractDocumentItems(doc)
    for (const item of items) {
      if (item.topic) {
        topicCounts.set(item.topic, (topicCounts.get(item.topic) ?? 0) + 1)
      }
      const existing = mergedByKey.get(item.dedupKey)
      if (existing) {
        if (!existing.dates.includes(item.dateLabel)) {
          existing.dates.push(item.dateLabel)
        }
      } else {
        mergedByKey.set(item.dedupKey, {
          category: item.category,
          topic: item.topic,
          text: item.text,
          dates: [item.dateLabel],
        })
      }
    }
  }

  const allItems = Array.from(mergedByKey.values())
  if (!allItems.length) return plainTextSummary(nonEmpty)

  const buckets: Record<DirectCategory, typeof allItems> = {
    done: [],
    inProgress: [],
    issues: [],
    todo: [],
  }
  for (const item of allItems) {
    buckets[item.category].push(item)
  }

  const startStr = dayjs(nonEmpty[0]!.date).format('YYYY年M月D日')
  const endStr = dayjs(nonEmpty[nonEmpty.length - 1]!.date).format('YYYY年M月D日')
  const rangeStr = nonEmpty.length === 1 ? startStr : `${startStr} – ${endStr}`
  const multiDay = nonEmpty.length > 1

  const lines: string[] = []
  lines.push(`统计范围：${rangeStr}（共 ${nonEmpty.length} 天日报，归纳 ${allItems.length} 项工作条目）`)

  const topTopics = Array.from(topicCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([topic]) => topic)
  if (topTopics.length) {
    lines.push(`涉及主题：${topTopics.join('、')}`)
  }

  const statParts: string[] = []
  if (buckets.done.length) statParts.push(`已完成 ${buckets.done.length} 项`)
  if (buckets.inProgress.length) statParts.push(`推进中 ${buckets.inProgress.length} 项`)
  if (buckets.issues.length) statParts.push(`问题与协作 ${buckets.issues.length} 项`)
  if (buckets.todo.length) statParts.push(`待办与计划 ${buckets.todo.length} 项`)
  if (statParts.length) {
    lines.push(`分类统计：${statParts.join(' · ')}`)
  }

  const sections: { key: DirectCategory; title: string }[] = [
    { key: 'done', title: '已完成与重点工作' },
    { key: 'inProgress', title: '持续推进中' },
    { key: 'issues', title: '问题、风险与沟通协作' },
    { key: 'todo', title: '待办与后续计划' },
  ]
  const numerals = ['一', '二', '三', '四']
  let sectionIndex = 0
  for (const section of sections) {
    const group = buckets[section.key]
    if (!group.length) continue
    lines.push('')
    lines.push(`${numerals[sectionIndex]!}、${section.title}`)
    sectionIndex += 1
    group.forEach((item, idx) => {
      const prefix = item.topic ? `[${item.topic}] ` : ''
      const suffix = multiDay && item.dates.length ? `（${item.dates.join('、')}）` : ''
      lines.push(`${idx + 1}. ${prefix}${item.text}${suffix}`)
    })
  }

  return lines.join('\n')
}

function decodeEntities(text: string): string {
  const names: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (raw, entity: string) => {
    if (!entity.startsWith('#')) return names[entity.toLowerCase()] ?? raw
    const value = entity[1]?.toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : raw
  })
}

function htmlText(text: string): string {
  return decodeEntities(
    text
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<br\s*\/?\s*>/gi, '\n')
      .replace(/<\/(?:p|div|li|h[1-6])\s*>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  )
}

function inlineText(tokens: Token[]): string {
  return tokens
    .map((token) => {
      if (token.type === 'br') return '\n'
      if (token.type === 'html') return htmlText((token as Tokens.HTML).text)
      if (token.type === 'codespan') return (token as Tokens.Codespan).text
      if (token.type === 'link' || token.type === 'image') {
        const link = token as Tokens.Link | Tokens.Image
        const label = 'tokens' in link && link.tokens ? inlineText(link.tokens) : decodeEntities(link.text)
        return label === link.href || !link.href ? label : `${label} (${link.href})`
      }
      if ('tokens' in token && Array.isArray(token.tokens)) return inlineText(token.tokens)
      return 'text' in token && typeof token.text === 'string' ? decodeEntities(token.text) : ''
    })
    .join('')
}

function blockText(tokens: Token[]): string {
  return tokens
    .map((token) => {
      switch (token.type) {
        case 'space':
        case 'hr':
        case 'def':
          return ''
        case 'html':
          return htmlText((token as Tokens.HTML).text).trim()
        case 'code':
          return (token as Tokens.Code).text
        case 'blockquote':
          return blockText((token as Tokens.Blockquote).tokens)
        case 'list': {
          const list = token as Tokens.List
          return list.items
            .map((item, index) => {
              const marker = list.ordered ? `${Number(list.start) + index}. ` : '- '
              const checkbox = item.task ? `[${item.checked ? 'x' : ' '}] ` : ''
              const content = blockText(item.tokens)
              return `${marker}${checkbox}${content.replace(/\n/g, '\n  ')}`
            })
            .join('\n')
        }
        case 'table': {
          const table = token as Tokens.Table
          return [table.header, ...table.rows]
            .map((row) => row.map((cell) => inlineText(cell.tokens)).join('\t'))
            .join('\n')
        }
        default:
          if ('tokens' in token && Array.isArray(token.tokens)) return inlineText(token.tokens)
          return 'text' in token && typeof token.text === 'string' ? decodeEntities(token.text) : ''
      }
    })
    .filter(Boolean)
    .join('\n\n')
}

/** Preserve code and readable links while removing Markdown presentation from AI results. */
export function markdownSummaryText(content: string): string {
  return blockText(marked.lexer(content)).trim()
}

/** Direct summaries are already plain text; their numbering and whitespace stay intact. */
export function summaryExportContent(content: string, format: 'md' | 'txt', mode: 'ai' | 'direct' | ''): string {
  return format === 'txt' && mode !== 'direct' ? markdownSummaryText(content) : content
}

const VALID_YYYYMMDD = /^\d{8}$/

function formatCnMonthDay(date: string): string {
  if (VALID_YYYYMMDD.test(date)) {
    return `${Number(date.slice(4, 6))}月${Number(date.slice(6, 8))}日`
  }
  return dayjs(date).format('M月D日')
}

function formatCnFullDate(date: string): string {
  if (VALID_YYYYMMDD.test(date)) {
    return `${date.slice(0, 4)}年${Number(date.slice(4, 6))}月${Number(date.slice(6, 8))}日`
  }
  return dayjs(date).format('YYYY年M月D日')
}

/** 按预计算好的起止边界判断总结是否与其有交集，避免重复校验与排序。 */
export function summaryIntersectsBounds(
  record: Pick<SummaryRecord, 'startDate' | 'endDate' | 'dates'>,
  minDate: string,
  maxDate: string,
): boolean {
  if (!minDate || !maxDate) return false
  const start = record.startDate?.trim()
  const end = record.endDate?.trim()
  if (start && end) return start <= maxDate && end >= minDate
  for (const d of record.dates) {
    if (d >= minDate && d <= maxDate) return true
  }
  return false
}

/** 判断一条已保存总结的日期范围是否与所选日期（单日或框选范围）存在交集。 */
export function summaryIntersectsDates(record: SummaryRecord, dates: readonly string[]): boolean {
  let minDate = ''
  let maxDate = ''
  for (const d of dates) {
    if (!VALID_YYYYMMDD.test(d)) continue
    if (!minDate || d < minDate) minDate = d
    if (!maxDate || d > maxDate) maxDate = d
  }
  if (!minDate) return false
  return summaryIntersectsBounds(record, minDate, maxDate)
}

export function formatSummaryRange(record: Pick<SummaryRecord, 'startDate' | 'endDate'>): string {
  if (!record.startDate) return ''
  if (record.startDate === record.endDate || !record.endDate) return formatCnMonthDay(record.startDate)
  const sameYear = record.startDate.slice(0, 4) === record.endDate.slice(0, 4)
  if (sameYear) return `${formatCnMonthDay(record.startDate)} – ${formatCnMonthDay(record.endDate)}`
  return `${formatCnFullDate(record.startDate)} – ${formatCnFullDate(record.endDate)}`
}

export function formatSummaryModeLabel(record: Pick<SummaryRecord, 'mode' | 'providerName'>): string {
  if (record.mode === 'direct') return record.providerName || '合并总结'
  return record.providerName || 'AI 总结'
}

export function formatSummaryTimestamp(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}

export function summaryContentSnippet(content: string): string {
  const line = content
    .split('\n')
    .map((item) => item.trim().replace(/^#+\s*/, ''))
    .find((item) => item.length > 0)
  return line ?? '（空内容）'
}

export function formatScopeDatesLabel(dates: readonly string[]): string {
  let minDate = ''
  let maxDate = ''
  for (const d of dates) {
    if (!VALID_YYYYMMDD.test(d)) continue
    if (!minDate || d < minDate) minDate = d
    if (!maxDate || d > maxDate) maxDate = d
  }
  if (!minDate) return '未选择日期'
  if (minDate === maxDate) return formatCnFullDate(minDate)
  const sameYear = minDate.slice(0, 4) === maxDate.slice(0, 4)
  return `${formatCnFullDate(minDate)} – ${sameYear ? formatCnMonthDay(maxDate) : formatCnFullDate(maxDate)}`
}
