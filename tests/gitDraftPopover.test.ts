// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import GitDraftPopover from '../src/components/GitDraftPopover.vue'
import { clearMessages, messages } from '../src/lib/messages'

const wrappers: VueWrapper[] = []

beforeEach(() => clearMessages())
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  clearMessages()
  document.body.innerHTML = ''
})

function setup(props: Partial<InstanceType<typeof GitDraftPopover>['$props']> = {}) {
  const anchor = document.createElement('button')
  document.body.appendChild(anchor)

  const wrapper = mount(GitDraftPopover, {
    attachTo: document.body,
    props: {
      anchor,
      opened: true,
      date: '20261108',
      hasContent: false,
      generating: false,
      ...props,
    },
  })
  wrappers.push(wrapper)
  return { wrapper, anchor }
}

function popover() {
  const el = document.querySelector<HTMLElement>('.git-draft-popover')
  if (!el) throw new Error('Popover element not found in DOM')
  return new DOMWrapper(el)
}

describe('GitDraftPopover', () => {
  it('renders popover with date and description when opened', async () => {
    setup({ date: '20261108' })
    await flushPromises()

    const p = popover()
    expect(p.text()).toContain('从 Git 提交生成日报')
    expect(p.text()).toContain('2026年11月08日')
    expect(p.text()).toContain('今日提交记录')
    expect(p.find('.mode-select-wrap').exists()).toBe(false)
  })

  it('hides popover when opened is false', async () => {
    setup({ opened: false })
    await flushPromises()
    expect(document.querySelector('.git-draft-popover')).toBeNull()
  })

  it('emits confirm with default replace mode and close when hasContent is false', async () => {
    const { wrapper } = setup({ hasContent: false })
    await flushPromises()

    const confirmBtn = popover().find('.popover-btn-primary')
    await confirmBtn.trigger('click')

    expect(wrapper.emitted('confirm')).toEqual([[{ mode: 'replace', customPrompt: undefined }]])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('shows mode selector defaulting to append when hasContent is true', async () => {
    const { wrapper } = setup({ hasContent: true })
    await flushPromises()

    const p = popover()
    expect(p.find('.mode-select-wrap').exists()).toBe(true)
    expect(p.text()).toContain('追加到文末')
    expect(p.text()).toContain('完全替换当前内容')

    // Confirm with default append
    const confirmBtn = p.find('.popover-btn-primary')
    await confirmBtn.trigger('click')

    expect(wrapper.emitted('confirm')).toEqual([[{ mode: 'append', customPrompt: undefined }]])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('allows switching to replace mode when hasContent is true', async () => {
    const { wrapper } = setup({ hasContent: true })
    await flushPromises()

    const p = popover()
    const replaceRadio = p.find<HTMLInputElement>('input[value="replace"]')
    await replaceRadio.setValue(true)

    const confirmBtn = p.find('.popover-btn-primary')
    await confirmBtn.trigger('click')

    expect(wrapper.emitted('confirm')).toEqual([[{ mode: 'replace', customPrompt: undefined }]])
  })

  it('allows toggling custom prompt and includes prompt in confirm', async () => {
    const { wrapper } = setup()
    await flushPromises()

    const p = popover()
    expect(p.find('.custom-prompt-input').exists()).toBe(false)

    // Expand prompt
    const toggleBtn = p.find('.prompt-toggle-btn')
    await toggleBtn.trigger('click')
    expect(p.find('.custom-prompt-input').exists()).toBe(true)

    // Input prompt
    const textarea = p.find('.custom-prompt-input')
    await textarea.setValue('  突出性能优化与关键缺陷修复  ')

    // Confirm
    const confirmBtn = p.find('.popover-btn-primary')
    await confirmBtn.trigger('click')

    expect(wrapper.emitted('confirm')).toEqual([[{ mode: 'replace', customPrompt: '突出性能优化与关键缺陷修复' }]])
  })

  it('supports Cmd/Ctrl+Enter shortcut to confirm', async () => {
    const { wrapper } = setup()
    await flushPromises()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true }))
    expect(wrapper.emitted('confirm')).toEqual([[{ mode: 'replace', customPrompt: undefined }]])
  })

  it('emits close on Escape key or cancel buttons', async () => {
    const { wrapper } = setup()
    await flushPromises()

    // Header close button
    const closeBtn = popover().find('.popover-close-btn')
    await closeBtn.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)

    // Footer cancel button
    const cancelBtn = popover().find('.popover-btn-secondary')
    await cancelBtn.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(2)

    // Escape key
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(3)
  })

  it('displays generating status and disables primary button during generation', async () => {
    const { wrapper } = setup({ generating: true })
    await flushPromises()

    const p = popover()
    expect(p.text()).toContain('AI 正在生成…')
    const directBtn = p.find<HTMLButtonElement>('.popover-btn-direct')
    const confirmBtn = p.find<HTMLButtonElement>('.popover-btn-primary')
    expect(directBtn.element.disabled).toBe(true)
    expect(confirmBtn.element.disabled).toBe(true)

    // Clicking action buttons while generating does nothing
    await directBtn.trigger('click')
    await confirmBtn.trigger('click')
    expect(wrapper.emitted('confirm')).toBeUndefined()

    // Cancel link emits cancelGeneration
    const cancelLink = p.find('.cancel-link')
    await cancelLink.trigger('click')
    expect(wrapper.emitted('cancelGeneration')).toHaveLength(1)
  })

  it('automatically closes when generating state finishes while opened', async () => {
    const { wrapper } = setup({ generating: true })
    await flushPromises()

    await wrapper.setProps({ generating: false })
    await flushPromises()

    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('allows multi-selecting configured git repositories from dropdown and toggling all', async () => {
    const repositories = [
      { id: 'repo-1', name: '前端仓库', path: '/code/frontend', author: '', branch: 'main' },
      { id: 'repo-2', name: '后端仓库', path: '/code/backend', author: '', branch: 'dev' },
      { id: 'repo-3', name: '移动端仓库', path: '/code/mobile', author: '', branch: '' },
    ]
    const { wrapper } = setup({ repositories })
    await flushPromises()

    const p = popover()
    expect(p.text()).toContain('选择 Git 仓库（3/3）')
    const dropdownTrigger = p.find<HTMLButtonElement>('.repo-dropdown-trigger')
    expect(dropdownTrigger.text()).toContain('全部仓库（3）')
    expect(document.querySelector('.repo-dropdown-menu')).toBeNull()

    await dropdownTrigger.trigger('click')
    await flushPromises()

    const menuEl = document.querySelector<HTMLElement>('.repo-dropdown-menu')!
    expect(menuEl).not.toBeNull()
    const menu = new DOMWrapper(menuEl)
    const checkboxes = menu.findAll<HTMLInputElement>('.repo-option-label input[type="checkbox"]')
    expect(checkboxes).toHaveLength(3)
    expect(checkboxes.every((cb) => cb.element.checked)).toBe(true)

    // Uncheck the second repository
    await checkboxes[1]!.setValue(false)
    expect(p.text()).toContain('选择 Git 仓库（2/3）')
    expect(dropdownTrigger.text()).toContain('已选 2 个：前端仓库、移动端仓库')

    // Escape closes only the repo dropdown first, keeping the outer popover open
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(document.querySelector('.repo-dropdown-menu')).toBeNull()
    expect(document.querySelector('.git-draft-popover')).not.toBeNull()

    const confirmBtn = p.find<HTMLButtonElement>('.popover-btn-primary')
    expect(confirmBtn.element.disabled).toBe(false)
    await confirmBtn.trigger('click')

    expect(wrapper.emitted('confirm')).toEqual([
      [{ mode: 'replace', customPrompt: undefined, repositoryIds: ['repo-1', 'repo-3'] }],
    ])
  })

  it('disables confirmation when all configured repositories are unchecked and allows re-selecting all', async () => {
    const repositories = [
      { id: 'repo-1', name: '前端仓库', path: '/code/frontend', author: '', branch: 'main' },
      { id: 'repo-2', name: '后端仓库', path: '/code/backend', author: '', branch: 'dev' },
    ]
    const { wrapper } = setup({ repositories })
    await flushPromises()

    const p = popover()
    await p.find('.repo-dropdown-trigger').trigger('click')
    await flushPromises()

    const menu = new DOMWrapper(document.querySelector<HTMLElement>('.repo-dropdown-menu')!)
    const toggleAllBtn = menu.find('.repo-select-toggle-all')
    await toggleAllBtn.trigger('click')

    expect(p.text()).toContain('选择 Git 仓库（0/2）')
    expect(messages.value.some((m) => m.tone === 'warning' && m.text.includes('请至少选择一个 Git 仓库'))).toBe(true)
    const confirmBtn = p.find<HTMLButtonElement>('.popover-btn-primary')
    expect(confirmBtn.element.disabled).toBe(true)

    await toggleAllBtn.trigger('click')
    expect(p.text()).toContain('选择 Git 仓库（2/2）')
    expect(messages.value.some((m) => m.text.includes('请至少选择一个 Git 仓库'))).toBe(false)
    expect(confirmBtn.element.disabled).toBe(false)

    await confirmBtn.trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([
      [{ mode: 'replace', customPrompt: undefined, repositoryIds: ['repo-1', 'repo-2'] }],
    ])
  })

  it('shows empty repository hint when an empty repository list is provided', async () => {
    setup({ repositories: [] })
    await flushPromises()

    expect(popover().text()).toContain('当前尚未配置 Git 仓库')
  })

  it('renders footer action buttons in order: 取消, 直接生成, AI生成 and triggers direct generation', async () => {
    const repositories = [{ id: 'repo-1', name: '前端仓库', path: '/code/frontend', author: '', branch: 'main' }]
    const { wrapper } = setup({ repositories, hasContent: true, aiAvailable: true })
    await flushPromises()

    const p = popover()
    const footerButtons = p.findAll('.footer-actions button')
    expect(footerButtons.map((btn) => btn.text())).toEqual(['取消', '直接生成', 'AI生成'])

    await p.find('.prompt-toggle-btn').trigger('click')
    await p.find('.custom-prompt-input').setValue('会被直接生成忽略的提示词')

    await p.find('.popover-btn-direct').trigger('click')
    expect(wrapper.emitted('confirm')).toEqual([
      [
        {
          mode: 'append',
          customPrompt: undefined,
          repositoryIds: ['repo-1'],
          generationMode: 'direct',
        },
      ],
    ])
  })

  it('defaults Cmd/Ctrl+Enter to direct generation when no default AI provider is configured', async () => {
    const repositories = [{ id: 'repo-1', name: '前端仓库', path: '/code/frontend', author: '', branch: 'main' }]
    const { wrapper } = setup({ repositories, aiAvailable: false })
    await flushPromises()

    const p = popover()
    expect(p.find('.popover-btn-primary').attributes('title')).toContain('未配置默认 AI')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true }))
    expect(wrapper.emitted('confirm')).toEqual([
      [
        {
          mode: 'replace',
          customPrompt: undefined,
          repositoryIds: ['repo-1'],
          generationMode: 'direct',
        },
      ],
    ])
  })
})
