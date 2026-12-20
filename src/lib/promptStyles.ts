import { POLISH_PRESETS } from './polishPresets'
import { SUMMARY_PRESETS } from './summaryPresets'
import { RECOMMENDED_EXCEL_CONTENT_PROMPT, RECOMMENDED_EXCEL_PROMPT } from './useExcel'

export type PromptKind = 'polish' | 'summary' | 'excel-content' | 'excel-fill'
export interface PromptStyle {
  id: string
  label: string
  prompt: string
}

interface StyleLibrary {
  styles: PromptStyle[]
  selected: string
  next: number
  defaultPrompt: string
}

export const promptStyleKey = (kind: PromptKind) => `work-report.prompt-styles.${kind}.v1`
export const builtins: Record<PromptKind, readonly PromptStyle[]> = {
  polish: POLISH_PRESETS,
  summary: SUMMARY_PRESETS,
  'excel-content': [
    { id: 'projects', label: '按项目', prompt: RECOMMENDED_EXCEL_CONTENT_PROMPT },
    {
      id: 'daily',
      label: '按日期',
      prompt:
        '按日期从早到晚整理日报，每天列出项目、完成事项、进展和待办。保留原文中的数字、时间和状态，跳过没有日报的日期。只输出供核对的报告正文。',
    },
    {
      id: 'results',
      label: '成果简报',
      prompt:
        '按项目提炼本期交付成果、可量化的效果和后续计划。合并重复记录，区分已完成与进行中的工作。使用简短条目，不补充日报中没有的数据。',
    },
    {
      id: 'follow-up',
      label: '问题跟进',
      prompt:
        '按问题整理涉及的项目、影响、处理进展、当前状态与下一步行动。合并同一问题的跨日记录，仅在日报明确提及时列出责任人和截止日期。',
    },
  ],
  'excel-fill': [
    {
      id: 'headers',
      label: '匹配表头',
      prompt:
        '根据模板中的表头和示例行，将已确认正文的各项内容填入对应列。仅填写能明确匹配的字段，保留表头、公式和已有样式，不推测缺失信息。',
    },
    {
      id: 'items',
      label: '逐项填充',
      prompt:
        '从模板数据区首个空白行开始，按正文顺序每个工作事项填写一行，分别对应项目、事项、进展和状态等已有列。沿用模板格式，保留公式，未提供的值留空。',
    },
    {
      id: 'projects',
      label: '按项目分组',
      prompt:
        '按已确认正文中的项目匹配模板内的项目行。同一项目的多个事项在对应单元格内分行列出，开启自动换行。保留原文的数字和状态，不修改无关单元格。',
    },
    { id: 'weekly', label: '周报模板', prompt: RECOMMENDED_EXCEL_PROMPT },
  ],
}

function readLibrary(kind: PromptKind): StyleLibrary | undefined {
  try {
    const raw = localStorage.getItem(promptStyleKey(kind))
    if (!raw) return
    const saved = JSON.parse(raw) as StyleLibrary
    if (!Array.isArray(saved?.styles) || !Number.isSafeInteger(saved.next) || saved.next < 1) return
    const ids = new Set<string>()
    for (const style of saved.styles) {
      if (
        !style ||
        typeof style.id !== 'string' ||
        !style.id ||
        ids.has(style.id) ||
        typeof style.label !== 'string' ||
        !style.label.trim() ||
        typeof style.prompt !== 'string'
      )
        return
      ids.add(style.id)
    }
    return saved
  } catch {
    return
  }
}

export function createPromptStyle(library: StyleLibrary): PromptStyle {
  let index = library.next
  while (library.styles.some((style) => style.label === '自定义' + index || style.id === 'custom-' + index)) index++
  library.next = index + 1
  return { id: 'custom-' + index, label: '自定义' + index, prompt: '' }
}

export function loadPromptStyles(kind: PromptKind, prompt: string, defaultPrompt: string): StyleLibrary {
  const saved = readLibrary(kind)
  const styles = saved?.styles ?? builtins[kind].map(({ id, label, prompt }) => ({ id, label, prompt }))
  const next = saved?.next ?? 1
  const last = styles.find((style) => style.id === saved?.selected)
  // 模块默认值改变时优先使用新的设置，保留用户已编辑的标签。
  if (saved && saved.defaultPrompt === defaultPrompt && (prompt === defaultPrompt || prompt === last?.prompt)) {
    return { styles, next, selected: last?.id ?? styles[0]?.id ?? '', defaultPrompt }
  }
  // 无旧版提示词时直接展示对应的首个预设，避免生成空白的「自定义」标签。
  if ((kind === 'excel-content' || kind === 'excel-fill') && !prompt.trim() && !defaultPrompt.trim()) {
    return { styles, next, selected: styles[0]?.id ?? '', defaultPrompt }
  }
  const library = { styles, selected: '', next, defaultPrompt }
  let selected = styles.find((style) => style.prompt.trim() === prompt.trim())
  if (!selected) {
    selected = styles.some((style) => style.id === 'configured' || style.label === '自定义')
      ? { ...createPromptStyle(library), prompt }
      : { id: 'configured', label: '自定义', prompt }
    styles.push(selected)
  }
  library.selected = selected.id
  return library
}

export function savePromptStyles(kind: PromptKind, library: StyleLibrary): boolean {
  try {
    localStorage.setItem(promptStyleKey(kind), JSON.stringify(library))
    return true
  } catch {
    return false
  }
}
