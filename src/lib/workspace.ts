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

export const api = {
  appInfo: () => invoke<AppInfo>('get_app_info'),
  list: () => invoke<Entry[]>('list_entries'),
  search: (query: string, limit = 50) => invoke<SearchResultItem[]>('search_records', { query, limit }),
  previews: (dates: string[]) => invoke<Preview[]>('list_previews', { dates }),
  dailyActivity: (dates: string[]) => invoke<DailyActivity[]>('list_daily_activity', { dates }),
  read: (date: string, format: FileFormat = 'md') => invoke<Document>('read_entry', { date, format }),
  create: (date: string, format: FileFormat, content: string) =>
    invoke<Document>('create_entry', { date, format, content }),
  save: (date: string, content: string, expectedRevision: string, format: FileFormat = 'md', automatic = false) =>
    invoke<Document>('save_entry', { date, content, expectedRevision, format, ...(automatic ? { automatic } : {}) }),
  checkpointHistory: (date: string, format: FileFormat) => invoke<void>('checkpoint_entry_history', { date, format }),
  appendGitReports: (reports: GitReportEntry[]) => invoke<GitAppendResult>('append_git_reports', { reports }),
  switchFormat: (date: string, from: FileFormat, to: FileFormat, expectedRevision: string) =>
    invoke<Document>('switch_entry_format', { date, from, to, expectedRevision }),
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
