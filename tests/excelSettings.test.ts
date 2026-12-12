// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ExcelSettings from '../src/components/ExcelSettings.vue'
import { clearMessages, messages } from '../src/lib/messages'
import {
  RECOMMENDED_EXCEL_CONTENT_PROMPT,
  RECOMMENDED_EXCEL_PROMPT,
  type ExcelSettings as ExcelSettingsData,
} from '../src/lib/useExcel'

beforeEach(() => clearMessages())
afterEach(() => clearMessages())

describe('Excel settings without workspace requirement', () => {
  it('fills the recommended rules only when requested and keeps the settings editable', async () => {
    const original: ExcelSettingsData = {
      enabled: true,
      templatePath: '/templates/report.xlsx',
      prompt: '原有提示词',
      contentPrompt: '原有整理规则',
      outputDirectory: '/tmp/excel-out',
      filenameTemplate: '{start_date}_to_{end_date}',
    }
    const wrapper = mount(ExcelSettings, {
      props: { modelValue: original, busy: false, aiReady: true },
    })
    expect(wrapper.get<HTMLTextAreaElement>('#excel-output-prompt').element.value).toBe(original.prompt)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await wrapper.get('button[aria-label="使用推荐 Excel 填充提示词"]').trigger('click')
    const updated = wrapper.emitted('update:modelValue')![0]![0] as ExcelSettingsData
    expect(updated).toEqual({ ...original, prompt: RECOMMENDED_EXCEL_PROMPT })
    expect(original.prompt).toBe('原有提示词')
    await wrapper.setProps({ modelValue: updated })
    expect(wrapper.get<HTMLTextAreaElement>('#excel-output-prompt').element.value).toBe(RECOMMENDED_EXCEL_PROMPT)
    expect(wrapper.vm.validate()).toBe(true)
    await wrapper.get('#excel-output-prompt').setValue('调整后的规则')
    expect(wrapper.emitted('update:modelValue')!.at(-1)![0]).toEqual({ ...original, prompt: '调整后的规则' })
    wrapper.unmount()
  })

  it('keeps content generation and Excel filling rules independent and migrates old settings without saving', async () => {
    const original: ExcelSettingsData = {
      enabled: true,
      templatePath: '/templates/report.xlsx',
      prompt: 'F2 填写日期，A14 开始填明细',
      outputDirectory: '/tmp/excel-out',
      filenameTemplate: '{start_date}_to_{end_date}',
    }
    const wrapper = mount(ExcelSettings, {
      props: { modelValue: original, busy: false, aiReady: true },
    })
    expect(wrapper.get<HTMLTextAreaElement>('#excel-content-prompt').element.value).toBe(
      RECOMMENDED_EXCEL_CONTENT_PROMPT,
    )
    expect(wrapper.get<HTMLTextAreaElement>('#excel-output-prompt').element.value).toBe(original.prompt)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await wrapper.get('#excel-content-prompt').setValue('按项目整理交付成果，不添加日报之外的事实')
    const changed = wrapper.emitted('update:modelValue')!.at(-1)![0] as ExcelSettingsData
    expect(changed.contentPrompt).toBe('按项目整理交付成果，不添加日报之外的事实')
    expect(changed.prompt).toBe(original.prompt)
    await wrapper.setProps({ modelValue: changed })
    await wrapper.get('button[aria-label="使用推荐内容生成提示词"]').trigger('click')
    const recommended = wrapper.emitted('update:modelValue')!.at(-1)![0] as ExcelSettingsData
    expect(recommended.contentPrompt).toBe(RECOMMENDED_EXCEL_CONTENT_PROMPT)
    expect(recommended.prompt).toBe(original.prompt)
    await wrapper.setProps({ modelValue: { ...recommended, contentPrompt: '' } })
    expect(wrapper.vm.validate()).toBe(true)
    await wrapper.setProps({ modelValue: { ...recommended, contentPrompt: '字'.repeat(6001) } })
    expect(wrapper.vm.validate()).toBe(false)
    await wrapper.vm.$nextTick()
    expect(messages.value.some((m) => m.tone === 'error' && m.text.includes('内容生成提示词不能超过 6000 字'))).toBe(
      true,
    )
    wrapper.unmount()
  })

  it('shows configured output directory and opens directory configuration', async () => {
    const wrapper = mount(ExcelSettings, {
      props: {
        modelValue: {
          enabled: false,
          templatePath: '',
          prompt: '',
          outputDirectory: '/exports/excel',
          filenameTemplate: '{start_date}_to_{end_date}',
        },
        busy: false,
        aiReady: true,
      },
    })
    expect(wrapper.text()).toContain('输出目录：/exports/excel')
    const button = wrapper.findAll('button').find((item) => item.text() === '调整目录与文件名')!
    await button.trigger('click')
    expect(wrapper.emitted('configureDirectories')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })
})
