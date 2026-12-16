import { beforeEach, describe, expect, it, vi } from 'vitest'

const { load, save } = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }))
vi.mock('../src/lib/uiPreferences', () => ({ uiPreferencesApi: { load, save } }))

import { useModuleLayout } from '../src/modules/useModuleLayout'
import { layoutGeometry, normalizeUiPreferences } from '../src/modules/layout'

function makeLayout() {
  return useModuleLayout()
}

beforeEach(() => {
  load.mockReset()
  save.mockReset()
  save.mockResolvedValue(undefined)
})

describe('useModuleLayout', () => {
  it('persists all modules closed, reloads the empty layout, and opens a module again', async () => {
    const state = makeLayout()
    state.remove('overview')
    state.remove('calendar')
    state.remove('editor')
    expect(state.items.value).toEqual([])
    expect(state.layout.value).toEqual({ type: 'empty' })
    await vi.waitFor(() => expect(save.mock.calls.at(-1)?.[0].layout).toEqual({ type: 'empty' }))
    const snapshot = save.mock.calls.at(-1)![0]
    load.mockResolvedValue(snapshot)
    const restored = makeLayout()
    await restored.load()
    expect(restored.items.value).toEqual([])
    restored.add('summary')
    expect(restored.items.value).toEqual([{ id: 'summary' }])
    restored.remove('summary')
    expect(restored.layout.value).toEqual({ type: 'empty' })
    restored.reset()
    expect(restored.items.value.map((item) => item.id)).toEqual(['overview', 'calendar', 'editor'])
  })
  it('merges a legacy preview into the journal when loading a layout', async () => {
    load.mockResolvedValue({ layout: { type: 'leaf', id: 'editor-9' } })
    const state = makeLayout()
    await state.load()
    expect(state.items.value.map((item) => item.id)).toEqual(['editor'])
    state.add('editor')
    expect(state.items.value).toHaveLength(1)
    expect(normalizeUiPreferences({ layout: state.layout.value }).layout).toEqual({ type: 'leaf', id: 'editor' })
  })

  it('preserves skin changes on layout updates', async () => {
    const state = makeLayout()
    state.setSkin('nebula-aura')
    expect(state.skin.value).toBe('nebula-aura')
    await vi.waitFor(() => expect(save).toHaveBeenCalled())
  })
  it('persists pixel-aware resizing without changing non-adjacent modules', async () => {
    load.mockResolvedValue({
      layout: {
        type: 'split',
        direction: 'row',
        ratio: 0.3,
        first: { type: 'leaf', id: 'calendar' },
        second: {
          type: 'split',
          direction: 'row',
          ratio: 0.6,
          first: {
            type: 'split',
            direction: 'column',
            ratio: 0.5,
            first: { type: 'leaf', id: 'editor' },
            second: { type: 'leaf', id: 'summary' },
          },
          second: { type: 'leaf', id: 'overview' },
        },
      },
      skin: 'islands-light',
    })
    const state = makeLayout()
    await state.load()
    const far = () => layoutGeometry(state.layout.value, 1000, 900, 3.2).slots.find((slot) => slot.id === 'overview')!
    const before = far()
    state.resize([], 0.6, { width: 1000, height: 900, gap: 3.2 })
    for (const key of ['left', 'top', 'width', 'height'] as const) expect(far()[key]).toBeCloseTo(before[key], 9)
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
    expect(save.mock.calls[0]![0].layout).toEqual(state.layout.value)
    expect(save.mock.calls[0]).toHaveLength(1)
  })
})
