// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ExcelSettings from '../src/components/ExcelSettings.vue'
import { clearMessages } from '../src/lib/messages'
import type { ExcelSettings as ExcelSettingsData } from '../src/lib/useExcel'

beforeEach(() => clearMessages())
afterEach(() => clearMessages())

describe('Excel settings without workspace requirement', () => {
  it('keeps existing prompts intact when clearing the template and leaves editing to generation', async () => {
    const original: ExcelSettingsData = {
      templatePath: '/templates/report.xlsx',
      prompt: '原有提示词',
      contentPrompt: '原有整理规则',
      outputDirectory: '/tmp/excel-out',
      filenameTemplate: '{start_date}_to_{end_date}',
    }
    const wrapper = mount(ExcelSettings, {
      props: { modelValue: original, busy: false, aiReady: true },
    })
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('提示词')
    expect(wrapper.text()).not.toContain('使用推荐设置')
    await wrapper.get('[aria-label="清除默认 Excel 模板"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[{ ...original, templatePath: '' }]])
    expect(wrapper.vm.validate()).toBe(true)
    wrapper.unmount()
  })

  it('shows configured output directory and opens directory configuration', async () => {
    const wrapper = mount(ExcelSettings, {
      props: {
        modelValue: {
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
