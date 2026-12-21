// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  activateDialogStackEntry,
  animateStackedDialogEnter,
  animateStackedDialogLeave,
  beginLeavingDialogStackEntry,
  createDialogStackId,
  finishLeavingDialogStackEntry,
  getActiveDialogStackId,
  getDialogStackCount,
  isTopDialog,
  pushDialogStackEntry,
  removeDialogStackEntry,
  resetDialogStackForTests,
} from '../src/lib/dialogStack'

function createPanel(title: string) {
  const el = document.createElement('section')
  const heading = document.createElement('h2')
  heading.textContent = title
  const body = document.createElement('div')
  body.className = 'body-content'
  body.textContent = `${title}内容`
  el.append(heading, body)
  document.body.appendChild(el)
  return el
}

afterEach(() => {
  resetDialogStackForTests()
  document.body.innerHTML = ''
})

describe('dialogStack horizontal accordion', () => {
  it('keeps a single dialog unstacked without a collapsed rail or shared backdrop', () => {
    const panel = createPanel('AI 总结')
    const id = createDialogStackId('summary')

    const stacked = pushDialogStackEntry({
      id,
      kind: 'native',
      getElement: () => panel,
      getTitle: () => 'AI 总结',
    })

    expect(stacked).toBe(false)
    expect(getDialogStackCount()).toBe(1)
    expect(isTopDialog(id)).toBe(true)
    expect(panel.dataset.dialogStackState).toBeUndefined()
    expect(panel.querySelector('.dialog-stack-collapsed-rail')).toBeNull()
    expect(document.querySelector('.dialog-stack-backdrop.is-visible')).toBeNull()
  })

  it('behaves like a horizontal accordion across multiple panels with left/right spines and direct closing', () => {
    const first = createPanel('AI 生成 Excel')
    const second = createPanel('总结设置')
    const third = createPanel('设置')

    const firstId = createDialogStackId('excel')
    const secondId = createDialogStackId('module-settings')
    const thirdId = createDialogStackId('global-settings')

    const closeSecond = vi.fn(() => {
      beginLeavingDialogStackEntry(secondId)
      finishLeavingDialogStackEntry(secondId)
    })
    const closeThird = vi.fn(() => {
      beginLeavingDialogStackEntry(thirdId)
      finishLeavingDialogStackEntry(thirdId)
    })

    pushDialogStackEntry({ id: firstId, kind: 'native', getElement: () => first, getTitle: () => 'AI 生成 Excel' })
    pushDialogStackEntry({
      id: secondId,
      kind: 'layer',
      getElement: () => second,
      getTitle: () => '总结设置',
      requestClose: closeSecond,
    })

    expect(getDialogStackCount()).toBe(2)
    expect(first.dataset.dialogStackState).toBe('collapsed')
    expect(first.dataset.dialogStackSide).toBe('left')
    expect(first.querySelector('.dialog-stack-collapsed-title')?.textContent).toBe('AI 生成 Excel')
    expect(second.dataset.dialogStackState).toBe('active')
    expect(document.querySelector('.dialog-stack-backdrop.is-visible')).not.toBeNull()

    // Open a 3rd panel: 1st & 2nd fold on the left, 3rd expands on the right.
    pushDialogStackEntry({
      id: thirdId,
      kind: 'layer',
      getElement: () => third,
      getTitle: () => '设置',
      requestClose: closeThird,
    })

    expect(getDialogStackCount()).toBe(3)
    expect(getActiveDialogStackId()).toBe(thirdId)
    expect(first.dataset.dialogStackSide).toBe('left')
    expect(second.dataset.dialogStackSide).toBe('left')
    expect(third.dataset.dialogStackState).toBe('active')

    // Click the middle spine ("总结设置") -> expands in the middle without closing any panel!
    // Panel 0 stays folded on the left; Panel 2 folds onto the right!
    second.querySelector<HTMLButtonElement>('.dialog-stack-collapsed-trigger')!.click()
    expect(closeThird).not.toHaveBeenCalled()
    expect(getDialogStackCount()).toBe(3)
    expect(getActiveDialogStackId()).toBe(secondId)
    expect(isTopDialog(secondId)).toBe(true)
    expect(isTopDialog(thirdId)).toBe(false)
    expect(first.dataset.dialogStackState).toBe('collapsed')
    expect(first.dataset.dialogStackSide).toBe('left')
    expect(second.dataset.dialogStackState).toBe('active')
    expect(second.style.getPropertyValue('--dialog-stack-active-index')).toBe('1')
    expect(second.querySelector('.dialog-stack-collapsed-rail')).toBeNull()
    expect(third.dataset.dialogStackState).toBe('collapsed')
    expect(third.dataset.dialogStackSide).toBe('right')

    // Click the 1st spine ("AI 生成 Excel") -> expands on the left, both 2nd & 3rd fold to the right.
    first.querySelector<HTMLButtonElement>('.dialog-stack-collapsed-trigger')!.click()
    expect(getActiveDialogStackId()).toBe(firstId)
    expect(first.dataset.dialogStackState).toBe('active')
    expect(first.style.getPropertyValue('--dialog-stack-active-index')).toBe('0')
    expect(second.dataset.dialogStackSide).toBe('right')
    expect(third.dataset.dialogStackSide).toBe('right')

    // Closing a distant spine must not switch the active panel to its neighbor.
    third.querySelector<HTMLButtonElement>('.dialog-stack-collapsed-close')!.click()
    expect(closeThird).toHaveBeenCalledTimes(1)
    expect(getDialogStackCount()).toBe(2)
    expect(getActiveDialogStackId()).toBe(firstId)
    expect(first.dataset.dialogStackState).toBe('active')
    expect(second.dataset.dialogStackState).toBe('collapsed')

    // Closing the remaining 2nd panel restores the 1st panel to normal unstacked mode.
    expect(second.dataset.dialogStackSide).toBe('right')
    second.querySelector<HTMLButtonElement>('.dialog-stack-collapsed-close')!.click()
    expect(closeSecond).toHaveBeenCalledTimes(1)
    expect(getDialogStackCount()).toBe(1)
    expect(first.dataset.dialogStackState).toBeUndefined()
    expect(first.dataset.dialogStackSide).toBeUndefined()
    expect(first.querySelector('.dialog-stack-collapsed-rail')).toBeNull()
    expect(document.querySelector('.dialog-stack-backdrop.is-visible')).toBeNull()

    removeDialogStackEntry(firstId)
    expect(getDialogStackCount()).toBe(0)
  })

  it.each(['left', 'right'])('keeps the active panel visible while closing the %s rail', (side) => {
    const rail = createPanel('总结设置')
    const active = createPanel('设置')
    const close = vi.fn()
    const railEntry = {
      id: 'rail',
      kind: 'layer' as const,
      getElement: () => rail,
      getTitle: () => '总结设置',
      requestClose: close,
    }
    const activeEntry = { id: 'active', kind: 'layer' as const, getElement: () => active, getTitle: () => '设置' }
    if (side === 'left') pushDialogStackEntry(railEntry)
    pushDialogStackEntry(activeEntry)
    if (side === 'right') {
      pushDialogStackEntry(railEntry)
      activateDialogStackEntry('active')
    }
    const left = side === 'left' ? 86 : 24
    active.getBoundingClientRect = () =>
      active.dataset.dialogStackState ? new DOMRect(left, 50, 814, 700) : new DOMRect(24, 50, 876, 700)
    const frames: Keyframe[][] = []
    active.animate = ((keyframes: Keyframe[]) => {
      frames.push(keyframes)
      return { finished: Promise.resolve(), cancel: vi.fn() } as unknown as Animation
    }) as typeof active.animate

    rail.querySelector<HTMLButtonElement>('.dialog-stack-collapsed-close')!.click()
    expect(close).toHaveBeenCalledOnce()
    expect(getActiveDialogStackId()).toBe('active')
    expect(frames).toHaveLength(0)
    beginLeavingDialogStackEntry('rail')
    expect(rail.dataset.dialogStackSide).toBe(side)
    expect(rail.querySelector('.dialog-stack-collapsed-rail')).not.toBeNull()
    expect(active.classList.contains('is-stack-expanding')).toBe(false)
    expect(frames).toHaveLength(1)
    expect(frames[0]![0]).toMatchObject({ left: left + 'px', width: '814px' })
    expect(frames[0]![1]).toMatchObject({ left: '24px', width: '876px' })
    finishLeavingDialogStackEntry('rail')
    expect(rail.querySelector('.dialog-stack-collapsed-rail')).toBeNull()
    expect(frames).toHaveLength(1)
  })

  it('interrupts a reveal on a fast switch and retracts the active panel toward its own edge', async () => {
    const first = createPanel('编辑设置')
    const second = createPanel('设置')
    const entries = [first, second].map((panel, index) => ({
      id: String(index),
      kind: 'layer' as const,
      getElement: () => panel,
      getTitle: () => panel.querySelector('h2')!.textContent!,
    }))
    entries.forEach(pushDialogStackEntry)
    second.getBoundingClientRect = () => new DOMRect(240, 60, 920, 700)
    const cancel = vi.fn()
    const frames: Keyframe[][] = []
    second.animate = ((keyframes: Keyframe[]) => {
      frames.push(keyframes)
      return { finished: Promise.resolve(), cancel } as unknown as Animation
    }) as typeof second.animate
    const entered = vi.fn()
    const left = vi.fn()
    animateStackedDialogEnter(second, entered)
    activateDialogStackEntry('0')
    expect(cancel).toHaveBeenCalled()
    activateDialogStackEntry('1')
    beginLeavingDialogStackEntry('1')
    expect(animateStackedDialogLeave(second, left)).toBe(true)
    expect(frames.at(-1)![1]!.clipPath).toContain('0 0 0 100%')
    await Promise.resolve()
    expect(entered).not.toHaveBeenCalled()
    expect(left).toHaveBeenCalledTimes(1)
    finishLeavingDialogStackEntry('1')
    expect(first.dataset.dialogStackState).toBeUndefined()
    expect(second.dataset.dialogStackState).toBeUndefined()
  })

  it('animates the previous dialog shrinking right-to-left and the new dialog unfolding right-to-left', () => {
    const first = createPanel('AI 总结')
    const second = createPanel('设置')
    const firstFrames: Keyframe[][] = []
    const secondFrames: Keyframe[][] = []

    first.getBoundingClientRect = () =>
      first.dataset.dialogStackState === 'collapsed' ? new DOMRect(229, 50, 54, 700) : new DOMRect(260, 50, 920, 700)
    second.getBoundingClientRect = () =>
      second.dataset.dialogStackState === 'collapsed' ? new DOMRect(1157, 50, 54, 700) : new DOMRect(291, 50, 920, 700)

    first.animate = ((frames: Keyframe[]) => {
      firstFrames.push(frames)
      return { finished: Promise.resolve(), cancel: vi.fn() } as unknown as Animation
    }) as typeof first.animate
    second.animate = ((frames: Keyframe[]) => {
      secondFrames.push(frames)
      return { finished: Promise.resolve(), cancel: vi.fn() } as unknown as Animation
    }) as typeof second.animate

    const firstId = createDialogStackId('summary')
    const secondId = createDialogStackId('settings')
    pushDialogStackEntry({ id: firstId, kind: 'native', getElement: () => first, getTitle: () => 'AI 总结' })
    const stacked = pushDialogStackEntry({
      id: secondId,
      kind: 'layer',
      getElement: () => second,
      getTitle: () => '设置',
    })
    expect(stacked).toBe(true)

    // Previous dialog shrinks right-to-left from (260, width 920) to (229, width 54)
    expect(firstFrames).toHaveLength(1)
    expect(firstFrames[0]![0]).toMatchObject({ left: '260px', width: '920px' })
    expect(firstFrames[0]![1]).toMatchObject({ left: '229px', width: '54px' })

    // New stacked dialog unfolds from right to left via clip-path inset(0 0 0 100% -> 0%)
    const done = vi.fn()
    expect(animateStackedDialogEnter(second, done)).toBe(true)
    expect(secondFrames).toHaveLength(1)
    expect(String(secondFrames[0]![0]!.clipPath)).toContain('100%')
    expect(String(secondFrames[0]!.at(-1)!.clipPath)).toContain('0%')

    // Clicking back to the 1st spine switches accordion: 1st expands left-to-right, 2nd folds left-to-right onto right edge
    activateDialogStackEntry(firstId)
    expect(firstFrames).toHaveLength(2)
    expect(firstFrames[1]![0]).toMatchObject({ left: '229px', width: '54px' })
    expect(firstFrames[1]![1]).toMatchObject({ left: '260px', width: '920px' })
    expect(secondFrames).toHaveLength(2)
    expect(secondFrames[1]![0]).toMatchObject({ left: '291px', width: '920px' })
    expect(secondFrames[1]![1]).toMatchObject({ left: '1157px', width: '54px' })
  })

  it('hides the shared backdrop as soon as no active dialogs remain and auto-cleans dropped leave callbacks', () => {
    vi.useFakeTimers()
    try {
      const first = createPanel('AI 总结')
      const second = createPanel('设置')
      const firstId = createDialogStackId('summary')
      const secondId = createDialogStackId('settings')
      const firstStackedMode = vi.fn()
      pushDialogStackEntry({
        id: firstId,
        kind: 'native',
        getElement: () => first,
        getTitle: () => 'AI 总结',
        setStackedMode: firstStackedMode,
      })
      pushDialogStackEntry({
        id: secondId,
        kind: 'layer',
        getElement: () => second,
        getTitle: () => '设置',
      })
      expect(document.querySelector('.dialog-stack-backdrop.is-visible')).not.toBeNull()

      // First dialog begins leaving, second stays as a single layer; backdrop should hide immediately.
      beginLeavingDialogStackEntry(secondId)
      // Native dialog still waits for leave completion before re-entering showModal, so backdrop stays until fallback or finish.
      expect(document.querySelector('.dialog-stack-backdrop.is-visible')).not.toBeNull()

      // Now close the remaining native dialog too: zero entries left, backdrop MUST hide immediately even if after-leave is dropped.
      beginLeavingDialogStackEntry(firstId)
      expect(document.querySelector('.dialog-stack-backdrop.is-visible')).toBeNull()

      // Fallback timer cleans up leaving state automatically if finishLeavingDialogStackEntry is never called.
      vi.advanceTimersByTime(800)
      expect(second.dataset.dialogStackState).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
