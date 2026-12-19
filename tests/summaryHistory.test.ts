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
import { clearMessages, messages } from '../src/lib/messages'

const wrappers: { unmount(): void }[] = []
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  clearMessages()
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
      summaryPreview: ref(''),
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
  it('shows range-scoped history on single date and range selection, disables replacing current version, and archives unsaved summary when replaced', async () => {
    const savedRecords: SummaryRecord[] = [
      {
        id: 'hist-1',
        startDate: '20261122',
        endDate: '20261122',
        dates: ['20261122'],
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
          usedBytes: 40 * 1024 * 1024,
          count: savedRecords.length,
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

    // 单日期选中时，标题栏显示历史按钮；不再有存储上限警告
    expect(wrapper.find('[data-header-action-id="summary-history"]').exists()).toBe(true)
    expect(messages.value.some((m) => m.tone === 'warning' && m.text.includes('已达上限'))).toBe(false)

    // 框选多日期时，标题栏历史按钮也保持可用
    ctx.rangeDates.value = ['20261121', '20261122']
    await flushPromises()
    expect(wrapper.find('[data-header-action-id="summary-history"]').exists()).toBe(true)

    // 恢复单日期选中并点击打开历史弹窗
    ctx.rangeDates.value = []
    await flushPromises()
    await wrapper.get('[data-header-action-id="summary-history"]').trigger('click')
    await flushPromises()

    expect(invoke).toHaveBeenCalledWith('list_summaries', { startDate: '20261122', endDate: '20261122' })
    const dialog = document.body.querySelector('.summary-history-dialog')!
    expect(dialog).not.toBeNull()

    // 选中已是当前版本的记录时，「替换当前」应禁用并提示“已是当前版本”
    const items = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.summary-history-item'))
    expect(items).toHaveLength(2)
    items[0]!.click()
    await flushPromises()
    const replaceBtn = dialog.querySelector<HTMLButtonElement>('.summary-history-replace-btn')!
    expect(replaceBtn.hasAttribute('disabled')).toBe(true)
    expect(replaceBtn.textContent).toContain('已是当前版本')

    // 点击第二条历史记录，右侧展示对应内容且允许替换
    items[1]!.click()
    await flushPromises()
    expect(dialog.querySelector('.summary-history-content')?.textContent).toContain('早期合并版本')
    expect(replaceBtn.getAttribute('disabled')).not.toBe('true')
    expect(replaceBtn.textContent).toContain('替换当前')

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
    expect(wrapper.get<HTMLTextAreaElement>('.summary-module .summary-editor-input').element.value).toContain(
      '完成架构调整',
    )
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
        return { usedBytes: 100, count: savedRecords.length }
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
    expect(wrapper.get<HTMLTextAreaElement>('.summary-module .summary-editor-input').element.value).toContain(
      '自动归纳结果',
    )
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
        return { usedBytes: 512, count: savedRecords.length }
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

    expect(wrapper.get('.summary-drawer-bar .summary-drawer-bar-title').text()).toBe('相关总结')
    expect(wrapper.get('.summary-drawer-bar').text()).not.toContain('选择日有交集的总结')
    expect(wrapper.get('.summary-drawer-bar .summary-drawer-count').text()).toBe('2')
    expect(wrapper.find('#summary-intersecting-drawer').exists()).toBe(false)

    const initialListCalls = invoke.mock.calls.filter(([cmd]) => cmd === 'list_summaries').length
    expect(initialListCalls).toBe(1)

    // 点击底部抽屉栏展开，与上方总结分栏展示（无遮罩），复用已加载数据不重复请求 list_summaries
    await wrapper.get('.summary-drawer-bar').trigger('click')
    await flushPromises()
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'list_summaries').length).toBe(1)
    expect(wrapper.find('.summary-drawer-backdrop').exists()).toBe(false)
    expect(wrapper.get('.summary-drawer-dock').classes()).toContain('is-open')
    const drawer = wrapper.get('#summary-intersecting-drawer')
    expect(drawer.get('.summary-drawer-heading h3').text()).toBe('相关总结')
    expect(drawer.text()).not.toContain('选择日有交集的总结')
    expect(drawer.find('.summary-drawer-item-snippet').exists()).toBe(false)
    expect(drawer.find('.summary-drawer-item-prompt').exists()).toBe(false)
    expect(drawer.text()).toContain('11月16日 – 11月22日')
    expect(drawer.text()).toContain('OpenAI')
    expect(drawer.text()).toContain('11月22日')
    expect(drawer.text()).toContain('直接总结')
    expect(drawer.text()).not.toContain('周报总结')
    expect(drawer.text()).not.toContain('11月22日直接总结正文')
    expect(drawer.text()).not.toContain('月初无关总结')

    // 点击第二条总结：上方内容切换展示，且抽屉保持展开不关闭
    const items = drawer.findAll('.summary-drawer-item-main')
    expect(items).toHaveLength(2)
    expect(items[0]!.find('.summary-drawer-item-meta time').text()).not.toBe('')
    await items[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.find('#summary-intersecting-drawer').exists()).toBe(true)
    expect(items[1]!.attributes('aria-current')).toBe('true')
    expect(wrapper.get<HTMLTextAreaElement>('.summary-module-panel .summary-editor-input').element.value).toContain(
      '11月22日直接总结正文',
    )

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
    expect(rangeDrawer.text()).toContain('11月1日 – 11月5日')
    expect(rangeDrawer.text()).toContain('Claude')
    expect(rangeDrawer.text()).toContain('11月16日 – 11月22日')

    // 删除其中一条总结，确认后调用后端删除并更新列表
    await rangeDrawer.findAll('.summary-drawer-delete-btn')[0]!.trigger('click')
    await rangeDrawer.get('.summary-drawer-delete-confirm').trigger('click')
    await flushPromises()
    expect(invoke).toHaveBeenCalledWith('delete_summary', { id: 'sum-unrelated' })
    expect(wrapper.get('#summary-intersecting-drawer').text()).not.toContain('11月1日 – 11月5日')
    expect(wrapper.get('.summary-drawer-count').text()).toBe('1')

    // 按 Escape 收起抽屉
    await wrapper.get('#summary-intersecting-drawer').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.find('#summary-intersecting-drawer').exists()).toBe(false)
  })

  it('animates SummaryIntersectingDrawer height and transform smoothly with WAAPI and supports rapid toggle', async () => {
    const animateCalls: { el: Element; keyframes: Keyframe[] }[] = []
    const resolveAnimations: (() => void)[] = []
    const origAnimate = HTMLElement.prototype.animate
    const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect

    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList.contains('summary-drawer-dock')) {
        const height = this.classList.contains('is-open') ? 320 : 44
        return {
          width: 400,
          height,
          top: 0,
          left: 0,
          right: 400,
          bottom: height,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect
      }
      if (this.classList.contains('summary-drawer-bar')) {
        return {
          width: 400,
          height: 44,
          top: 0,
          left: 0,
          right: 400,
          bottom: 44,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect
      }
      return origGetBoundingClientRect.call(this)
    }

    HTMLElement.prototype.animate = function (keyframes: Keyframe[] | PropertyIndexedKeyframes | null) {
      animateCalls.push({ el: this, keyframes: Array.isArray(keyframes) ? keyframes : [] })
      let resolver!: () => void
      const finished = new Promise<Animation>((resolve) => {
        resolver = () => resolve({} as Animation)
      })
      resolveAnimations.push(resolver)
      return {
        finished,
        cancel: vi.fn(),
      } as unknown as Animation
    }

    try {
      const SummaryIntersectingDrawer = (await import('../src/components/SummaryIntersectingDrawer.vue')).default
      const open = ref(false)
      const wrapper = mount(
        {
          components: { SummaryIntersectingDrawer },
          setup: () => ({ open, records: [] as SummaryRecord[] }),
          template: `
            <SummaryIntersectingDrawer
              :open="open"
              :scope-dates="['20261122']"
              :records="records"
              :current-record-id="null"
              :loading="false"
            />
          `,
        },
        {
          attachTo: document.body,
          global: { stubs: { Transition: false } },
        },
      )
      wrappers.push(wrapper)
      await flushPromises()

      // 展开：dock 从 44px 平滑增长到 320px，抽屉主体同步上滑淡入
      open.value = true
      await flushPromises()
      expect(animateCalls.length).toBe(2)
      expect(animateCalls[0]!.keyframes).toEqual([{ height: '44px' }, { height: '320px' }])

      const pendingOpen = resolveAnimations.splice(0)
      pendingOpen.forEach((fn) => fn())
      await flushPromises()

      // 收起：保留 is-open 直到 WAAPI 收起动画完成，底部 bar 作为 underlay 垫底避免跳变
      animateCalls.length = 0
      open.value = false
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').classes()).toContain('is-open')
      expect(wrapper.find('.summary-drawer-bar.is-leaving-underlay').exists()).toBe(true)
      expect(animateCalls[0]!.keyframes).toEqual([{ height: '320px' }, { height: '44px' }])

      const pendingClose = resolveAnimations.splice(0)
      pendingClose.forEach((fn) => fn())
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').classes()).not.toContain('is-open')
      expect(wrapper.find('#summary-intersecting-drawer').exists()).toBe(false)
    } finally {
      HTMLElement.prototype.animate = origAnimate
      HTMLElement.prototype.getBoundingClientRect = origGetBoundingClientRect
    }
  })

  it('allows dragging only the top handle to resize drawer height, persists it, and resets on double click', async () => {
    localStorage.removeItem('workreport:summary-drawer-height')
    const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList.contains('summary-module-host')) {
        return {
          width: 400,
          height: 600,
          top: 0,
          left: 0,
          right: 400,
          bottom: 600,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect
      }
      if (this.classList.contains('summary-drawer-dock')) {
        const inlineH = Number.parseFloat((this as HTMLElement).style.height)
        const height = Number.isFinite(inlineH) ? inlineH : this.classList.contains('is-open') ? 260 : 44
        return {
          width: 400,
          height,
          top: 0,
          left: 0,
          right: 400,
          bottom: height,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect
      }
      return origGetBoundingClientRect.call(this)
    }

    try {
      const SummaryIntersectingDrawer = (await import('../src/components/SummaryIntersectingDrawer.vue')).default
      const wrapper = mount(
        {
          components: { SummaryIntersectingDrawer },
          setup: () => ({ records: [] as SummaryRecord[] }),
          template: `
            <div class="summary-module-host">
              <SummaryIntersectingDrawer
                :open="true"
                :scope-dates="['20261122']"
                :records="records"
                :current-record-id="null"
                :loading="false"
              />
            </div>
          `,
        },
        { attachTo: document.body },
      )
      wrappers.push(wrapper)
      await flushPromises()

      // 在非拖动条的标题栏区域按下拖动不会改变抽屉高度
      const header = wrapper.get('.summary-drawer-header')
      await header.trigger('pointerdown', { button: 0, clientY: 340 })
      window.dispatchEvent(new PointerEvent('pointermove', { clientY: 220 }))
      window.dispatchEvent(new PointerEvent('pointerup'))
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').classes()).not.toContain('has-custom-height')

      const handle = wrapper.get('.summary-drawer-resize-handle')
      expect(handle.find('.summary-drawer-grip').exists()).toBe(true)

      // 仅点击拖动条（含轻微 2px 抖动）时不会进入 resizing 状态或改变抽屉高度
      await handle.trigger('pointerdown', { button: 0, clientY: 340 })
      expect(wrapper.get('.summary-drawer-dock').classes()).not.toContain('is-resizing')
      expect(wrapper.get('.summary-drawer-dock').attributes('style')).toBeUndefined()
      window.dispatchEvent(new PointerEvent('pointermove', { clientY: 338 }))
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').classes()).not.toContain('is-resizing')
      expect(wrapper.get('.summary-drawer-dock').classes()).not.toContain('has-custom-height')
      window.dispatchEvent(new PointerEvent('pointerup'))
      await flushPromises()

      await handle.trigger('pointerdown', { button: 0, clientY: 340 })
      window.dispatchEvent(new PointerEvent('pointermove', { clientY: 260 }))
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').classes()).toContain('is-resizing')
      expect(wrapper.get('.summary-drawer-dock').attributes('style')).toContain('height: 340px')
      expect(wrapper.get('.summary-drawer-dock').classes()).toContain('has-custom-height')

      // 双击标题栏也不会重置已保存高度，仅双击拖动条重置
      await header.trigger('dblclick')
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').classes()).toContain('has-custom-height')

      // 超过上限时限制在 parentHeight - 110 (490px)
      window.dispatchEvent(new PointerEvent('pointermove', { clientY: 0 }))
      window.dispatchEvent(new PointerEvent('pointerup'))
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').attributes('style')).toContain('height: 490px')
      expect(localStorage.getItem('workreport:summary-drawer-height')).toBe('490')

      // 键盘微调与双击恢复默认高度
      await handle.trigger('keydown', { key: 'ArrowDown' })
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').attributes('style')).toContain('height: 470px')

      await handle.trigger('dblclick')
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').classes()).not.toContain('has-custom-height')
      expect(localStorage.getItem('workreport:summary-drawer-height')).toBeNull()
    } finally {
      localStorage.removeItem('workreport:summary-drawer-height')
      HTMLElement.prototype.getBoundingClientRect = origGetBoundingClientRect
    }
  })

  it('sizes default expanded drawer to its items and caps at 3 items until resized', async () => {
    localStorage.removeItem('workreport:summary-drawer-height')
    const makeRecord = (index: number): SummaryRecord => {
      const startDay = String(15 + index).padStart(2, '0')
      return {
        id: `sum-${index}`,
        startDate: `202611${startDay}`,
        endDate: '20261122',
        dates: [`202611${startDay}`, '20261122'],
        mode: index % 2 === 0 ? 'ai' : 'direct',
        prompt: '',
        providerName: index % 2 === 0 ? 'OpenAI' : '直接总结',
        content: `总结内容 ${index}`,
        createdAt: 1000 + index,
        updatedAt: 1000 + index,
      }
    }

    const origGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect
    const origGetComputedStyle = window.getComputedStyle
    const origAnimate = HTMLElement.prototype.animate
    const animateCalls: { el: Element; keyframes: Keyframe[] }[] = []

    const itemHeights = [56, 74, 56, 56, 56]
    const gap = 8
    const paddingTop = 10
    const paddingBottom = 12

    window.getComputedStyle = ((el: Element, pseudoElt?: string | null) => {
      const style = origGetComputedStyle.call(window, el, pseudoElt)
      if (el instanceof HTMLElement && el.classList.contains('summary-drawer-body')) {
        return {
          ...style,
          paddingTop: `${paddingTop}px`,
          paddingBottom: `${paddingBottom}px`,
          borderTopWidth: '0px',
          borderBottomWidth: '0px',
        } as CSSStyleDeclaration
      }
      if (el instanceof HTMLElement && el.classList.contains('summary-drawer-list')) {
        return {
          ...style,
          rowGap: `${gap}px`,
          gap: `${gap}px`,
        } as CSSStyleDeclaration
      }
      return style
    }) as typeof window.getComputedStyle

    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList.contains('summary-module-host')) {
        return { width: 400, height: 640, top: 0, left: 0, right: 400, bottom: 640, x: 0, y: 0 } as DOMRect
      }
      if (this.classList.contains('summary-drawer-bar')) {
        return { width: 400, height: 44, top: 0, left: 0, right: 400, bottom: 44, x: 0, y: 0 } as DOMRect
      }
      if (this.classList.contains('summary-drawer-item')) {
        const list = this.parentElement
        const index = list ? Array.from(list.children).indexOf(this) : -1
        if (index >= 0) {
          let top = paddingTop
          for (let i = 0; i < index; i += 1) {
            top += (itemHeights[i] ?? 56) + gap
          }
          const height = itemHeights[index] ?? 56
          return {
            width: 376,
            height,
            top,
            left: 12,
            right: 388,
            bottom: top + height,
            x: 12,
            y: top,
          } as DOMRect
        }
      }
      if (this.classList.contains('summary-drawer-dock')) {
        const inlineH = Number.parseFloat((this as HTMLElement).style.height)
        if (Number.isFinite(inlineH)) {
          return { width: 400, height: inlineH, top: 0, left: 0, right: 400, bottom: inlineH, x: 0, y: 0 } as DOMRect
        }
        const bodyEl = this.querySelector('.summary-drawer-body') as HTMLElement | null
        const listItems = this.querySelectorAll('.summary-drawer-item')
        let bodyHeight = 90
        if (listItems.length > 0) {
          const totalItems = Array.from(listItems).reduce(
            (sum, _, i) => sum + (itemHeights[i] ?? 56) + (i > 0 ? gap : 0),
            0,
          )
          const rawBody = paddingTop + totalItems + paddingBottom
          const maxBody = Number.parseFloat(bodyEl?.style.maxHeight || '')
          bodyHeight = Number.isFinite(maxBody) ? Math.min(rawBody, maxBody) : rawBody
        }
        const height = this.classList.contains('is-open') ? 48 + bodyHeight : 44
        return { width: 400, height, top: 0, left: 0, right: 400, bottom: height, x: 0, y: 0 } as DOMRect
      }
      return origGetBoundingClientRect.call(this)
    }

    HTMLElement.prototype.animate = function (keyframes: Keyframe[] | PropertyIndexedKeyframes | null) {
      animateCalls.push({ el: this, keyframes: Array.isArray(keyframes) ? keyframes : [] })
      return {
        finished: Promise.resolve({} as Animation),
        cancel: vi.fn(),
      } as unknown as Animation
    }

    try {
      const SummaryIntersectingDrawer = (await import('../src/components/SummaryIntersectingDrawer.vue')).default
      const open = ref(false)
      const records = ref<SummaryRecord[]>([makeRecord(1), makeRecord(2), makeRecord(3), makeRecord(4), makeRecord(5)])
      const wrapper = mount(
        {
          components: { SummaryIntersectingDrawer },
          setup: () => ({ open, records }),
          template: `
            <div class="summary-module-host">
              <SummaryIntersectingDrawer
                :open="open"
                :scope-dates="['20261122']"
                :records="records"
                :current-record-id="null"
                :loading="false"
              />
            </div>
          `,
        },
        {
          attachTo: document.body,
          global: { stubs: { Transition: false } },
        },
      )
      wrappers.push(wrapper)
      await flushPromises()

      // 超过 3 条展开时，@enter 测量前先将 body 限制到前 3 条高度（10 + (56 + 8 + 74 + 8 + 56) + 8 = 220px）
      open.value = true
      await flushPromises()
      expect((wrapper.get('.summary-drawer-body').element as HTMLElement).style.maxHeight).toBe('220px')
      expect(animateCalls[0]!.keyframes).toEqual([{ height: '44px' }, { height: '268px' }])

      // 手动拖高后解除 3 条上限，以便展示更多条目；双击拖动条恢复默认 3 条高度上限
      const handle = wrapper.get('.summary-drawer-resize-handle')
      await handle.trigger('pointerdown', { button: 0, clientY: 372 })
      window.dispatchEvent(new PointerEvent('pointermove', { clientY: 252 }))
      window.dispatchEvent(new PointerEvent('pointerup'))
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').classes()).toContain('has-custom-height')
      expect((wrapper.get('.summary-drawer-body').element as HTMLElement).style.maxHeight).toBe('')

      await handle.trigger('dblclick')
      await flushPromises()
      expect(wrapper.get('.summary-drawer-dock').classes()).not.toContain('has-custom-height')
      expect((wrapper.get('.summary-drawer-body').element as HTMLElement).style.maxHeight).toBe('220px')

      // 当条数降为 3 条及以下时移除 maxHeight 限制，高度自然贴合条目数
      records.value = [makeRecord(1), makeRecord(2), makeRecord(3)]
      await flushPromises()
      expect((wrapper.get('.summary-drawer-body').element as HTMLElement).style.maxHeight).toBe('')

      records.value = [makeRecord(1)]
      await flushPromises()
      expect((wrapper.get('.summary-drawer-body').element as HTMLElement).style.maxHeight).toBe('')
    } finally {
      localStorage.removeItem('workreport:summary-drawer-height')
      HTMLElement.prototype.getBoundingClientRect = origGetBoundingClientRect
      window.getComputedStyle = origGetComputedStyle
      HTMLElement.prototype.animate = origAnimate
    }
  })

  it('allows direct editing of summary content and saving edits back to database', async () => {
    const savedRecords: SummaryRecord[] = [
      {
        id: 'ai-saved-1',
        startDate: '20261122',
        endDate: '20261122',
        dates: ['20261122'],
        mode: 'ai',
        prompt: '总结本日工作',
        providerName: 'OpenAI',
        content: '## 今日成果\n\n- 完成联调',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
    ]

    invoke.mockImplementation(async (command: string, args?: { record?: SummaryRecord }) => {
      if (command === 'list_summaries') return [...savedRecords]
      if (command === 'save_summary' && args?.record) {
        const idx = savedRecords.findIndex((item) => item.id === args.record!.id)
        if (idx >= 0) savedRecords[idx] = args.record
        else savedRecords.push(args.record)
        return args.record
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

    // AI 已保存总结统一以纯文本编辑器直接展示，可直接编辑并保存更新，不再渲染 Markdown
    expect(wrapper.find('.summary-markdown').exists()).toBe(false)
    const editor = wrapper.get<HTMLTextAreaElement>('.summary-editor-input')
    expect(editor.element.value).toBe('## 今日成果\n\n- 完成联调')
    await editor.setValue('一、今日成果\n\n1. 完成联调并补充验证')
    await flushPromises()

    const saveBtn = wrapper.get('[data-header-action-id="summary-save"]')
    expect(saveBtn.classes()).toContain('is-highlight')
    await saveBtn.trigger('click')
    await flushPromises()

    expect(savedRecords[0]!.content).toBe('一、今日成果\n\n1. 完成联调并补充验证')
  })

  it('deduplicates same date-range summaries in related summaries drawer and opens their history records', async () => {
    const savedRecords: SummaryRecord[] = [
      {
        id: 'week-v2',
        startDate: '20261116',
        endDate: '20261122',
        dates: ['20261116', '20261120', '20261122'],
        mode: 'ai',
        prompt: '第二版周报提示词',
        providerName: 'OpenAI',
        content: '第二版周报正文',
        createdAt: 3000,
        updatedAt: 3000,
      },
      {
        id: 'week-v1',
        startDate: '20261116',
        endDate: '20261122',
        dates: ['20261116', '20261122'],
        mode: 'ai',
        prompt: '第一版周报提示词',
        providerName: 'Claude',
        content: '第一版周报正文',
        createdAt: 2000,
        updatedAt: 2000,
      },
      {
        id: 'day-v1',
        startDate: '20261122',
        endDate: '20261122',
        dates: ['20261122'],
        mode: 'direct',
        prompt: '',
        providerName: '直接总结',
        content: '单日总结正文',
        createdAt: 1500,
        updatedAt: 1500,
      },
    ]

    invoke.mockImplementation(async (command: string, args?: { record?: SummaryRecord }) => {
      if (command === 'list_summaries') {
        return [...savedRecords].sort((a, b) => b.updatedAt - a.updatedAt)
      }
      if (command === 'save_summary' && args?.record) {
        const idx = savedRecords.findIndex((item) => item.id === args.record!.id)
        if (idx >= 0) savedRecords[idx] = args.record
        else savedRecords.push(args.record)
        return args.record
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

    // 同一日期范围（11月16日 – 11月22日）有 2 条总结，相关总结只显示 1 条，总数为 2
    expect(wrapper.get('.summary-drawer-bar .summary-drawer-count').text()).toBe('2')

    await wrapper.get('.summary-drawer-bar').trigger('click')
    await flushPromises()

    const drawer = wrapper.get('#summary-intersecting-drawer')
    const items = drawer.findAll('.summary-drawer-item')
    expect(items).toHaveLength(2)
    expect(items[0]!.text()).toContain('11月16日 – 11月22日')
    expect(items[0]!.text()).toContain('历史 1')
    expect(items[1]!.text()).toContain('11月22日')
    expect(items[1]!.find('.summary-drawer-history-btn').exists()).toBe(false)

    // 点击「历史 1」打开该日期区间的总结历史弹窗，仅展示该区间的 2 条版本
    await items[0]!.get('.summary-drawer-history-btn').trigger('click')
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('.summary-history-dialog')!
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('.summary-history-date-badge')?.textContent).toBe('11月16日 – 11月22日')
    const historyItems = dialog.querySelectorAll('.summary-history-item')
    expect(historyItems).toHaveLength(2)
    expect(dialog.textContent).toContain('第一版周报正文')
    expect(dialog.textContent).not.toContain('单日总结正文')

    // 点击「替换当前」切换到历史版本（第一版周报正文）
    dialog.querySelector<HTMLElement>('.summary-history-replace-btn')!.click()
    await flushPromises()
    expect(dialog.open).toBe(false)
    expect(wrapper.get<HTMLTextAreaElement>('.summary-module-panel .summary-editor-input').element.value).toBe(
      '第一版周报正文',
    )
  })

  it('supports deleting a single history version in SummaryHistoryDialog, deleting an entire range group in drawer, and deduplicating saves per range', async () => {
    const savedRecords: SummaryRecord[] = [
      {
        id: 'week-v2',
        startDate: '20261116',
        endDate: '20261122',
        dates: ['20261116', '20261120', '20261122'],
        mode: 'ai',
        prompt: '第二版周报提示词',
        providerName: 'OpenAI',
        content: '第二版周报正文',
        createdAt: 4000,
        updatedAt: 4000,
      },
      {
        id: 'week-v1',
        startDate: '20261116',
        endDate: '20261122',
        dates: ['20261116', '20261122'],
        mode: 'ai',
        prompt: '第一版周报提示词',
        providerName: 'Claude',
        content: '第一版周报正文',
        createdAt: 3000,
        updatedAt: 3000,
      },
      {
        id: 'day-v1',
        startDate: '20261122',
        endDate: '20261122',
        dates: ['20261122'],
        mode: 'direct',
        prompt: '',
        providerName: '直接总结',
        content: '单日自动归纳内容',
        createdAt: 2000,
        updatedAt: 2000,
      },
    ]

    invoke.mockImplementation(async (command: string, args?: { id?: string; record?: SummaryRecord }) => {
      if (command === 'list_summaries') {
        return [...savedRecords].sort((a, b) => b.updatedAt - a.updatedAt)
      }
      if (command === 'save_summary' && args?.record) {
        const idx = savedRecords.findIndex((item) => item.id === args.record!.id)
        if (idx >= 0) savedRecords[idx] = args.record
        else savedRecords.push(args.record)
        return args.record
      }
      if (command === 'delete_summary' && args?.id) {
        const idx = savedRecords.findIndex((item) => item.id === args.id)
        if (idx >= 0) savedRecords.splice(idx, 1)
        return undefined
      }
      return undefined
    })

    const ctx = createContext()
    ctx.actions.organizedDirectSummary = vi.fn(() => {
      ctx.ai.summaryMode.value = 'direct'
      ctx.ai.summaryResult.value = '单日自动归纳内容'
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

    // 1. 即使 savedSummaries[0] 是更新的周总结，再次生成相同内容的单日总结也不会重复入库
    await wrapper.get('.module-tools-button').trigger('click')
    await flushPromises()
    const directItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.module-tools-option')).find((b) =>
      b.textContent?.includes('直接总结'),
    )!
    directItem.click()
    await flushPromises()
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'save_summary')).toHaveLength(0)
    expect(savedRecords).toHaveLength(3)

    // 2. 在「总结历史」弹窗中通过 Popover 删除单条旧历史记录（week-v1），不影响 week-v2
    await wrapper.get('.summary-drawer-bar').trigger('click')
    await flushPromises()
    const drawer = wrapper.get('#summary-intersecting-drawer')
    await drawer.findAll('.summary-drawer-item')[0]!.get('.summary-drawer-history-btn').trigger('click')
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('.summary-history-dialog')!
    const historyItems = dialog.querySelectorAll<HTMLButtonElement>('.summary-history-item')
    expect(historyItems).toHaveLength(2)
    historyItems[1]!.click()
    await flushPromises()

    dialog.querySelector<HTMLButtonElement>('.summary-history-delete-btn')!.click()
    await flushPromises()
    expect(dialog.querySelector('.summary-close-popover')?.textContent).toContain('确认删除此条历史总结')
    dialog.querySelector<HTMLButtonElement>('.summary-close-confirm-ok')!.click()
    await flushPromises()

    expect(invoke).toHaveBeenCalledWith('delete_summary', { id: 'week-v1' })
    expect(savedRecords.map((r) => r.id)).toEqual(['week-v2', 'day-v1'])
    dialog.querySelector<HTMLButtonElement>('.summary-history-close')!.click()
    await flushPromises()

    // 3. 重新塞入一条同区间历史后，在抽屉里删除整组日期区间时，应明确提示「删除全部(2)」并一并删除全部版本
    savedRecords.push({
      id: 'week-v0',
      startDate: '20261116',
      endDate: '20261122',
      dates: ['20261116', '20261122'],
      mode: 'ai',
      prompt: '',
      providerName: 'Claude',
      content: '更早周报正文',
      createdAt: 1000,
      updatedAt: 1000,
    })
    ctx.rangeDates.value = ['20261116', '20261122']
    await flushPromises()

    const rangeDrawer = wrapper.get('#summary-intersecting-drawer')
    const weekRow = rangeDrawer.findAll('.summary-drawer-item')[0]!
    await weekRow.get('.summary-drawer-delete-btn').trigger('click')
    await flushPromises()
    const confirmBtn = weekRow.get('.summary-drawer-delete-confirm')
    expect(confirmBtn.text()).toBe('删除全部(2)')
    await confirmBtn.trigger('click')
    await flushPromises()

    expect(invoke).toHaveBeenCalledWith('delete_summary', { id: 'week-v2' })
    expect(invoke).toHaveBeenCalledWith('delete_summary', { id: 'week-v0' })
    expect(savedRecords.map((r) => r.id)).toEqual(['day-v1'])
  })
})
