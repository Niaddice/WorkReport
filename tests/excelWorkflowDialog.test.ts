// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promptStyleKey } from '../src/lib/promptStyles'
import { mount, type VueWrapper } from '@vue/test-utils'
import ExcelPreviewDialog from '../src/components/ExcelPreviewDialog.vue'
import type { ExcelPreview } from '../src/lib/useExcel'

const wrappers: VueWrapper[] = []
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.removeItem(promptStyleKey('excel-content'))
  localStorage.removeItem(promptStyleKey('excel-fill'))
})

function dialog(overrides: Record<string, unknown> = {}) {
  const wrapper = mount(ExcelPreviewDialog, {
    props: {
      inline: true,
      visible: true,
      preview: null,
      configuring: true,
      contentPrompt: '按项目整理成果',
      prompt: '从 A14 开始填写确认的内容',
      content: '',
      exporting: false,
      error: '',
      provider: '本机 Codex',
      templateName: '工作周报.xlsx',
      ...overrides,
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

describe('Excel two-step generation dialog', () => {
  it('generates readable content first and never fills the workbook automatically', async () => {
    const wrapper = dialog()
    expect(wrapper.findAll('.excel-workflow-steps li').map((item) => item.text())).toEqual(['1生成内容', '2填充 Excel'])
    expect(wrapper.find('#excel-session-content-prompt').exists()).toBe(true)
    expect(wrapper.find('#excel-session-prompt').exists()).toBe(false)
    await wrapper.get('#excel-session-content-prompt').setValue('突出已完成事项和风险')
    expect(wrapper.emitted('update:contentPrompt')).toEqual([['突出已完成事项和风险']])
    await wrapper.get('.excel-start-generation').trigger('click')
    expect(wrapper.emitted('generate')).toHaveLength(1)
    expect(wrapper.emitted('fill')).toBeUndefined()
    await wrapper.setProps({ configuring: false, reviewingContent: true, content: '项目 A：完成接口联调。' })
    expect(wrapper.get<HTMLTextAreaElement>('#excel-confirmed-content').element.value).toBe('项目 A：完成接口联调。')
    expect(wrapper.emitted('fill')).toBeUndefined()
    await wrapper.get('#excel-confirmed-content').setValue('项目 A：完成接口联调并通过验收。')
    expect(wrapper.emitted('update:content')).toEqual([['项目 A：完成接口联调并通过验收。']])
    await wrapper.get('#excel-session-prompt').setValue('将确认内容写入 B5，保留原样式')
    expect(wrapper.emitted('update:prompt')).toEqual([['将确认内容写入 B5，保留原样式']])
    await wrapper.get('.excel-confirm-content').trigger('click')
    expect(wrapper.emitted('fill')).toHaveLength(1)
    expect(wrapper.emitted('generate')).toHaveLength(1)
  })

  it('requires nonempty confirmed content and keeps failed filling editable in one place', async () => {
    const { clearMessages, messages } = await import('../src/lib/messages')
    clearMessages()
    const wrapper = dialog({ configuring: false, reviewingContent: true, content: '  ' })
    expect(wrapper.get('.excel-confirm-content').attributes('disabled')).toBeDefined()
    expect(messages.value.some((m) => m.tone === 'error' && m.text.includes('请保留需要填入 Excel 的报告内容'))).toBe(
      true,
    )
    await wrapper.setProps({ content: '项目 A：完成验收。', error: '模板填充失败，请重试' })
    expect(messages.value.filter((m) => m.tone === 'error').map((m) => m.text)).toEqual(['模板填充失败，请重试'])
    expect(wrapper.find('.excel-generation-progress').exists()).toBe(false)
    clearMessages()
    expect(wrapper.get<HTMLTextAreaElement>('#excel-confirmed-content').element.value).toBe('项目 A：完成验收。')
    expect(wrapper.get('.excel-confirm-content').attributes('disabled')).not.toBe('true')
    await wrapper.get('.excel-confirm-content').trigger('click')
    expect(wrapper.emitted('fill')).toHaveLength(1)
    expect(wrapper.emitted('generate')).toBeUndefined()
    await wrapper.get('.excel-edit-content').trigger('click')
    expect(wrapper.emitted('edit-content')).toHaveLength(1)
  })

  it('separates AI progress for content and filling and returns previews to content review', async () => {
    const wrapper = dialog({ configuring: false, preparing: true, generatingContent: true })
    expect(wrapper.text()).toContain('AI 正在生成报告内容')
    expect(wrapper.text()).toContain('不会自动填充 Excel')
    await wrapper.setProps({ generatingContent: false })
    expect(wrapper.text()).toContain('AI 正在填充 Excel 模板')
    const preview: ExcelPreview = {
      id: 'report-1',
      templateName: '周报.xlsx',
      outputDirectory: '/workspace/excel',
      start: '20261101',
      end: '20261105',
      cells: [],
      styles: [],
      sheets: [],
    }
    await wrapper.setProps({ preparing: false, preview })
    expect(wrapper.text()).toContain('确认输出')
    await wrapper.get('.excel-preview-actions .text-action').trigger('click')
    expect(wrapper.emitted('regenerate')).toHaveLength(1)
    expect(wrapper.emitted('generate')).toBeUndefined()
    expect(wrapper.emitted('fill')).toBeUndefined()
  })

  it('supports quick AI/template selection, template file picking and settings actions in both workflow steps', async () => {
    const wrapper = dialog({
      providerId: 'ai-1',
      providers: [
        { value: 'ai-1', label: '本机 Codex', detail: 'gpt-5' },
        { value: 'ai-2', label: '云端模型', detail: 'claude-4' },
      ],
      templatePath: '/templates/weekly.xlsx',
      templates: [
        { value: '/templates/weekly.xlsx', label: 'weekly.xlsx', detail: '/templates/weekly.xlsx' },
        { value: '/templates/monthly.xlsx', label: 'monthly.xlsx', detail: '/templates/monthly.xlsx' },
      ],
    })
    await wrapper.get('#excel-session-provider').trigger('click')
    await wrapper.findAll('.app-select-option')[1]!.trigger('click')
    expect(wrapper.emitted('update:providerId')).toEqual([['ai-2']])

    await wrapper.get('#excel-session-template').trigger('click')
    await wrapper.findAll('.app-select-option')[1]!.trigger('click')
    expect(wrapper.emitted('update:templatePath')).toEqual([['/templates/monthly.xlsx']])

    await wrapper.get('.excel-configure-ai').trigger('click')
    expect(wrapper.emitted('configure-ai')).toHaveLength(1)
    await wrapper.get('.excel-pick-template').trigger('click')
    expect(wrapper.emitted('pick-template')).toHaveLength(1)
    await wrapper.get('.excel-configure-excel').trigger('click')
    expect(wrapper.emitted('configure')).toHaveLength(1)

    await wrapper.setProps({ configuring: false, reviewingContent: true, content: '已完成接口联调。' })
    await wrapper.get('#excel-fill-template-select').trigger('click')
    await wrapper.findAll('.app-select-option')[1]!.trigger('click')
    expect(wrapper.emitted('update:templatePath')).toEqual([['/templates/monthly.xlsx'], ['/templates/monthly.xlsx']])

    await wrapper.get('#excel-fill-provider-select').trigger('click')
    await wrapper.findAll('.app-select-option')[1]!.trigger('click')
    expect(wrapper.emitted('update:providerId')).toEqual([['ai-2'], ['ai-2']])

    await wrapper.get('.excel-fill-template .excel-overview-action[aria-label="选择 Excel 模板文件"]').trigger('click')
    expect(wrapper.emitted('pick-template')).toHaveLength(2)
    await wrapper.get('.excel-fill-template .excel-overview-action[aria-label="打开 Excel 设置"]').trigger('click')
    expect(wrapper.emitted('configure')).toHaveLength(2)
    await wrapper.get('.excel-fill-template .excel-overview-action[aria-label="打开 AI 设置"]').trigger('click')
    expect(wrapper.emitted('configure-ai')).toHaveLength(2)
  })

  it('requires popover confirmation when autosave fails, generating, or reviewing content, and returns to edit on preview back', async () => {
    const wrapper = dialog({ inline: false })
    const el = document.querySelector<HTMLDialogElement>('#excel-generation-dialog')!
    expect(el).not.toBeNull()

    // Esc does not close the dialog directly
    el.dispatchEvent(new Event('cancel', { cancelable: true }))
    expect(wrapper.emitted('close')).toBeUndefined()

    // Unmodified step 1 closes directly
    el.querySelector<HTMLButtonElement>('.excel-generation-actions .dialog-button-secondary')!.click()
    expect(wrapper.emitted('close')).toHaveLength(1)

    // 保存失败时应保留关闭确认，避免丢失尚未写入本机的提示词。
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem() {
        throw new Error('quota')
      },
    })
    const field = el.querySelector<HTMLTextAreaElement>('#excel-session-content-prompt')!
    field.value = '调整后的内容提示词'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await wrapper.vm.$nextTick()
    el.querySelector<HTMLButtonElement>('[aria-label="关闭 Excel报告"]')!.click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('close')).toHaveLength(1)
    let popover = el.querySelector<HTMLElement>('.summary-close-popover')
    expect(popover).not.toBeNull()
    expect(popover!.dataset.anchor).toBe('header')
    expect(popover!.textContent).toContain('放弃提示词调整并关闭')

    // Esc dismisses popover only
    el.dispatchEvent(new Event('cancel', { cancelable: true }))
    await wrapper.vm.$nextTick()
    expect(el.querySelector('.summary-close-popover')).toBeNull()
    expect(wrapper.emitted('close')).toHaveLength(1)

    // Generating content shows danger stop confirmation on footer cancel
    await wrapper.setProps({ configuring: false, preparing: true, generatingContent: true })
    el.querySelector<HTMLButtonElement>('.excel-generation-actions .dialog-button-secondary')!.click()
    await wrapper.vm.$nextTick()
    popover = el.querySelector<HTMLElement>('.summary-close-popover')
    expect(popover).not.toBeNull()
    expect(popover!.dataset.anchor).toBe('footer')
    expect(popover!.textContent).toContain('停止生成内容并关闭')
    popover!.querySelector<HTMLButtonElement>('.summary-close-confirm-ok')!.click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('close')).toHaveLength(2)

    // Preview stage: footer 返回 emits regenerate instead of closing; header × shows popover
    const preview: ExcelPreview = {
      id: 'report-2',
      templateName: '周报.xlsx',
      outputDirectory: '/workspace/excel',
      start: '20261101',
      end: '20261105',
      cells: [],
      styles: [],
      sheets: [],
    }
    await wrapper.setProps({ preparing: false, generatingContent: false, preview })
    el.querySelector<HTMLButtonElement>('.excel-preview-actions .dialog-button-secondary')!.click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('regenerate')).toHaveLength(1)
    expect(wrapper.emitted('close')).toHaveLength(2)

    el.querySelector<HTMLButtonElement>('[aria-label="关闭 Excel报告"]')!.click()
    await wrapper.vm.$nextTick()
    popover = el.querySelector<HTMLElement>('.summary-close-popover')
    expect(popover).not.toBeNull()
    expect(popover!.textContent).toContain('确认关闭 Excel报告')
    popover!.querySelector<HTMLButtonElement>('.summary-close-confirm-ok')!.click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('close')).toHaveLength(3)
  })
})
