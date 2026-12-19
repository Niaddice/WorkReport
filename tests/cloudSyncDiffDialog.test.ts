// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import CloudSyncDiffDialog from '../src/components/CloudSyncDiffDialog.vue'
import type { CloudSyncComparison } from '../src/lib/database'

const wrappers: VueWrapper[] = []

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
})

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})

function sampleComparison(overrides: Partial<CloudSyncComparison> = {}): CloudSyncComparison {
  return {
    enabled: true,
    provider: 'icloud',
    ready: true,
    reason: '',
    hasCloudBackup: true,
    inSync: false,
    cloudFilename: 'workreport-backup.sqlite',
    cloudModifiedAt: 1_766_000_000_000,
    localModifiedAt: 1_766_010_000_000,
    localCounts: { journals: 3, summaries: 1, history: 2 },
    cloudCounts: { journals: 2, summaries: 1, history: 2 },
    diffCount: 3,
    diffs: [
      {
        id: 'journal:20261219',
        category: 'journal',
        status: 'localOnly',
        key: '20261219',
        title: '2026-12-19 日报',
        summary: '仅本地存在（14 字）',
        localUpdatedAt: 1_766_010_000_000,
        cloudUpdatedAt: null,
        localContent: '1、完成云端同步版本比对功能。',
        cloudContent: null,
      },
      {
        id: 'journal:20261218',
        category: 'journal',
        status: 'modified',
        key: '20261218',
        title: '2026-12-18 日报',
        summary: '本地 18 字 · 云端 12 字',
        localUpdatedAt: 1_766_008_000_000,
        cloudUpdatedAt: 1_766_000_000_000,
        localContent: '1、修复接口超时\n2、补充单元测试',
        cloudContent: '1、修复接口超时',
      },
      {
        id: 'settings:ai',
        category: 'settings',
        status: 'modified',
        key: 'ai',
        title: 'AI 设置',
        summary: '本地与云端配置不一致',
        localUpdatedAt: null,
        cloudUpdatedAt: null,
        localContent: '{"summaryPrompt": "本地提示词"}',
        cloudContent: '{"summaryPrompt": "云端提示词"}',
      },
    ],
    ...overrides,
  }
}

function setup(
  comparison: CloudSyncComparison = sampleComparison(),
  overrides: Partial<{ visible: boolean; syncingAction: '' | 'restore' | 'upload' }> = {},
) {
  const wrapper = mount(CloudSyncDiffDialog, {
    attachTo: document.body,
    props: {
      visible: true,
      comparison,
      syncingAction: '',
      ...overrides,
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

describe('CloudSyncDiffDialog', () => {
  it('displays total diff count, lets users inspect concrete diff items and switch diff views', async () => {
    setup()
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#cloud-sync-diff-dialog')!
    expect(dialog).not.toBeNull()
    expect(dialog.open).toBe(true)
    expect(dialog.querySelector('.cloud-diff-count-badge')?.textContent).toContain('共 3 处不一致')
    expect(dialog.textContent).toContain('本地版本')
    expect(dialog.textContent).toContain('云端版本（iCloud）')

    // First item (localOnly) is selected by default
    expect(dialog.querySelector('.cloud-diff-detail')?.textContent).toContain('2026-12-19 日报')
    expect(dialog.querySelector('.cloud-diff-detail')?.textContent).toContain('1、完成云端同步版本比对功能。')

    // Clicking the modified journal shows line diff between cloud and local
    dialog.querySelector<HTMLButtonElement>('[data-diff-id="journal:20261218"]')!.click()
    await flushPromises()
    expect(dialog.querySelector('.cloud-diff-lines-pane')).not.toBeNull()
    expect(dialog.querySelector('.cloud-diff-line.diff-add')?.textContent).toContain('2、补充单元测试')

    // Switch to split view
    const splitTab = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.cloud-diff-view-tabs button')).find(
      (btn) => btn.textContent?.includes('本地与云端'),
    )!
    splitTab.click()
    await flushPromises()
    expect(dialog.querySelectorAll('.cloud-diff-side-card')).toHaveLength(2)

    // Filter by settings category
    const settingsFilter = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.cloud-diff-filter-pill')).find(
      (btn) => btn.textContent?.includes('应用设置'),
    )!
    settingsFilter.click()
    await flushPromises()
    expect(dialog.querySelectorAll('.cloud-diff-item')).toHaveLength(1)
    expect(dialog.querySelector('.cloud-diff-detail')?.textContent).toContain('AI 设置')
  })

  it('requires secondary confirmation popover before cloud-overwrite-local or local-overwrite-cloud', async () => {
    const wrapper = setup()
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#cloud-sync-diff-dialog')!

    // Click "云端覆盖本地" -> opens secondary confirm popover, does NOT emit restore yet
    dialog.querySelector<HTMLElement>('.cloud-diff-restore-button')!.click()
    await flushPromises()
    expect(wrapper.emitted('restore')).toBeUndefined()
    let popover = dialog.querySelector<HTMLElement>('.summary-close-popover')
    expect(popover).not.toBeNull()
    expect(popover!.textContent).toContain('确认用云端覆盖本地')
    expect(popover!.textContent).toContain('3 处')

    // Cancelling popover does not emit restore
    popover!.querySelector<HTMLButtonElement>('.summary-close-confirm-cancel')!.click()
    await flushPromises()
    expect(dialog.querySelector('.summary-close-popover')).toBeNull()
    expect(wrapper.emitted('restore')).toBeUndefined()

    // Confirming restore emits restore
    dialog.querySelector<HTMLElement>('.cloud-diff-restore-button')!.click()
    await flushPromises()
    dialog.querySelector<HTMLButtonElement>('.summary-close-confirm-ok')!.click()
    await flushPromises()
    expect(wrapper.emitted('restore')).toHaveLength(1)

    // Click "本地覆盖云端" -> opens secondary confirm popover; Esc dismisses popover only
    dialog.querySelector<HTMLElement>('.cloud-diff-upload-button')!.click()
    await flushPromises()
    expect(wrapper.emitted('upload')).toBeUndefined()
    popover = dialog.querySelector<HTMLElement>('.summary-close-popover')
    expect(popover!.textContent).toContain('确认用本地覆盖云端')

    dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    await flushPromises()
    expect(dialog.querySelector('.summary-close-popover')).toBeNull()
    expect(wrapper.emitted('close')).toBeUndefined()

    // Confirming upload emits upload
    dialog.querySelector<HTMLElement>('.cloud-diff-upload-button')!.click()
    await flushPromises()
    dialog.querySelector<HTMLButtonElement>('.summary-close-confirm-ok')!.click()
    await flushPromises()
    expect(wrapper.emitted('upload')).toHaveLength(1)
  })

  it('disables cloud-overwrite-local when cloud has no backup file yet', async () => {
    const wrapper = setup(
      sampleComparison({
        hasCloudBackup: false,
        cloudFilename: null,
        cloudModifiedAt: null,
        cloudCounts: null,
        diffCount: 1,
        diffs: [sampleComparison().diffs[0]!],
      }),
    )
    await flushPromises()

    const dialog = document.querySelector<HTMLDialogElement>('#cloud-sync-diff-dialog')!
    const restoreBtn = dialog.querySelector<HTMLElement>('.cloud-diff-restore-button')!
    expect(restoreBtn.hasAttribute('disabled')).toBe(true)
    restoreBtn.click()
    await flushPromises()
    expect(dialog.querySelector('.summary-close-popover')).toBeNull()
    expect(wrapper.emitted('restore')).toBeUndefined()
  })
})
