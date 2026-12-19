// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
})

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  isTauri: () => true,
}))

import DatabaseSettings from '../src/components/DatabaseSettings.vue'
import {
  cloneDatabaseSettings,
  DEFAULT_DATABASE_SETTINGS,
  type DatabaseSettings as DbSettings,
} from '../src/lib/database'

const icloudStatus = {
  supportedPlatform: true,
  icloudAvailable: true,
  defaultDirectory: '/Users/demo/Library/Mobile Documents/com~apple~CloudDocs/WorkReport',
  resolvedDirectory: '/Users/demo/Library/Mobile Documents/com~apple~CloudDocs/WorkReport',
  usingCustomDirectory: false,
  ready: true,
  reason: '',
}

describe('Cloud backup (iCloud / WebDAV) in DatabaseSettings', () => {
  beforeEach(() => {
    invoke.mockReset()
  })

  it('auto-detects existing cloud backup on toggle, shows local/cloud dates, and supports overwrite actions', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'get_sqlite_icloud_status') return icloudStatus
      if (command === 'inspect_cloud_backup')
        return {
          provider: 'icloud',
          ready: true,
          reason: '',
          hasCloudBackup: true,
          cloudFilename: 'workreport-20261122-140000.sqlite',
          cloudModifiedAt: 1_763_791_200_000,
          cloudSize: 40960,
          localModifiedAt: 1_763_792_000_000,
          localCounts: { journals: 3, summaries: 1, history: 6 },
        }
      if (command === 'restore_from_cloud')
        return {
          provider: 'icloud',
          filename: 'workreport-20261122-140000.sqlite',
          counts: { journals: 2, summaries: 1, history: 4 },
        }
      if (command === 'backup_to_cloud')
        return {
          provider: 'icloud',
          filename: 'workreport-20261122-143000.sqlite',
          createdAt: 1_763_793_000_000,
          size: 42000,
          counts: { journals: 3, summaries: 1, history: 6 },
        }
      return undefined
    })

    const wrapper = mount(DatabaseSettings, {
      props: {
        modelValue: cloneDatabaseSettings(DEFAULT_DATABASE_SETTINGS),
        busy: false,
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(wrapper.text()).toContain('云端备份')
    expect(wrapper.text()).toContain('备份方式')
    expect(wrapper.text()).toContain('iCloud')
    expect(wrapper.text()).toContain('WebDAV')
    expect(wrapper.text()).toContain('Dropbox')
    expect(wrapper.text()).toContain('GitHub')

    const toggle = wrapper.get('#database-cloud-toggle')
    await toggle.trigger('click')
    await flushPromises()

    expect(invoke).toHaveBeenCalledWith('inspect_cloud_backup', {
      settings: cloneDatabaseSettings({ ...DEFAULT_DATABASE_SETTINGS, cloudBackupEnabled: true }),
    })

    const dialog = new DOMWrapper(document.body).get('.cloud-sync-dialog')
    const dialogText = dialog.text()
    expect(dialogText).toContain('检测到云端已有备份')
    expect(dialogText).toContain('本地备份日期')
    expect(dialogText).toContain('云端备份日期')
    expect(dialogText).toContain('workreport-20261122-140000.sqlite')
    expect(dialogText).toContain('从云端覆盖本地')
    expect(dialogText).toContain('本地覆盖云端')

    const restoreBtn = dialog.findAll('md-text-button').find((btn) => btn.text().includes('从云端覆盖本地'))!
    await restoreBtn.trigger('click')
    await flushPromises()

    expect(invoke).toHaveBeenCalledWith('restore_from_cloud', {
      settings: cloneDatabaseSettings({ ...DEFAULT_DATABASE_SETTINGS, cloudBackupEnabled: true }),
    })
    expect(wrapper.emitted('restored')).toHaveLength(1)
    const emitted = wrapper.emitted('update:modelValue')!
    expect((emitted.at(-1)![0] as DbSettings).cloudBackupEnabled).toBe(true)

    wrapper.unmount()
  })

  it('auto-uploads local database when cloud has no backup yet, and supports WebDAV fields + local overwrite', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'get_sqlite_icloud_status') return icloudStatus
      if (command === 'inspect_cloud_backup')
        return {
          provider: 'webdav',
          ready: true,
          reason: '',
          hasCloudBackup: false,
          cloudFilename: null,
          cloudModifiedAt: null,
          cloudSize: null,
          localModifiedAt: 1_763_792_000_000,
          localCounts: { journals: 1, summaries: 0, history: 1 },
        }
      if (command === 'backup_to_cloud')
        return {
          provider: 'webdav',
          filename: 'workreport-backup.sqlite',
          createdAt: 1_763_793_000_000,
          size: 16384,
          counts: { journals: 1, summaries: 0, history: 1 },
        }
      return undefined
    })

    const wrapper = mount(DatabaseSettings, {
      props: {
        modelValue: cloneDatabaseSettings({
          ...DEFAULT_DATABASE_SETTINGS,
          cloudBackupProvider: 'webdav',
          webdavUrl: 'https://dav.example.com/dav/WorkReport',
          webdavUsername: 'alice',
          webdavPassword: 'secret',
        }),
        busy: false,
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(wrapper.find('#database-webdav-url').exists()).toBe(true)
    expect(wrapper.find('#database-webdav-username').exists()).toBe(true)
    expect(wrapper.find('#database-webdav-password').exists()).toBe(true)

    await wrapper.get('#database-cloud-toggle').trigger('click')
    await flushPromises()

    expect(invoke).toHaveBeenCalledWith('backup_to_cloud', expect.any(Object))
    const emitted = wrapper.emitted('update:modelValue')!
    expect((emitted.at(-1)![0] as DbSettings).cloudBackupEnabled).toBe(true)
    wrapper.unmount()
  })

  it('supports Dropbox fields and cloud inspection dialog with overwrite option', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'get_sqlite_icloud_status') return icloudStatus
      if (command === 'inspect_cloud_backup')
        return {
          provider: 'dropbox',
          ready: true,
          reason: '',
          hasCloudBackup: true,
          cloudFilename: 'workreport-backup.sqlite',
          cloudModifiedAt: 1_763_791_200_000,
          cloudSize: 32768,
          localModifiedAt: 1_763_792_000_000,
          localCounts: { journals: 2, summaries: 1, history: 3 },
        }
      if (command === 'backup_to_cloud')
        return {
          provider: 'dropbox',
          filename: 'workreport-backup.sqlite',
          createdAt: 1_763_793_000_000,
          size: 32768,
          counts: { journals: 2, summaries: 1, history: 3 },
        }
      return undefined
    })

    const wrapper = mount(DatabaseSettings, {
      props: {
        modelValue: cloneDatabaseSettings({
          ...DEFAULT_DATABASE_SETTINGS,
          cloudBackupProvider: 'dropbox',
          dropboxAccessToken: 'sl.dropbox-token',
          dropboxPath: '/WorkReport',
        }),
        busy: false,
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(wrapper.find('#database-dropbox-token').exists()).toBe(true)
    expect(wrapper.find('#database-dropbox-path').exists()).toBe(true)

    await wrapper.get('#database-cloud-toggle').trigger('click')
    await flushPromises()

    const dialog = new DOMWrapper(document.body).get('.cloud-sync-dialog')
    expect(dialog.text()).toContain('Dropbox 中已存在数据库备份文件')
    const uploadBtn = dialog.findAll('md-filled-button').find((btn) => btn.text().includes('本地覆盖云端'))!
    await uploadBtn.trigger('click')
    await flushPromises()

    expect(invoke).toHaveBeenCalledWith('backup_to_cloud', expect.any(Object))
    wrapper.unmount()
  })

  it('supports GitHub repository fields and uploads snapshot when repo has no backup', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'get_sqlite_icloud_status') return icloudStatus
      if (command === 'inspect_cloud_backup')
        return {
          provider: 'github',
          ready: true,
          reason: '',
          hasCloudBackup: false,
          cloudFilename: null,
          cloudModifiedAt: null,
          cloudSize: null,
          localModifiedAt: 1_763_792_000_000,
          localCounts: { journals: 4, summaries: 2, history: 8 },
        }
      if (command === 'backup_to_cloud')
        return {
          provider: 'github',
          filename: 'workreport-backup.sqlite',
          createdAt: 1_763_793_000_000,
          size: 40960,
          counts: { journals: 4, summaries: 2, history: 8 },
        }
      return undefined
    })

    const wrapper = mount(DatabaseSettings, {
      props: {
        modelValue: cloneDatabaseSettings({
          ...DEFAULT_DATABASE_SETTINGS,
          cloudBackupProvider: 'github',
          githubRepo: 'alice/workreport-backup',
          githubBranch: 'main',
          githubPath: 'workreport-backup.sqlite',
        }),
        busy: false,
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(wrapper.find('#database-github-repo').exists()).toBe(true)
    expect(wrapper.find('#database-github-branch').exists()).toBe(true)
    expect(wrapper.find('#database-github-path').exists()).toBe(true)
    expect(wrapper.find('#database-github-token').exists()).toBe(true)

    await wrapper.get('#database-cloud-toggle').trigger('click')
    await flushPromises()

    expect(invoke).toHaveBeenCalledWith('inspect_cloud_backup', expect.any(Object))
    expect(invoke).toHaveBeenCalledWith('backup_to_cloud', expect.any(Object))
    const emitted = wrapper.emitted('update:modelValue')!
    expect((emitted.at(-1)![0] as DbSettings).cloudBackupEnabled).toBe(true)
    wrapper.unmount()
  })
})
