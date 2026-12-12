import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cloneDatabaseSettings,
  databaseApi,
  databaseError,
  DEFAULT_DATABASE_SETTINGS,
  DEFAULT_HISTORY_LIMIT_BYTES,
  MAX_HISTORY_LIMIT_BYTES,
  MIN_HISTORY_LIMIT_BYTES,
  validateDatabaseSettings,
  type DatabaseSettings,
} from '../src/lib/database'

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))

beforeEach(() => {
  invokeMock.mockReset()
})

function activeDatabase(value: Partial<DatabaseSettings> = {}): DatabaseSettings {
  return { ...cloneDatabaseSettings(DEFAULT_DATABASE_SETTINGS), ...value }
}

describe('database configuration', () => {
  it('keeps defaults in install dir and snapshots detached from edits', () => {
    const original = activeDatabase({ cloudBackupEnabled: true, cloudBackupProvider: 'webdav' })
    const copy = cloneDatabaseSettings({
      ...original,
      engine: 'mysql' as unknown as DatabaseSettings['engine'],
      sqlitePath: '/tmp/custom.sqlite',
      unexpectedToken: 'never-send',
    } as DatabaseSettings)
    copy.cloudBackupEnabled = false
    expect(original.cloudBackupEnabled).toBe(true)
    expect(copy.engine).toBe('sqlite')
    expect(copy.sqlitePath).toBe('')
    expect(copy.cloudBackupProvider).toBe('webdav')
    expect(DEFAULT_DATABASE_SETTINGS.enabled).toBe(true)
    expect(DEFAULT_DATABASE_SETTINGS.engine).toBe('sqlite')
    expect(DEFAULT_DATABASE_SETTINGS.sqlitePath).toBe('')
    expect(DEFAULT_DATABASE_SETTINGS.cloudBackupProvider).toBe('icloud')
    expect(copy).not.toHaveProperty('unexpectedToken')
  })

  it('migrates legacy icloudBackupEnabled flag into cloudBackupEnabled', () => {
    const migrated = cloneDatabaseSettings({
      ...DEFAULT_DATABASE_SETTINGS,
      cloudBackupEnabled: undefined,
      icloudBackupEnabled: true,
    } as unknown as DatabaseSettings)
    expect(migrated.cloudBackupEnabled).toBe(true)
  })

  it('ignores the removed legacy default format without changing other database preferences', () => {
    const legacy = { ...DEFAULT_DATABASE_SETTINGS, defaultFormat: 'md', historyLimitBytes: 500 * 1024 * 1024 }
    const normalized = cloneDatabaseSettings(legacy)
    expect(normalized).not.toHaveProperty('defaultFormat')
    expect(DEFAULT_DATABASE_SETTINGS).not.toHaveProperty('defaultFormat')
    expect(normalized.historyLimitBytes).toBe(legacy.historyLimitBytes)
  })

  it('defaults the history limit to 100 MB and clamps custom values between 100 MB and 1 GB', () => {
    expect(DEFAULT_DATABASE_SETTINGS.historyLimitBytes).toBe(100 * 1024 * 1024)
    expect(DEFAULT_DATABASE_SETTINGS.historyLimitBytes).toBe(DEFAULT_HISTORY_LIMIT_BYTES)
    expect(
      cloneDatabaseSettings({ ...DEFAULT_DATABASE_SETTINGS, historyLimitBytes: 32 * 1024 * 1024 }).historyLimitBytes,
    ).toBe(MIN_HISTORY_LIMIT_BYTES)
    expect(
      cloneDatabaseSettings({ ...DEFAULT_DATABASE_SETTINGS, historyLimitBytes: 500 * 1024 * 1024 * 1024 })
        .historyLimitBytes,
    ).toBe(MAX_HISTORY_LIMIT_BYTES)
    expect(
      cloneDatabaseSettings({ ...DEFAULT_DATABASE_SETTINGS, historyLimitBytes: Number.NaN }).historyLimitBytes,
    ).toBe(DEFAULT_HISTORY_LIMIT_BYTES)
  })

  it('validates sqlite engine and WebDAV settings without invoking the backend', () => {
    expect(validateDatabaseSettings(activeDatabase())).toBe('')
    expect(
      validateDatabaseSettings(
        activeDatabase({
          cloudBackupEnabled: true,
          cloudBackupProvider: 'webdav',
          webdavUrl: 'https://dav.example.com/dav/WorkReport',
        }),
      ),
    ).toBe('')
    expect(
      validateDatabaseSettings(
        activeDatabase({
          cloudBackupEnabled: true,
          cloudBackupProvider: 'webdav',
          webdavUrl: '',
        }),
      ),
    ).not.toBe('')
    expect(
      validateDatabaseSettings(
        activeDatabase({
          cloudBackupProvider: 'webdav',
          webdavUrl: 'https://user:pass@dav.example.com/WorkReport',
        }),
      ),
    ).not.toBe('')
    expect(
      validateDatabaseSettings(activeDatabase({ engine: 'mysql' as unknown as DatabaseSettings['engine'] })),
    ).not.toBe('')
    expect(
      validateDatabaseSettings(
        activeDatabase({
          cloudBackupEnabled: true,
          cloudBackupProvider: 'dropbox',
          dropboxAccessToken: 'sl.test-token',
          dropboxPath: '/WorkReport',
        }),
      ),
    ).toBe('')
    expect(
      validateDatabaseSettings(
        activeDatabase({
          cloudBackupEnabled: true,
          cloudBackupProvider: 'dropbox',
          dropboxAccessToken: '',
        }),
      ),
    ).not.toBe('')
    expect(
      validateDatabaseSettings(
        activeDatabase({
          cloudBackupEnabled: true,
          cloudBackupProvider: 'github',
          githubRepo: 'https://github.com/alice/workreport-backup.git',
          githubBranch: 'main',
          githubPath: 'workreport-backup.sqlite',
        }),
      ),
    ).toBe('')
    expect(
      validateDatabaseSettings(
        activeDatabase({
          cloudBackupEnabled: true,
          cloudBackupProvider: 'github',
          githubRepo: '',
        }),
      ),
    ).not.toBe('')
    expect(
      validateDatabaseSettings(
        activeDatabase({
          cloudBackupProvider: 'github',
          githubRepo: 'https://gitlab.com/alice/repo',
        }),
      ),
    ).not.toBe('')
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('formats error values cleanly', () => {
    expect(databaseError(new Error('SQLite 文件不可写'))).toContain('SQLite 文件不可写')
  })
})

describe('database command boundaries', () => {
  it('loads the database configuration', async () => {
    const settings = activeDatabase()
    invokeMock.mockResolvedValueOnce(settings)
    expect(await databaseApi.load()).toBe(settings)
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith('load_database_settings')
  })

  it('clamps iCloud retention defaults cleanly', () => {
    expect(DEFAULT_DATABASE_SETTINGS.cloudBackupEnabled).toBe(false)
    expect(DEFAULT_DATABASE_SETTINGS.icloudRetentionCount).toBe(10)
    expect(cloneDatabaseSettings({ ...DEFAULT_DATABASE_SETTINGS, icloudRetentionCount: 0 }).icloudRetentionCount).toBe(
      10,
    )
    expect(
      cloneDatabaseSettings({ ...DEFAULT_DATABASE_SETTINGS, icloudRetentionCount: 999 }).icloudRetentionCount,
    ).toBe(50)
  })

  it('invokes cloud backup inspect, backup, and restore commands cleanly', async () => {
    const draft = activeDatabase({
      cloudBackupEnabled: true,
      cloudBackupProvider: 'webdav',
      webdavUrl: 'https://dav.example.com/WorkReport',
      webdavUsername: 'alice',
      webdavPassword: 'secret',
    })
    invokeMock.mockResolvedValue({})
    await databaseApi.icloudStatus(draft)
    await databaseApi.inspectCloudBackup(draft)
    await databaseApi.backupToCloud(draft)
    await databaseApi.restoreFromCloud(draft)

    expect(invokeMock).toHaveBeenNthCalledWith(1, 'get_sqlite_icloud_status', {
      settings: cloneDatabaseSettings(draft),
    })
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'inspect_cloud_backup', {
      settings: cloneDatabaseSettings(draft),
    })
    expect(invokeMock).toHaveBeenNthCalledWith(3, 'backup_to_cloud', {
      settings: cloneDatabaseSettings(draft),
    })
    expect(invokeMock).toHaveBeenNthCalledWith(4, 'restore_from_cloud', {
      settings: cloneDatabaseSettings(draft),
    })
  })

  it('invokes legacy workspace inspect and import commands cleanly', async () => {
    invokeMock.mockResolvedValue({})
    await databaseApi.inspectLegacyWorkspace('/Users/demo/old-workreport')
    await databaseApi.importLegacyWorkspace('/Users/demo/old-workreport', {
      includeJournals: true,
      includeSummaries: true,
      includeHistory: false,
      overwriteExisting: true,
    })

    expect(invokeMock).toHaveBeenNthCalledWith(1, 'inspect_legacy_workspace', {
      path: '/Users/demo/old-workreport',
    })
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'import_legacy_workspace', {
      path: '/Users/demo/old-workreport',
      options: {
        includeJournals: true,
        includeSummaries: true,
        includeHistory: false,
        overwriteExisting: true,
      },
    })
  })
})
