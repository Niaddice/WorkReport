// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'

const { invoke, pickDirectory } = vi.hoisted(() => ({ invoke: vi.fn(), pickDirectory: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, destroy: async () => {} }),
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: pickDirectory }))

import App from '../src/App.vue'
import { DEFAULT_DATABASE_SETTINGS } from '../src/lib/database'
import type { AppSettings } from '../src/lib/settingsDraft'
import { MAXIMIZE_DURATION, RESTORE_DURATION, windowRectTransform } from '../src/lib/windowMotion'

const leaf = (id: string) => ({ type: 'leaf', id })
const initialLayout = {
  layout: {
    type: 'split',
    direction: 'row',
    ratio: 0.5,
    first: leaf('calendar'),
    second: leaf('editor'),
  },
  skin: 'islands-light',
}

function commandResult(command: string): unknown {
  switch (command) {
    case 'get_app_info':
      return {
        configDir: '/tmp/workreport-config',
        installDir: '/tmp/workreport-app',
        defaultSqlitePath: '/tmp/workreport-app/workreport.sqlite',
        activeSqlitePath: '/tmp/workreport-app/workreport.sqlite',
        databaseEngine: 'sqlite',
        databaseError: null,
      }
    case 'list_entries':
    case 'list_previews':
    case 'list_summaries':
    case 'list_entry_history':
      return []
    case 'load_holiday_data':
      return { years: [], failures: [] }
    case 'read_entry_history':
      return ''
    case 'load_ai_settings':
      return { providers: [], defaultProviderId: null, generationPreference: '', summaryPrompt: '' }
    case 'load_appearance_settings':
      return { scale: 100 }
    case 'load_excel_settings':
      return {
        templatePath: '',
        prompt: '',
        outputDirectory: '',
        filenameTemplate: '{start_date}_to_{end_date}',
      }
    case 'load_git_settings':
      return { executable: 'git', repositories: [], includeMerges: false, commitPrompt: '' }
    case 'load_database_settings':
      return { ...DEFAULT_DATABASE_SETTINGS }
    case 'load_ui_preferences':
      return initialLayout
    default:
      return undefined
  }
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('module-board') ? 1200 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('module-board') ? 800 : 0
  })
})

beforeEach(() => {
  invoke.mockReset()
  pickDirectory.mockReset()
  pickDirectory.mockResolvedValue(null)
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === 'save_app_settings') return args!.settings
    return commandResult(command)
  })
})

async function openDemoWorkspace(animated = false, stubTeleport = true): Promise<VueWrapper> {
  const wrapper = mount(App, {
    attachTo: document.body,
    global: { stubs: { teleport: stubTeleport, ...(animated ? { transition: false } : {}) } },
  })
  await flushPromises()
  await flushPromises()
  return wrapper
}

function panel(wrapper: VueWrapper, id: string) {
  return wrapper.get(`.module-panel[data-module-id="${id}"]`)
}

async function openModuleSettings(wrapper: VueWrapper, id: string) {
  if (id === 'excel') {
    await panel(wrapper, 'summary').get('.module-tools-button').trigger('click')
    await flushPromises()
    await wrapper
      .get('.module-tools-menu')
      .findAll('.module-tools-option')
      .find((item) => item.text() === 'Excel 设置')!
      .trigger('click')
  } else await panel(wrapper, id).get('.module-settings-button').trigger('click')
  await flushPromises()
  await flushPromises()
}

async function addModule(wrapper: VueWrapper, label: string) {
  await wrapper.get(`.app-rail [aria-label="${label}"]`).trigger('click')
  await flushPromises()
}

async function openSettingsPage(wrapper: VueWrapper) {
  await wrapper.get('.app-rail [aria-label="设置"]').trigger('click')
  await flushPromises()
  await flushPromises()
}

function leavePopover(wrapper: VueWrapper) {
  return wrapper.find('.module-settings-dialog .settings-leave-popover')
}

function saveCalls() {
  return invoke.mock.calls.filter(([command]) => command === 'save_app_settings')
}

function savedSettings(index = 0) {
  return (saveCalls()[index]![1] as { settings: AppSettings }).settings
}

function motionScene(wrapper: VueWrapper) {
  const gear = panel(wrapper, 'summary').get<HTMLButtonElement>('.module-settings-button').element
  const dialog = wrapper.get<HTMLElement>('.module-settings-dialog').element
  const backdrop = wrapper.get<HTMLElement>('.module-settings-backdrop').element
  const close = wrapper.get<HTMLButtonElement>('.module-settings-close').element
  const cancel = wrapper.find<HTMLButtonElement>('.module-settings-actions .text-action')
  const save = wrapper.find<HTMLButtonElement>('.module-settings-save')
  const gearRect = new DOMRect(1040, 80, 28, 28)
  const panelRect = new DOMRect(100, 100, 800, 480)
  const closeRect = new DOMRect(850, 120, 28, 28)
  const cancelRect = new DOMRect(680, 520, 64, 32)
  const saveRect = new DOMRect(760, 520, 96, 32)
  gear.getBoundingClientRect = () => gearRect
  dialog.getBoundingClientRect = () => panelRect
  close.getBoundingClientRect = () => closeRect
  if (cancel.exists()) cancel.element.getBoundingClientRect = () => cancelRect
  if (save.exists()) save.element.getBoundingClientRect = () => saveRect
  const animations: { element: HTMLElement; frames: Keyframe[]; duration: number; finish: () => void }[] = []
  for (const element of [dialog, backdrop]) {
    element.animate = ((frames: Keyframe[], options: KeyframeAnimationOptions) => {
      let finish!: () => void
      let reject!: (cause: unknown) => void
      const finished = new Promise<void>((resolve, fail) => {
        finish = resolve
        reject = fail
      })
      animations.push({ element, frames, duration: Number(options.duration), finish })
      return { finished, cancel: () => reject(new DOMException('Cancelled', 'AbortError')) } as unknown as Animation
    }) as typeof element.animate
  }
  return {
    dialog,
    backdrop,
    animations,
    gearTransform: windowRectTransform(gearRect, panelRect),
    closeTransform: windowRectTransform(closeRect, panelRect),
    cancelTransform: windowRectTransform(cancelRect, panelRect),
    saveTransform: windowRectTransform(saveRect, panelRect),
    bindFooterRects() {
      const cancelBtn = wrapper.find<HTMLButtonElement>('.module-settings-actions .text-action')
      const saveBtn = wrapper.find<HTMLButtonElement>('.module-settings-save')
      if (cancelBtn.exists()) cancelBtn.element.getBoundingClientRect = () => cancelRect
      if (saveBtn.exists()) saveBtn.element.getBoundingClientRect = () => saveRect
    },
    async finish() {
      animations.forEach((animation) => animation.finish())
      await flushPromises()
    },
  }
}

describe('module settings motion and dismissal', () => {
  it.each(['top', 'footer', 'escape', 'save'] as const)(
    'expands from the module gear and uses the correct destination for %s',
    async (target) => {
      const wrapper = await openDemoWorkspace(true)
      try {
        await addModule(wrapper, '总结')
        const scene = motionScene(wrapper)
        await openModuleSettings(wrapper, 'summary')
        expect(scene.animations[0]).toMatchObject({
          element: scene.dialog,
          duration: MAXIMIZE_DURATION,
          frames: [{ transform: scene.gearTransform }, { opacity: 1 }],
        })
        expect(scene.animations[1]).toMatchObject({
          element: scene.backdrop,
          duration: MAXIMIZE_DURATION,
          frames: [{ opacity: 0 }, { opacity: 1 }],
        })
        await scene.finish()
        scene.bindFooterRects()

        await wrapper.get('.module-settings-backdrop').trigger('click')
        expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(true)
        expect(wrapper.find('.module-settings-confirm').exists()).toBe(false)
        if (target === 'escape') {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        } else if (target === 'save') {
          await wrapper.get('#excel-output-directory').setValue('/tmp/saved')
          await wrapper.get('.module-settings-save').trigger('click')
        } else {
          await wrapper
            .get(target === 'top' ? '.module-settings-close' : '.module-settings-actions .text-action')
            .trigger('click')
        }
        await flushPromises()
        const expectedCloseTransform =
          target === 'footer' ? scene.cancelTransform : target === 'save' ? scene.saveTransform : scene.closeTransform
        expect(scene.animations[2]).toMatchObject({
          element: scene.dialog,
          duration: RESTORE_DURATION,
          frames: [{ opacity: 1 }, { transform: expectedCloseTransform }],
        })
        expect(scene.animations[3]).toMatchObject({
          element: scene.backdrop,
          frames: [{ opacity: 1 }, { opacity: 0 }],
        })
        expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(true)
        expect(wrapper.get('.module-settings-heading h2').text()).toBe('总结设置')
        expect(wrapper.find('#excel-output-directory').exists()).toBe(true)
        await scene.finish()
        expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(false)
        expect(wrapper.find('#excel-output-directory').exists()).toBe(false)
      } finally {
        wrapper.unmount()
      }
    },
  )

  it.each(['top', 'footer'] as const)('retains the %s destination through discard confirmation', async (target) => {
    const wrapper = await openDemoWorkspace(true)
    try {
      await addModule(wrapper, '总结')
      const scene = motionScene(wrapper)
      await openModuleSettings(wrapper, 'summary')
      await scene.finish()
      scene.bindFooterRects()
      await wrapper.get('#excel-output-directory').setValue('/tmp/temporary')
      await wrapper.get('.module-settings-backdrop').trigger('click')
      expect(leavePopover(wrapper).exists()).toBe(false)
      await wrapper
        .get(target === 'top' ? '.module-settings-close' : '.module-settings-actions .text-action')
        .trigger('click')
      await flushPromises()
      expect(leavePopover(wrapper).exists()).toBe(true)
      expect(wrapper.find('dialog[open]:not(.is-inline)').exists()).toBe(false)
      expect(leavePopover(wrapper).text()).toContain('关闭设置前是否保存本次修改')
      expect(wrapper.find('.module-settings-confirm').exists()).toBe(false)
      expect(leavePopover(wrapper).attributes('data-anchor')).toBe(target === 'top' ? 'header' : 'footer')
      await leavePopover(wrapper).get('.settings-leave-discard').trigger('click')
      await flushPromises()
      expect(scene.animations[2]!.frames[1]!.transform).toBe(
        target === 'top' ? scene.closeTransform : scene.cancelTransform,
      )
      expect(wrapper.get<HTMLInputElement>('#excel-output-directory').element.value).toBe('/tmp/temporary')
      await scene.finish()
      await openModuleSettings(wrapper, 'summary')
      await scene.finish()
      expect(wrapper.get<HTMLInputElement>('#excel-output-directory').element.value).toBe('')
      expect(saveCalls()).toHaveLength(0)
    } finally {
      wrapper.unmount()
    }
  })
})

describe('module settings entry in module title bars', () => {
  it('keeps only global categories in the settings page', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      await openSettingsPage(wrapper)
      const labels = wrapper.findAll('.settings-nav-item strong').map((item) => item.text())
      expect(labels).toEqual(['外观与字体', '数据存储', '网络代理', '应用更新', '模型配置'])
      for (const removed of ['目录设置', '放假信息', 'Git 配置', '生成提示词', '总结文件', 'Excel报告']) {
        expect(labels).not.toContain(removed)
      }
      expect(wrapper.find('[aria-controls="settings-panel-directories"]').exists()).toBe(false)
      expect(wrapper.find('[aria-controls="settings-panel-holidays"]').exists()).toBe(false)
      expect(wrapper.find('[aria-controls="settings-panel-git"]').exists()).toBe(false)
      expect(wrapper.find('[aria-controls="settings-panel-prompts"]').exists()).toBe(false)
      expect(wrapper.find('[aria-controls="settings-panel-summary"]').exists()).toBe(false)
      expect(wrapper.find('[aria-controls="settings-panel-excel"]').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('shows a settings button only for modules with their own settings', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      expect(panel(wrapper, 'calendar').find('.module-settings-button').exists()).toBe(true)
      expect(panel(wrapper, 'editor').find('.module-settings-button').exists()).toBe(false)
      expect(panel(wrapper, 'editor').find('.module-help-button').exists()).toBe(true)
      expect(panel(wrapper, 'calendar').get('.module-settings-button').attributes('aria-label')).toBe(
        '打开「日历」设置',
      )

      await addModule(wrapper, '数据概览')
      expect(panel(wrapper, 'overview').find('.module-settings-button').exists()).toBe(false)
      expect(wrapper.find('.app-rail [aria-label="工作空间目录"]').exists()).toBe(false)
      await panel(wrapper, 'editor').get('.module-maximize-button').trigger('click')
      expect(panel(wrapper, 'editor').classes()).toContain('is-maximized')
      expect(panel(wrapper, 'editor').find('.module-settings-button').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('opens the calendar settings with holiday sync only', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      await openModuleSettings(wrapper, 'calendar')
      const dialog = wrapper.get('.module-settings-dialog')
      expect(dialog.text()).toContain('日历设置')
      expect(dialog.text()).toContain('放假与调休')
      expect(dialog.find('.holiday-sync-button').exists()).toBe(true)
      const save = dialog.get('.module-settings-save')
      expect(save.text()).toBe('完成')
      await save.trigger('click')
      await flushPromises()
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(false)
      expect(saveCalls()).toHaveLength(0)
    } finally {
      wrapper.unmount()
    }
  })

  it('dismisses a settings popover without losing the draft or stacking a dialog', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, '总结')
      await openModuleSettings(wrapper, 'summary')
      await wrapper.get('#excel-output-directory').setValue('/tmp/draft')
      const close = wrapper.get('.module-settings-close')
      await close.trigger('click')
      expect(leavePopover(wrapper).exists()).toBe(true)
      expect(wrapper.get('.module-settings-dialog').attributes('data-dialog-stack-state')).toBeUndefined()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      await flushPromises()
      expect(leavePopover(wrapper).exists()).toBe(false)
      expect(document.activeElement).toBe(close.element)
      await close.trigger('click')
      await wrapper.get('.module-settings-body').trigger('click')
      expect(leavePopover(wrapper).exists()).toBe(false)
      expect(wrapper.get<HTMLInputElement>('#excel-output-directory').element.value).toBe('/tmp/draft')
      expect(saveCalls()).toHaveLength(0)
    } finally {
      wrapper.unmount()
    }
  })

  it('asks before discarding unsaved module settings', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, '总结')
      await openModuleSettings(wrapper, 'summary')
      await wrapper.get('#excel-output-directory').setValue('/tmp/temporary')
      await wrapper.get('.module-settings-close').trigger('click')
      await flushPromises()
      expect(leavePopover(wrapper).exists()).toBe(true)
      expect(wrapper.find('dialog[open]:not(.is-inline)').exists()).toBe(false)
      expect(leavePopover(wrapper).text()).toContain('关闭设置前是否保存本次修改')
      // 底部按钮区保持不变，不再切换为确认提示。
      expect(wrapper.find('.module-settings-confirm').exists()).toBe(false)
      expect(wrapper.find('.module-settings-save').exists()).toBe(true)
      await leavePopover(wrapper).get('.summary-close-confirm-cancel').trigger('click')
      await flushPromises()
      expect(leavePopover(wrapper).exists()).toBe(false)
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(true)
      expect(wrapper.get<HTMLInputElement>('#excel-output-directory').element.value).toBe('/tmp/temporary')

      await wrapper.get('.module-settings-close').trigger('click')
      await flushPromises()
      expect(leavePopover(wrapper).exists()).toBe(true)
      await leavePopover(wrapper).get('.settings-leave-discard').trigger('click')
      await flushPromises()
      expect(leavePopover(wrapper).exists()).toBe(false)
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(false)
      expect(saveCalls()).toHaveLength(0)

      await openModuleSettings(wrapper, 'summary')
      expect(wrapper.get<HTMLInputElement>('#excel-output-directory').element.value).toBe('')
    } finally {
      wrapper.unmount()
    }
  })

  it('saves from the confirmation dialog and then closes', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, '总结')
      await openModuleSettings(wrapper, 'summary')
      await wrapper.get('#excel-output-directory').setValue('/tmp/confirmed')
      await wrapper.get('.module-settings-close').trigger('click')
      await flushPromises()
      expect(leavePopover(wrapper).exists()).toBe(true)
      expect(saveCalls()).toHaveLength(0)
      await leavePopover(wrapper).get('.summary-close-confirm-ok').trigger('click')
      await flushPromises()
      await flushPromises()
      expect(saveCalls()).toHaveLength(1)
      expect(savedSettings().excel.outputDirectory).toBe('/tmp/confirmed')
      expect(leavePopover(wrapper).exists()).toBe(false)
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps a third dialog outside both collapsed settings panels and restores their drafts in order', async () => {
    const wrapper = await openDemoWorkspace(true, false)
    try {
      await addModule(wrapper, '总结')
      await openModuleSettings(wrapper, 'summary')
      await wrapper.get('#excel-output-directory').setValue('/tmp/unsaved')
      await wrapper.get('.module-settings-global-link').trigger('click')
      await flushPromises()
      await wrapper.get('#export-data-button').trigger('click')
      await flushPromises()

      const summary = wrapper.get('.module-settings-dialog')
      const settings = wrapper.get('.settings-dialog')
      const dialog = new DOMWrapper(document.body).get<HTMLDialogElement>('.export-options-dialog')
      expect(dialog.element.parentElement).toBe(document.body)
      expect(dialog.element.open).toBe(true)
      expect(dialog.attributes('data-dialog-stack-state')).toBe('active')
      expect(summary.attributes('data-dialog-stack-side')).toBe('left')
      expect(settings.attributes('data-dialog-stack-side')).toBe('left')
      expect(dialog.element.style.getPropertyValue('--dialog-stack-active-index')).toBe('2')

      const choice = dialog.get<HTMLInputElement>('input[type="checkbox"]')
      await choice.setValue(false)
      await settings.get('.dialog-stack-collapsed-trigger').trigger('click')
      expect(dialog.attributes('data-dialog-stack-side')).toBe('right')
      await dialog.get('.dialog-stack-collapsed-trigger').trigger('click')
      expect(choice.element.checked).toBe(false)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      await flushPromises()
      expect(dialog.element.open).toBe(false)
      expect(settings.attributes('data-dialog-stack-state')).toBe('active')
      expect(document.activeElement).toBe(settings.element)

      await settings.get('.settings-dialog-close').trigger('click')
      await flushPromises()
      expect(summary.attributes('data-dialog-stack-state')).toBeUndefined()
      expect(wrapper.get<HTMLInputElement>('#excel-output-directory').element.value).toBe('/tmp/unsaved')
      expect(saveCalls()).toHaveLength(0)
    } finally {
      wrapper.unmount()
    }
  })

  it('saves the Excel directory and jumps to the global AI settings', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, '总结')
      await openModuleSettings(wrapper, 'summary')
      expect(wrapper.get('.module-settings-dialog').text()).toContain('总结设置')

      await wrapper.get('#excel-output-directory').setValue('/tmp/reports')
      await wrapper.get('.module-settings-save').trigger('click')
      await flushPromises()
      await flushPromises()
      expect(saveCalls()).toHaveLength(1)
      expect(savedSettings()).toMatchObject({
        excel: { outputDirectory: '/tmp/reports' },
      })

      await openModuleSettings(wrapper, 'summary')
      await wrapper
        .findAll('.module-settings-dialog button')
        .find((item) => item.text() === '前往模型配置')!
        .trigger('click')
      await flushPromises()
      await flushPromises()
      // 跳转全局设置时不关闭模块设置弹窗，将其收缩在左侧仅展示标题，新弹窗在右侧显示。
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(true)
      expect(wrapper.get('.module-settings-dialog').attributes('data-dialog-stack-state')).toBe('collapsed')
      expect(wrapper.get('.module-settings-dialog').attributes('data-dialog-stack-side')).toBe('left')
      expect(wrapper.get('.module-settings-dialog .dialog-stack-collapsed-title').text()).toBe('总结设置')
      expect(wrapper.get('.settings-dialog').isVisible()).toBe(true)
      expect(wrapper.get('.settings-dialog').attributes('data-dialog-stack-state')).toBe('active')
      expect(wrapper.get('.settings-nav-item[aria-current="page"]').text()).toContain('模型配置')
      expect(wrapper.get('#settings-panel-ai').isVisible()).toBe(true)

      // 点击左侧收缩标题条触发横向手风琴切换：模块设置展开在左，全局设置折叠到右侧。
      await wrapper.get('.module-settings-dialog .dialog-stack-collapsed-trigger').trigger('click')
      await flushPromises()
      expect(wrapper.get('.module-settings-dialog').attributes('data-dialog-stack-state')).toBe('active')
      expect(wrapper.get('.settings-dialog').isVisible()).toBe(true)
      expect(wrapper.get('.settings-dialog').attributes('data-dialog-stack-state')).toBe('collapsed')
      expect(wrapper.get('.settings-dialog').attributes('data-dialog-stack-side')).toBe('right')

      // 再次点击模块设置里的「前往模型配置」，已打开的全局设置会重新平滑展开。
      await wrapper
        .findAll('.module-settings-dialog button')
        .find((item) => item.text() === '前往模型配置')!
        .trigger('click')
      await flushPromises()
      expect(wrapper.get('.settings-dialog').attributes('data-dialog-stack-state')).toBe('active')
      expect(wrapper.get('.module-settings-dialog').attributes('data-dialog-stack-state')).toBe('collapsed')

      // 关闭全局设置后，模块设置自动恢复为单弹窗展开态。
      await wrapper.get('.settings-dialog-close').trigger('click')
      await flushPromises()
      await flushPromises()
      expect(wrapper.get('.settings-dialog').isVisible()).toBe(false)
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(true)
      expect(wrapper.get('.module-settings-dialog').attributes('data-dialog-stack-state')).toBeUndefined()
      expect(wrapper.find('.module-settings-dialog .dialog-stack-collapsed-rail').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('validates git repositories before saving and applies the module settings', async () => {
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, 'Git')
      await openModuleSettings(wrapper, 'git')
      const dialog = wrapper.get('.module-settings-dialog')
      expect(dialog.text()).toContain('Git 设置')

      await dialog.get('.git-repositories-heading button').trigger('click')
      await dialog.get('.module-settings-save').trigger('click')
      await flushPromises()
      expect(saveCalls()).toHaveLength(0)
      expect(wrapper.findAll('.app-message').some((m) => m.classes().includes('is-error'))).toBe(true)

      const fields = dialog.findAll('.git-repository-form input')
      await fields[0]!.setValue('项目仓库')
      await fields[1]!.setValue('/tmp/project')
      await dialog.get('.module-settings-save').trigger('click')
      await flushPromises()
      await flushPromises()
      expect(saveCalls()).toHaveLength(1)
      expect(savedSettings().git.repositories).toMatchObject([{ name: '项目仓库', path: '/tmp/project' }])
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('saves only Excel configuration from the summary gear and preserves legacy prompts', async () => {
    const excel = {
      templatePath: '/templates/old.xlsx',
      contentPrompt: '原有内容生成规则',
      prompt: '原有 Excel 填充规则',
      outputDirectory: '/tmp/old-reports',
      filenameTemplate: '原报告_{start_date}',
    }
    invoke.mockImplementation(async (command: string, args?: { settings: AppSettings }) => {
      if (command === 'load_excel_settings') return excel
      if (command === 'load_ai_settings')
        return {
          providers: [
            { id: 'ai', name: '报告 AI', kind: 'http', model: 'test', baseUrl: 'https://example.test', apiKey: '' },
          ],
          defaultProviderId: 'ai',
          generationPreference: '',
          summaryPrompt: '原有总结规则',
        }
      if (command === 'save_app_settings') return args!.settings
      return commandResult(command)
    })
    pickDirectory.mockResolvedValueOnce('/templates/new.xlsx')
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, '总结')
      await openModuleSettings(wrapper, 'summary')
      const dialog = wrapper.get('.module-settings-dialog')
      expect(dialog.get('.module-settings-sidebar-title').text()).toBe('总结设置')
      expect(dialog.text()).not.toContain('报告 AI')
      expect(dialog.find('[role="switch"]').exists()).toBe(false)
      expect(dialog.find('#summary-prompt').exists()).toBe(false)
      expect(dialog.find('#summary-default-ai-title').exists()).toBe(false)
      expect(dialog.get<HTMLInputElement>('#excel-template').element.value).toBe(excel.templatePath)
      expect(dialog.find('#excel-content-prompt').exists()).toBe(false)
      expect(dialog.find('#excel-output-prompt').exists()).toBe(false)
      expect(dialog.text()).not.toContain('提示词')
      expect(dialog.get<HTMLInputElement>('#excel-output-directory').element.value).toBe(excel.outputDirectory)
      expect(dialog.get<HTMLInputElement>('#excel-filename-template').element.value).toBe(excel.filenameTemplate)

      await dialog.get('#excel-template').element.closest('.excel-path-control')!.querySelector('button')!.click()
      await flushPromises()
      await dialog.get('#excel-output-directory').setValue('/tmp/excel-exports')
      await dialog.get('#excel-filename-template').setValue('项目周报_{start_date}_{end_date}')
      await dialog.get('.module-settings-save').trigger('click')
      await flushPromises()
      await flushPromises()
      expect(saveCalls()).toHaveLength(1)
      expect(savedSettings()).toMatchObject({
        ai: { summaryPrompt: '原有总结规则', defaultProviderId: 'ai' },
        excel: {
          templatePath: '/templates/new.xlsx',
          contentPrompt: excel.contentPrompt,
          prompt: excel.prompt,
          outputDirectory: '/tmp/excel-exports',
          filenameTemplate: '项目周报_{start_date}_{end_date}',
        },
      })
    } finally {
      wrapper.unmount()
    }
  })

  it.each([
    { field: 'templatePath', value: '/templates/invalid.txt', error: '.xlsx 格式' },
    { field: 'filenameTemplate', value: '../reports', error: '不能包含路径分隔符' },
  ])('blocks saving summary settings when Excel $field is invalid', async ({ field, value, error }) => {
    invoke.mockImplementation(async (command: string, args?: { settings: AppSettings }) => {
      if (command === 'load_excel_settings')
        return {
          templatePath: '/templates/report.xlsx',
          contentPrompt: '归纳报告正文',
          prompt: '填入工作表 B5',
          outputDirectory: '/tmp/reports',
          filenameTemplate: '报告_{start_date}',
          [field]: value,
        }
      if (command === 'load_ai_settings')
        return {
          providers: [
            { id: 'ai', name: '报告 AI', kind: 'http', model: 'test', baseUrl: 'https://example.test', apiKey: '' },
          ],
          defaultProviderId: 'ai',
          generationPreference: '',
          summaryPrompt: '',
        }
      if (command === 'save_app_settings') return args!.settings
      return commandResult(command)
    })
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, '总结')
      await openModuleSettings(wrapper, 'summary')
      const dialog = wrapper.get('.module-settings-dialog')
      await dialog.get('#excel-output-directory').setValue('/tmp/updated-reports')
      await dialog.get('.module-settings-close').trigger('click')
      await leavePopover(wrapper).get('.summary-close-confirm-ok').trigger('click')
      await flushPromises()
      expect(leavePopover(wrapper).exists()).toBe(false)
      await flushPromises()
      expect(saveCalls()).toHaveLength(0)
      expect(dialog.isVisible()).toBe(true)
      expect(wrapper.findAll('.app-message').some((m) => m.text().includes(error))).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it("maintains each module's own settings options in the left navigation sidebar", async () => {
    const wrapper = await openDemoWorkspace()
    try {
      await addModule(wrapper, '总结')
      await openModuleSettings(wrapper, 'summary')
      const dialog = wrapper.get('.module-settings-dialog')
      expect(dialog.get('.module-settings-sidebar-title').text()).toBe('总结设置')
      const summaryNavItems = dialog.findAll('.module-settings-nav-item')
      expect(summaryNavItems[0]!.classes()).toContain('is-active')
      expect(summaryNavItems[1]!.text()).toContain('输出目录')

      // 点击“输出目录”导航项，仅滚动右侧内容容器，不滚动弹窗外壳
      const bodyEl = dialog.get<HTMLElement>('.module-settings-body').element
      const bodyScrollToSpy = vi.spyOn(bodyEl, 'scrollTo')
      await summaryNavItems[1]!.trigger('click')
      await flushPromises()
      expect(summaryNavItems[1]!.classes()).toContain('is-active')
      expect(bodyScrollToSpy).toHaveBeenCalled()
      expect((dialog.element as HTMLElement).scrollTop).toBe(0)

      // 修改输出目录，对应的选项显示未保存标记
      await dialog.get('#excel-output-directory').setValue('/tmp/modified')
      await flushPromises()
      expect(summaryNavItems[1]!.find('.module-settings-dirty-dot').exists()).toBe(true)

      // 保存设置
      await dialog.get('.module-settings-save').trigger('click')
      await flushPromises()
      await flushPromises()
      expect(savedSettings().excel.outputDirectory).toBe('/tmp/modified')
      expect(wrapper.get('.module-settings-dialog').isVisible()).toBe(false)

      // 打开 Git 设置：左侧导航展示 Git 模块自身的设置选项
      await addModule(wrapper, 'Git')
      await openModuleSettings(wrapper, 'git')
      expect(dialog.get('.module-settings-sidebar-title').text()).toBe('Git 设置')
      const gitNavItems = dialog.findAll('.module-settings-nav-item')
      expect(gitNavItems.length).toBe(2)
      expect(gitNavItems[0]!.text()).toContain('本地仓库')
      expect(gitNavItems[1]!.text()).toContain('高级设置')
      await dialog.get('.module-settings-close').trigger('click')
      await flushPromises()

      // 从总结菜单定位 Excel 配置，同时保留总结的设置选项
      await openModuleSettings(wrapper, 'excel')
      expect(dialog.get('.module-settings-sidebar-title').text()).toBe('总结设置')
      const excelNavItems = dialog.findAll('.module-settings-nav-item')
      expect(excelNavItems.length).toBe(2)
      expect(excelNavItems[0]!.text()).toContain('Excel 输出')
      expect(excelNavItems[1]!.text()).toContain('输出目录')
      expect(excelNavItems[0]!.attributes('aria-current')).toBe('page')
    } finally {
      wrapper.unmount()
    }
  })
})
