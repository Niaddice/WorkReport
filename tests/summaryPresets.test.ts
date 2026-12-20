// @vitest-environment happy-dom
import { promptStyleKey } from '../src/lib/promptStyles'
import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { SUMMARY_PRESETS, getSummaryPreset, matchSummaryPreset } from '../src/lib/summaryPresets'
import SummaryGenerationDialog from '../src/components/SummaryGenerationDialog.vue'

describe('summary presets library', () => {
  it('defines structured summary presets with valid IDs, labels and non-empty prompts', () => {
    expect(SUMMARY_PRESETS.length).toBeGreaterThanOrEqual(5)
    for (const preset of SUMMARY_PRESETS) {
      expect(preset.id).toBeTruthy()
      expect(preset.label).toBeTruthy()
      expect(preset.prompt.trim().length).toBeGreaterThan(10)
    }
  })

  it('matches presets by exact or trimmed prompt text', () => {
    const weekly = getSummaryPreset('weekly')
    expect(weekly).toBeDefined()
    expect(matchSummaryPreset(weekly!.prompt)?.id).toBe('weekly')
    expect(matchSummaryPreset(`  ${weekly!.prompt}  \n`)?.id).toBe('weekly')
    expect(matchSummaryPreset('这是一段完全自定义的提示词')).toBeUndefined()
    expect(matchSummaryPreset('')).toBeUndefined()
  })

  it('finds preset by ID', () => {
    expect(getSummaryPreset('monthly')?.label).toBe('月度复盘')
    expect(getSummaryPreset('non-existent')).toBeUndefined()
  })
})

describe('SummaryGenerationDialog presets integration', () => {
  beforeEach(() => localStorage.removeItem(promptStyleKey('summary')))
  const defaultProps = {
    visible: true,
    configuring: true,
    prompt: SUMMARY_PRESETS[0]!.prompt,
    provider: 'DeepSeek',
    dates: ['20261101', '20261102'],
    reportCount: 2,
    generating: false,
    elapsedSeconds: 0,
    result: '',
    error: '',
    blockedReason: '',
    confirming: false,
  }

  it('renders all preset pills and marks the matching preset as active', () => {
    const wrapper = mount(SummaryGenerationDialog, { props: defaultProps, attachTo: document.body })
    const pills = document.querySelectorAll('.summary-preset-pill')
    expect(pills.length).toBeGreaterThanOrEqual(SUMMARY_PRESETS.length)

    // The first preset (default) should be active
    const activePill = document.querySelector('.summary-preset-pill.active')
    expect(activePill).not.toBeNull()
    expect(activePill!.textContent?.trim()).toBe('综合归纳')
    wrapper.unmount()
  })

  it('emits update:prompt when a preset pill is clicked', async () => {
    const wrapper = mount(SummaryGenerationDialog, { props: defaultProps, attachTo: document.body })
    const pills = Array.from(document.querySelectorAll<HTMLButtonElement>('button.summary-preset-pill'))
    const weeklyBtn = pills.find((item) => item.textContent?.trim() === '项目周报')
    expect(weeklyBtn).toBeDefined()

    weeklyBtn!.click()
    const emitted = wrapper.emitted('update:prompt')
    expect(emitted).toBeDefined()
    expect(emitted![0]![0]).toBe(getSummaryPreset('weekly')!.prompt)
    wrapper.unmount()
  })

  it('displays the custom pill indicator when prompt does not match any preset', () => {
    const wrapper = mount(SummaryGenerationDialog, {
      props: { ...defaultProps, prompt: '自定义总结要求：只列出 Bug' },
      attachTo: document.body,
    })
    const customPill = document.querySelector('.custom-pill')
    expect(customPill).not.toBeNull()
    expect(customPill!.textContent?.trim()).toBe('自定义')
    wrapper.unmount()
  })

  it('supports quick AI provider selection and AI settings shortcut in step 1', async () => {
    const wrapper = mount(SummaryGenerationDialog, {
      props: {
        ...defaultProps,
        providerId: 'ai-1',
        providers: [
          { value: 'ai-1', label: 'DeepSeek', detail: 'deepseek-chat' },
          { value: 'ai-2', label: 'Claude', detail: 'claude-sonnet' },
        ],
      },
      attachTo: document.body,
    })
    await flushPromises()
    const dialog = document.querySelector<HTMLDialogElement>('#summary-generation-dialog')!
    const trigger = dialog.querySelector('#summary-session-provider') as HTMLElement | null
    expect(trigger).not.toBeNull()
    trigger!.click()
    await flushPromises()
    const options = Array.from(dialog.querySelectorAll('.app-select-option'))
    expect(options).toHaveLength(2)
    ;(options[1] as HTMLElement).click()
    await flushPromises()
    expect(wrapper.emitted('update:providerId')).toEqual([['ai-2']])

    const configBtn = dialog.querySelector('.summary-configure-ai') as HTMLElement | null
    expect(configBtn).not.toBeNull()
    configBtn!.click()
    expect(wrapper.emitted('configure')).toHaveLength(1)
    wrapper.unmount()
  })
})
