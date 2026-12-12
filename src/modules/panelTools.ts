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

export interface PanelHeaderActionItem {
  id: string
  label: string
  icon: Component
  placement?: 'left' | 'right'
  highlight?: boolean
  active?: boolean
  disabled?: boolean
  hasPopup?: 'menu' | 'dialog'
  onClick: (anchor: HTMLElement | undefined) => void
}

export type PanelHeaderActionRegistrar = (key: symbol, actions: ComputedRef<PanelHeaderActionItem[]>) => () => void

export const MODULE_PANEL_HEADER_ACTIONS: InjectionKey<PanelHeaderActionRegistrar> = Symbol(
  'workreport-module-panel-header-actions',
)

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

/**
 * 向所在 ModulePanel 标题栏右侧动作区注册独立图标按钮。
 * 在非 ModulePanel 环境（如单元测试独立挂载）中自动忽略。
 */
export function useRegisterPanelHeaderActions(source: () => PanelHeaderActionItem[]): void {
  const register = inject(MODULE_PANEL_HEADER_ACTIONS, null)
  if (!register) return
  const key = Symbol('panel-header-actions')
  const actions = computed(source)
  const unregister = register(key, actions)
  onBeforeUnmount(unregister)
}
