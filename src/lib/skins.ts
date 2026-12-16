export type SkinFamily = 'islands' | 'vscode-2026' | 'nebula-aura' | 'apple' | 'frosted-glass'

export type SkinId =
  | 'islands-light'
  | 'islands-dark'
  | 'vscode-light-2026'
  | 'vscode-dark-2026'
  | 'nebula-aura-light'
  | 'nebula-aura'
  | 'apple'
  | 'apple-dark'
  | 'frosted-glass'
  | 'frosted-glass-dark'

export interface Skin {
  id: SkinId
  family: SkinFamily
  name: string
  description: string
  mode: 'light' | 'dark'
  swatches: [string, string, string]
}

export const SKINS: readonly Skin[] = [
  {
    id: 'islands-light',
    family: 'islands',
    name: 'Islands Light',
    description: 'OpenIDEA 明亮画布底座与高对比度孤岛卡片分层',
    mode: 'light',
    swatches: ['#ebecf0', '#ffffff', '#3574f0'],
  },
  {
    id: 'islands-dark',
    family: 'islands',
    name: 'Islands Dark',
    description: 'OpenIDEA 经典深灰画布框架、深邃编辑孤岛与锐利选区',
    mode: 'dark',
    swatches: ['#2b2d30', '#1e1f22', '#3574f0'],
  },
  {
    id: 'vscode-light-2026',
    family: 'vscode-2026',
    name: 'VSCode Light 2026',
    description: 'VSCode 2026 明亮工作台、高对比黑字与微软蓝',
    mode: 'light',
    swatches: ['#fafafd', '#ffffff', '#0069cc'],
  },
  {
    id: 'vscode-dark-2026',
    family: 'vscode-2026',
    name: 'VSCode Dark 2026',
    description: 'VSCode 2026 深色工作台、沉稳暗灰层级与青蓝',
    mode: 'dark',
    swatches: ['#191a1b', '#121314', '#48a0c7'],
  },
  {
    id: 'nebula-aura-light',
    family: 'nebula-aura',
    name: '星云极光（浅色）',
    description: '晴空极光浅薰衣草画布、纯净卡片与紫罗兰强调色',
    mode: 'light',
    swatches: ['#eef0fb', '#ffffff', '#6d54e8'],
  },
  {
    id: 'nebula-aura',
    family: 'nebula-aura',
    name: '星云极光（深色）',
    description: '深邃星云夜幕底座、柔和紫光氛围与极光高光',
    mode: 'dark',
    swatches: ['#161826', '#0f111c', '#8b6cff'],
  },
  {
    id: 'apple',
    family: 'apple',
    name: '极简（浅色）',
    description: 'macOS 原生灰白分层、圆润控件与经典蓝',
    mode: 'light',
    swatches: ['#f2f2f7', '#ffffff', '#0066cc'],
  },
  {
    id: 'apple-dark',
    family: 'apple',
    name: '极简（深色）',
    description: 'macOS 深空灰分层底座、圆润控件与霓虹系统蓝',
    mode: 'dark',
    swatches: ['#1c1c1e', '#2c2c2e', '#0a84ff'],
  },
  {
    id: 'frosted-glass',
    family: 'frosted-glass',
    name: '毛玻璃（浅色）',
    description: '柔光雾面背景，浅色半透漂浮卡片与高光',
    mode: 'light',
    swatches: ['#e7edf7', '#f9fbff', '#315caa'],
  },
  {
    id: 'frosted-glass-dark',
    family: 'frosted-glass',
    name: '毛玻璃（深色）',
    description: '夜幕极光雾面底座，深色半透漂浮卡片与柔光',
    mode: 'dark',
    swatches: ['#151b26', '#1e2636', '#6da1ff'],
  },
]

export const DEFAULT_SKIN: SkinId = 'islands-light'

export function normalizeSkinId(id: unknown): SkinId {
  if (typeof id === 'string') {
    const matched = SKINS.find((skin) => skin.id === id)
    if (matched) return matched.id
  }
  return DEFAULT_SKIN
}

export function skinById(id: string): Skin {
  return SKINS.find((skin) => skin.id === id) ?? SKINS[0]!
}

export function toggleSkinMode(id: string): SkinId {
  const current = skinById(id)
  const targetMode = current.mode === 'dark' ? 'light' : 'dark'
  const sibling = SKINS.find((skin) => skin.family === current.family && skin.mode === targetMode)
  return sibling?.id ?? DEFAULT_SKIN
}
