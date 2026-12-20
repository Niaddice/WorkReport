// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import PromptStyleEditor from '../src/components/PromptStyleEditor.vue'
import { builtins, promptStyleKey, type PromptKind } from '../src/lib/promptStyles'
import { clearMessages, messages } from '../src/lib/messages'
import { textMenuSession } from '../src/lib/textContextMenu'

let wrapper: VueWrapper
function setup(kind: PromptKind, prompt = builtins[kind][0]!.prompt) {
  wrapper?.unmount()
  wrapper = mount(PromptStyleEditor, { props: { kind, prompt, configuring: true }, attachTo: document.body })
  return new DOMWrapper(document.body)
}
afterEach(() => {
  wrapper.unmount()
  document.body.innerHTML = ''
  clearMessages()
  localStorage.removeItem(promptStyleKey('summary'))
  localStorage.removeItem(promptStyleKey('polish'))
  localStorage.removeItem(promptStyleKey('excel-content'))
  localStorage.removeItem(promptStyleKey('excel-fill'))
})
describe.each(['summary', 'polish', 'excel-content', 'excel-fill'] as const)('%s prompt styles', (kind) => {
  it('adds, edits, selects, renames, deletes and restores named styles', async () => {
    let body = setup(kind)
    expect(body.get<HTMLTextAreaElement>('textarea').element.maxLength).toBe(kind.startsWith('excel-') ? 6000 : 2000)
    await body.get('.prompt-style-add').trigger('click')
    const name = body.get<HTMLInputElement>('.prompt-style-name')
    expect(name.element.value).toBe('自定义1')
    expect(document.activeElement).toBe(name.element)
    expect(name.element.selectionStart).toBe(0)
    expect(name.element.selectionEnd).toBe(4)
    await name.setValue('我的项目')
    await name.trigger('keydown', { key: 'Enter' })
    expect(body.get('.summary-preset-pill.active').text()).toBe('我的项目')
    await body.get('textarea').setValue('提取项目和进展')
    await body.get('.prompt-style-add').trigger('click')
    expect(body.get<HTMLInputElement>('.prompt-style-name').element.value).toBe('自定义2')
    await body.get('.prompt-style-name').trigger('blur')
    await body.get('textarea').setValue('第二份内容')
    await body
      .findAll('.summary-preset-pill')
      .find((b) => b.text() === '我的项目')!
      .trigger('click')
    expect(body.get<HTMLTextAreaElement>('textarea').element.value).toBe('提取项目和进展')
    await body.get('.summary-preset-pill.active').trigger('contextmenu', { clientX: 12, clientY: 15 })
    await flushPromises()
    await body.get('[role="menuitem"]').trigger('click')
    await body.get('.prompt-style-name').setValue('按主题')
    await body.get('.prompt-style-name').trigger('blur')
    body = setup(kind)
    await flushPromises()
    expect(body.get('.summary-preset-pill.active').text()).toBe('按主题')
    expect(body.get<HTMLTextAreaElement>('textarea').element.value).toBe('提取项目和进展')
    expect(wrapper.emitted('update:prompt')).toEqual([['提取项目和进展']])
    await body.get('.summary-preset-pill.active').trigger('contextmenu')
    await flushPromises()
    await body.get('[role="menuitem"].is-danger').trigger('click')
    expect(body.text()).not.toContain('按主题')
    expect(body.get<HTMLTextAreaElement>('textarea').element.value).toBe('第二份内容')
    messages.value.at(-1)!.actions[0]!.run()
    await flushPromises()
    expect(body.get('.summary-preset-pill.active').text()).toBe('按主题')
    expect(body.get<HTMLTextAreaElement>('textarea').element.value).toBe('提取项目和进展')
  })
  it('keeps undo and redo scoped to the selected tag and saves undo and reset results', async () => {
    const body = setup(kind)
    const text = () => body.get<HTMLTextAreaElement>('textarea')
    const initial = text().element.value
    const undo = body.get<HTMLButtonElement>('[aria-label="撤销"]')
    const redo = body.get<HTMLButtonElement>('[aria-label="重做"]')
    expect(undo.element.disabled).toBe(true)
    await text().setValue('第一版')
    await text().setValue('第二版')
    await undo.trigger('click')
    expect(text().element.value).toBe('第一版')
    await redo.trigger('click')
    expect(text().element.value).toBe('第二版')
    await text().trigger('keydown', { key: 'z', metaKey: true })
    expect(text().element.value).toBe('第一版')
    await text().trigger('keydown', { key: 'Z', metaKey: true, shiftKey: true })
    expect(text().element.value).toBe('第二版')
    await body.findAll('.summary-preset-pill')[1]!.trigger('click')
    expect(undo.element.disabled).toBe(true)
    await text().setValue('不同标签')
    await text().trigger('keydown', { key: 'z', ctrlKey: true })
    expect(text().element.value).toBe(builtins[kind][1]!.prompt)
    await text().trigger('keydown', { key: 'y', ctrlKey: true })
    expect(text().element.value).toBe('不同标签')
    await body.get('.summary-preset-pill').trigger('click')
    expect(text().element.value).toBe('第二版')
    const session = textMenuSession(text().element)!
    session.items.find((item) => item.id === 'undo')!.run()
    await flushPromises()
    expect(text().element.value).toBe('第一版')
    await text().setValue('第三版')
    expect(redo.element.disabled).toBe(true)
    await body.get('[aria-label="重置提示词"]').trigger('click')
    expect(text().element.value).toBe(initial)
    await undo.trigger('click')
    setup(kind)
    expect(text().element.value).toBe('第三版')
  })
})
it('separates the polish and summary libraries and respects a changed module default', async () => {
  const body = setup('summary', '旧规则')
  await body.get('textarea').setValue('上次改动')
  setup('polish')
  expect(body.get<HTMLTextAreaElement>('textarea').element.value).toBe(builtins.polish[0]!.prompt)
  setup('summary', '新规则')
  expect(body.get<HTMLTextAreaElement>('textarea').element.value).toBe('新规则')
  await body
    .findAll('.summary-preset-pill')
    .find((b) => b.text() === '自定义')!
    .trigger('click')
  expect(body.get<HTMLTextAreaElement>('textarea').element.value).toBe('上次改动')
})

it('commits Chinese composition as one undo step and cancels an in-progress rename', async () => {
  const body = setup('polish')
  await body.get('.prompt-style-add').trigger('click')
  const name = body.get('.prompt-style-name')
  await name.setValue('未提交的名称')
  await name.trigger('keydown', { key: 'Escape' })
  expect(body.get('.summary-preset-pill.active').text()).toBe('自定义1')
  const field = body.get<HTMLTextAreaElement>('textarea').element
  field.value = 'zhong'
  field.dispatchEvent(new InputEvent('input', { isComposing: true }))
  expect(wrapper.emitted('update:prompt')).toEqual([['']])
  field.value = '重点'
  field.dispatchEvent(new CompositionEvent('compositionend'))
  await flushPromises()
  await body.get('[aria-label="撤销"]').trigger('click')
  expect(field.value).toBe('')
  await body.get('[aria-label="重做"]').trigger('click')
  expect(field.value).toBe('重点')
  await wrapper.setProps({ configuring: false })
  await wrapper.setProps({ configuring: true })
  await body.get('[aria-label="撤销"]').trigger('click')
  expect(field.value).toBe('')
})
