import { computed, inject, onBeforeUnmount, type Component, type ComputedRef, type InjectionKey } from 'vue'

export interface PanelToolItem {
  id: string
  label: string
  icon: Component
  badge?: string
  active?: boolean
  loading?: boolean
  disabled?: boolean
  hasPopup?: 'menu' | 'dialog'
  separatorBefore?: boolean
  onClick: (anchor: HTMLElement | undefined) => void
}

export type PanelToolRegistrar = (key: symbol, tools: ComputedRef<PanelToolItem[]>) => () => void

export const MODULE_PANEL_TOOLS: InjectionKey<PanelToolRegistrar> = Symbol('workreport-module-panel-tools')

/**
 * 向所在 ModulePanel 注册本模块的悬浮功能按钮列表。
 * 在非 ModulePanel 环境（如单元测试独立挂载）中自动忽略。
 */
export function useRegisterPanelTools(source: () => PanelToolItem[]): void {
  const register = inject(MODULE_PANEL_TOOLS, null)
  if (!register) return
  const key = Symbol('panel-tools')
  const tools = computed(source)
  const unregister = register(key, tools)
  onBeforeUnmount(unregister)
}
