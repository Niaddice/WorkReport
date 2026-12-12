// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import PolishGenerationDialog from '../src/components/PolishGenerationDialog.vue'
import { DEFAULT_POLISH_PROMPT, POLISH_PRESETS } from '../src/lib/polishPresets'
import { clearMessages, messages } from '../src/lib/messages'

const wrappers: VueWrapper[] = []

beforeEach(() => clearMessages())
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  clearMessages()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function setup(props: Partial<InstanceType<typeof PolishGenerationDialog>['$props']> = {}) {
  const wrapper = mount(PolishGenerationDialog, {
    attachTo: document.body,
    props: {
      visible: true,
      configuring: true,
      prompt: DEFAULT_POLISH_PROMPT,
      provider: '默认模型',
      date: '20261122',
      format: 'md',
      originalText: '今天完成接口联调与测试。',
      isSelection: false,
      generating: false,
      elapsedSeconds: 0,
      result: '',
      error: '',
      blockedReason: '',
      ...props,
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

describe('PolishGenerationDialog', () => {
  it('renders step 1 overview, scenario presets, and triggers generate', async () => {
    const wrapper = setup()
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('2026 年 11 月 22 日')
    expect(dialog.textContent).toContain('默认模型')
    expect(dialog.textContent).toContain('全文润色')

    const pills = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.summary-preset-pill'))
    expect(pills.length).toBe(POLISH_PRESETS.length)
    pills[1]!.click()
    await flushPromises()
    expect(wrapper.emitted('update:prompt')).toEqual([[POLISH_PRESETS[1]!.prompt]])

    dialog.querySelector<HTMLButtonElement>('.polish-start-generation')!.click()
    expect(wrapper.emitted('generate')).toHaveLength(1)
  })

  it('shows blocked reason and configure button when AI is not configured', async () => {
    const wrapper = setup({ provider: '', blockedReason: '请先在「设置 → 模型配置」中配置并选择默认 AI。' })
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')!
    const toast = messages.value.find((m) => m.text.includes('请先在「设置 → 模型配置」中配置并选择默认 AI'))
    expect(toast).toBeDefined()
    const startBtn = dialog.querySelector<HTMLButtonElement>('.polish-start-generation')!
    expect(startBtn.hasAttribute('disabled')).toBe(true)

    toast!.actions!.find((a) => a.label === '前往 AI 设置')!.run()
    expect(wrapper.emitted('configure')).toHaveLength(1)
  })

  it('renders step 2 progress with elapsed time and cancels cleanly', async () => {
    const wrapper = setup({ configuring: false, generating: true, elapsedSeconds: 5 })
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')!
    expect(dialog.textContent).toContain('AI 正在润色当前内容')
    expect(dialog.textContent).toContain('已用时 5 秒')
    const steps = Array.from(dialog.querySelectorAll('.summary-workflow-steps li'))
    expect(steps[0]!.classList.contains('is-complete')).toBe(true)
    expect(steps[1]!.classList.contains('is-current')).toBe(true)

    dialog.querySelector<HTMLButtonElement>('.dialog-button-secondary')!.click()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('renders step 3 result, allows editing prompt or copying, and emits apply to backfill', async () => {
    const wrapper = setup({
      configuring: false,
      generating: false,
      result: '### 今日工作\n- 完成接口联调与测试验证',
    })
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')!
    const steps = Array.from(dialog.querySelectorAll('.summary-workflow-steps li'))
    expect(steps[2]!.classList.contains('is-current')).toBe(true)
    expect(dialog.textContent).toContain('回填目标：2026 年 11 月 22 日 日报')
    expect(dialog.querySelector('.summary-generation-result')?.textContent).toContain('完成接口联调与测试验证')

    dialog.querySelector<HTMLButtonElement>('.summary-edit-generation')!.click()
    expect(wrapper.emitted('edit')).toHaveLength(1)

    dialog.querySelector<HTMLButtonElement>('.polish-apply-button')!.click()
    expect(wrapper.emitted('apply')).toHaveLength(1)
  })

  it('allows switching among configured AI providers in step 1 without altering defaults', async () => {
    const wrapper = setup({
      providerId: 'ai-1',
      providers: [
        { value: 'ai-1', label: '模型 A（默认）' },
        { value: 'ai-2', label: '模型 B' },
      ],
    })
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')!
    expect(dialog.textContent).toContain('使用 AI（仅本次有效）')

    const trigger = dialog.querySelector<HTMLButtonElement>('#polish-session-provider')!
    expect(trigger.textContent).toContain('模型 A（默认）')
    trigger.click()
    await flushPromises()

    const options = Array.from(dialog.querySelectorAll<HTMLElement>('.app-select-option'))
    expect(options.map((el) => el.textContent?.trim())).toEqual(['模型 A（默认）', '模型 B'])
    options[1]!.click()
    await flushPromises()

    expect(wrapper.emitted('update:providerId')).toEqual([['ai-2']])

    dialog.querySelector<HTMLButtonElement>('.polish-configure-ai')!.click()
    expect(wrapper.emitted('configure')).toHaveLength(1)
  })

  it('resets temporary prompt back to default or configured preset value on reset click', async () => {
    const customDefault = '突出重点产出与关键问题'
    const wrapper = setup({
      prompt: '临时手动修改的提示词',
      defaultPrompt: customDefault,
    })
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#polish-generation-dialog')!
    const resetBtn = dialog.querySelector<HTMLButtonElement>('.polish-prompt-reset')!
    expect(resetBtn.disabled).toBe(false)

    resetBtn.click()
    await flushPromises()
    expect(wrapper.emitted('update:prompt')).toEqual([[customDefault]])

    await wrapper.setProps({ prompt: customDefault })
    await flushPromises()
    expect(resetBtn.disabled).toBe(true)
  })
})
