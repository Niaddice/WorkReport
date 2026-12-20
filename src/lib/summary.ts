import { invoke } from '@tauri-apps/api/core'
import dayjs from 'dayjs'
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
  count: number
}

export const summaryApi = {
  list: (startDate?: string, endDate?: string) =>
    invoke<SummaryRecord[]>('list_summaries', {
      startDate: startDate ?? null,
      endDate: endDate ?? null,
    }),
  save: (record: SummaryRecord) => invoke<SummaryRecord>('save_summary', { record }),
  delete: (id: string) => invoke<void>('delete_summary', { id }),
  storageStats: () => invoke<SummaryStorageStats>('get_summary_storage_stats'),
}

const LIST_PREFIX = /^([-*+]|\d+[.)])\s+/
const DATE_HEADING = /^\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日(\s*日报)?$/

/** AI 输入：日期带星期，使用纯文本分段，便于模型区分不同日期。 */
export function aiSummarySource(documents: ReportDocument[]) {
  return documents
    .map((document) => `【${dayjs(document.date).format('YYYY年M月D日 dddd')}】\n${document.content.trim()}`)
    .join('\n\n')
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

/** 总结统一使用 TXT 纯文本，导出时按原文逐字保留。 */
export function summaryExportContent(content: string): string {
  return content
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

export interface SummaryRangeGroup {
  rangeKey: string
  /** 该日期区间当前展示的主条目（若包含 currentRecordId 则优先展示当前条目，否则为最新一条）。 */
  primary: SummaryRecord
  /** 该日期区间内的全部版本（按更新时间降序，最新在前）。 */
  versions: SummaryRecord[]
  /** 除主条目之外的历史版本数。 */
  historyCount: number
}

/** 归一化一条总结的日期区间键（startDate:endDate），用于识别同一日期范围的总结。 */
export function summaryRangeKey(record: Pick<SummaryRecord, 'startDate' | 'endDate' | 'dates'>): string {
  let start = record.startDate?.trim() ?? ''
  let end = record.endDate?.trim() ?? ''
  if (!start || !end) {
    let minDate = ''
    let maxDate = ''
    for (const d of record.dates) {
      if (!VALID_YYYYMMDD.test(d)) continue
      if (!minDate || d < minDate) minDate = d
      if (!maxDate || d > maxDate) maxDate = d
    }
    start = start || minDate
    end = end || maxDate
  }
  if (!start && !end) return ''
  if (!end) end = start
  if (!start) start = end
  return start <= end ? `${start}:${end}` : `${end}:${start}`
}

function recordTimestamp(record: Pick<SummaryRecord, 'updatedAt' | 'createdAt'>): number {
  return record.updatedAt || record.createdAt || 0
}

/**
 * 将相关总结按统一日期区间合并去重：
 * - 同一日期区间只展示一次；
 * - 同区间内若存在多条记录，按时间倒序归为该总结的历史记录。
 */
export function groupSummariesByRange(
  records: readonly SummaryRecord[],
  currentRecordId?: string | null,
): SummaryRangeGroup[] {
  const byRange = new Map<string, SummaryRecord[]>()
  for (const record of records) {
    const key = summaryRangeKey(record) || `id:${record.id}`
    const bucket = byRange.get(key)
    if (bucket) bucket.push(record)
    else byRange.set(key, [record])
  }

  const groups: SummaryRangeGroup[] = []
  for (const [rangeKey, items] of byRange.entries()) {
    const versions = [...items].sort((a, b) => recordTimestamp(b) - recordTimestamp(a))
    const active = currentRecordId ? versions.find((item) => item.id === currentRecordId) : undefined
    const primary = active ?? versions[0]!
    groups.push({
      rangeKey,
      primary,
      versions,
      historyCount: Math.max(0, versions.length - 1),
    })
  }

  groups.sort((a, b) => recordTimestamp(b.versions[0]!) - recordTimestamp(a.versions[0]!))
  return groups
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
