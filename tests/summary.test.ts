import { describe, expect, it } from 'vitest'
import {
  aiSummarySource,
  formatScopeDatesLabel,
  formatSummaryModeLabel,
  formatSummaryRange,
  formatSummaryTimestamp,
  groupSummariesByRange,
  organizeDirectSummary,
  plainTextSummary,
  summaryContentSnippet,
  summaryExportContent,
  summaryIntersectsBounds,
  summaryIntersectsDates,
  summaryRangeKey,
  type SummaryRecord,
} from '../src/lib/summary'

const documents = [
  { date: '20261018', content: '完成事项 A\n\n- 细节 A' },
  { date: '20261019', content: '\n继续推进 B\n' },
]

describe('summary content', () => {
  it('keeps the weekday in plain text sections for the AI source without Markdown markers', () => {
    const source = aiSummarySource(documents)
    expect(source).toBe('【2026年10月18日 星期日】\n完成事项 A\n\n- 细节 A\n\n【2026年10月19日 星期一】\n继续推进 B')
    expect(source).not.toContain('###')
    expect(source).not.toContain('---')
  })
  it('outputs plain text without weekday or separators, numbering items per day', () => {
    const text = plainTextSummary(documents)
    expect(text).toBe('2026年10月18日\n\n1. 完成事项 A\n2. 细节 A\n\n2026年10月19日\n\n1. 继续推进 B')
    expect(text).not.toContain('#')
    expect(text).not.toContain('---')
    expect(text).not.toContain('星期')
    expect(text.split('\n\n2026年10月19日')).toHaveLength(2)
  })
  it('numbers each item per day and skips the date heading', () => {
    const text = plainTextSummary([
      { date: '20261019', content: '2026年10月19日 日报\n\n1. 驾驶舱\n重构取数来源。\n2. 补充文档\n' },
    ])
    expect(text).toBe('2026年10月19日\n\n1. 驾驶舱\n   重构取数来源。\n2. 补充文档')
  })
  it('keeps multi-line paragraphs in one numbered item and trims blank lines', () => {
    expect(plainTextSummary([{ date: '20261020', content: '\n\n第一行\n第二行\n\n' }])).toBe(
      '2026年10月20日\n\n1. 第一行\n   第二行',
    )
  })
  it('keeps all TXT summary exports byte-for-byte intact', () => {
    const direct = '2026年10月22日\n\n1. 使用 # 标签\n   保留 **原文** 与缩进\n'
    expect(summaryExportContent(direct)).toBe(direct)
    const aiText = '本周总结\n\n1. 完成核心功能开发\n2. 保留 #123 与 **原样**\n'
    expect(summaryExportContent(aiText)).toBe(aiText)
  })

  it('organizes multi-day journals locally without AI, deduplicating items and grouping by category', () => {
    const organized = organizeDirectSummary([
      {
        date: '20261120',
        content:
          '## 今日完成\n- 【云端备份】新增 Dropbox 与 GitHub 备份\n- 修复登录超时问题\n## 明日计划\n- 联调导出接口\n- 排查接口偶发报错问题',
      },
      {
        date: '20261121',
        content:
          '- 【云端备份】新增 **Dropbox** 与 GitHub 备份\n- [x] 完成导出接口联调\n- 推进历史弹窗样式细节\n- [ ] 补充端到端回归用例',
      },
    ])

    expect(organized).not.toContain('工作总结概览')
    expect(organized).toContain('统计范围：2026年11月20日 – 2026年11月21日（共 2 天日报')
    expect(organized).toContain('涉及主题：云端备份')
    expect(organized).toContain('一、已完成与重点工作')
    expect(organized).toContain('[云端备份] 新增 Dropbox 与 GitHub 备份（11/20、11/21）')
    expect(organized).toContain('修复登录超时问题（11/20）')
    expect(organized).toContain('完成导出接口联调（11/21）')
    expect(organized).toContain('持续推进中')
    expect(organized).toContain('推进历史弹窗样式细节（11/21）')
    expect(organized).toContain('待办与后续计划')
    expect(organized).toContain('联调导出接口（11/20）')
    expect(organized).toContain('补充端到端回归用例（11/21）')
    expect(organized).toContain('排查接口偶发报错问题（11/20）')
  })

  it('omits date suffixes on single-day organized direct summaries and handles empty content', () => {
    expect(organizeDirectSummary([{ date: '20261122', content: '   \n  ' }])).toBe('')
    const single = organizeDirectSummary([
      {
        date: '20261122',
        content: '1. 重构总结历史弹窗\n2. 计划：明日补充回归测试',
      },
    ])
    expect(single).toContain('统计范围：2026年11月22日（共 1 天日报，归纳 2 项工作条目）')
    expect(single).toContain('1. 重构总结历史弹窗')
    expect(single).not.toContain('（11/22）')
    expect(single).toContain('待办与后续计划')
    expect(single).toContain('1. 计划：明日补充回归测试')
  })

  it('matches intersecting summaries for single dates and date ranges', () => {
    const record: SummaryRecord = {
      id: 'sum-1',
      startDate: '20261118',
      endDate: '20261122',
      dates: ['20261118', '20261122'],
      mode: 'ai',
      prompt: '',
      providerName: 'OpenAI',
      content: '# 本周总结\n\n完成全部任务',
      createdAt: 1000,
      updatedAt: 1000,
    }
    expect(summaryIntersectsDates(record, ['20261120'])).toBe(true)
    expect(summaryIntersectsDates(record, ['20261115', '20261118'])).toBe(true)
    expect(summaryIntersectsDates(record, ['20261122', '20261125'])).toBe(true)
    expect(summaryIntersectsDates(record, ['20261115', '20261117'])).toBe(false)
    expect(summaryIntersectsDates(record, ['20261123'])).toBe(false)
    expect(summaryIntersectsDates(record, [])).toBe(false)
    expect(summaryIntersectsBounds(record, '20261118', '20261122')).toBe(true)
    expect(summaryIntersectsBounds(record, '20261123', '20261125')).toBe(false)

    expect(formatSummaryRange(record)).toBe('11月18日 – 11月22日')
    expect(formatSummaryRange({ startDate: '20251229', endDate: '20260104' })).toBe('2025年12月29日 – 2026年1月4日')
    expect(formatSummaryTimestamp(new Date(2026, 10, 23, 9, 5).getTime())).toBe('2026-11-23 09:05')
    expect(formatSummaryModeLabel(record)).toBe('OpenAI')
    expect(formatSummaryModeLabel({ mode: 'direct', providerName: '' })).toBe('合并总结')
    expect(formatSummaryModeLabel({ mode: 'direct', providerName: '直接总结' })).toBe('直接总结')
    expect(summaryContentSnippet(record.content)).toBe('本周总结')
    expect(formatScopeDatesLabel(['20261122'])).toBe('2026年11月22日')
    expect(formatScopeDatesLabel(['20261118', '20261122'])).toBe('2026年11月18日 – 11月22日')
    expect(formatScopeDatesLabel(['20251229', '20260104'])).toBe('2025年12月29日 – 2026年1月4日')
  })

  it('groups summaries by identical date range once and treats extra records as history', () => {
    const records: SummaryRecord[] = [
      {
        id: 'week-old',
        startDate: '20261116',
        endDate: '20261122',
        dates: ['20261116', '20261122'],
        mode: 'ai',
        prompt: '旧版',
        providerName: 'Claude',
        content: '旧版周报',
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'day-only',
        startDate: '20261122',
        endDate: '20261122',
        dates: ['20261122'],
        mode: 'direct',
        prompt: '',
        providerName: '直接总结',
        content: '单日总结',
        createdAt: 2000,
        updatedAt: 2000,
      },
      {
        id: 'week-new',
        startDate: '20261116',
        endDate: '20261122',
        dates: ['20261116', '20261120', '20261122'],
        mode: 'ai',
        prompt: '新版',
        providerName: 'OpenAI',
        content: '新版周报',
        createdAt: 3000,
        updatedAt: 3000,
      },
    ]

    expect(summaryRangeKey(records[0]!)).toBe('20261116:20261122')
    const grouped = groupSummariesByRange(records)
    expect(grouped).toHaveLength(2)
    expect(grouped[0]!.rangeKey).toBe('20261116:20261122')
    expect(grouped[0]!.primary.id).toBe('week-new')
    expect(grouped[0]!.versions.map((item) => item.id)).toEqual(['week-new', 'week-old'])
    expect(grouped[0]!.historyCount).toBe(1)
    expect(grouped[1]!.rangeKey).toBe('20261122:20261122')
    expect(grouped[1]!.historyCount).toBe(0)

    const withActiveOld = groupSummariesByRange(records, 'week-old')
    expect(withActiveOld[0]!.primary.id).toBe('week-old')
    expect(withActiveOld[0]!.versions.map((item) => item.id)).toEqual(['week-new', 'week-old'])
  })
})
