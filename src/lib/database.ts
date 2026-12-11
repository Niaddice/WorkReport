import { invoke } from '@tauri-apps/api/core'

export type DatabaseEngine = 'sqlite'
export type CloudBackupProvider = 'icloud' | 'webdav' | 'dropbox' | 'github'

export const DEFAULT_DROPBOX_PATH = '/WorkReport'
export const DEFAULT_GITHUB_BRANCH = 'main'
export const DEFAULT_GITHUB_PATH = 'workreport-backup.sqlite'

/** 历史总结存储上限的可配置范围：100 MB – 1 GB，滑块步进 100 MB，默认 100 MB。 */
export const MIN_HISTORY_LIMIT_BYTES = 100 * 1024 * 1024
export const MAX_HISTORY_LIMIT_BYTES = 1024 * 1024 * 1024
export const DEFAULT_HISTORY_LIMIT_BYTES = 100 * 1024 * 1024
export const HISTORY_LIMIT_STEP_BYTES = 100 * 1024 * 1024
export const MIN_ICLOUD_RETENTION = 1
export const MAX_ICLOUD_RETENTION = 50
export const DEFAULT_ICLOUD_RETENTION = 10

export function clampHistoryLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_HISTORY_LIMIT_BYTES
  return Math.min(MAX_HISTORY_LIMIT_BYTES, Math.max(MIN_HISTORY_LIMIT_BYTES, Math.round(value)))
}

export function bytesToHistoryLimitStep(bytes: number): number {
  const clamped = clampHistoryLimit(bytes)
  if (clamped >= MAX_HISTORY_LIMIT_BYTES) return 10
  return Math.min(9, Math.max(1, Math.round(clamped / HISTORY_LIMIT_STEP_BYTES)))
}

export function historyLimitStepToBytes(step: number): number {
  if (!Number.isFinite(step) || step <= 1) return MIN_HISTORY_LIMIT_BYTES
  if (step >= 10) return MAX_HISTORY_LIMIT_BYTES
  return Math.round(step) * HISTORY_LIMIT_STEP_BYTES
}

export function formatHistoryLimitBytes(bytes: number): string {
  const clamped = clampHistoryLimit(bytes)
  if (clamped >= MAX_HISTORY_LIMIT_BYTES) return '1 GB'
  return `${Math.round(clamped / (1024 * 1024))} MB`
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  const mb = 1024 * 1024
  const gb = 1024 * mb
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GB`
  if (bytes >= mb) return `${(bytes / mb).toFixed(bytes >= 10 * mb ? 1 : 2)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

export function clampIcloudRetention(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return DEFAULT_ICLOUD_RETENTION
  return Math.min(MAX_ICLOUD_RETENTION, Math.max(MIN_ICLOUD_RETENTION, Math.round(value)))
}

export interface DatabaseSettings {
  enabled: boolean
  engine: DatabaseEngine
  sqlitePath: string
  /** 历史版本最大占用空间；超出后从最旧的一天开始清理。 */
  historyLimitBytes: number
  /** 是否开启云端自动备份。 */
  cloudBackupEnabled: boolean
  /** 云端备份方式：iCloud、WebDAV、Dropbox 或 GitHub。 */
  cloudBackupProvider: CloudBackupProvider
  /** 自定义 iCloud 备份目录，留空使用系统默认 iCloud Drive 目录。 */
  icloudBackupDirectory: string
  /** iCloud 备份保留份数。 */
  icloudRetentionCount: number
  /** WebDAV 服务器地址。 */
  webdavUrl: string
  /** WebDAV 用户名。 */
  webdavUsername: string
  /** WebDAV 密码 / 应用专用密码。 */
  webdavPassword: string
  /** Dropbox 访问令牌。 */
  dropboxAccessToken: string
  /** Dropbox 备份目录（默认 /WorkReport）。 */
  dropboxPath: string
  /** GitHub 备份仓库（owner/repo）。 */
  githubRepo: string
  /** GitHub 备份分支（默认 main）。 */
  githubBranch: string
  /** GitHub 仓库内备份文件路径。 */
  githubPath: string
  /** GitHub 访问令牌（留空时回退使用已登录 GitHub 凭据）。 */
  githubToken: string
}

export interface DatabaseCounts {
  journals: number
  summaries: number
  history: number
}

export interface DatabaseConnectionResult {
  message: string
  counts: DatabaseCounts
}

export interface ICloudStatus {
  supportedPlatform: boolean
  icloudAvailable: boolean
  defaultDirectory: string
  resolvedDirectory: string
  usingCustomDirectory: boolean
  ready: boolean
  reason: string
}

export interface ICloudBackupEntry {
  filename: string
  path: string
  createdAt: number
  size: number
}

export interface ICloudBackupResult {
  entry: ICloudBackupEntry
  counts: DatabaseCounts
  prunedCount: number
}

export interface ICloudRestoreResult {
  filename: string
  counts: DatabaseCounts
}

export interface CloudBackupProbe {
  provider: CloudBackupProvider
  ready: boolean
  reason: string
  hasCloudBackup: boolean
  cloudFilename: string | null
  cloudModifiedAt: number | null
  cloudSize: number | null
  localModifiedAt: number | null
  localCounts: DatabaseCounts
}

export interface CloudBackupResult {
  provider: CloudBackupProvider
  filename: string
  createdAt: number
  size: number
  counts: DatabaseCounts
}

export interface CloudRestoreResult {
  provider: CloudBackupProvider
  filename: string
  counts: DatabaseCounts
}

export interface LegacyWorkspacePreview {
  sourcePath: string
  journalsFound: number
  journalsNew: number
  journalsConflicting: number
  journalsIdentical: number
  summariesFound: number
  summariesNew: number
  summariesExisting: number
  historyFound: number
  historyNew: number
  historyExisting: number
  hasLegacySqlite: boolean
  warnings: string[]
}

export interface LegacyImportOptions {
  includeJournals: boolean
  includeSummaries: boolean
  includeHistory: boolean
  overwriteExisting: boolean
}

export interface LegacyImportResult {
  sourcePath: string
  journalsImported: number
  journalsOverwritten: number
  journalsSkipped: number
  summariesImported: number
  summariesSkipped: number
  historyImported: number
  historySkipped: number
}

export const DEFAULT_DATABASE_SETTINGS: DatabaseSettings = {
  enabled: true,
  engine: 'sqlite',
  sqlitePath: '',
  historyLimitBytes: DEFAULT_HISTORY_LIMIT_BYTES,
  cloudBackupEnabled: false,
  cloudBackupProvider: 'icloud',
  icloudBackupDirectory: '',
  icloudRetentionCount: DEFAULT_ICLOUD_RETENTION,
  webdavUrl: '',
  webdavUsername: '',
  webdavPassword: '',
  dropboxAccessToken: '',
  dropboxPath: DEFAULT_DROPBOX_PATH,
  githubRepo: '',
  githubBranch: DEFAULT_GITHUB_BRANCH,
  githubPath: DEFAULT_GITHUB_PATH,
  githubToken: '',
}

function normalizeProvider(value: unknown): CloudBackupProvider {
  if (value === 'webdav' || value === 'dropbox' || value === 'github') return value
  return 'icloud'
}

export function cloneDatabaseSettings(settings: DatabaseSettings): DatabaseSettings {
  const legacy = settings as DatabaseSettings & { icloudBackupEnabled?: boolean }
  return {
    enabled: true,
    engine: 'sqlite',
    sqlitePath: '',
    historyLimitBytes: clampHistoryLimit(settings.historyLimitBytes),
    cloudBackupEnabled: Boolean(settings.cloudBackupEnabled ?? legacy.icloudBackupEnabled),
    cloudBackupProvider: normalizeProvider(settings.cloudBackupProvider),
    icloudBackupDirectory: '',
    icloudRetentionCount: clampIcloudRetention(settings.icloudRetentionCount),
    webdavUrl: settings.webdavUrl ?? '',
    webdavUsername: settings.webdavUsername ?? '',
    webdavPassword: settings.webdavPassword ?? '',
    dropboxAccessToken: settings.dropboxAccessToken ?? '',
    dropboxPath: settings.dropboxPath ?? DEFAULT_DROPBOX_PATH,
    githubRepo: settings.githubRepo ?? '',
    githubBranch: settings.githubBranch ?? DEFAULT_GITHUB_BRANCH,
    githubPath: settings.githubPath ?? DEFAULT_GITHUB_PATH,
    githubToken: settings.githubToken ?? '',
  }
}

export function validateWebdavUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return '请填写有效的 WebDAV 服务器地址。'
  if (trimmed.length > 2048 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return 'WebDAV 地址过长或包含无效字符。'
  }
  try {
    const parsed = new URL(trimmed)
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
      return 'WebDAV 地址须为有效的 HTTP 或 HTTPS URL。'
    }
    if (parsed.username || parsed.password) {
      return 'WebDAV 地址中请勿包含账号密码，请填写在用户名与密码栏中。'
    }
  } catch {
    return '请填写完整的 WebDAV 地址，例如 https://dav.example.com/dav/WorkReport。'
  }
  return ''
}

export function validateDropboxPath(value: string): string {
  const trimmed = value.trim()
  if (!trimmed || trimmed === '/') return ''
  if (trimmed.length > 512 || /[\x00-\x1f\x7f\\]/.test(trimmed)) {
    return 'Dropbox 备份目录过长或包含无效字符。'
  }
  const normalized = trimmed.replace(/^\/+|\/+$/g, '')
  if (normalized.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
    return 'Dropbox 备份目录不能包含连续斜杠、. 或 ..。'
  }
  return ''
}

export function validateGithubRepo(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return '请填写 GitHub 备份仓库，例如 owner/repo。'
  if (trimmed.length > 512 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return 'GitHub 仓库格式过长或包含无效字符。'
  }
  let slug: string
  if (trimmed.startsWith('git@github.com:')) {
    slug = trimmed
      .slice('git@github.com:'.length)
      .replace(/\.git$/, '')
      .replace(/^\/+|\/+$/g, '')
  } else if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.hostname.toLowerCase() !== 'github.com') {
        return '当前仅支持 github.com 仓库作为云端备份目标。'
      }
      slug = parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
    } catch {
      return '请填写有效的 GitHub 仓库（如 owner/repo 或仓库 URL）。'
    }
  } else {
    slug = trimmed.replace(/\.git$/, '').replace(/^\/+|\/+$/g, '')
  }
  const parts = slug.split('/')
  const validPart = (s: string) =>
    s.length > 0 && s !== '.' && s !== '..' && s.length <= 100 && /^[A-Za-z0-9_.-]+$/.test(s)
  if (parts.length !== 2 || !validPart(parts[0]!) || !validPart(parts[1]!)) {
    return 'GitHub 仓库须为 owner/repo 格式，例如 alice/workreport-backup。'
  }
  return ''
}

export function validateGithubPath(value: string): string {
  const trimmed = value.trim().replace(/^\/+/, '')
  if (!trimmed) return ''
  if (trimmed.length > 512 || /[\x00-\x1f\x7f\\]/.test(trimmed)) {
    return 'GitHub 备份文件路径过长或包含无效字符。'
  }
  const clean = trimmed.replace(/\/+$/, '')
  if (clean && clean.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
    return 'GitHub 备份文件路径不能包含连续斜杠、. 或 ..。'
  }
  return ''
}

/** Validate drafts without connecting or writing anything. The backend validates again. */
export function validateDatabaseSettings(settings: DatabaseSettings): string {
  if (settings.engine !== 'sqlite') return '当前仅支持本地 SQLite 数据库。'
  if (settings.cloudBackupProvider === 'webdav') {
    const trimmedUrl = settings.webdavUrl.trim()
    if (settings.cloudBackupEnabled || trimmedUrl) {
      const urlErr = validateWebdavUrl(settings.webdavUrl)
      if (urlErr) return urlErr
    }
    if (/[\x00-\x1f\x7f]/.test(settings.webdavUsername) || settings.webdavUsername.length > 256) {
      return 'WebDAV 用户名过长或包含无效字符。'
    }
    if (settings.webdavPassword.includes('\0') || settings.webdavPassword.length > 512) {
      return 'WebDAV 密码过长或包含无效字符。'
    }
  } else if (settings.cloudBackupProvider === 'dropbox') {
    const token = settings.dropboxAccessToken.trim()
    if (settings.cloudBackupEnabled && !token) {
      return '开启 Dropbox 云端备份前请填写有效的 Access Token。'
    }
    if (/[\x00-\x1f\x7f\s]/.test(token) || token.length > 2048) {
      return 'Dropbox Access Token 格式无效或过长。'
    }
    const pathErr = validateDropboxPath(settings.dropboxPath)
    if (pathErr) return pathErr
  } else if (settings.cloudBackupProvider === 'github') {
    const repo = settings.githubRepo.trim()
    if (settings.cloudBackupEnabled || repo) {
      const repoErr = validateGithubRepo(settings.githubRepo)
      if (repoErr) return repoErr
    }
    const branch = settings.githubBranch.trim()
    if (
      branch &&
      (branch.length > 256 ||
        /[\x00-\x1f\x7f\s\\]/.test(branch) ||
        branch.startsWith('/') ||
        branch.endsWith('/') ||
        branch.includes('..'))
    ) {
      return 'GitHub 分支名称无效。'
    }
    const pathErr = validateGithubPath(settings.githubPath)
    if (pathErr) return pathErr
    const token = settings.githubToken.trim()
    if (/[\x00-\x1f\x7f\s]/.test(token) || token.length > 1024) {
      return 'GitHub Token 格式无效或过长。'
    }
  }
  return ''
}

export function databaseError(cause: unknown): string {
  return String(cause)
}

export const databaseApi = {
  load: () => invoke<DatabaseSettings>('load_database_settings'),
  counts: () => invoke<DatabaseCounts>('get_database_counts'),
  icloudStatus: (settings?: DatabaseSettings) =>
    invoke<ICloudStatus>('get_sqlite_icloud_status', settings ? { settings: cloneDatabaseSettings(settings) } : {}),
  inspectCloudBackup: (settings?: DatabaseSettings) =>
    invoke<CloudBackupProbe>('inspect_cloud_backup', settings ? { settings: cloneDatabaseSettings(settings) } : {}),
  backupToCloud: (settings?: DatabaseSettings) =>
    invoke<CloudBackupResult>('backup_to_cloud', settings ? { settings: cloneDatabaseSettings(settings) } : {}),
  restoreFromCloud: (settings?: DatabaseSettings) =>
    invoke<CloudRestoreResult>('restore_from_cloud', settings ? { settings: cloneDatabaseSettings(settings) } : {}),
  inspectLegacyWorkspace: (path: string) => invoke<LegacyWorkspacePreview>('inspect_legacy_workspace', { path }),
  importLegacyWorkspace: (path: string, options: LegacyImportOptions) =>
    invoke<LegacyImportResult>('import_legacy_workspace', { path, options }),
}
