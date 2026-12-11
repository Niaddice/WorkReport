import { invoke } from '@tauri-apps/api/core'

export type FileFormat = 'md' | 'txt'

export interface AppInfo {
  configDir: string
  installDir: string
  defaultSqlitePath: string
  activeSqlitePath: string
  databaseEngine: 'sqlite'
  databaseError: string | null
}

export interface Entry {
  date: string
  filename: string
  format: FileFormat
}

export interface Preview {
  date: string
  preview: string
}

export interface SearchResultItem {
  kind: 'journal' | 'summary'
  date: string | null
  summaryId?: string | null
  path: string
  title: string
  format: FileFormat | null
  snippet: string
  matchCount: number
}

export interface DailyActivity {
  date: string
  wordCount: number | null
}

export interface Document {
  date: string
  filename: string
  format: FileFormat
  content: string
  revision: string
}

export interface GitReportEntry {
  date: string
  content: string
}

export interface GitAppendResult {
  documents: Document[]
  skippedDates: string[]
  failed: { date: string; error: string }[]
}

export interface ExportAllZipResult {
  journals: number
  summaries: number
  history: number
  path: string
}

/** 旧 Markdown 日报按纯文本兼容读取，正文保持原样。 */
function asText<T extends Entry>(value: T): T {
  return { ...value, format: 'txt', filename: `${value.date}.txt` }
}

export const api = {
  appInfo: () => invoke<AppInfo>('get_app_info'),
  list: () => invoke<Entry[]>('list_entries').then((entries) => entries.map(asText)),
  search: (query: string, limit = 50) => invoke<SearchResultItem[]>('search_records', { query, limit }),
  previews: (dates: string[]) => invoke<Preview[]>('list_previews', { dates }),
  dailyActivity: (dates: string[]) => invoke<DailyActivity[]>('list_daily_activity', { dates }),
  read: (date: string, format: FileFormat = 'txt') => invoke<Document>('read_entry', { date, format }).then(asText),
  create: (date: string, format: FileFormat, content: string) =>
    invoke<Document>('create_entry', { date, format, content }).then(asText),
  save: (date: string, content: string, expectedRevision: string, format: FileFormat = 'txt', automatic = false) =>
    invoke<Document>('save_entry', {
      date,
      content,
      expectedRevision,
      format,
      ...(automatic ? { automatic } : {}),
    }).then(asText),
  checkpointHistory: (date: string, format: FileFormat) => invoke<void>('checkpoint_entry_history', { date, format }),
  appendGitReports: (reports: GitReportEntry[]) => invoke<GitAppendResult>('append_git_reports', { reports }),
  exportFile: (path: string, content: string) => invoke<void>('export_text_file', { path, content }),
  exportAllZip: (path: string, options: { journals?: boolean; summaries?: boolean; history?: boolean } = {}) =>
    invoke<ExportAllZipResult>('export_all_to_zip', {
      path,
      includeJournals: options.journals ?? true,
      includeSummaries: options.summaries ?? true,
      includeHistory: options.history ?? true,
    }),
  copy: (content: string) => invoke<void>('copy_content', { content }),
  clipboardText: () => invoke<string>('read_clipboard_text'),
}
