import { invoke, isTauri } from '@tauri-apps/api/core'
import { ref } from 'vue'

export const APPEARANCE_SCALES = [80, 90, 100, 110, 120] as const
export const DEFAULT_APPEARANCE_SCALE = 100
export const APPEARANCE_STORAGE_KEY = 'work-report.appearance'

/** 功能栏（模块侧边栏）可停靠的一侧。 */
export const RAIL_SIDES = ['left', 'right'] as const
export type RailSide = (typeof RAIL_SIDES)[number]
export const DEFAULT_RAIL_SIDE: RailSide = 'right'

/** 各模块悬浮功能按钮的显示方式（默认收起至模块标题栏下拉菜单）。 */
export const MODULE_TOOLS_MODES = ['floating', 'header'] as const
export type ModuleToolsMode = (typeof MODULE_TOOLS_MODES)[number]
export const DEFAULT_MODULE_TOOLS_MODE: ModuleToolsMode = 'header'

/** 界面可选字体：涵盖系统默认、macOS / Windows 常用字体与 JetBrains Mono。 */
export const APPEARANCE_FONT_FAMILIES = [
  {
    id: 'system',
    label: '系统默认',
    detail: 'Inter / SF Pro / 微软雅黑',
    stack: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
  },
  {
    id: 'jetbrains-mono',
    label: 'JetBrains Mono',
    detail: 'IDE 等宽编程字体',
    stack: "'JetBrains Mono', 'JetBrainsMono Nerd Font', 'PingFang SC', 'Microsoft YaHei', ui-monospace, monospace",
  },
  {
    id: 'pingfang-sc',
    label: '苹方 / SF Pro (macOS)',
    detail: 'macOS 原生字体',
    stack: "'SF Pro Text', 'PingFang SC', -apple-system, BlinkMacSystemFont, sans-serif",
  },
  {
    id: 'microsoft-yahei',
    label: '微软雅黑 / Segoe UI (Windows)',
    detail: 'Windows 原生字体',
    stack: "'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif",
  },
  {
    id: 'source-han-sans',
    label: '思源黑体 / Noto Sans SC',
    detail: '现代无衬线字体',
    stack: "'Noto Sans SC', 'Source Han Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif",
  },
  {
    id: 'songti-simsun',
    label: '宋体 / SimSun',
    detail: '跨平台衬线阅读字体',
    stack: "'Songti SC', 'SimSun', 'Noto Serif SC', Georgia, serif",
  },
  {
    id: 'kaiti',
    label: '楷体 / KaiTi',
    detail: '中文手写楷书风格',
    stack: "'Kaiti SC', 'KaiTi', 'STKaiti', serif",
  },
  {
    id: 'monospace',
    label: 'SF Mono / Consolas',
    detail: '系统等宽字体',
    stack: "'SF Mono', Consolas, 'Cascadia Mono', 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', monospace",
  },
] as const

export type FontFamilyId = (typeof APPEARANCE_FONT_FAMILIES)[number]['id']
export const DEFAULT_FONT_FAMILY: FontFamilyId = 'system'

export function resolveFontFamilyStack(fontFamily: unknown): string {
  const found = APPEARANCE_FONT_FAMILIES.find((item) => item.id === fontFamily)
  return (found ?? APPEARANCE_FONT_FAMILIES[0]).stack
}

export interface AppearanceSettings {
  scale: number
  rail: RailSide
  moduleToolsMode?: ModuleToolsMode
  fontFamily?: FontFamilyId
}

export function normalizeAppearanceSettings(value: unknown): Required<AppearanceSettings> {
  const settings = value && typeof value === 'object' ? (value as Partial<AppearanceSettings>) : {}
  return {
    scale: readScale(settings),
    rail: readRail(settings),
    moduleToolsMode: readModuleToolsMode(settings),
    fontFamily: readFontFamily(settings),
  }
}

function validScale(value: unknown): value is number {
  return typeof value === 'number' && APPEARANCE_SCALES.some((scale) => scale === value)
}

function validRail(value: unknown): value is RailSide {
  return typeof value === 'string' && RAIL_SIDES.some((side) => side === value)
}

function validModuleToolsMode(value: unknown): value is ModuleToolsMode {
  return typeof value === 'string' && MODULE_TOOLS_MODES.some((mode) => mode === value)
}

function validFontFamily(value: unknown): value is FontFamilyId {
  return typeof value === 'string' && APPEARANCE_FONT_FAMILIES.some((item) => item.id === value)
}

function readScale(settings: unknown): number {
  const scale = settings && typeof settings === 'object' && 'scale' in settings ? settings.scale : undefined
  return validScale(scale) ? scale : DEFAULT_APPEARANCE_SCALE
}

function readRail(settings: unknown): RailSide {
  const rail = settings && typeof settings === 'object' && 'rail' in settings ? settings.rail : undefined
  return validRail(rail) ? rail : DEFAULT_RAIL_SIDE
}

function readModuleToolsMode(settings: unknown): ModuleToolsMode {
  const mode =
    settings && typeof settings === 'object' && 'moduleToolsMode' in settings ? settings.moduleToolsMode : undefined
  return validModuleToolsMode(mode) ? mode : DEFAULT_MODULE_TOOLS_MODE
}

function readFontFamily(settings: unknown): FontFamilyId {
  const fontFamily =
    settings && typeof settings === 'object' && 'fontFamily' in settings ? settings.fontFamily : undefined
  return validFontFamily(fontFamily) ? fontFamily : DEFAULT_FONT_FAMILY
}

async function readSettings(): Promise<AppearanceSettings> {
  if (isTauri()) return invoke<AppearanceSettings>('load_appearance_settings')
  const saved = globalThis.localStorage.getItem(APPEARANCE_STORAGE_KEY)
  if (!saved)
    return {
      scale: DEFAULT_APPEARANCE_SCALE,
      rail: DEFAULT_RAIL_SIDE,
      moduleToolsMode: DEFAULT_MODULE_TOOLS_MODE,
      fontFamily: DEFAULT_FONT_FAMILY,
    }
  try {
    const parsed: unknown = JSON.parse(saved)
    return normalizeAppearanceSettings(parsed)
  } catch {
    return {
      scale: DEFAULT_APPEARANCE_SCALE,
      rail: DEFAULT_RAIL_SIDE,
      moduleToolsMode: DEFAULT_MODULE_TOOLS_MODE,
      fontFamily: DEFAULT_FONT_FAMILY,
    }
  }
}

export function useAppearance() {
  const scale = ref<number>(DEFAULT_APPEARANCE_SCALE)
  const rail = ref<RailSide>(DEFAULT_RAIL_SIDE)
  const moduleToolsMode = ref<ModuleToolsMode>(DEFAULT_MODULE_TOOLS_MODE)
  const fontFamily = ref<FontFamilyId>(DEFAULT_FONT_FAMILY)
  const loading = ref(false)
  const error = ref('')
  let loadTask: Promise<boolean> | undefined
  let scope = 0

  function load(): Promise<boolean> {
    if (loadTask) return loadTask
    const currentScope = scope
    loading.value = true
    error.value = ''
    loadTask = (async () => {
      try {
        const settings = normalizeAppearanceSettings(await readSettings())
        if (scope === currentScope) {
          scale.value = readScale(settings)
          rail.value = readRail(settings)
          moduleToolsMode.value = settings.moduleToolsMode
          fontFamily.value = settings.fontFamily
        }
        return scope === currentScope
      } catch (cause) {
        if (scope === currentScope) error.value = `读取界面设置失败：${String(cause)}`
        return false
      } finally {
        if (scope === currentScope) {
          loading.value = false
          loadTask = undefined
        }
      }
    })()
    return loadTask
  }

  /** Re-read the stored appearance, e.g. after switching to another workspace. */
  function reload(): Promise<boolean> {
    scope++
    loadTask = undefined
    scale.value = DEFAULT_APPEARANCE_SCALE
    rail.value = DEFAULT_RAIL_SIDE
    moduleToolsMode.value = DEFAULT_MODULE_TOOLS_MODE
    fontFamily.value = DEFAULT_FONT_FAMILY
    error.value = ''
    return load()
  }

  /** Adopt the values that the unified save just persisted. */
  function acceptSaved(value: AppearanceSettings) {
    const settings = normalizeAppearanceSettings(value)
    scope++
    loadTask = undefined
    scale.value = readScale(value)
    rail.value = readRail(value)
    moduleToolsMode.value = settings.moduleToolsMode
    fontFamily.value = settings.fontFamily
    loading.value = false
    error.value = ''
  }

  return {
    scale,
    rail,
    moduleToolsMode,
    fontFamily,
    loading,
    error,
    load,
    reload,
    acceptSaved,
  }
}
