export type SkinId =
  | 'default'
  | 'islands-light'
  | 'islands-dark'
  | 'nebula-aura'
  | 'apple'
  | 'frosted-glass'
  | 'midnight'
  | 'vscode-dark-2026'
  | 'vscode-light-2026'

export interface Skin {
  id: SkinId
  name: string
  description: string
  mode: 'light' | 'dark'
  /** 画布、卡片、强调色，仅用于弹窗里的缩略预览。 */
  swatches: [string, string, string]
}

/** 皮肤注册表；配色变量集中在 src/skins.css，随工作空间保存。 */
export const SKINS: readonly Skin[] = [
  {
    id: 'default',
    name: '默认 (Islands 浅色)',
    description: 'OpenIDEA Islands 浅色，中性灰底座与独立孤岛面板。',
    mode: 'light',
    swatches: ['#ebecf0', '#ffffff', '#3574f0'],
  },
  {
    id: 'islands-light',
    name: 'Islands Light',
    description: 'JetBrains New UI 浅色，灰白工具窗口与经典蓝激活态。',
    mode: 'light',
    swatches: ['#ebecf0', '#ffffff', '#3574f0'],
  },
  {
    id: 'islands-dark',
    name: 'Islands Dark',
    description: 'JetBrains New UI 深色，石墨底座与独立编辑孤岛。',
    mode: 'dark',
    swatches: ['#2b2d30', '#1e1f22', '#3574f0'],
  },
  {
    id: 'nebula-aura',
    name: 'Nebula Aura',
    description: '星云极光，深邃夜幕蓝紫底座与霓虹柔光点缀。',
    mode: 'dark',
    swatches: ['#161826', '#0f111c', '#8b6cff'],
  },
  {
    id: 'apple',
    name: 'Apple 风格',
    description: '灰白层次，系统蓝与细腻圆角。',
    mode: 'light',
    swatches: ['#f2f2f7', '#ffffff', '#0066cc'],
  },
  {
    id: 'frosted-glass',
    name: '磨砂玻璃',
    description: '柔和光影，通透面板与磨砂质感。',
    mode: 'light',
    swatches: ['#e7edf7', '#ffffffb8', '#315caa'],
  },
  {
    id: 'midnight',
    name: '午夜蓝',
    description: '深蓝夜色，明净星光。',
    mode: 'dark',
    swatches: ['#111827', '#1b2536', '#a6c8ff'],
  },
  {
    id: 'vscode-dark-2026',
    name: 'VS Code 黑色 2026',
    description: 'Dark 2026 · 黑灰底色。',
    mode: 'dark',
    swatches: ['#191a1b', '#121314', '#48a0c7'],
  },
  {
    id: 'vscode-light-2026',
    name: 'VS Code 白色 2026',
    description: 'Light 2026 · 纯白底色。',
    mode: 'light',
    swatches: ['#fafafd', '#ffffff', '#0069cc'],
  },
]

export const DEFAULT_SKIN: SkinId = 'default'

export function skinById(id: string): Skin {
  return SKINS.find((skin) => skin.id === id) ?? SKINS[0]!
}
