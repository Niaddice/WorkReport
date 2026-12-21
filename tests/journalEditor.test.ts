// @vitest-environment happy-dom
import { promptStyleKey } from '../src/lib/promptStyles'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import JournalEditor from '../src/components/JournalEditor.vue'
import { isMacPlatform } from '../src/lib/shortcuts'
import { MODULE_CONTEXT } from '../src/modules/context'

const desktopRuntime = vi.hoisted(() => ({ native: false, save: vi.fn() }))
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  isTauri: () => desktopRuntime.native,
}))
vi.mock('@tauri-apps/plugin-dialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/plugin-dialog')>()),
  save: desktopRuntime.save,
}))

// Material Web reflects its disabled property; keep the same boolean semantics
// while these DOM tests avoid loading the component's shadow DOM.
if (!customElements.get('md-icon-button')) {
  customElements.define(
    'md-icon-button',
    class extends HTMLElement {
      get disabled() {
        return this.hasAttribute('disabled')
      }
      set disabled(value: boolean) {
        this.toggleAttribute('disabled', value)
        this.tabIndex = value ? -1 : 0
      }
    },
  )
}

const wrappers: VueWrapper[] = []
afterEach(() => {
  localStorage.removeItem(promptStyleKey('polish'))
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.restoreAllMocks()
  desktopRuntime.native = false
  desktopRuntime.save.mockReset()
  document.body.innerHTML = ''
})
async function mountEditor(content = '今天完成接口联调', format: 'md' | 'txt' = 'txt') {
  const wrapper = mount(JournalEditor, {
    attachTo: document.body,
    global: {
      provide: {
        [MODULE_CONTEXT as symbol]: { moduleToolsMode: ref('floating') },
      },
    },
    props: {
      date: '20261026',
      document: { date: '20261026', filename: `20261026.${format}`, format, content, revision: '1' },
      content,
      isNew: false,
      dirty: false,
      saving: false,
      disabled: false,
      error: '',
      savedAt: null,
      canUndo: false,
      canRedo: false,
      canRestore: false,
      onEdit: (value: string) => {
        void wrapper.setProps({ content: value })
      },
    },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

async function selectEditorText(wrapper: VueWrapper, start: number, end: number) {
  const input = wrapper.get<HTMLTextAreaElement>('textarea.markdown-editor').element
  input.focus()
  input.setSelectionRange(start, end)
  await wrapper.get('textarea.markdown-editor').trigger('select')
  return input
}
function popover(role: 'menu' | 'dialog', label: string) {
  const element = document.querySelector<HTMLElement>(`[role="${role}"][aria-label="${label}"]`)
  expect(element).not.toBeNull()
  return new DOMWrapper(element!)
}
function popupButton(wrapper: DOMWrapper<HTMLElement>, label: string) {
  return wrapper
    .findAll('button')
    .find((button) => button.attributes('aria-label') === label || button.text().trim() === label)!
}
describe('TXT editor tab input', () => {
  it.each([
    { content: '', start: 0, end: 0, expected: '\t', caret: 1 },
    { content: '中文📝内容', start: 4, end: 4, expected: '中文📝\t内容', caret: 5 },
    { content: '前📝选中后', start: 1, end: 5, expected: '前\t后', caret: 2 },
  ])('inserts a tab between offsets $start and $end and keeps TXT focus', async (test) => {
    const wrapper = await mountEditor(test.content, 'txt')
    const input = wrapper.get<HTMLTextAreaElement>('textarea').element
    input.focus()
    input.setSelectionRange(test.start, test.end)
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })

    input.dispatchEvent(event)
    await flushPromises()

    expect(event.defaultPrevented).toBe(true)
    expect(input.value).toBe(test.expected)
    expect(wrapper.props('content')).toBe(test.expected)
    expect(wrapper.emitted('edit')).toEqual([[test.expected, true]])
    expect(input.selectionStart).toBe(test.caret)
    expect(input.selectionEnd).toBe(test.caret)
    expect(document.activeElement).toBe(input)
  })

  it('keeps consecutive tabs at the caret before the parent acknowledges the edits', async () => {
    const wrapper = await mountEditor('首尾', 'txt')
    await wrapper.setProps({ onEdit: undefined })
    const input = wrapper.get<HTMLTextAreaElement>('textarea').element
    input.focus()
    input.setSelectionRange(1, 1)

    for (let index = 0; index < 2; index++) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    }

    expect(wrapper.emitted('edit')).toEqual([
      ['首\t尾', true],
      ['首\t\t尾', true],
    ])
    await wrapper.setProps({ content: '首\t\t尾' })
    expect(input.value).toBe('首\t\t尾')
    expect(input.selectionStart).toBe(3)
    expect(input.selectionEnd).toBe(3)
    expect(document.activeElement).toBe(input)
  })

  it('preserves modified Tab navigation and input method composition', async () => {
    const wrapper = await mountEditor('原文', 'txt')
    const input = wrapper.get<HTMLTextAreaElement>('textarea').element
    for (const options of [
      { shiftKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, ...options })
      input.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
      expect(input.value).toBe('原文')
    }
    expect(wrapper.emitted('edit')).toBeUndefined()
  })

  it('does not edit a disabled textarea or a key event that has already been handled', async () => {
    const wrapper = await mountEditor('原文', 'txt')
    const input = wrapper.get<HTMLTextAreaElement>('textarea').element
    const handled = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    handled.preventDefault()
    input.dispatchEvent(handled)
    await wrapper.setProps({ disabled: true })
    const disabled = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    input.dispatchEvent(disabled)

    expect(disabled.defaultPrevented).toBe(false)
    expect(input.value).toBe('原文')
    expect(wrapper.emitted('edit')).toBeUndefined()
  })
})

describe('editor focus after a temporary refresh', () => {
  it.each(['md', 'txt'] as const)(
    'restores %s focus and selection after the refresh disables the editor',
    async (format) => {
      const wrapper = await mountEditor('今天完成接口联调', format)
      const input = wrapper.get<HTMLElement>('.markdown-editor').element
      input.focus()
      ;(input as HTMLTextAreaElement).setSelectionRange(2, 6, 'backward')
      expect(document.activeElement === input).toBe(true)
      await wrapper.setProps({ disabled: true })
      // WebKit blurs disabled inputs; reproduce that native behavior explicitly.
      input.blur()
      input.scrollTop = 120
      await wrapper.setProps({ disabled: false })
      await flushPromises()
      await new Promise((resolve) => requestAnimationFrame(resolve))
      expect(document.activeElement === input).toBe(true)
      expect(input.scrollTop).toBe(120)
      expect((input as HTMLTextAreaElement).selectionStart).toBe(2)
      expect((input as HTMLTextAreaElement).selectionEnd).toBe(6)
      expect((input as HTMLTextAreaElement).selectionDirection).toBe('backward')
    },
  )

  it('keeps focus on a control chosen while the refresh is in progress', async () => {
    const wrapper = await mountEditor()
    await selectEditorText(wrapper, 2, 6)
    await wrapper.setProps({ disabled: true })
    const other = document.createElement('input')
    document.body.append(other)
    other.focus()
    await wrapper.setProps({ disabled: false })
    await flushPromises()
    expect(document.activeElement).toBe(other)
  })

  it('does not focus an editor that was not active before the refresh', async () => {
    const wrapper = await mountEditor()
    await wrapper.setProps({ disabled: true })
    await wrapper.setProps({ disabled: false })
    await flushPromises()
    expect(document.activeElement === document.body).toBe(true)
  })

  it('does not restore focus after switching document scope', async () => {
    const wrapper = await mountEditor()
    await selectEditorText(wrapper, 2, 6)
    await wrapper.setProps({ disabled: true })
    wrapper.get<HTMLElement>('.markdown-editor').element.blur()
    await wrapper.setProps({ scrollSourceKey: 'another-workspace', disabled: false })
    await flushPromises()
    expect(document.activeElement === document.body).toBe(true)
  })

  it('restores focus when WebKit moves activeElement to the enclosing module panel on disable', async () => {
    const panel = document.createElement('section')
    panel.className = 'module-panel'
    panel.tabIndex = -1
    document.body.append(panel)
    const wrapper = mount(JournalEditor, {
      attachTo: panel,
      props: {
        date: '20261026',
        document: {
          date: '20261026',
          filename: '20261026.txt',
          format: 'txt',
          content: '今天完成接口联调',
          revision: 'rev-1',
        },
        isNew: false,
        content: '今天完成接口联调',
        dirty: false,
        saving: false,
        disabled: false,
        error: '',
        savedAt: null,
        canRestore: false,
        canUndo: false,
        canRedo: false,
      },
    })
    wrappers.push(wrapper)
    const input = wrapper.get<HTMLTextAreaElement>('.markdown-editor').element
    input.focus()
    input.setSelectionRange(1, 4)
    await wrapper.setProps({ disabled: true })
    panel.focus()
    expect(document.activeElement).toBe(panel)
    await wrapper.setProps({ disabled: false })
    await flushPromises()
    expect(document.activeElement).toBe(input)
    expect(input.selectionStart).toBe(1)
    expect(input.selectionEnd).toBe(4)
    panel.remove()
  })
})

describe('plain text editing only', () => {
  it.each(['md', 'txt'] as const)(
    'shows %s source literally without Markdown or switching controls',
    async (format) => {
      const source = '# 原标题\n\n- **任务** <script>alert(1)</script>\n'
      const wrapper = await mountEditor(source, format)
      expect(wrapper.get<HTMLTextAreaElement>('textarea.markdown-editor').element.value).toBe(source)
      expect(wrapper.find('.rich-markdown-document').exists()).toBe(false)
      expect(wrapper.find('.markdown-preview').exists()).toBe(false)
      expect(wrapper.find('.format-actions').exists()).toBe(false)
      expect(wrapper.find('.format-toggle').exists()).toBe(false)
      expect(wrapper.find('.journal-split-toggle').exists()).toBe(false)
      expect(wrapper.get('.editor-watermark').text()).toContain('20261026.txt')
      expect(wrapper.emitted('edit')).toBeUndefined()
    },
  )

  it('exports an old Markdown journal as TXT without rewriting the source', async () => {
    const { api } = await import('../src/lib/workspace')
    desktopRuntime.native = true
    const chooseFile = desktopRuntime.save.mockResolvedValue('/tmp/20261026.txt')
    const exportFile = vi.spyOn(api, 'exportFile').mockResolvedValue(undefined)
    const source = '# 旧日报\n\n- 原有工作内容\n'
    const wrapper = await mountEditor(source, 'md')
    await wrapper.get('.export-icon').trigger('click')
    await flushPromises()
    expect(chooseFile).toHaveBeenCalledWith({
      title: '导出当前日报',
      defaultPath: '20261026.txt',
      filters: [{ name: '纯文本文件', extensions: ['txt'] }],
    })
    expect(exportFile).toHaveBeenCalledExactlyOnceWith('/tmp/20261026.txt', source)
    expect(wrapper.emitted('edit')).toBeUndefined()
  })

  it('keeps text history and save shortcuts usable without Markdown tools', async () => {
    const wrapper = await mountEditor('第一行\n第二行')
    await wrapper.setProps({ canUndo: true, canRedo: true })
    const input = wrapper.get('textarea.markdown-editor')
    const modifier = isMacPlatform() ? { metaKey: true } : { ctrlKey: true }
    await input.trigger('keydown', { key: 'z', ...modifier })
    await input.trigger('keydown', { key: 'z', ...modifier, shiftKey: true })
    await input.trigger('keydown', { key: 's', ...modifier })
    expect(wrapper.emitted('undo')).toHaveLength(1)
    expect(wrapper.emitted('redo')).toHaveLength(1)
    expect(wrapper.emitted('save')).toHaveLength(1)
    await wrapper.setProps({ disabled: true })
    await input.trigger('keydown', { key: 'z', ...modifier })
    await input.trigger('keydown', { key: 'z', ...modifier, shiftKey: true })
    expect(wrapper.emitted('undo')).toHaveLength(1)
    expect(wrapper.emitted('redo')).toHaveLength(1)
  })

  it('polishes a legacy Markdown selection as text and replaces only the captured range', async () => {
    const { aiApi } = await import('../src/lib/ai')
    const polishSpy = vi.spyOn(aiApi, 'polish').mockResolvedValue('优化后的正文')
    const wrapper = await mountEditor('前缀# 原正文后缀', 'md')
    await selectEditorText(wrapper, 2, 7)
    await wrapper.get('.ai-polish-button').trigger('click')
    await flushPromises()
    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')!
    dialog.querySelector<HTMLButtonElement>('.polish-start-generation')!.click()
    await flushPromises()
    expect(polishSpy).toHaveBeenCalledWith('# 原正文', expect.any(String), 'txt', expect.any(String))
    dialog.querySelector<HTMLButtonElement>('.polish-apply-button')!.click()
    await flushPromises()
    expect(wrapper.emitted('edit')).toEqual([['前缀优化后的正文后缀', true]])
  })
})
describe('journal actions', () => {
  it.each(['md', 'txt'] as const)('adds confirmed previous content as one undoable edit in %s mode', async (format) => {
    const wrapper = await mountEditor('当前草稿', format)
    const previous = {
      date: '20261023',
      filename: '20261023.md',
      format: 'md' as const,
      content: '# 上次日报\n\n原始内容\n',
      revision: 'r1',
    }
    await wrapper.setProps({ loadPreviousReport: vi.fn().mockResolvedValue(previous) })
    await wrapper.get('.editor-body-tools .previous-journal-trigger').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('edit')).toBeUndefined()
    await popupButton(popover('dialog', '带入上次日报'), '确认带入').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('edit')).toEqual([[previous.content, true]])
    expect(wrapper.props('document')?.format).toBe(format)
    expect(wrapper.emitted('format')).toBeUndefined()
    expect(document.activeElement).toBe(wrapper.get('textarea').element)
    await wrapper.setProps({ filePath: 'notes/readme.md' })
    expect(wrapper.find('.previous-journal-trigger').exists()).toBe(false)
  })

  it('opens 3-step AI polish dialog on click, generates result, and backfills into the journal', async () => {
    const { aiApi } = await import('../src/lib/ai')
    const polishSpy = vi.spyOn(aiApi, 'polish').mockResolvedValue('润色后的优化文本')
    const wrapper = await mountEditor('今天完成接口联调', 'txt')
    const polishBtn = wrapper.find('.ai-polish-button')
    expect(polishBtn.exists()).toBe(true)
    await polishBtn.trigger('click')
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')
    expect(dialog).not.toBeNull()
    expect(document.querySelector('#polish-generation-title')?.textContent).toContain('AI 润色')
    const steps = Array.from(dialog?.querySelectorAll('.summary-workflow-steps li') ?? [])
    expect(steps.map((el) => el.textContent?.trim())).toEqual(['1确认润色', '2AI 处理', '3结果回填'])
    expect(steps[0]?.classList.contains('is-current')).toBe(true)

    const startBtn = dialog?.querySelector<HTMLButtonElement>('.polish-start-generation')
    expect(startBtn).not.toBeNull()
    startBtn?.click()
    await flushPromises()

    expect(polishSpy).toHaveBeenCalledWith('今天完成接口联调', expect.any(String), 'txt', expect.any(String))
    expect(wrapper.emitted('edit')).toBeUndefined()
    expect(steps[2]?.classList.contains('is-current')).toBe(true)
    expect(dialog?.querySelector('.polish-result-plain')?.textContent).toContain('润色后的优化文本')

    const applyBtn = dialog?.querySelector<HTMLButtonElement>('.polish-apply-button')
    expect(applyBtn?.textContent).toContain('回填到当日日报')
    applyBtn?.click()
    await flushPromises()

    expect(wrapper.emitted('edit')).toEqual([['润色后的优化文本', true]])
  })

  it('allows cancelling AI polish dialog without applying changes', async () => {
    const { aiApi } = await import('../src/lib/ai')
    vi.spyOn(aiApi, 'polish').mockResolvedValue('被放弃的润色文本')
    const wrapper = await mountEditor('今天完成接口联调', 'txt')
    await wrapper.find('.ai-polish-button').trigger('click')
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')!
    const presetPills = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.summary-preset-pill'))
    presetPills.find((btn) => btn.textContent?.includes('精炼简短'))?.click()
    await flushPromises()

    dialog.querySelector<HTMLButtonElement>('.polish-start-generation')?.click()
    await flushPromises()

    const backBtn = dialog.querySelector<HTMLButtonElement>('.dialog-button-secondary')
    expect(backBtn).not.toBeNull()
    backBtn?.click()
    await flushPromises()

    expect(wrapper.emitted('edit')).toBeUndefined()
  })

  it('switches between preview and diff view in step 3 of polish generation dialog', async () => {
    const { aiApi } = await import('../src/lib/ai')
    vi.spyOn(aiApi, 'polish').mockResolvedValue('新内容 第一行\n新内容 第二行')
    const wrapper = await mountEditor('原内容 第一行\n原内容 第二行', 'txt')
    await wrapper.find('.ai-polish-button').trigger('click')
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')!
    dialog.querySelector<HTMLButtonElement>('.polish-start-generation')?.click()
    await flushPromises()

    expect(dialog.querySelector('.polish-result-plain')).not.toBeNull()
    expect(dialog.querySelector('.polish-diff-view')).toBeNull()

    const diffTab = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.polish-result-tabs button')).find((btn) =>
      btn.textContent?.includes('对比原文'),
    )
    expect(diffTab).not.toBeUndefined()
    diffTab?.click()
    await flushPromises()

    expect(dialog.querySelector('.polish-diff-view')).not.toBeNull()
    expect(dialog.querySelector('.polish-result-plain')).toBeNull()
  })

  it('preserves polish dialog step, edited prompt, and generated result after close and reopen', async () => {
    const { aiApi } = await import('../src/lib/ai')
    vi.spyOn(aiApi, 'polish').mockResolvedValue('保留后的润色文本')
    const wrapper = await mountEditor('今天完成接口联调', 'txt')

    // 1. Open dialog, edit prompt in Step 1, close, and reopen -> prompt & Step 1 preserved
    await wrapper.find('.ai-polish-button').trigger('click')
    await flushPromises()
    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')!
    const textarea = dialog.querySelector<HTMLTextAreaElement>('#polish-session-prompt')!
    textarea.value = '自定义本次润色要求'
    textarea.dispatchEvent(new Event('input'))
    await flushPromises()

    dialog.querySelector<HTMLButtonElement>('[aria-label="关闭 AI 润色"]')?.click()
    await flushPromises()
    expect(dialog.querySelector('.summary-close-popover')).toBeNull()
    expect(dialog.open).toBe(false)

    await wrapper.find('.ai-polish-button').trigger('click')
    await flushPromises()
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector<HTMLTextAreaElement>('#polish-session-prompt')?.value).toBe('自定义本次润色要求')

    // Reset button restores default prompt
    dialog.querySelector<HTMLButtonElement>('.polish-prompt-reset')?.click()
    await flushPromises()
    expect(dialog.querySelector<HTMLTextAreaElement>('#polish-session-prompt')?.value).not.toBe('自定义本次润色要求')

    // 2. Generate Step 3 result, switch to diff view, close, and reopen -> Step 3, result & diff view preserved
    dialog.querySelector<HTMLButtonElement>('.polish-start-generation')?.click()
    await flushPromises()
    expect(dialog.querySelector('.polish-result-plain')?.textContent).toContain('保留后的润色文本')

    const diffTab = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.polish-result-tabs button')).find((btn) =>
      btn.textContent?.includes('对比原文'),
    )!
    diffTab.click()
    await flushPromises()
    expect(dialog.querySelector('.polish-diff-view')).not.toBeNull()

    dialog.querySelector<HTMLButtonElement>('[aria-label="关闭 AI 润色"]')?.click()
    await flushPromises()
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('.summary-close-popover')?.textContent).toContain('确认关闭 AI 润色')
    dialog.querySelector<HTMLButtonElement>('.summary-close-confirm-ok')?.click()
    await flushPromises()
    expect(dialog.open).toBe(false)

    await wrapper.find('.ai-polish-button').trigger('click')
    await flushPromises()
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('.polish-diff-view')).not.toBeNull()
    expect(dialog.querySelector('.polish-apply-button')).not.toBeNull()
  })

  it('omits the bottom auto-save footer bar from the editor', async () => {
    const savedTime = new Date('2026-11-08T10:30:00')
    const wrapper = await mountEditor('第1行内容\n第2行内容\n第3行内容', 'txt')
    await wrapper.setProps({ savedAt: savedTime, dirty: true })
    await flushPromises()

    expect(wrapper.find('.editor-footer').exists()).toBe(false)
    expect(wrapper.find('.editor-save-indicator').exists()).toBe(false)
    expect(wrapper.find('.editor-stat-item').exists()).toBe(false)
    expect(wrapper.find('.editor-shortcuts-hint-btn').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('编辑后自动保存')
  })

  it('opens Git draft popover on click and emits generate-git on confirmation', async () => {
    const wrapper = await mountEditor()
    await flushPromises()

    const gitBtn = wrapper.find('.git-draft-button')
    expect(gitBtn.exists()).toBe(true)
    expect(gitBtn.attributes('aria-expanded')).toBe('false')

    // Click to open GitDraftPopover
    await gitBtn.trigger('click')
    await flushPromises()

    expect(gitBtn.attributes('aria-expanded')).toBe('true')
    const popover = document.querySelector('.git-draft-popover')
    expect(popover).not.toBeNull()
    expect(popover?.textContent).toContain('从 Git 提交生成日报')

    // Confirm inside popover
    const confirmBtn = popover?.querySelector<HTMLButtonElement>('.popover-btn-primary')
    confirmBtn?.click()
    await flushPromises()

    expect(wrapper.emitted('generate-git')).toEqual([[{ mode: 'append', customPrompt: undefined }]])
    expect(document.querySelector('.git-draft-popover')).toBeNull()
    expect(gitBtn.attributes('aria-expanded')).toBe('false')
  })
})
