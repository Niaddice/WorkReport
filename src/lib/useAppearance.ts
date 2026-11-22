import { invoke, isTauri } from '@tauri-apps/api/core'
import { ref } from 'vue'
import { DEFAULT_RAIL_HOLD_MS, normalizeRailHoldMs } from './railHoldSettings'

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

export interface AppearanceSettings {
  scale: number
  rail: RailSide
  railHoldDelayMs?: number
  railHoldDurationMs?: number
  moduleToolsMode?: ModuleToolsMode
}

export function normalizeAppearanceSettings(value: unknown): Required<AppearanceSettings> {
  const settings = value && typeof value === 'object' ? (value as Partial<AppearanceSettings>) : {}
  return {
    scale: readScale(settings),
    rail: readRail(settings),
    railHoldDelayMs: normalizeRailHoldMs(settings.railHoldDelayMs),
    railHoldDurationMs: normalizeRailHoldMs(settings.railHoldDurationMs),
    moduleToolsMode: readModuleToolsMode(settings),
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

async function readSettings(): Promise<AppearanceSettings> {
  if (isTauri()) return invoke<AppearanceSettings>('load_appearance_settings')
  const saved = globalThis.localStorage.getItem(APPEARANCE_STORAGE_KEY)
  if (!saved)
    return { scale: DEFAULT_APPEARANCE_SCALE, rail: DEFAULT_RAIL_SIDE, moduleToolsMode: DEFAULT_MODULE_TOOLS_MODE }
  try {
    const parsed: unknown = JSON.parse(saved)
    return normalizeAppearanceSettings(parsed)
  } catch {
    return { scale: DEFAULT_APPEARANCE_SCALE, rail: DEFAULT_RAIL_SIDE, moduleToolsMode: DEFAULT_MODULE_TOOLS_MODE }
  }
}

export function useAppearance() {
  const scale = ref<number>(DEFAULT_APPEARANCE_SCALE)
  const rail = ref<RailSide>(DEFAULT_RAIL_SIDE)
  const railHoldDelayMs = ref(DEFAULT_RAIL_HOLD_MS)
  const railHoldDurationMs = ref(DEFAULT_RAIL_HOLD_MS)
  const moduleToolsMode = ref<ModuleToolsMode>(DEFAULT_MODULE_TOOLS_MODE)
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
          railHoldDelayMs.value = settings.railHoldDelayMs
          railHoldDurationMs.value = settings.railHoldDurationMs
          moduleToolsMode.value = settings.moduleToolsMode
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
    railHoldDelayMs.value = DEFAULT_RAIL_HOLD_MS
    railHoldDurationMs.value = DEFAULT_RAIL_HOLD_MS
    moduleToolsMode.value = DEFAULT_MODULE_TOOLS_MODE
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
    railHoldDelayMs.value = settings.railHoldDelayMs
    railHoldDurationMs.value = settings.railHoldDurationMs
    moduleToolsMode.value = settings.moduleToolsMode
    loading.value = false
    error.value = ''
  }

  return {
    scale,
    rail,
    railHoldDelayMs,
    railHoldDurationMs,
    moduleToolsMode,
    loading,
    error,
    load,
    reload,
    acceptSaved,
  }
}
