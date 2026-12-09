// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import dayjs from 'dayjs'
import { flushPromises, mount } from '@vue/test-utils'
import { PhSparkle } from '@phosphor-icons/vue'

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
})

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))

import ModulePanel from '../src/components/ModulePanel.vue'
import SummaryModule from '../src/components/modules/SummaryModule.vue'
import { MODULE_CONTEXT, type ModuleContext } from '../src/modules/context'
import type { SummaryRecord } from '../src/lib/summary'
import { useExcel } from '../src/lib/useExcel'

const wrappers: { unmount(): void }[] = []
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  invoke.mockReset()
})

function createContext(overrides: Partial<ModuleContext> = {}): ModuleContext {
  const selectedDate = ref('20261122')
  const rangeDates = ref<string[]>([])
  const openDatabaseSettings = vi.fn()
  return {
    moduleToolsMode: ref('header'),
    journal: {
      selectedDate,
    } as unknown as ModuleContext['journal'],
    ai: {
      settings: ref({ providers: [], defaultProviderId: null, generationPreference: '', summaryPrompt: '' }),
      defaultProvider: computed(() => null),
      summaryVisible: ref(true),
      summaryGenerating: ref(false),
      summaryElapsedSeconds: ref(0),
      summaryDates: ref(['20261122']),
      summaryScopeDates: ref(['20261122']),
      summaryResult: ref('当前未保存的合并总结内容'),
      summaryError: ref(''),
      summaryMode: ref<'ai' | 'direct' | ''>('direct'),
    } as unknown as ModuleContext['ai'],
    holidays: {} as ModuleContext['holidays'],
    excel: useExcel(),
    summaryOutput: {
      loading: ref(false),
      exporting: ref(false),
      result: ref(null),
      error: ref(''),
      exportError: ref(''),
      clearExport: vi.fn(),
      exportSummary: vi.fn(),
    } as unknown as ModuleContext['summaryOutput'],
    git: {} as ModuleContext['git'],
    summarySelectionDates: ref(['20261122']),
    excelBlockedReason: computed(() => ''),
    now: ref(dayjs('2026-11-22')),
    today: computed(() => '20261122'),
    canRestore: computed(() => false),
    disabled: computed(() => false),
    rangeDates,
    rangeDocuments: ref([]),
    rangeLoading: ref(false),
    rangeError: ref(''),
    journalPreview: {} as ModuleContext['journalPreview'],
    calendar: ref(null),
    editor: ref(null),
    actions: {
      selectDate: vi.fn(),
      selectReport: vi.fn(),
      loadRange: vi.fn(),
      requestSummary: vi.fn(async () => {}),
      generateSummary: vi.fn(),
      cancelSummary: vi.fn(),
      directSummary: vi.fn(),
      closeSummary: vi.fn(),
      exportSummary: vi.fn(),
      generateExcelContent: vi.fn(),
      prepareExcel: vi.fn(),
      confirmExcel: vi.fn(),
      discardExcelPreview: vi.fn(),
      openExcelOutputDirectory: vi.fn(),
      requestFormat: vi.fn(),
      requestReload: vi.fn(),
      requestRestore: vi.fn(),
      openAiSettings: vi.fn(),
      openDatabaseSettings,
      openExcelSettings: vi.fn(),
      openHolidaySettings: vi.fn(),
      openGitSettings: vi.fn(),
      appendGitReport: vi.fn(),
      syncHolidays: vi.fn(),
    },
    ...overrides,
  }
}

describe('Summary module title bar history & storage warning', () => {
  it('shows history button on single date, hides on range selection, and archives unsaved current summary when replaced', async () => {
    const savedRecords: SummaryRecord[] = [
      {
        id: 'hist-1',
        startDate: '20261120',
        endDate: '20261122',
        dates: ['20261120', '20261122'],
        mode: 'ai',
        prompt: '总结重点',
        providerName: 'OpenAI',
        content: '## 历史重点\n\n- 完成架构调整',
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'hist-2',
        startDate: '20261122',
        endDate: '20261122',
        dates: ['20261122'],
        mode: 'direct',
        prompt: '',
        providerName: '',
        content: '早期合并版本',
        createdAt: 500,
        updatedAt: 500,
      },
    ]

    let nearLimit = true
    invoke.mockImplementation(async (command: string, args?: { record?: SummaryRecord }) => {
      if (command === 'list_summaries') {
        return [...savedRecords].sort((a, b) => b.updatedAt - a.updatedAt)
      }
      if (command === 'save_summary' && args?.record) {
        const idx = savedRecords.findIndex((r) => r.id === args.record!.id)
        if (idx >= 0) savedRecords[idx] = args.record
        else savedRecords.push(args.record)
        return args.record
      }
      if (command === 'get_summary_storage_stats') {
        return {
          usedBytes: nearLimit ? 85 * 1024 * 1024 : 40 * 1024 * 1024,
          limitBytes: 100 * 1024 * 1024,
          count: savedRecords.length,
          nearLimit,
        }
      }
      if (command === 'cleanup_oldest_summary_history') {
        nearLimit = false
        savedRecords.pop()
        return {
          deletedCount: 1,
          freedBytes: 45 * 1024 * 1024,
          stats: {
            usedBytes: 40 * 1024 * 1024,
            limitBytes: 100 * 1024 * 1024,
            count: savedRecords.length,
            nearLimit: false,
          },
        }
      }
      return undefined
    })

    const ctx = createContext()
    const wrapper = mount(
      {
        components: { ModulePanel, SummaryModule },
        setup: () => ({ icon: PhSparkle }),
        template: `
          <ModulePanel id="summary" title="总结" :icon="icon" :can-remove="true" :dragging="false">
            <SummaryModule />
          </ModulePanel>
        `,
      },
      {
        attachTo: document.body,
        global: {
          provide: {
            [MODULE_CONTEXT as symbol]: ctx,
          },
        },
      },
    )
    wrappers.push(wrapper)
    await flushPromises()

    // 去掉中间状态栏，保存按钮移动至模块标题栏最左侧
    expect(wrapper.find('.summary-saved-bar').exists()).toBe(false)
    const leftActions = wrapper.get('.module-panel-header > .module-panel-left-actions')
    expect(leftActions.find('[data-header-action-id="summary-save"]').exists()).toBe(true)

    // 单日期选中时，标题栏显示历史按钮；超过 80% 显示警告与清理按钮
    expect(wrapper.find('[data-header-action-id="summary-history"]').exists()).toBe(true)
    expect(wrapper.find('.summary-storage-warning').exists()).toBe(true)

    // 框选多日期时，历史按钮隐藏
    ctx.rangeDates.value = ['20261121', '20261122']
    await flushPromises()
    expect(wrapper.find('[data-header-action-id="summary-history"]').exists()).toBe(false)

    // 恢复单日期选中并点击打开历史弹窗
    ctx.rangeDates.value = []
    await flushPromises()
    await wrapper.get('[data-header-action-id="summary-history"]').trigger('click')
    await flushPromises()

    expect(invoke).toHaveBeenCalledWith('list_summaries', { startDate: '20261122', endDate: '20261122' })
    const dialog = document.body.querySelector('.summary-history-dialog')!
    expect(dialog).not.toBeNull()
    expect(dialog.querySelector('.summary-history-warning')).not.toBeNull()

    // 点击左侧历史列表，在右侧展示对应内容
    const items = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.summary-history-item'))
    expect(items).toHaveLength(2)
    items[1]!.click()
    await flushPromises()
    expect(dialog.querySelector('.summary-history-content')?.textContent).toContain('早期合并版本')

    // 点击清理最久历史
    const cleanupBtn = dialog.querySelector<HTMLButtonElement>('.summary-history-warning-actions button')!
    cleanupBtn.click()
    await flushPromises()
    expect(invoke).toHaveBeenCalledWith('cleanup_oldest_summary_history', { limitBytes: null })
    expect(dialog.querySelector('.summary-history-warning')).toBeNull()

    // 点击“取消”先关闭弹窗，通过功能菜单切回“当前日报合并”，再重新打开并用历史记录“替换当前”
    dialog.querySelector<HTMLElement>('.dialog-button-secondary')?.click()
    await flushPromises()
    await wrapper.get('.module-tools-button').trigger('click')
    await flushPromises()
    const mergeItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.module-tools-option')).find((b) =>
      b.textContent?.includes('当前日报合并'),
    )!
    mergeItem.click()
    await flushPromises()
    expect(wrapper.get('[data-header-action-id="summary-save"]').classes()).toContain('is-highlight')

    await wrapper.get('[data-header-action-id="summary-history"]').trigger('click')
    await flushPromises()
    const nextItems = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.summary-history-item'))
    nextItems[0]!.click()
    await flushPromises()
    dialog.querySelector<HTMLElement>('.summary-history-replace-btn')!.click()
    await flushPromises()

    expect(savedRecords.some((r) => r.content === '当前未保存的合并总结内容')).toBe(true)
    expect(wrapper.get('.summary-module').text()).toContain('完成架构调整')

    // 点击“增加上限”应跳转总设置数据库页（重新触发一次 nearLimit=true 检查）
    nearLimit = true
    await wrapper.get('[data-header-action-id="summary-history"]').trigger('click')
    await flushPromises()
    const increaseBtn = Array.from(
      dialog.querySelectorAll<HTMLButtonElement>('.summary-history-warning-actions button'),
    ).find((b) => b.textContent?.includes('增加上限'))
    increaseBtn?.click()
    expect(ctx.actions.openDatabaseSettings).toHaveBeenCalledTimes(1)
  })

  it('highlights leftmost save icon in blue when unsaved, saves on click, and triggers direct organized summary', async () => {
    const savedRecords: SummaryRecord[] = []
    invoke.mockImplementation(async (command: string, args?: { record?: SummaryRecord }) => {
      if (command === 'list_summaries') return [...savedRecords]
      if (command === 'save_summary' && args?.record) {
        savedRecords.push(args.record)
        return args.record
      }
      if (command === 'get_summary_storage_stats') {
        return { usedBytes: 100, limitBytes: 100 * 1024 * 1024, count: savedRecords.length, nearLimit: false }
      }
      return undefined
    })

    const ctx = createContext()
    ctx.actions.organizedDirectSummary = vi.fn(() => {
      ctx.ai.summaryMode.value = 'direct'
      ctx.ai.summaryResult.value = '一、已完成与重点工作\n1. 自动归纳结果'
    })

    const wrapper = mount(
      {
        components: { ModulePanel, SummaryModule },
        setup: () => ({ icon: PhSparkle }),
        template: `
          <ModulePanel id="summary" title="总结" :icon="icon" :can-remove="true" :dragging="false">
            <SummaryModule />
          </ModulePanel>
        `,
      },
      {
        attachTo: document.body,
        global: { provide: { [MODULE_CONTEXT as symbol]: ctx } },
      },
    )
    wrappers.push(wrapper)
    await flushPromises()

    // 可以保存且未保存时，标题栏最左侧保存图标呈高亮蓝色（is-highlight）
    const saveIcon = wrapper.get(
      '.module-panel-header > .module-panel-left-actions [data-header-action-id="summary-save"]',
    )
    expect(saveIcon.classes()).toContain('is-highlight')
    expect(saveIcon.attributes('disabled')).toBeUndefined()

    // 点击保存图标后保存成功，恢复默认非高亮状态
    await saveIcon.trigger('click')
    await flushPromises()
    expect(savedRecords).toHaveLength(1)
    expect(saveIcon.classes()).not.toContain('is-highlight')
    expect(saveIcon.attributes('disabled')).toBeDefined()

    // 通过功能菜单触发“直接总结（自动归纳）”且不调用 AI
    await wrapper.get('.module-tools-button').trigger('click')
    await flushPromises()
    const directItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.module-tools-option')).find((b) =>
      b.textContent?.includes('直接总结'),
    )!
    directItem.click()
    await flushPromises()

    expect(ctx.actions.organizedDirectSummary).toHaveBeenCalledTimes(1)
    expect(ctx.actions.generateSummary).not.toHaveBeenCalled()
    expect(wrapper.get('.summary-module').text()).toContain('自动归纳结果')
    expect(savedRecords.some((r) => r.providerName === '直接总结' && r.content.includes('自动归纳结果'))).toBe(true)
  })

  it('provides a bottom split slide-up drawer listing intersecting summaries for single dates and ranges, keeps open when switching, and supports deletion', async () => {
    const savedRecords: SummaryRecord[] = [
      {
        id: 'sum-week',
        startDate: '20261116',
        endDate: '20261122',
        dates: ['20261116', '20261120', '20261122'],
        mode: 'ai',
        prompt: '周报总结',
        providerName: 'OpenAI',
        content: '## 周报总结\n\n- 完成周度重构',
        createdAt: 3000,
        updatedAt: 3000,
      },
      {
        id: 'sum-day',
        startDate: '20261122',
        endDate: '20261122',
        dates: ['20261122'],
        mode: 'direct',
        prompt: '',
        providerName: '直接总结',
        content: '11月22日直接总结正文',
        createdAt: 2000,
        updatedAt: 2000,
      },
      {
        id: 'sum-unrelated',
        startDate: '20261101',
        endDate: '20261105',
        dates: ['20261101', '20261105'],
        mode: 'ai',
        prompt: '',
        providerName: 'Claude',
        content: '月初无关总结',
        createdAt: 4000,
        updatedAt: 4000,
      },
    ]

    invoke.mockImplementation(async (command: string, args?: { id?: string }) => {
      if (command === 'list_summaries') {
        return [...savedRecords].sort((a, b) => b.updatedAt - a.updatedAt)
      }
      if (command === 'delete_summary' && args?.id) {
        const idx = savedRecords.findIndex((item) => item.id === args.id)
        if (idx >= 0) savedRecords.splice(idx, 1)
        return undefined
      }
      if (command === 'get_summary_storage_stats') {
        return { usedBytes: 512, limitBytes: 100 * 1024 * 1024, count: savedRecords.length, nearLimit: false }
      }
      return undefined
    })

    const ctx = createContext()
    const wrapper = mount(
      {
        components: { ModulePanel, SummaryModule },
        setup: () => ({ icon: PhSparkle }),
        template: `
          <ModulePanel id="summary" title="总结" :icon="icon" :can-remove="true" :dragging="false">
            <SummaryModule />
          </ModulePanel>
        `,
      },
      {
        attachTo: document.body,
        global: { provide: { [MODULE_CONTEXT as symbol]: ctx } },
      },
    )
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.get('.summary-drawer-bar').text()).toContain('选择日有交集的总结')
    expect(wrapper.get('.summary-drawer-bar .summary-drawer-count').text()).toBe('2')
    expect(wrapper.find('#summary-intersecting-drawer').exists()).toBe(false)

    // 点击底部抽屉栏展开，与上方总结分栏展示（无遮罩），只显示与 20261122 有交集的 2 条总结
    await wrapper.get('.summary-drawer-bar').trigger('click')
    await flushPromises()
    expect(wrapper.find('.summary-drawer-backdrop').exists()).toBe(false)
    expect(wrapper.get('.summary-drawer-dock').classes()).toContain('is-open')
    const drawer = wrapper.get('#summary-intersecting-drawer')
    expect(drawer.text()).toContain('周报总结')
    expect(drawer.text()).toContain('11月22日直接总结正文')
    expect(drawer.text()).not.toContain('月初无关总结')

    // 点击第二条总结：上方内容切换展示，且抽屉保持展开不关闭
    const items = drawer.findAll('.summary-drawer-item-main')
    expect(items).toHaveLength(2)
    await items[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('#summary-intersecting-drawer').exists()).toBe(true)
    expect(items[1]!.attributes('aria-current')).toBe('true')
    expect(wrapper.get('.summary-module-panel').text()).toContain('11月22日直接总结正文')

    // 点击收起按钮关闭抽屉后，再通过上滑手势重新展开
    await drawer.get('.summary-drawer-close').trigger('click')
    await flushPromises()
    expect(wrapper.find('#summary-intersecting-drawer').exists()).toBe(false)

    // 框选 20261103..20261117，抽屉计数更新为与该范围有交集的总结（sum-week 与 sum-unrelated）
    ctx.rangeDates.value = ['20261103', '20261117']
    await flushPromises()
    expect(wrapper.get('.summary-drawer-count').text()).toBe('2')

    // 通过上滑手势打开抽屉
    await wrapper.get('.summary-drawer-bar').trigger('pointerdown', { button: 0, clientY: 500 })
    window.dispatchEvent(new PointerEvent('pointermove', { clientY: 460 }))
    window.dispatchEvent(new PointerEvent('pointerup'))
    await flushPromises()
    const rangeDrawer = wrapper.get('#summary-intersecting-drawer')
    expect(rangeDrawer.text()).toContain('月初无关总结')
    expect(rangeDrawer.text()).toContain('周报总结')

    // 删除其中一条总结，确认后调用后端删除并更新列表
    await rangeDrawer.findAll('.summary-drawer-delete-btn')[0]!.trigger('click')
    await rangeDrawer.get('.summary-drawer-delete-confirm').trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenCalledWith('delete_summary', { id: 'sum-unrelated' })
    expect(wrapper.get('#summary-intersecting-drawer').text()).not.toContain('月初无关总结')
    expect(wrapper.get('.summary-drawer-count').text()).toBe('1')

    // 按 Escape 收起抽屉
    await wrapper.get('#summary-intersecting-drawer').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.find('#summary-intersecting-drawer').exists()).toBe(false)
  })
})
