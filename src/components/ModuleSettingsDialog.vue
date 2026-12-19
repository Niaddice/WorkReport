<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, useId, watch, type Component } from 'vue'
import {
  PhCalendarDots,
  PhChatTeardropText,
  PhCpu,
  PhFileXls,
  PhFolder,
  PhGearSix,
  PhGitBranch,
  PhSliders,
  PhSlidersHorizontal,
  PhSparkle,
  PhX,
} from '@phosphor-icons/vue'
import { moduleById } from '../modules/registry'
import { MODULE_SETTINGS_CONTEXT, type ModuleSettingsContext } from '../modules/settingsContext'
import type { ModuleType } from '../modules/types'
import { useSettingsDraft, type AppSettings } from '../lib/settingsDraft'
import { aiSettingsReady } from '../lib/ai'
import type { HolidayState } from '../lib/holidays'
import type { GlobalSettingsSection } from '../lib/settingsSections'
import { createSurfaceMotion } from '../lib/surfaceMotion'
import {
  activateDialogStackEntry,
  animateStackedDialogEnter,
  animateStackedDialogLeave,
  beginLeavingDialogStackEntry,
  createDialogStackId,
  finishLeavingDialogStackEntry,
  getDialogStackCount,
  isBlockedByOtherDialog,
  pushDialogStackEntry,
  refreshDialogStackTitles,
  removeDialogStackEntry,
} from '../lib/dialogStack'
import type { WindowMotionRect } from '../lib/windowMotion'
import { watchToast } from '../lib/messages'
import SettingsLeaveDialog from './SettingsLeaveDialog.vue'

const props = defineProps<{
  visible: boolean
  /** 当前打开的模块；没有模块时弹窗为空。 */
  module: ModuleType | null
  initialSectionId?: string | null
  buttonRect?: () => WindowMotionRect | null
  /** 打开弹窗时的已保存设置，作为草稿基线。 */
  bundle: AppSettings
  /** 全局忙碌状态：读取设置、数据库操作等。 */
  busy: boolean
  /** 保存失败等外部错误信息。 */
  error: string
  save: (settings: AppSettings) => Promise<boolean>
  holidays: HolidayState
  holidayLoading: boolean
  holidaySyncing: boolean
  holidayError: string
  currentYear: number
}>()
const emit = defineEmits<{
  close: []
  'open-global-settings': [section: GlobalSettingsSection]
  'sync-holidays': [year: number]
}>()

export interface ModuleSectionItem {
  id: string
  title: string
  desc: string
  icon: Component
  targetId: string
}

const EXCEL_SECTIONS: ModuleSectionItem[] = [
  {
    id: 'excel-export',
    title: 'Excel 输出',
    desc: '生成配置、模板与提示词',
    icon: PhFileXls,
    targetId: 'excel-output-title',
  },
  {
    id: 'excel-files',
    title: '输出目录',
    desc: '保存目录与文件命名模板',
    icon: PhFolder,
    targetId: 'excel-directory-title',
  },
]

// 保持各模块自身的设置选项列表
const MODULE_SECTIONS_CONFIG: Record<string, ModuleSectionItem[]> = {
  editor: [
    {
      id: 'editor-prompt',
      title: '日报润色',
      desc: 'AI 润色提示词及模型',
      icon: PhSparkle,
      targetId: 'editor-prompt-title',
    },
  ],
  git: [
    {
      id: 'git-repositories',
      title: '本地仓库',
      desc: '添加与管理项目仓库',
      icon: PhGitBranch,
      targetId: 'git-repositories-heading',
    },
    {
      id: 'git-advanced',
      title: '高级设置',
      desc: 'Git 程序执行路径',
      icon: PhSliders,
      targetId: 'git-advanced-heading',
    },
  ],
  excel: EXCEL_SECTIONS,
  summary: [
    {
      id: 'summary-ai',
      title: '默认 AI',
      desc: '全局模型与服务状态',
      icon: PhCpu,
      targetId: 'summary-default-ai-title',
    },
    {
      id: 'summary-prompt',
      title: '总结提示词',
      desc: '多方案提示词与系统设定',
      icon: PhChatTeardropText,
      targetId: 'summary-prompt-title',
    },
    ...EXCEL_SECTIONS,
  ],
  calendar: [
    {
      id: 'calendar-sync',
      title: '放假与调休',
      desc: '法定节假日与调休安排',
      icon: PhCalendarDots,
      targetId: 'calendar-sync-title',
    },
  ],
}

// 父组件关闭时会清空 module；收缩结束前保留标题、表单及布局。
const displayedModule = ref(props.module)
const moduleDefinition = computed(() => (displayedModule.value ? moduleById(displayedModule.value) : undefined))
const definition = computed(() => moduleDefinition.value?.settings)
const savable = computed(() => definition.value?.savable !== false)
const titleId = useId()
const stackId = createDialogStackId('module-settings-dialog')
const layer = ref<HTMLElement>()
const panel = ref<HTMLElement>()
const backdrop = ref<HTMLElement>()
const closeButton = ref<HTMLButtonElement>()
const cancelButton = ref<HTMLButtonElement>()
const saveButton = ref<HTMLButtonElement>()
const body = ref<HTMLElement>()
const content = ref<{ validate?: () => boolean; focusInvalid?: () => void }>()
type CloseTarget = 'close' | 'cancel' | 'save'
type PendingAction = { kind: 'close'; target: CloseTarget } | { kind: 'global'; section: GlobalSettingsSection }
const pendingAction = ref<PendingAction | null>(null)
/** 未保存修改确认弹窗：独立的原生模态，不占用底部按钮区。 */
const leaveDialog = ref<InstanceType<typeof SettingsLeaveDialog>>()
const leaving = ref(false)
const leaveError = ref('')
const lastLeaveAction = ref<'module' | 'global'>('module')
let returnFocus: HTMLElement | null = null
let closeTarget: CloseTarget = 'close'
function resolveClosingRect() {
  const button =
    closeTarget === 'cancel' ? cancelButton.value : closeTarget === 'save' ? saveButton.value : closeButton.value
  return button?.getBoundingClientRect() ?? closeButton.value?.getBoundingClientRect()
}
const motion = createSurfaceMotion({
  openingRect: () => props.buttonRect?.(),
  closingRect: resolveClosingRect,
  backdrop: () => backdrop.value,
})
function registerStack(): boolean {
  if (!layer.value || !panel.value) return false
  return pushDialogStackEntry({
    id: stackId,
    kind: 'layer',
    getElement: () => layer.value,
    getPanel: () => panel.value,
    getTitle: () => definition.value?.title ?? '模块设置',
    requestClose: () => requestClose('close'),
  })
}
function enter(_element: Element, done: () => void) {
  const stacked = registerStack()
  if (panel.value) {
    if (stacked) {
      motion.captureOpening(panel.value)
      if (!animateStackedDialogEnter(panel.value, done)) done()
    } else {
      motion.enter(panel.value, done)
    }
  } else {
    done()
  }
}
function leave(_element: Element, done: () => void) {
  beginLeavingDialogStackEntry(stackId)
  if (!panel.value) return done()
  if (!animateStackedDialogLeave(panel.value, done)) motion.leave(panel.value, done)
}
function afterLeave() {
  if (props.visible) return
  finishLeavingDialogStackEntry(stackId)
  displayedModule.value = null
  pendingAction.value = null
  leaveError.value = ''
  void leaveDialog.value?.close()
  const focused = document.activeElement
  if (
    getDialogStackCount() === 0 &&
    returnFocus?.isConnected &&
    (focused === document.body || (focused && panel.value?.contains(focused)))
  )
    returnFocus.focus({ preventScroll: true })
  returnFocus = null
}

const {
  draft,
  unchanged,
  save: saveDraft,
  reset: resetDraft,
  syncExternal,
  saving,
  error: draftError,
} = useSettingsDraft(
  () => props.bundle,
  (settings) => props.save(settings),
)
watch(
  () => props.bundle,
  () => {
    if (!props.visible || unchanged.value) return
    // 全局设置弹窗在右侧保存后，将模块不编辑的全局字段同步进草稿，避免后续保存模块设置时覆盖全局配置。
    syncExternal((target, latest) => {
      target.appearance = latest.appearance
      target.database = latest.database
      target.ai.providers = latest.ai.providers
      target.ai.defaultProviderId = latest.ai.defaultProviderId
    })
  },
  { deep: true },
)

// 当前模块自身拥有的设置选项列表
const currentSections = computed<ModuleSectionItem[]>(() => {
  if (!displayedModule.value) return []
  return MODULE_SECTIONS_CONFIG[displayedModule.value] ?? []
})
const activeSectionId = ref('')

watch(
  displayedModule,
  (mod) => {
    if (mod && MODULE_SECTIONS_CONFIG[mod]?.length) {
      if (props.initialSectionId && MODULE_SECTIONS_CONFIG[mod]!.some((item) => item.id === props.initialSectionId)) {
        activeSectionId.value = props.initialSectionId
      } else {
        activeSectionId.value = MODULE_SECTIONS_CONFIG[mod]![0]!.id
      }
    } else {
      activeSectionId.value = ''
    }
  },
  { immediate: true },
)

// 检测每个设置选项是否有未保存修改，供左侧导航展示未保存标记
const sectionDirty = computed<Record<string, boolean>>(() => {
  const current = draft.value
  const baseline = props.bundle
  const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b)

  return {
    // Editor
    'editor-prompt': current.ai.generationPreference !== baseline.ai.generationPreference,

    // Git
    'git-repositories': differs(current.git.repositories, baseline.git.repositories),
    'git-advanced': current.git.executable !== baseline.git.executable,

    // Excel
    'excel-export': differs(
      { ...current.excel, outputDirectory: '', filenameTemplate: '' },
      { ...baseline.excel, outputDirectory: '', filenameTemplate: '' },
    ),
    'excel-files':
      current.excel.outputDirectory !== baseline.excel.outputDirectory ||
      current.excel.filenameTemplate !== baseline.excel.filenameTemplate,

    // Summary
    'summary-ai': false,
    'summary-prompt': current.ai.summaryPrompt !== baseline.ai.summaryPrompt,

    // Calendar
    'calendar-sync': false,
  }
})

function scrollToSection(targetId: string) {
  void nextTick(() => {
    if (panel.value) panel.value.scrollTop = 0
    const container = body.value
    if (!container) return
    const el = container.querySelector<HTMLElement>(
      `[heading-id="${targetId}"], [heading-id$="${targetId}"], #${targetId}, .${targetId}`,
    )
    if (el) {
      const section = el.closest<HTMLElement>('.module-settings-section') ?? el
      const containerRect = container.getBoundingClientRect()
      const targetRect = section.getBoundingClientRect()
      const top = Math.max(0, container.scrollTop + (targetRect.top - containerRect.top) - 12)
      container.scrollTo({ top, behavior: 'smooth' })
    }
  })
}

function selectSection(item: ModuleSectionItem) {
  activeSectionId.value = item.id
  scrollToSection(item.targetId)
}

function onBodyScroll() {
  const container = body.value
  if (!container) return
  const sections = currentSections.value
  const containerTop = container.getBoundingClientRect().top
  for (let i = sections.length - 1; i >= 0; i--) {
    const item = sections[i]!
    const el = container.querySelector(
      `[heading-id="${item.targetId}"], [heading-id$="${item.targetId}"], #${item.targetId}, .${item.targetId}`,
    )
    if (el) {
      const rect = el.getBoundingClientRect()
      if (rect.top - containerTop <= 80) {
        activeSectionId.value = item.id
        break
      }
    }
  }
}

const busy = computed(() => props.busy || saving.value)
const aiReady = computed(() => aiSettingsReady(draft.value.ai))
watchToast(
  () => props.error || draftError.value,
  (text) => ({ tone: 'error', text }),
  {
    immediate: true,
    dismissOnClear: true,
  },
)

function openLeaveConfirm(action: PendingAction) {
  if (pendingAction.value) return
  pendingAction.value = action
  lastLeaveAction.value = action.kind === 'global' ? 'global' : 'module'
  leaveError.value = ''
  leaveDialog.value?.open()
}
function requestGlobalSettings(section: GlobalSettingsSection) {
  if (busy.value || pendingAction.value) return
  closeTarget = 'close'
  // 跳转全局设置时不关闭当前模块设置弹窗，保留未保存草稿并在左侧收缩展示。
  emit('open-global-settings', section)
}
function requestClose(target: CloseTarget = 'close') {
  if (!props.visible || busy.value || pendingAction.value) return
  closeTarget = target
  if (!savable.value || unchanged.value) {
    emit('close')
    return
  }
  openLeaveConfirm({ kind: 'close', target })
}
function cancelPending() {
  if (leaving.value || saving.value) return
  pendingAction.value = null
  leaveError.value = ''
  void leaveDialog.value?.close()
}
function runAction(action: PendingAction) {
  if (action.kind === 'global') emit('open-global-settings', action.section)
  else {
    closeTarget = action.target
    emit('close')
  }
}
async function confirmDiscard() {
  const action = pendingAction.value
  if (!action || leaving.value || saving.value) return
  pendingAction.value = null
  leaveError.value = ''
  await leaveDialog.value?.close()
  runAction(action)
}
/** 校验并保存草稿；校验失败时聚焦到出错的设置项。 */
async function commitDraft(): Promise<boolean> {
  const valid = content.value?.validate?.() ?? true
  if (!valid) {
    await nextTick()
    content.value?.focusInvalid?.()
    return false
  }
  return saveDraft()
}
async function confirmSave() {
  const action = pendingAction.value
  if (!action || leaving.value || saving.value) return
  leaving.value = true
  leaveError.value = ''
  try {
    const valid = content.value?.validate?.() ?? true
    if (!valid) {
      // 回到编辑界面，让用户修正标出的设置项。
      pendingAction.value = null
      await leaveDialog.value?.close()
      activateDialogStackEntry(stackId)
      await nextTick()
      content.value?.focusInvalid?.()
      return
    }
    if (!(await saveDraft())) {
      leaveError.value = props.error || draftError.value || '设置未保存，请继续编辑并检查标出的内容。'
      return
    }
    pendingAction.value = null
    await leaveDialog.value?.close()
    runAction(action)
  } finally {
    leaving.value = false
  }
}
async function saveSettings() {
  if (!savable.value || busy.value || unchanged.value) return
  if (await commitDraft()) {
    closeTarget = 'save'
    emit('close')
  }
}
function onKeydown(event: KeyboardEvent) {
  if (!props.visible || event.key !== 'Escape' || event.defaultPrevented) return
  if (isBlockedByOtherDialog(stackId)) return
  event.preventDefault()
  event.stopPropagation()
  if (pendingAction.value) cancelPending()
  else requestClose()
}
watch(
  () => props.module,
  (module) => {
    if (module) {
      displayedModule.value = module
      if (props.visible) {
        resetDraft()
        refreshDialogStackTitles()
      }
    }
  },
  { flush: 'sync' },
)
watch(
  () => props.visible,
  async (visible) => {
    if (visible) {
      closeTarget = 'close'
      pendingAction.value = null
      leaveError.value = ''
      void leaveDialog.value?.close()
      displayedModule.value = props.module
      if (!definition.value) {
        emit('close')
        return
      }
      resetDraft()
      const focused = document.activeElement
      if (focused instanceof HTMLElement && !panel.value?.contains(focused)) returnFocus = focused
      await nextTick()
      if (props.visible) registerStack()
      if (panel.value) panel.value.scrollTop = 0
      if (props.initialSectionId) {
        const target = currentSections.value.find((s) => s.id === props.initialSectionId)
        if (target) {
          selectSection(target)
        } else {
          body.value?.scrollTo({ top: 0 })
        }
      } else {
        body.value?.scrollTo({ top: 0 })
      }
      if (props.visible && !isBlockedByOtherDialog(stackId)) panel.value?.focus({ preventScroll: true })
    } else {
      beginLeavingDialogStackEntry(stackId)
    }
  },
  { immediate: true },
)

provide<ModuleSettingsContext>(MODULE_SETTINGS_CONTEXT, {
  draft,
  busy,
  aiReady,
  holidays: {
    state: computed(() => props.holidays),
    currentYear: computed(() => props.currentYear),
    loading: computed(() => props.holidayLoading),
    syncing: computed(() => props.holidaySyncing),
    error: computed(() => props.holidayError),
  },
  openGlobalSettings: requestGlobalSettings,
  syncHolidays: (year: number) => emit('sync-holidays', year),
})

onMounted(() => {
  if (panel.value) panel.value.scrollTop = 0
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  removeDialogStackEntry(stackId)
  motion.dispose()
})

function navigateToSection(sectionId: string) {
  const sections = currentSections.value
  const found = sections.find((item) => item.id === sectionId)
  if (found) {
    selectSection(found)
  }
}

defineExpose({
  requestClose,
  unchanged,
  isOpen: () => props.visible,
  navigateToSection,
  activate: () => activateDialogStackEntry(stackId),
})
</script>

<template>
  <Transition
    :css="false"
    appear
    @enter="enter"
    @leave="leave"
    @after-leave="afterLeave"
    @enter-cancelled="motion.cancel()"
    @leave-cancelled="motion.cancel()"
  >
    <div v-show="visible" ref="layer" class="module-settings-layer" :inert="!visible">
      <div ref="backdrop" class="module-settings-backdrop" aria-hidden="true"></div>
      <section
        ref="panel"
        class="module-settings-dialog"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="titleId"
        :aria-describedby="definition?.description ? `${titleId}-description` : undefined"
        tabindex="-1"
      >
        <!-- 左侧模块自身选项导航侧栏 -->
        <aside class="module-settings-sidebar">
          <div class="module-settings-sidebar-header">
            <span class="module-settings-sidebar-icon">
              <component :is="moduleDefinition?.icon ?? PhGearSix" :size="18" aria-hidden="true" />
            </span>
            <div class="module-settings-sidebar-title-wrap">
              <span class="module-settings-sidebar-title">{{ definition?.title ?? '模块设置' }}</span>
              <span class="module-settings-sidebar-badge">设置选项</span>
            </div>
          </div>

          <nav class="module-settings-nav" :aria-label="`${definition?.title ?? '模块'}设置选项`">
            <button
              v-for="item in currentSections"
              :key="item.id"
              type="button"
              class="module-settings-nav-item"
              :class="{ 'is-active': activeSectionId === item.id }"
              :aria-current="activeSectionId === item.id ? 'page' : undefined"
              @click="selectSection(item)"
            >
              <span class="module-settings-nav-icon">
                <component :is="item.icon" :size="16" aria-hidden="true" />
              </span>
              <span class="module-settings-nav-copy">
                <strong>{{ item.title }}</strong>
                <small>{{ item.desc }}</small>
              </span>
              <span
                v-if="sectionDirty[item.id]"
                class="module-settings-dirty-dot"
                role="img"
                aria-label="有未保存修改"
                title="有未保存修改"
              ></span>
            </button>
          </nav>

          <div class="module-settings-sidebar-footer">
            <button
              type="button"
              class="module-settings-global-link"
              title="前往全局偏好设置（外观、存储与模型配置）"
              @click="requestGlobalSettings('appearance')"
            >
              <PhSlidersHorizontal :size="14" aria-hidden="true" />
              <span>全局偏好设置</span>
            </button>
          </div>
        </aside>

        <!-- 右侧设置主体区 -->
        <div class="module-settings-main">
          <header class="module-settings-heading">
            <span class="module-settings-icon">
              <component :is="moduleDefinition?.icon ?? PhGearSix" :size="21" aria-hidden="true" />
            </span>
            <div class="module-settings-heading-copy">
              <h2 :id="titleId">{{ definition?.title ?? '模块设置' }}</h2>
              <p v-if="definition?.description" :id="`${titleId}-description`" class="module-settings-description">
                {{ definition.description }}
              </p>
            </div>
            <button
              ref="closeButton"
              type="button"
              class="module-settings-close"
              data-window-close="default"
              aria-label="关闭模块设置"
              title="关闭（Esc）"
              :disabled="busy"
              @click="requestClose('close')"
            >
              <PhX :size="17" aria-hidden="true" />
            </button>
          </header>

          <div ref="body" class="module-settings-body" @scroll.passive="onBodyScroll">
            <component :is="definition?.component" v-if="definition" ref="content" />
          </div>

          <footer class="module-settings-footer">
            <div
              class="module-settings-status"
              :class="{ 'has-changes': (savable || !unchanged) && !unchanged }"
              aria-live="polite"
              aria-atomic="true"
            >
              <p v-if="saving">正在保存设置…</p>
              <p v-else-if="busy">正在读取设置…</p>
              <p v-else-if="!savable && unchanged">同步后立即生效，无需保存。</p>
              <p v-else-if="!unchanged">有未保存的修改</p>
              <p v-else>所有修改已保存</p>
            </div>
            <div class="module-settings-actions">
              <button
                v-if="savable || !unchanged"
                ref="cancelButton"
                type="button"
                class="text-action"
                data-window-close
                @click="requestClose('cancel')"
              >
                {{ unchanged ? '关闭' : '取消' }}
              </button>
              <button
                v-if="savable || !unchanged"
                ref="saveButton"
                type="button"
                class="settings-save-button module-settings-save"
                data-window-close
                :disabled="busy || unchanged"
                @click="saveSettings"
              >
                {{ saving ? '正在保存…' : '保存设置' }}
              </button>
              <button
                v-else
                ref="saveButton"
                type="button"
                class="settings-save-button module-settings-save"
                data-window-close
                @click="requestClose('save')"
              >
                完成
              </button>
            </div>
          </footer>
        </div>
      </section>
    </div>
  </Transition>
  <!-- 放在 inert 的设置层之外，保证确认弹窗可交互。 -->
  <SettingsLeaveDialog
    ref="leaveDialog"
    :action="lastLeaveAction"
    :busy="leaving"
    :saving="saving"
    :error="leaveError"
    @cancel="cancelPending"
    @discard="confirmDiscard"
    @save="confirmSave"
  />
</template>
