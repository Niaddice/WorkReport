export interface PolishPreset {
  id: string
  label: string
  badge?: string
  description: string
  prompt: string
}

export const DEFAULT_POLISH_PROMPT =
  '优化语言表达与条理逻辑，使日报重点更清晰、表达更专业，严格保留原有事实、数字、完成状态与结构。'

export const POLISH_PRESETS: readonly PolishPreset[] = [
  {
    id: 'default',
    label: '智能润色',
    description: '优化语言表达与条理逻辑，保留原有事实与结构',
    prompt: DEFAULT_POLISH_PROMPT,
  },
  {
    id: 'concise',
    label: '精炼简短',
    badge: '精简',
    description: '提炼核心要点，删除冗余叙述',
    prompt: '精简精炼，删除冗余套话，突出核心产出与重点进展，保持原有事实。',
  },
  {
    id: 'detailed',
    label: '丰富细节',
    badge: '扩写',
    description: '扩充技术背景与协作细节',
    prompt: '扩充技术与协作细节，清晰阐明背景、动作与业务价值，不编造未提及的事实。',
  },
  {
    id: 'fix',
    label: '纠错规范',
    badge: '校对',
    description: '修正错别字与语病，保持原意',
    prompt: '仅修正错别字、标点符号与语句不通顺之处，绝对保留原文结构与语句原意。',
  },
] as const

export function matchPolishPreset(prompt: string): PolishPreset | undefined {
  const trimmed = prompt.trim()
  if (!trimmed) return undefined
  return POLISH_PRESETS.find((preset) => preset.prompt.trim() === trimmed)
}
