use chrono::NaiveDate;
use crate::database::{
    self, now_millis, CloudProvider, Database, DatabaseCounts, Engine, HistoryVersion,
    JournalRecord, Settings as DatabaseSettings, SummaryRecord, AUTO_HISTORY_INTERVAL_MILLIS,
};
use crate::icloud_backup::{self, ICloudBackupResult, ICloudRestoreResult};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tempfile::NamedTempFile;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const AUTO_ICLOUD_BACKUP_INTERVAL_MILLIS: u64 = 30 * 60 * 1000;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExportAllZipResult {
    pub journals: usize,
    pub summaries: usize,
    pub history: usize,
    pub path: String,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    #[default]
    Md,
    Txt,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Md => "md",
            Self::Txt => "txt",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub config_dir: String,
    pub install_dir: String,
    pub default_sqlite_path: String,
    pub active_sqlite_path: String,
    pub database_engine: Engine,
    pub database_error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub date: String,
    pub filename: String,
    pub format: Format,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub date: String,
    pub preview: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultItem {
    pub kind: &'static str,
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary_id: Option<String>,
    pub path: String,
    pub title: String,
    pub format: Option<Format>,
    pub snippet: String,
    pub match_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyActivity {
    pub date: String,
    pub word_count: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub date: String,
    pub filename: String,
    pub format: Format,
    pub content: String,
    pub revision: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitReportAppend {
    pub date: String,
    pub content: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitReportAppendFailure {
    pub date: String,
    pub error: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitReportAppendResult {
    pub documents: Vec<Document>,
    pub skipped_dates: Vec<String>,
    pub failed: Vec<GitReportAppendFailure>,
}

pub struct AppStore {
    config_dir: PathBuf,
    install_dir: PathBuf,
    database_settings: DatabaseSettings,
    database_pool: Option<Database>,
    database_error: Option<String>,
    last_auto_icloud_backup_ms: AtomicU64,
    summary_index_cache: Mutex<Option<Vec<database::SummaryIndexEntry>>>,
}

fn valid_date(date: &str) -> Result<NaiveDate, String> {
    if date.len() != 8 || !date.bytes().all(|b| b.is_ascii_digit()) {
        return Err("日报日期必须为 yyyymmdd 格式".into());
    }
    NaiveDate::parse_from_str(date, "%Y%m%d").map_err(|_| "日报日期无效".into())
}

fn word_count(content: &str) -> usize {
    content
        .chars()
        .filter(|c| (!c.is_whitespace() || *c == '\u{0085}') && *c != '\u{feff}')
        .map(char::len_utf16)
        .sum()
}

fn preview_text(content: &str) -> String {
    content
        .lines()
        .map(|line| line.trim().trim_start_matches(['#', '-', '*', ' ', '>']))
        .find(|line| !line.is_empty() && !line.ends_with("日报"))
        .unwrap_or("还没有内容")
        .chars()
        .take(80)
        .collect()
}

fn count_occurrences(haystack_lower: &str, needle_lower: &str) -> usize {
    if needle_lower.is_empty() {
        return 0;
    }
    haystack_lower.matches(needle_lower).count()
}

fn build_search_snippet(content: &str, terms: &[String]) -> String {
    for raw_line in content.lines() {
        let cleaned = raw_line.trim();
        if cleaned.is_empty() {
            continue;
        }
        let lower_chars: Vec<char> = cleaned.chars().flat_map(char::to_lowercase).collect();
        let orig_chars: Vec<char> = cleaned.chars().collect();
        if lower_chars.len() == orig_chars.len() {
            let lower_str: String = lower_chars.iter().collect();
            if let Some(term) = terms.iter().find(|t| lower_str.contains(t.as_str())) {
                if let Some(byte_idx) = lower_str.find(term.as_str()) {
                    let char_idx = lower_str[..byte_idx].chars().count();
                    let term_chars = term.chars().count();
                    let start = char_idx.saturating_sub(24);
                    let end = (char_idx + term_chars + 56).min(orig_chars.len());
                    let mut snippet = String::new();
                    if start > 0 {
                        snippet.push('…');
                    }
                    snippet.extend(&orig_chars[start..end]);
                    if end < orig_chars.len() {
                        snippet.push('…');
                    }
                    return snippet;
                }
            }
        } else {
            let lower = cleaned.to_lowercase();
            if terms.iter().any(|t| lower.contains(t.as_str())) {
                let mut snippet: String = orig_chars.iter().take(80).collect();
                if orig_chars.len() > 80 {
                    snippet.push('…');
                }
                return snippet;
            }
        }
    }
    preview_text(content)
}

fn default_filename(date: &str) -> String {
    format!("{date}.txt")
}

fn document_from_record(record: JournalRecord) -> Document {
    Document {
        filename: default_filename(&record.date),
        date: record.date,
        format: Format::Txt,
        content: record.content,
        revision: record.revision,
    }
}

pub fn load_or_init_settings(config_dir: &Path) -> Result<crate::settings::StoredSettings, String> {
    let path = config_dir.join(crate::settings::FILE_NAME);
    if let Some(mut stored) = crate::settings::load(&path)? {
        stored.database.enabled = true;
        return Ok(stored);
    }
    let stored = crate::settings::StoredSettings {
        appearance: crate::appearance::load(config_dir).unwrap_or_default(),
        ai: crate::ai::load(config_dir).unwrap_or_default(),
        excel: crate::excel::Settings::default(),
        database: DatabaseSettings::default(),
        git: crate::git::Settings::default(),
        ui: None,
    };
    Ok(stored)
}

pub fn write_exported_file(path: &Path, content: &str) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("导出路径必须为绝对路径".into());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "无法确定导出文件所在目录".to_string())?;
    let file_name = path
        .file_name()
        .ok_or_else(|| "导出文件名无效".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建导出目录：{error}"))?;
    let canonical_parent =
        fs::canonicalize(parent).map_err(|error| format!("无法访问导出目录：{error}"))?;
    let target = canonical_parent.join(file_name);
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err("导出目标不能是符号链接".into());
        }
        if meta.is_dir() {
            return Err("导出目标是一个目录，请重新选择文件名".into());
        }
    }
    let mut temp = NamedTempFile::new_in(&canonical_parent)
        .map_err(|error| format!("无法创建导出临时文件：{error}"))?;
    temp.write_all(content.as_bytes())
        .map_err(|error| format!("无法写入导出文件：{error}"))?;
    temp.as_file()
        .sync_all()
        .map_err(|error| format!("无法同步导出文件：{error}"))?;
    temp.persist(&target)
        .map_err(|error| format!("无法保存导出文件：{}", error.error))?;
    Ok(())
}

pub fn merge_db_settings_with_connection(
    mut db_settings: crate::settings::StoredSettings,
    active_conn: &DatabaseSettings,
) -> crate::settings::StoredSettings {
    let mut merged_db = active_conn.clone();
    merged_db.enabled = true;
    merged_db.history_limit_bytes = db_settings.database.history_limit_bytes;
    merged_db.cloud_backup_enabled = db_settings.database.cloud_backup_enabled;
    merged_db.cloud_backup_provider = db_settings.database.cloud_backup_provider;
    merged_db.icloud_backup_directory = db_settings.database.icloud_backup_directory;
    merged_db.icloud_retention_count = db_settings.database.icloud_retention_count;
    merged_db.webdav_url = db_settings.database.webdav_url;
    merged_db.webdav_username = db_settings.database.webdav_username;
    merged_db.webdav_password = db_settings.database.webdav_password;
    db_settings.database = database::validate(&merged_db).unwrap_or_else(|_| active_conn.clone());
    db_settings
}

fn copy_regular_file_if_present(source: &Path, target: &Path) -> Result<bool, String> {
    let meta = match fs::symlink_metadata(source) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(format!("无法读取旧版数据库文件：{error}")),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Ok(false);
    }
    let parent = target
        .parent()
        .ok_or_else(|| "无法确定目标数据库目录".to_string())?;
    let mut temp = NamedTempFile::new_in(parent)
        .map_err(|error| format!("无法创建迁移临时文件：{error}"))?;
    let mut reader =
        fs::File::open(source).map_err(|error| format!("无法打开旧版数据库文件：{error}"))?;
    std::io::copy(&mut reader, temp.as_file_mut())
        .map_err(|error| format!("复制旧版数据库文件失败：{error}"))?;
    temp.as_file()
        .sync_all()
        .map_err(|error| format!("同步迁移数据库文件失败：{error}"))?;
    temp.persist(target)
        .map_err(|error| format!("写入新位置数据库文件失败：{}", error.error))?;
    Ok(true)
}

/// 当新默认数据目录尚无数据库时，自动从旧版应用安装目录迁移 `workreport.sqlite`（含 `-wal`），避免升级后数据不可见。
fn migrate_legacy_default_sqlite(
    data_dir: &Path,
    database_settings: &DatabaseSettings,
    legacy_root: &Path,
) {
    if !database_settings.sqlite_path.trim().is_empty() {
        return;
    }
    let legacy_file = database::default_sqlite_path(legacy_root);
    let Ok(legacy_meta) = fs::symlink_metadata(&legacy_file) else {
        return;
    };
    if legacy_meta.file_type().is_symlink() || !legacy_meta.is_file() {
        return;
    }
    let target_file = database::default_sqlite_path(data_dir);
    if fs::symlink_metadata(&target_file).is_ok() {
        return;
    }
    if fs::create_dir_all(data_dir).is_err() {
        return;
    }
    if let (Ok(canon_data), Ok(canon_legacy)) =
        (fs::canonicalize(data_dir), fs::canonicalize(legacy_root))
    {
        if canon_data == canon_legacy {
            return;
        }
    }
    let wal_source = PathBuf::from(format!("{}-wal", legacy_file.display()));
    let wal_target = PathBuf::from(format!("{}-wal", target_file.display()));
    let wal_copied = match copy_regular_file_if_present(&wal_source, &wal_target) {
        Ok(copied) => copied,
        Err(_) => {
            let _ = fs::remove_file(&wal_target);
            return;
        }
    };
    if copy_regular_file_if_present(&legacy_file, &target_file).is_err() {
        let _ = fs::remove_file(&target_file);
        if wal_copied {
            let _ = fs::remove_file(&wal_target);
        }
    }
}

impl AppStore {
    #[allow(dead_code)]
    pub fn open(config_dir: PathBuf, install_dir: PathBuf) -> Result<Self, String> {
        Self::open_with_legacy(config_dir, install_dir, None)
    }

    pub fn open_with_legacy(
        config_dir: PathBuf,
        install_dir: PathBuf,
        legacy_dir: Option<&Path>,
    ) -> Result<Self, String> {
        fs::create_dir_all(&config_dir)
            .map_err(|error| format!("无法创建应用配置目录：{error}"))?;
        let stored = load_or_init_settings(&config_dir)?;
        let mut database_settings = database::validate(&stored.database).unwrap_or_default();
        if let Some(legacy_root) = legacy_dir {
            migrate_legacy_default_sqlite(&install_dir, &database_settings, legacy_root);
        }
        let connection =
            database::run_blocking(|| Database::connect(&install_dir, &database_settings));
        let (database_pool, database_error) = match connection {
            Ok(pool) => {
                match database::run_blocking(|| pool.load_app_settings()) {
                    Ok(Some(db_stored)) => {
                        database_settings =
                            merge_db_settings_with_connection(db_stored, &database_settings)
                                .database;
                    }
                    Ok(None) => {
                        let _ = database::run_blocking(|| pool.save_app_settings(&stored));
                        let legacy_path = config_dir.join(crate::settings::FILE_NAME);
                        if legacy_path.is_file() {
                            let _ = crate::settings::save_bootstrap_database(
                                &legacy_path,
                                &database_settings,
                            );
                        }
                    }
                    Err(_) => {}
                }
                (Some(pool), None)
            }
            Err(error) => (None, Some(error)),
        };
        Ok(Self {
            config_dir,
            install_dir,
            database_settings,
            database_pool,
            database_error,
            last_auto_icloud_backup_ms: AtomicU64::new(0),
            summary_index_cache: Mutex::new(None),
        })
    }

    pub fn install_dir(&self) -> &Path {
        &self.install_dir
    }

    pub fn settings_path(&self) -> PathBuf {
        self.config_dir.join(crate::settings::FILE_NAME)
    }

    pub fn database_settings(&self) -> &DatabaseSettings {
        &self.database_settings
    }

    pub fn info(&self) -> AppInfo {
        AppInfo {
            config_dir: self.config_dir.to_string_lossy().into_owned(),
            install_dir: self.install_dir.to_string_lossy().into_owned(),
            default_sqlite_path: database::default_sqlite_path(&self.install_dir)
                .to_string_lossy()
                .into_owned(),
            active_sqlite_path: database::display_sqlite_path(
                &self.install_dir,
                &self.database_settings.sqlite_path,
            ),
            database_engine: self.database_settings.engine,
            database_error: self.database_error.clone(),
        }
    }

    pub fn connected_database(&self) -> Result<Database, String> {
        if let Some(database) = &self.database_pool {
            return Ok(database.clone());
        }
        database::run_blocking(|| Database::connect(&self.install_dir, &self.database_settings))
            .map_err(|error| format!("无法访问数据库：{error}。请在「设置 → 数据存储」检查数据库配置。"))
    }

    pub fn stored_settings(&self) -> Result<crate::settings::StoredSettings, String> {
        if let Ok(db) = self.connected_database() {
            if let Some(db_stored) = database::run_blocking(|| db.load_app_settings())? {
                return Ok(merge_db_settings_with_connection(
                    db_stored,
                    &self.database_settings,
                ));
            }
            let fallback = load_or_init_settings(&self.config_dir)?;
            database::run_blocking(|| db.save_app_settings(&fallback))?;
            return Ok(merge_db_settings_with_connection(
                fallback,
                &self.database_settings,
            ));
        }
        load_or_init_settings(&self.config_dir)
    }

    pub fn save_app_settings_to_db(
        &self,
        settings: &crate::settings::StoredSettings,
    ) -> Result<(), String> {
        let db = self.connected_database()?;
        database::run_blocking(|| db.save_app_settings(settings))?;
        crate::settings::save_bootstrap_database(&self.settings_path(), &settings.database)
    }

    fn record_history_best_effort(&self, date: &str, _format: Format, content: &str, automatic: bool) {
        let Ok(database) = self.connected_database() else {
            return;
        };
        let limit = self.database_settings.history_limit_bytes;
        let interval = if automatic { AUTO_HISTORY_INTERVAL_MILLIS } else { 0 };
        if let Err(error) =
            database::run_blocking(|| database.record_history(date, Format::Txt, content, limit, interval))
        {
            #[cfg(debug_assertions)]
            eprintln!("[history] {error}");
        }
    }

    pub fn checkpoint_history(&self, date: &str, format: Format) -> Result<(), String> {
        let document = self.read(date, format)?;
        let database = self.connected_database()?;
        database::run_blocking(|| {
            database.record_history(
                date,
                Format::Txt,
                &document.content,
                self.database_settings.history_limit_bytes,
                0,
            )
        })
    }

    pub fn list(&self) -> Result<Vec<Entry>, String> {
        let database = self.connected_database()?;
        let records = database::run_blocking(|| database.list())?;
        Ok(records
            .into_iter()
            .map(|record| Entry {
                filename: default_filename(&record.date),
                date: record.date,
                format: Format::Txt,
            })
            .collect())
    }

    pub fn previews(&self, dates: &[String]) -> Result<Vec<Preview>, String> {
        let database = self.connected_database()?;
        database::run_blocking(|| async {
            let mut previews = Vec::new();
            for date in dates {
                valid_date(date)?;
                if let Some(record) = database.read(date).await? {
                    previews.push(Preview {
                        date: date.clone(),
                        preview: preview_text(&record.content),
                    });
                }
            }
            Ok(previews)
        })
    }

    pub fn daily_activity(&self, dates: &[String]) -> Result<Vec<DailyActivity>, String> {
        if dates.len() > 370 {
            return Err("每天的记录统计最多查询 370 天".into());
        }
        for date in dates {
            valid_date(date)?;
        }
        let requested: HashSet<_> = dates.iter().map(String::as_str).collect();
        let database = self.connected_database()?;
        let records = database::run_blocking(|| database.list())?;
        Ok(records
            .into_iter()
            .filter(|record| requested.contains(record.date.as_str()))
            .map(|record| DailyActivity {
                date: record.date,
                word_count: Some(word_count(&record.content)),
            })
            .collect())
    }

    pub fn read(&self, date: &str, _format: Format) -> Result<Document, String> {
        valid_date(date)?;
        let database = self.connected_database()?;
        let record = database::run_blocking(|| database.read(date))?
            .ok_or("数据库中没有这一天的日报，请刷新后重试")?;
        Ok(document_from_record(record))
    }

    pub fn create_with_content(
        &self,
        date: &str,
        _format: Format,
        content: &str,
    ) -> Result<Document, String> {
        valid_date(date)?;
        let database = self.connected_database()?;
        if let Some(record) = database::run_blocking(|| database.read(date))? {
            return Ok(document_from_record(record));
        }
        let record = JournalRecord::new(date, Format::Txt, content);
        database::run_blocking(|| database.save(&record, None))?;
        self.record_history_best_effort(date, Format::Txt, content, false);
        self.maybe_auto_icloud_backup();
        Ok(document_from_record(record))
    }

    pub fn save_with_mode(
        &self,
        date: &str,
        format: Format,
        content: &str,
        expected_revision: &str,
        automatic: bool,
    ) -> Result<Document, String> {
        self.read(date, format)?;
        let record = JournalRecord::new(date, Format::Txt, content);
        let database = self.connected_database()?;
        database::run_blocking(|| database.save(&record, Some(expected_revision)))?;
        self.record_history_best_effort(date, Format::Txt, content, automatic);
        self.maybe_auto_icloud_backup();
        Ok(document_from_record(record))
    }

    pub fn append_git_reports(
        &self,
        reports: Vec<GitReportAppend>,
    ) -> Result<GitReportAppendResult, String> {
        const MAX_REPORT_BYTES: usize = 4 * 1024 * 1024;
        const MAX_TOTAL_BYTES: usize = 20 * 1024 * 1024;
        if reports.is_empty() || reports.len() > 370 {
            return Err("请选择 1 至 370 天的 Git 工作记录".into());
        }
        let mut dates = HashSet::new();
        let mut total_bytes = 0usize;
        for report in &reports {
            valid_date(&report.date)?;
            if !dates.insert(report.date.as_str()) {
                return Err("追加的 Git 工作记录包含重复日期".into());
            }
            if report.content.trim().is_empty() {
                return Err(format!("{} 的 Git 工作记录为空", report.date));
            }
            if report.content.len() > MAX_REPORT_BYTES {
                return Err(format!("{} 的 Git 工作记录超过 4 MB，请缩小提交范围", report.date));
            }
            total_bytes += report.content.len();
            if total_bytes > MAX_TOTAL_BYTES {
                return Err("Git 工作记录合计超过 20 MB，请缩小提交范围".into());
            }
        }
        let formats: HashMap<_, _> = self
            .list()?
            .into_iter()
            .map(|entry| (entry.date, entry.format))
            .collect();
        let mut result = GitReportAppendResult::default();
        for report in reports {
            let content = report.content.trim();
            let saved = (|| {
                let current = if let Some(format) = formats.get(&report.date) {
                    self.read(&report.date, *format)?
                } else {
                    let created = self.create_with_content(
                        &report.date,
                        Format::Txt,
                        content,
                    )?;
                    if created.content.contains(content) {
                        return Ok(Some(created));
                    }
                    created
                };
                if current.content.contains(content) {
                    return Ok(None);
                }
                let separator =
                    if current.content.is_empty() || current.content.ends_with("\n\n") {
                        ""
                    } else if current.content.ends_with('\n') {
                        "\n"
                    } else {
                        "\n\n"
                    };
                let combined = format!("{}{separator}{content}", current.content);
                self.save_with_mode(&report.date, current.format, &combined, &current.revision, false)
                    .map(Some)
            })();
            match saved {
                Ok(Some(document)) => result.documents.push(document),
                Ok(None) => result.skipped_dates.push(report.date),
                Err(error) => result.failed.push(GitReportAppendFailure {
                    date: report.date,
                    error,
                }),
            }
        }
        Ok(result)
    }

    pub fn list_history(&self, date: Option<&str>) -> Result<Vec<HistoryVersion>, String> {
        let database = self.connected_database()?;
        let mut versions = database::run_blocking(|| database.list_history(date))?;
        for version in &mut versions {
            version.format = Format::Txt;
        }
        Ok(versions)
    }

    pub fn read_history(&self, date: &str, id: &str) -> Result<String, String> {
        let database = self.connected_database()?;
        database::run_blocking(|| database.read_history(date, id))
    }

    fn invalidate_summary_index(&self) {
        if let Ok(mut guard) = self.summary_index_cache.lock() {
            *guard = None;
        }
    }

    pub fn list_summaries(
        &self,
        start_date: Option<&str>,
        end_date: Option<&str>,
    ) -> Result<Vec<SummaryRecord>, String> {
        let database = self.connected_database()?;
        if let (Some(start), Some(end)) = (start_date, end_date) {
            database::validate_date(start)?;
            database::validate_date(end)?;
            let (min_d, max_d) = if start <= end { (start, end) } else { (end, start) };
            let matching_ids: Vec<String> = {
                let mut guard = self
                    .summary_index_cache
                    .lock()
                    .map_err(|_| "总结索引缓存忙，请重试".to_string())?;
                if guard.is_none() {
                    let entries = database::run_blocking(|| database.list_summary_index())?;
                    *guard = Some(entries);
                }
                guard
                    .as_ref()
                    .map(|entries| {
                        entries
                            .iter()
                            .filter(|entry| {
                                entry.start_date.as_str() <= max_d && entry.end_date.as_str() >= min_d
                            })
                            .map(|entry| entry.id.clone())
                            .collect()
                    })
                    .unwrap_or_default()
            };
            if matching_ids.is_empty() {
                return Ok(Vec::new());
            }
            return database::run_blocking(|| database.read_summaries_by_ids(&matching_ids));
        }
        database::run_blocking(|| database.list_summaries(None, None))
    }

    pub fn save_summary(&self, record: &SummaryRecord) -> Result<SummaryRecord, String> {
        let database = self.connected_database()?;
        let saved = database::run_blocking(|| database.save_summary(record))?;
        self.invalidate_summary_index();
        self.maybe_auto_icloud_backup();
        Ok(saved)
    }

    pub fn delete_summary(&self, id: &str) -> Result<(), String> {
        let database = self.connected_database()?;
        database::run_blocking(|| database.delete_summary(id))?;
        self.invalidate_summary_index();
        Ok(())
    }

    pub fn summary_storage_stats(
        &self,
        limit_bytes: Option<u64>,
    ) -> Result<database::SummaryStorageStats, String> {
        let database = self.connected_database()?;
        let effective_limit = limit_bytes
            .unwrap_or(self.database_settings.history_limit_bytes)
            .clamp(
                database::MIN_HISTORY_LIMIT_BYTES,
                database::MAX_HISTORY_LIMIT_BYTES,
            );
        database::run_blocking(|| database.summary_storage_stats(effective_limit))
    }

    pub fn cleanup_oldest_summaries(
        &self,
        limit_bytes: Option<u64>,
    ) -> Result<database::CleanupSummaryResult, String> {
        let database = self.connected_database()?;
        let effective_limit = limit_bytes
            .unwrap_or(self.database_settings.history_limit_bytes)
            .clamp(
                database::MIN_HISTORY_LIMIT_BYTES,
                database::MAX_HISTORY_LIMIT_BYTES,
            );
        let result = database::run_blocking(|| database.cleanup_oldest_summaries(effective_limit))?;
        if result.deleted_count > 0 {
            self.invalidate_summary_index();
            self.maybe_auto_icloud_backup();
        }
        Ok(result)
    }

    /// 全局全文检索：搜索数据库中的所有日报与已保存总结。
    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<SearchResultItem>, String> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let limit = limit.clamp(1, 100);
        let terms: Vec<String> = trimmed
            .split_whitespace()
            .map(|term| term.to_lowercase())
            .filter(|term| !term.is_empty())
            .collect();
        if terms.is_empty() {
            return Ok(Vec::new());
        }

        let database = self.connected_database()?;
        let (journals, summaries) = database::run_blocking(|| async {
            let journals = database.list().await?;
            let summaries = database.list_summaries(None, None).await?;
            Ok((journals, summaries))
        })?;

        let mut scored: Vec<(u8, String, usize, SearchResultItem)> = Vec::new();

        for record in journals {
            let date = record.date;
            let filename = default_filename(&date);
            let formatted_dash = if date.len() == 8 {
                format!("{}-{}-{}", &date[0..4], &date[4..6], &date[6..8])
            } else {
                date.clone()
            };
            let formatted_cn = if date.len() == 8 {
                format!("{}年{}月{}日", &date[0..4], &date[4..6], &date[6..8])
            } else {
                date.clone()
            };
            let meta_lower = format!(
                "{} {} {} {}",
                date.to_lowercase(),
                formatted_dash.to_lowercase(),
                formatted_cn.to_lowercase(),
                filename.to_lowercase()
            );
            let content_lower = record.content.to_lowercase();
            if !terms
                .iter()
                .all(|term| meta_lower.contains(term.as_str()) || content_lower.contains(term.as_str()))
            {
                continue;
            }
            let meta_matches: usize = terms
                .iter()
                .map(|term| count_occurrences(&meta_lower, term))
                .sum();
            let content_matches: usize = terms
                .iter()
                .map(|term| count_occurrences(&content_lower, term))
                .sum();
            let match_count = (meta_matches + content_matches).max(1);
            let exact_meta = date.eq_ignore_ascii_case(trimmed)
                || formatted_dash.eq_ignore_ascii_case(trimmed)
                || filename.eq_ignore_ascii_case(trimmed);
            let rank = if exact_meta {
                3
            } else if meta_matches > 0 {
                2
            } else {
                1
            };
            let snippet = build_search_snippet(&record.content, &terms);
            scored.push((
                rank,
                date.clone(),
                match_count,
                SearchResultItem {
                    kind: "journal",
                    date: Some(date),
                    summary_id: None,
                    path: filename,
                    title: formatted_cn,
                    format: Some(Format::Txt),
                    snippet,
                    match_count,
                },
            ));
        }

        for summary in summaries {
            let range_label = if summary.start_date == summary.end_date {
                summary.start_date.clone()
            } else {
                format!("{}–{}", summary.start_date, summary.end_date)
            };
            let title = format!("总结 {range_label}");
            let meta_lower = format!(
                "{} {} {} {}",
                summary.start_date, summary.end_date, title.to_lowercase(), summary.provider_name.to_lowercase()
            );
            let content_lower = summary.content.to_lowercase();
            if !terms
                .iter()
                .all(|term| meta_lower.contains(term.as_str()) || content_lower.contains(term.as_str()))
            {
                continue;
            }
            let meta_matches: usize = terms
                .iter()
                .map(|term| count_occurrences(&meta_lower, term))
                .sum();
            let content_matches: usize = terms
                .iter()
                .map(|term| count_occurrences(&content_lower, term))
                .sum();
            let match_count = (meta_matches + content_matches).max(1);
            let rank = if meta_matches > 0 { 2 } else { 1 };
            let snippet = build_search_snippet(&summary.content, &terms);
            scored.push((
                rank,
                summary.end_date.clone(),
                match_count,
                SearchResultItem {
                    kind: "summary",
                    date: Some(summary.start_date),
                    summary_id: Some(summary.id),
                    path: range_label,
                    title,
                    format: Some(Format::Md),
                    snippet,
                    match_count,
                },
            ));
        }

        scored.sort_by(|left, right| {
            right
                .0
                .cmp(&left.0)
                .then_with(|| right.1.cmp(&left.1))
                .then_with(|| right.2.cmp(&left.2))
                .then_with(|| left.3.path.cmp(&right.3.path))
        });
        scored.truncate(limit);
        Ok(scored.into_iter().map(|(_, _, _, item)| item).collect())
    }

    pub fn same_database_destination(&self, candidate: &DatabaseSettings) -> bool {
        database::display_sqlite_path(&self.install_dir, &self.database_settings.sqlite_path)
            == database::display_sqlite_path(&self.install_dir, &candidate.sqlite_path)
    }

    pub fn prepare_database_settings(
        &self,
        proposed: &DatabaseSettings,
    ) -> Result<(DatabaseSettings, Option<Database>, bool), String> {
        let candidate = database::validate(proposed)?;
        if self.same_database_destination(&candidate) {
            if let Some(pool) = &self.database_pool {
                return Ok((candidate, Some(pool.clone()), false));
            }
            let pool = database::run_blocking(|| Database::connect(&self.install_dir, &candidate))?;
            return Ok((candidate, Some(pool), false));
        }

        let target = database::run_blocking(|| Database::connect(&self.install_dir, &candidate))?;
        let target_had_settings = database::run_blocking(|| target.load_app_settings())?.is_some();
        let target_counts = database::run_blocking(|| target.counts())?;
        let target_empty =
            target_counts.journals == 0 && target_counts.summaries == 0 && target_counts.history == 0;
        if target_empty {
            if let Some(source) = &self.database_pool {
                let source_counts = database::run_blocking(|| source.counts())?;
                if source_counts.journals > 0
                    || source_counts.summaries > 0
                    || source_counts.history > 0
                    || database::run_blocking(|| source.load_app_settings())?.is_some()
                {
                    database::run_blocking(|| source.copy_all_to(&target))?;
                }
            }
        }
        Ok((candidate, Some(target), target_had_settings))
    }

    pub fn accept_database(&mut self, settings: DatabaseSettings, database: Option<Database>) {
        self.database_settings = settings;
        self.database_pool = database;
        self.database_error = None;
        self.invalidate_summary_index();
        if let Some(db) = &self.database_pool {
            let limit = self.database_settings.history_limit_bytes;
            let _ = database::run_blocking(|| async move {
                db.enforce_history_limit(limit).await;
                Ok(())
            });
        }
    }

    pub fn export_all_to_zip(
        &self,
        target: &Path,
        include_journals: bool,
        include_summaries: bool,
        include_history: bool,
    ) -> Result<ExportAllZipResult, String> {
        if !include_journals && !include_summaries && !include_history {
            return Err("请至少选择一项要导出的数据（日报、总结或历史记录）".into());
        }
        if !target.is_absolute() {
            return Err("请选择有效的导出压缩包路径".into());
        }
        let file_name = target
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty() && *name != "." && *name != "..")
            .ok_or_else(|| "导出文件名无效".to_string())?;
        if !target
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
        {
            return Err("导出文件扩展名必须为 .zip".into());
        }
        let parent = target
            .parent()
            .ok_or_else(|| "请选择有效的导出目录".to_string())?;
        let parent_meta = fs::symlink_metadata(parent)
            .map_err(|error| format!("无法访问导出目录：{error}"))?;
        if parent_meta.file_type().is_symlink() || !parent_meta.is_dir() {
            return Err("导出目录无效，请重新选择目录".into());
        }
        if let Ok(target_meta) = fs::symlink_metadata(target) {
            if target_meta.file_type().is_symlink() || target_meta.is_dir() {
                return Err(format!("目标路径不可覆盖：{file_name}"));
            }
        }

        let database = self.connected_database()?;
        let journals = if include_journals {
            database::run_blocking(|| database.list())?
        } else {
            Vec::new()
        };
        let summaries = if include_summaries {
            database::run_blocking(|| database.list_summaries(None, None))?
        } else {
            Vec::new()
        };
        let history = if include_history {
            database::run_blocking(|| database.list_all_history_records())?
        } else {
            Vec::new()
        };

        let temp = NamedTempFile::new_in(parent)
            .map_err(|error| format!("无法创建临时导出文件：{error}"))?;
        let mut writer = ZipWriter::new(temp);
        let options =
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        let mut used_paths = HashSet::new();

        for record in &journals {
            let entry_name = format!("journals/{}.txt", record.date);
            if used_paths.insert(entry_name.clone()) {
                writer
                    .start_file(&entry_name, options)
                    .map_err(|error| format!("写入压缩包失败：{error}"))?;
                writer
                    .write_all(record.content.as_bytes())
                    .map_err(|error| format!("写入日报内容失败：{error}"))?;
            }
        }

        for summary in &summaries {
            let short_id: String = summary.id.chars().take(8).collect();
            let base = format!("summaries/总结_{}-{}", summary.start_date, summary.end_date);
            let mut entry_name = format!("{base}_{short_id}.md");
            let mut suffix = 2usize;
            while !used_paths.insert(entry_name.clone()) {
                entry_name = format!("{base}_{short_id}_{suffix}.md");
                suffix += 1;
            }
            writer
                .start_file(&entry_name, options)
                .map_err(|error| format!("写入压缩包失败：{error}"))?;
            writer
                .write_all(summary.content.as_bytes())
                .map_err(|error| format!("写入总结内容失败：{error}"))?;
        }

        for record in &history {
            // Preserve legacy IDs in storage; normalize archive names without dropping collisions.
            let stem = record.id.strip_suffix(".md")
                .or_else(|| record.id.strip_suffix(".txt"))
                .unwrap_or(&record.id);
            let base = format!("history/{}/{stem}", record.date);
            let mut entry_name = format!("{base}.txt");
            let mut suffix = 2usize;
            while !used_paths.insert(entry_name.clone()) {
                entry_name = format!("{base}_{suffix}.txt");
                suffix += 1;
            }
            writer
                .start_file(&entry_name, options)
                .map_err(|error| format!("写入压缩包失败：{error}"))?;
            writer
                .write_all(record.content.as_bytes())
                .map_err(|error| format!("写入历史记录内容失败：{error}"))?;
        }

        let temp = writer
            .finish()
            .map_err(|error| format!("完成 ZIP 打包失败：{error}"))?;
        temp.as_file()
            .sync_all()
            .map_err(|error| format!("同步 ZIP 文件失败：{error}"))?;
        temp.persist(target)
            .map_err(|error| format!("保存导出 ZIP 文件失败：{}", error.error))?;

        Ok(ExportAllZipResult {
            journals: journals.len(),
            summaries: summaries.len(),
            history: history.len(),
            path: target.to_string_lossy().into_owned(),
        })
    }

    pub fn inspect_legacy_workspace(
        &self,
        source_dir: &Path,
    ) -> Result<crate::legacy_import::LegacyWorkspacePreview, String> {
        let database = self.connected_database()?;
        let active_sqlite = database::resolve_sqlite_file(
            &self.install_dir,
            &self.database_settings.sqlite_path,
        )
        .ok();
        database::run_blocking(|| async {
            let scanned =
                crate::legacy_import::scan_workspace(source_dir, active_sqlite.as_deref()).await?;
            database.inspect_legacy_conflicts(&scanned).await
        })
    }

    pub fn import_legacy_workspace(
        &self,
        source_dir: &Path,
        options: crate::legacy_import::LegacyImportOptions,
    ) -> Result<crate::legacy_import::LegacyImportResult, String> {
        if !options.include_journals && !options.include_summaries && !options.include_history {
            return Err("请至少选择一项要导入的数据（日报、总结或历史记录）".into());
        }
        let database = self.connected_database()?;
        let active_sqlite = database::resolve_sqlite_file(
            &self.install_dir,
            &self.database_settings.sqlite_path,
        )
        .ok();
        let history_limit_bytes = self.database_settings.history_limit_bytes;
        let result = database::run_blocking(|| async {
            let scanned =
                crate::legacy_import::scan_workspace(source_dir, active_sqlite.as_deref()).await?;
            database
                .import_legacy_data(&scanned, &options, history_limit_bytes)
                .await
        })?;
        if result.summaries_imported > 0 {
            self.invalidate_summary_index();
        }
        if result.journals_imported > 0
            || result.journals_overwritten > 0
            || result.summaries_imported > 0
            || result.history_imported > 0
        {
            self.maybe_auto_icloud_backup();
        }
        Ok(result)
    }

    pub fn database_counts(&self) -> Result<DatabaseCounts, String> {
        let database = self.connected_database()?;
        database::run_blocking(|| database.counts())
    }

    pub fn local_backup_state(&self) -> Result<(Option<u64>, DatabaseCounts), String> {
        let database = self.connected_database()?;
        let counts = database::run_blocking(|| database.counts())?;
        let content_ts = database::run_blocking(|| database.latest_content_timestamp())?;
        let sqlite_file =
            database::resolve_sqlite_file(&self.install_dir, &self.database_settings.sqlite_path)?;
        let mut file_ts = None;
        for candidate in [sqlite_file.clone(), PathBuf::from(format!("{}-wal", sqlite_file.display()))] {
            if let Ok(meta) = fs::metadata(&candidate) {
                if let Ok(modified) = meta.modified() {
                    if let Ok(dur) = modified.duration_since(std::time::UNIX_EPOCH) {
                        let ms = dur.as_millis() as u64;
                        file_ts = Some(file_ts.map_or(ms, |prev: u64| prev.max(ms)));
                    }
                }
            }
        }
        let latest = match (content_ts, file_ts) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        Ok((latest, counts))
    }

    pub fn snapshot_bytes(&self) -> Result<(Vec<u8>, DatabaseCounts), String> {
        let database = self.connected_database()?;
        icloud_backup::snapshot_sqlite_bytes(&database)
    }

    fn spawn_remote_backup(&self, bytes: Vec<u8>) -> bool {
        let settings = self.database_settings.clone();
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return false;
        };
        match settings.cloud_backup_provider {
            CloudProvider::Icloud => false,
            CloudProvider::Webdav => {
                handle.spawn(async move {
                    let _ = crate::cloud_backup::upload_webdav_backup(&settings, bytes).await;
                });
                true
            }
            CloudProvider::Dropbox => {
                handle.spawn(async move {
                    let _ = crate::cloud_backup::upload_dropbox_backup(&settings, bytes).await;
                });
                true
            }
            CloudProvider::Github => {
                let Ok(token) = crate::cloud_backup::resolve_github_token(&settings)
                else {
                    return false;
                };
                handle.spawn(async move {
                    let _ =
                        crate::cloud_backup::upload_github_backup(&settings, &token, bytes).await;
                });
                true
            }
        }
    }

    pub fn trigger_icloud_backup_now(&self) {
        self.last_auto_icloud_backup_ms.store(0, Ordering::Relaxed);
        if self.database_settings.engine != Engine::Sqlite
            || !self.database_settings.cloud_backup_enabled
        {
            return;
        }
        match self.database_settings.cloud_backup_provider {
            CloudProvider::Icloud => {
                let Ok(dir) = icloud_backup::resolve_backup_dir(
                    &self.database_settings.icloud_backup_directory,
                    true,
                ) else {
                    return;
                };
                let Ok(database) = self.connected_database() else {
                    return;
                };
                let now = now_millis();
                if let Ok(result) = icloud_backup::backup_sqlite_to_dir(
                    &database,
                    &dir,
                    self.database_settings.icloud_retention_count,
                ) {
                    self.last_auto_icloud_backup_ms
                        .store(result.entry.created_at.max(now), Ordering::Relaxed);
                }
            }
            CloudProvider::Webdav | CloudProvider::Dropbox | CloudProvider::Github => {
                let Ok((bytes, _)) = self.snapshot_bytes() else {
                    return;
                };
                if self.spawn_remote_backup(bytes) {
                    self.last_auto_icloud_backup_ms
                        .store(now_millis(), Ordering::Relaxed);
                }
            }
        }
    }

    pub fn maybe_auto_icloud_backup(&self) {
        if self.database_settings.engine != Engine::Sqlite
            || !self.database_settings.cloud_backup_enabled
        {
            return;
        }
        let now = now_millis();
        let last = self.last_auto_icloud_backup_ms.load(Ordering::Relaxed);
        if last > 0 && now.saturating_sub(last) < AUTO_ICLOUD_BACKUP_INTERVAL_MILLIS {
            return;
        }
        match self.database_settings.cloud_backup_provider {
            CloudProvider::Icloud => {
                let Ok(dir) = icloud_backup::resolve_backup_dir(
                    &self.database_settings.icloud_backup_directory,
                    false,
                ) else {
                    return;
                };
                if let Some(latest) = icloud_backup::newest_backup_timestamp(&dir) {
                    if now.saturating_sub(latest) < AUTO_ICLOUD_BACKUP_INTERVAL_MILLIS {
                        self.last_auto_icloud_backup_ms.store(latest, Ordering::Relaxed);
                        return;
                    }
                }
                let Ok(database) = self.connected_database() else {
                    return;
                };
                if let Ok(result) = icloud_backup::backup_sqlite_to_dir(
                    &database,
                    &dir,
                    self.database_settings.icloud_retention_count,
                ) {
                    self.last_auto_icloud_backup_ms
                        .store(result.entry.created_at.max(now), Ordering::Relaxed);
                }
            }
            CloudProvider::Webdav | CloudProvider::Dropbox | CloudProvider::Github => {
                let Ok((bytes, _)) = self.snapshot_bytes() else {
                    return;
                };
                if self.spawn_remote_backup(bytes) {
                    self.last_auto_icloud_backup_ms
                        .store(now, Ordering::Relaxed);
                }
            }
        }
    }

    pub fn backup_sqlite_to_icloud(
        &self,
        override_settings: Option<&DatabaseSettings>,
    ) -> Result<ICloudBackupResult, String> {
        let effective = match override_settings {
            Some(candidate) => database::validate(candidate)?,
            None => self.database_settings.clone(),
        };
        if effective.engine != Engine::Sqlite {
            return Err("仅在使用 SQLite 数据库时支持 iCloud 备份".into());
        }
        let dir = icloud_backup::resolve_backup_dir(&effective.icloud_backup_directory, true)?;
        let same_target = self.same_database_destination(&effective);
        let result = if same_target {
            let db = self.connected_database()?;
            icloud_backup::backup_sqlite_to_dir(&db, &dir, effective.icloud_retention_count)?
        } else {
            let db = database::run_blocking(|| Database::connect(&self.install_dir, &effective))?;
            let backup_res =
                icloud_backup::backup_sqlite_to_dir(&db, &dir, effective.icloud_retention_count);
            let _ = database::run_blocking(|| async move {
                db.close().await;
                Ok(())
            });
            backup_res?
        };
        if same_target {
            self.last_auto_icloud_backup_ms
                .store(result.entry.created_at, Ordering::Relaxed);
        }
        Ok(result)
    }

    pub fn restore_sqlite_from_icloud(
        &mut self,
        dir: &Path,
        filename: &str,
    ) -> Result<ICloudRestoreResult, String> {
        if self.database_settings.engine != Engine::Sqlite {
            return Err("仅在使用 SQLite 数据库时支持从 iCloud 备份恢复".into());
        }
        let (staging, staged_copy, counts, valid_name) =
            icloud_backup::prepare_verified_backup_copy(dir, filename)?;
        self.restore_sqlite_from_verified_copy(staging, staged_copy, counts, valid_name)
    }

    pub fn restore_sqlite_from_verified_copy(
        &mut self,
        staging: tempfile::TempDir,
        staged_copy: PathBuf,
        counts: DatabaseCounts,
        valid_name: String,
    ) -> Result<ICloudRestoreResult, String> {
        let target_path = database::resolve_sqlite_file(
            &self.install_dir,
            &self.database_settings.sqlite_path,
        )?;
        let parent = target_path
            .parent()
            .ok_or_else(|| "无法确定 SQLite 数据库目录".to_string())?;
        fs::create_dir_all(parent).map_err(|error| format!("无法访问数据库目录：{error}"))?;

        let rollback_copy = staging.path().join("rollback.sqlite");
        let had_existing = target_path.is_file();

        if let Some(pool) = self.database_pool.take() {
            let _ = database::run_blocking(|| async move {
                pool.close().await;
                Ok(())
            });
        }
        if had_existing {
            fs::copy(&target_path, &rollback_copy)
                .map_err(|error| format!("恢复前无法保存本地安全副本：{error}"))?;
        }
        remove_sqlite_sidecars(&target_path);

        let write_copy = |source: &Path| -> Result<(), String> {
            let mut temp = NamedTempFile::new_in(parent)
                .map_err(|error| format!("无法创建恢复临时文件：{error}"))?;
            let bytes =
                fs::read(source).map_err(|error| format!("读取备份文件失败：{error}"))?;
            temp.write_all(&bytes)
                .map_err(|error| format!("写入恢复文件失败：{error}"))?;
            temp.as_file()
                .sync_all()
                .map_err(|error| format!("同步恢复文件失败：{error}"))?;
            temp.persist(&target_path)
                .map_err(|error| format!("替换当前 SQLite 数据库失败：{}", error.error))?;
            Ok(())
        };

        if let Err(error) = write_copy(&staged_copy) {
            if had_existing && rollback_copy.is_file() {
                let _ = write_copy(&rollback_copy);
            }
            if let Ok(reopened) =
                database::run_blocking(|| Database::connect(&self.install_dir, &self.database_settings))
            {
                self.database_pool = Some(reopened);
            }
            return Err(error);
        }

        match database::run_blocking(|| Database::connect(&self.install_dir, &self.database_settings)) {
            Ok(reopened) => {
                if let Ok(Some(restored_stored)) =
                    database::run_blocking(|| reopened.load_app_settings())
                {
                    self.database_settings =
                        merge_db_settings_with_connection(restored_stored, &self.database_settings)
                            .database;
                    let _ = crate::settings::save_bootstrap_database(
                        &self.settings_path(),
                        &self.database_settings,
                    );
                }
                self.accept_database(self.database_settings.clone(), Some(reopened));
                Ok(ICloudRestoreResult {
                    filename: valid_name,
                    counts,
                })
            }
            Err(error) => {
                if had_existing && rollback_copy.is_file() {
                    remove_sqlite_sidecars(&target_path);
                    let _ = write_copy(&rollback_copy);
                    if let Ok(rolled_back) = database::run_blocking(|| {
                        Database::connect(&self.install_dir, &self.database_settings)
                    }) {
                        self.database_pool = Some(rolled_back);
                    }
                }
                Err(format!("恢复后重新打开 SQLite 数据库失败，已还原原数据库：{error}"))
            }
        }
    }
}

fn remove_sqlite_sidecars(target: &Path) {
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut sidecar = target.as_os_str().to_os_string();
        sidecar.push(suffix);
        let sidecar_path = PathBuf::from(sidecar);
        if sidecar_path.exists() {
            let _ = fs::remove_file(sidecar_path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_store() -> (tempfile::TempDir, tempfile::TempDir, AppStore) {
        let cfg = tempfile::tempdir().unwrap();
        let install = tempfile::tempdir().unwrap();
        let store = AppStore::open(cfg.path().to_path_buf(), install.path().to_path_buf()).unwrap();
        (cfg, install, store)
    }

    #[test]
    fn opens_with_default_sqlite_in_install_dir_without_workspace() {
        let (_cfg, install, store) = test_store();
        assert!(install.path().join(database::DEFAULT_SQLITE_FILENAME).is_file());
        assert!(store.list().unwrap().is_empty());
        let doc = store.create_with_content("20261120", Format::Md, "# 日报\n\n完成模块重构").unwrap();
        assert_eq!(doc.date, "20261120");
        assert_eq!(store.list().unwrap().len(), 1);
        let history = store.list_history(Some("20261120")).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(store.read_history("20261120", &history[0].id).unwrap(), "# 日报\n\n完成模块重构");
    }

    #[test]
    fn migrates_legacy_default_sqlite_into_new_data_dir_and_keeps_existing_targets() {
        let cfg = tempfile::tempdir().unwrap();
        let legacy = tempfile::tempdir().unwrap();
        let data_dir = tempfile::tempdir().unwrap();

        {
            let legacy_store = AppStore::open(cfg.path().to_path_buf(), legacy.path().to_path_buf()).unwrap();
            legacy_store
                .create_with_content("20261212", Format::Txt, "旧安装目录中的日报")
                .unwrap();
        }
        assert!(legacy.path().join(database::DEFAULT_SQLITE_FILENAME).is_file());

        let migrated = AppStore::open_with_legacy(
            cfg.path().to_path_buf(),
            data_dir.path().to_path_buf(),
            Some(legacy.path()),
        )
        .unwrap();
        assert!(data_dir.path().join(database::DEFAULT_SQLITE_FILENAME).is_file());
        assert_eq!(
            migrated.read("20261212", Format::Txt).unwrap().content,
            "旧安装目录中的日报"
        );

        migrated
            .create_with_content("20261213", Format::Txt, "新数据目录的新日报")
            .unwrap();
        drop(migrated);

        let reopened = AppStore::open_with_legacy(
            cfg.path().to_path_buf(),
            data_dir.path().to_path_buf(),
            Some(legacy.path()),
        )
        .unwrap();
        assert_eq!(
            reopened.read("20261213", Format::Txt).unwrap().content,
            "新数据目录的新日报"
        );
    }

    #[test]
    fn skips_legacy_migration_when_custom_sqlite_path_is_configured() {
        let cfg = tempfile::tempdir().unwrap();
        let legacy = tempfile::tempdir().unwrap();
        let data_dir = tempfile::tempdir().unwrap();
        let custom_dir = tempfile::tempdir().unwrap();
        let custom_file = custom_dir.path().join("custom.sqlite");

        {
            let defaults = DatabaseSettings::default();
            let legacy_db = database::run_blocking(|| Database::connect(legacy.path(), &defaults))
                .unwrap();
            let record = JournalRecord::new("20261211", Format::Txt, "旧默认库数据");
            database::run_blocking(|| legacy_db.save(&record, None)).unwrap();
        }

        let mut stored = crate::settings::StoredSettings::default();
        stored.database.sqlite_path = custom_file.to_string_lossy().into_owned();
        crate::settings::save(&cfg.path().join(crate::settings::FILE_NAME), &stored).unwrap();

        let store = AppStore::open_with_legacy(
            cfg.path().to_path_buf(),
            data_dir.path().to_path_buf(),
            Some(legacy.path()),
        )
        .unwrap();
        assert!(!data_dir.path().join(database::DEFAULT_SQLITE_FILENAME).exists());
        assert!(custom_file.is_file());
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn journal_writes_always_use_txt_even_for_legacy_markdown_requests() {
        let (_cfg, _install, store) = test_store();
        let content = "# 字面文本\n\n- 保留全部字符\n";
        let created = store.create_with_content("20261210", Format::Md, content).unwrap();
        assert_eq!(created.filename, "20261210.txt");
        assert_eq!(created.format, Format::Txt);
        assert_eq!(created.content, content);
        let saved = store.save_with_mode("20261210", Format::Md, "更新后的纯文本", &created.revision, false).unwrap();
        assert_eq!(saved.format, Format::Txt);
        let database = store.connected_database().unwrap();
        let stored = database::run_blocking(|| database.read("20261210")).unwrap().unwrap();
        assert_eq!(stored.format, Format::Txt);
        assert_eq!(stored.content, "更新后的纯文本");
        assert!(store.list_history(Some("20261210")).unwrap().iter().all(|version| {
            version.format == Format::Txt && version.id.ends_with(".txt")
        }));
    }

    #[test]
    fn legacy_markdown_is_opened_as_txt_without_rewriting_content_or_history_ids() {
        let (_cfg, _install, store) = test_store();
        let database = store.connected_database().unwrap();
        let content = "# 旧日报\n\n| 项目 | 成果 |\n| --- | --- |\n| A | 完成 |\n";
        let legacy = JournalRecord::new("20261209", Format::Md, content);
        database::run_blocking(|| database.save(&legacy, None)).unwrap();
        database::run_blocking(|| database.record_history_at("20261209", Format::Md, content, 1_000_000, 1_700_000_000_000, 0)).unwrap();

        let opened = store.read("20261209", Format::Txt).unwrap();
        assert_eq!(opened.format, Format::Txt);
        assert_eq!(opened.filename, "20261209.txt");
        assert_eq!(opened.content, content);
        assert_eq!(opened.revision, legacy.revision);
        assert_eq!(store.list().unwrap()[0].format, Format::Txt);
        assert_eq!(store.search("旧日报", 10).unwrap()[0].format, Some(Format::Txt));
        let history = store.list_history(Some("20261209")).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].format, Format::Txt);
        assert!(history[0].id.ends_with(".md"));
        assert_eq!(store.read_history("20261209", &history[0].id).unwrap(), content);
        let untouched = database::run_blocking(|| database.read("20261209")).unwrap().unwrap();
        assert_eq!(untouched, legacy);

        let saved = store.save_with_mode("20261209", Format::Txt, "保留原文后追加说明", &opened.revision, false).unwrap();
        assert_eq!(saved.format, Format::Txt);
        assert_eq!(store.read_history("20261209", &history[0].id).unwrap(), content);
        assert_eq!(store.list_history(Some("20261209")).unwrap().len(), 2);
    }

    #[test]
    fn txt_zip_export_preserves_colliding_legacy_history_versions() {
        let (_cfg, _install, store) = test_store();
        let database = store.connected_database().unwrap();
        let content = "# 旧格式原文\n";
        let legacy = JournalRecord::new("20261208", Format::Md, content);
        database::run_blocking(|| database.save(&legacy, None)).unwrap();
        let hash = &legacy.revision[..8];
        let records: Vec<_> = [Format::Md, Format::Txt].into_iter().map(|format| database::HistoryRecord {
            id: format!("1700000000000-{hash}.{}", format.extension()),
            date: legacy.date.clone(),
            saved_at: 1_700_000_000_000,
            format,
            content_hash: hash.into(),
            bytes: content.len(),
            content: content.into(),
        }).collect();
        database::run_blocking(|| database.upsert_history_records(&records)).unwrap();
        let target = tempfile::tempdir().unwrap();
        let zip_path = target.path().join("legacy.zip");
        let exported = store.export_all_to_zip(&zip_path, true, false, true).unwrap();
        assert_eq!(exported.history, 2);
        let mut archive = zip::ZipArchive::new(fs::File::open(zip_path).unwrap()).unwrap();
        let names: Vec<_> = (0..archive.len()).map(|index| archive.by_index(index).unwrap().name().to_string()).collect();
        assert!(names.contains(&"journals/20261208.txt".into()));
        assert_eq!(names.iter().filter(|name| name.starts_with("history/")).count(), 2);
        assert!(names.iter().all(|name| name.ends_with(".txt")));
        assert_eq!(names.iter().collect::<HashSet<_>>().len(), names.len());
        assert_eq!(database::run_blocking(|| database.list_all_history_records()).unwrap().len(), 2);
    }

    #[test]
    fn switching_to_empty_custom_sqlite_migrates_journals_summaries_and_history() {
        let (_cfg, _install, mut store) = test_store();
        store.create_with_content("20261120", Format::Md, "第一天日报").unwrap();
        let summary = SummaryRecord {
            id: "sum-1".into(),
            start_date: "20261120".into(),
            end_date: "20261120".into(),
            dates: vec!["20261120".into()],
            mode: "ai".into(),
            prompt: "总结".into(),
            provider_name: "DeepSeek".into(),
            content: "总结内容".into(),
            created_at: 1000,
            updated_at: 1000,
        };
        store.save_summary(&summary).unwrap();

        let custom_dir = tempfile::tempdir().unwrap();
        let custom_path = custom_dir.path().join("moved.sqlite").to_string_lossy().into_owned();
        let mut next_db = store.database_settings().clone();
        next_db.sqlite_path = custom_path.clone();

        let (prepared, pool, _had_settings) = store.prepare_database_settings(&next_db).unwrap();
        store.accept_database(prepared, pool);

        assert!(Path::new(&custom_path).is_file());
        assert_eq!(store.list().unwrap().len(), 1);
        assert_eq!(store.list_summaries(Some("20261120"), Some("20261120")).unwrap().len(), 1);
        assert_eq!(store.list_history(Some("20261120")).unwrap().len(), 1);
    }

    #[test]
    fn batch_export_to_zip_writes_journals_and_history_as_txt() {
        let (_cfg, _install, store) = test_store();
        store.create_with_content("20261120", Format::Md, "日报正文 MD").unwrap();
        store.create_with_content("20261121", Format::Txt, "日报正文 TXT").unwrap();
        store.save_summary(&SummaryRecord {
            id: "12345678-abcd".into(),
            start_date: "20261118".into(),
            end_date: "20261122".into(),
            dates: vec!["20261120".into()],
            mode: "ai".into(),
            prompt: "".into(),
            provider_name: "".into(),
            content: "周总结".into(),
            created_at: 100,
            updated_at: 100,
        }).unwrap();

        let export_dir = tempfile::tempdir().unwrap();
        let zip_path = export_dir.path().join("workreport-export.zip");
        let result = store.export_all_to_zip(&zip_path, true, true, true).unwrap();
        assert_eq!(result.journals, 2);
        assert_eq!(result.summaries, 1);
        assert_eq!(result.history, 2);
        assert!(zip_path.is_file());

        let file = fs::File::open(&zip_path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        assert_eq!(archive.len(), 5);
        let names: Vec<String> = (0..archive.len())
            .map(|i| archive.by_index(i).unwrap().name().to_string())
            .collect();
        assert!(names.contains(&"journals/20261120.txt".to_string()));
        assert!(names.contains(&"journals/20261121.txt".to_string()));
        assert!(names.contains(&"summaries/总结_20261118-20261122_12345678.md".to_string()));
        assert!(names.iter().any(|name| name.starts_with("history/20261120/") && name.ends_with(".txt")));
        assert!(names.iter().any(|name| name.starts_with("history/20261121/") && name.ends_with(".txt")));

        let partial_zip = export_dir.path().join("journals-only.zip");
        let partial = store.export_all_to_zip(&partial_zip, true, false, false).unwrap();
        assert_eq!(partial.journals, 2);
        assert_eq!(partial.summaries, 0);
        assert_eq!(partial.history, 0);
        let partial_archive = zip::ZipArchive::new(fs::File::open(&partial_zip).unwrap()).unwrap();
        assert_eq!(partial_archive.len(), 2);
    }

    #[test]
    fn backup_and_restore_sqlite_icloud_round_trip() {
        let (_cfg, _install, mut store) = test_store();
        let icloud_dir = tempfile::tempdir().unwrap();
        let doc = store.create_with_content("20261120", Format::Md, "备份前的内容").unwrap();
        let mut override_settings = store.database_settings().clone();
        override_settings.icloud_backup_directory = icloud_dir.path().to_string_lossy().into_owned();

        let backup = store.backup_sqlite_to_icloud(Some(&override_settings)).unwrap();
        assert_eq!(backup.counts.journals, 1);

        // Mutate DB after backup
        store
            .save_with_mode("20261120", Format::Md, "备份后被修改的内容", &doc.revision, false)
            .unwrap();
        store.create_with_content("20261121", Format::Txt, "新增第二天").unwrap();
        assert_eq!(store.list().unwrap().len(), 2);

        // Restore from iCloud snapshot restores exact snapshot state
        let restored = store
            .restore_sqlite_from_icloud(icloud_dir.path(), &backup.entry.filename)
            .unwrap();
        assert_eq!(restored.counts.journals, 1);
        assert_eq!(store.list().unwrap().len(), 1);
        assert_eq!(store.read("20261120", Format::Md).unwrap().content, "备份前的内容");
    }

    #[test]
    fn app_settings_persist_in_database_and_survive_icloud_restore() {
        let (cfg, install, mut store) = test_store();
        let icloud_dir = tempfile::tempdir().unwrap();

        let mut settings = store.stored_settings().unwrap();
        settings.appearance.scale = 120;
        settings.ai.summary_prompt = "按项目结构化总结".into();
        store.save_app_settings_to_db(&settings).unwrap();

        // Local JSON stores only bootstrap database section, not app sections.
        let raw_json: serde_json::Value =
            serde_json::from_slice(&fs::read(store.settings_path()).unwrap()).unwrap();
        assert!(raw_json.get("appearance").is_none());
        assert!(raw_json.get("ai").is_none());
        assert!(raw_json.get("database").is_some());

        // Reopening AppStore reloads all app settings directly from the database.
        let reopened = AppStore::open(cfg.path().to_path_buf(), install.path().to_path_buf()).unwrap();
        let loaded = reopened.stored_settings().unwrap();
        assert_eq!(loaded.appearance.scale, 120);
        assert_eq!(loaded.ai.summary_prompt, "按项目结构化总结");

        // Snapshot to iCloud, mutate settings in DB, then restore from snapshot.
        let mut override_db = store.database_settings().clone();
        override_db.icloud_backup_directory = icloud_dir.path().to_string_lossy().into_owned();
        let backup = store.backup_sqlite_to_icloud(Some(&override_db)).unwrap();

        let mut mutated = store.stored_settings().unwrap();
        mutated.appearance.scale = 80;
        mutated.ai.summary_prompt = "已修改".into();
        store.save_app_settings_to_db(&mutated).unwrap();
        assert_eq!(store.stored_settings().unwrap().appearance.scale, 80);

        store
            .restore_sqlite_from_icloud(icloud_dir.path(), &backup.entry.filename)
            .unwrap();
        let after_restore = store.stored_settings().unwrap();
        assert_eq!(after_restore.appearance.scale, 120);
        assert_eq!(after_restore.ai.summary_prompt, "按项目结构化总结");
    }

    #[test]
    fn legacy_json_settings_migrate_into_database_on_open() {
        let cfg = tempfile::tempdir().unwrap();
        let install = tempfile::tempdir().unwrap();
        let mut legacy = crate::settings::StoredSettings::default();
        legacy.appearance.scale = 110;
        legacy.ai.generation_preference = "保留润色提示词".into();
        let mut raw_legacy = serde_json::to_value(&legacy).unwrap();
        raw_legacy["editor"] = serde_json::json!({
            "defaultTemplateId": "standard",
            "customTemplate": "新建日报时不应再自动填入此模板",
            "autoApplyTemplate": true
        });
        fs::write(
            cfg.path().join(crate::settings::FILE_NAME),
            serde_json::to_vec(&raw_legacy).unwrap(),
        )
        .unwrap();

        let store = AppStore::open(cfg.path().to_path_buf(), install.path().to_path_buf()).unwrap();
        let loaded = store.stored_settings().unwrap();
        assert_eq!(loaded.appearance.scale, 110);
        assert_eq!(loaded.ai.generation_preference, "保留润色提示词");
        assert!(serde_json::to_value(&loaded)
            .unwrap()
            .get("editor")
            .is_none());

        let raw_json: serde_json::Value =
            serde_json::from_slice(&fs::read(store.settings_path()).unwrap()).unwrap();
        assert!(raw_json.get("appearance").is_none());
        assert!(raw_json.get("editor").is_none());
    }

    #[test]
    fn inspect_and_import_legacy_workspace_supports_skip_overwrite_and_idempotency() {
        let (_cfg, _install, store) = test_store();
        store
            .create_with_content("20261009", Format::Md, "现有日报内容")
            .unwrap();

        let legacy_dir = tempfile::tempdir().unwrap();
        let legacy_root = legacy_dir.path();
        fs::create_dir_all(legacy_root.join("2026")).unwrap();
        fs::create_dir_all(legacy_root.join("summary")).unwrap();
        fs::create_dir_all(legacy_root.join(".history/20261008")).unwrap();

        fs::write(legacy_root.join("2026/20261008.txt"), "旧工作空间 1008").unwrap();
        fs::write(legacy_root.join("2026/20261009.md"), "旧工作空间 1009").unwrap();
        fs::write(
            legacy_root.join("summary/总结_20261008-20261009_20261010_090000.md"),
            "## 周总结\n- 完成导入设计",
        )
        .unwrap();
        fs::write(
            legacy_root.join(".history/20261008/1793002527102-50ccba3a.txt"),
            "历史快照 1008",
        )
        .unwrap();

        let preview = store.inspect_legacy_workspace(legacy_root).unwrap();
        assert_eq!(preview.journals_found, 2);
        assert_eq!(preview.journals_new, 1);
        assert_eq!(preview.journals_conflicting, 1);
        assert_eq!(preview.journals_identical, 0);
        assert_eq!(preview.summaries_found, 1);
        assert_eq!(preview.summaries_new, 1);
        assert_eq!(preview.history_found, 1);
        assert_eq!(preview.history_new, 1);

        // 1. Import skipping existing conflicting journal
        let first_import = store
            .import_legacy_workspace(
                legacy_root,
                crate::legacy_import::LegacyImportOptions {
                    include_journals: true,
                    include_summaries: true,
                    include_history: true,
                    overwrite_existing: false,
                },
            )
            .unwrap();
        assert_eq!(first_import.journals_imported, 1);
        assert_eq!(first_import.journals_overwritten, 0);
        assert_eq!(first_import.journals_skipped, 1);
        assert_eq!(first_import.summaries_imported, 1);
        assert_eq!(first_import.history_imported, 1);
        assert_eq!(store.read("20261008", Format::Txt).unwrap().content, "旧工作空间 1008");
        assert_eq!(store.read("20261009", Format::Md).unwrap().content, "现有日报内容");

        // 2. Re-inspect: 20261008 is now identical, 20261009 still conflicting, summary & history existing
        let second_preview = store.inspect_legacy_workspace(legacy_root).unwrap();
        assert_eq!(second_preview.journals_new, 0);
        assert_eq!(second_preview.journals_identical, 1);
        assert_eq!(second_preview.journals_conflicting, 1);
        assert_eq!(second_preview.summaries_new, 0);
        assert_eq!(second_preview.summaries_existing, 1);
        assert_eq!(second_preview.history_new, 0);
        assert_eq!(second_preview.history_existing, 1);

        // 3. Import with overwrite_existing: true -> overwrites 20261009 while snapshotting previous content
        let overwrite_import = store
            .import_legacy_workspace(
                legacy_root,
                crate::legacy_import::LegacyImportOptions {
                    include_journals: true,
                    include_summaries: true,
                    include_history: true,
                    overwrite_existing: true,
                },
            )
            .unwrap();
        assert_eq!(overwrite_import.journals_imported, 0);
        assert_eq!(overwrite_import.journals_overwritten, 1);
        assert_eq!(overwrite_import.journals_skipped, 1);
        assert_eq!(overwrite_import.summaries_imported, 0);
        assert_eq!(overwrite_import.summaries_skipped, 1);
        assert_eq!(overwrite_import.history_imported, 0);
        assert_eq!(overwrite_import.history_skipped, 1);
        assert_eq!(store.read("20261009", Format::Md).unwrap().content, "旧工作空间 1009");

        let history_1009 = store.list_history(Some("20261009")).unwrap();
        assert!(history_1009.len() >= 2);
        let has_prev_snapshot = history_1009.iter().any(|v| {
            store.read_history("20261009", &v.id).unwrap_or_default() == "现有日报内容"
        });
        assert!(has_prev_snapshot);
    }

    #[test]
    fn summary_index_cache_tracks_saves_deletes_and_cleanup() {
        let (_cfg, _install, store) = test_store();

        assert!(store.list_summaries(Some("20261101"), Some("20261130")).unwrap().is_empty());

        let s1 = SummaryRecord {
            id: "s-1".into(),
            start_date: "20261101".into(),
            end_date: "20261105".into(),
            dates: vec!["20261101".into(), "20261105".into()],
            mode: "ai".into(),
            prompt: "".into(),
            provider_name: "OpenAI".into(),
            content: "第一段总结".into(),
            created_at: 1000,
            updated_at: 1000,
        };
        let s2 = SummaryRecord {
            id: "s-2".into(),
            start_date: "20261103".into(),
            end_date: "20261110".into(),
            dates: vec!["20261103".into(), "20261110".into()],
            mode: "direct".into(),
            prompt: "".into(),
            provider_name: "直接总结".into(),
            content: "第二段总结".into(),
            created_at: 2000,
            updated_at: 2000,
        };

        store.save_summary(&s1).unwrap();
        store.save_summary(&s2).unwrap();

        let hit = store.list_summaries(Some("20261104"), Some("20261104")).unwrap();
        assert_eq!(hit.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["s-2", "s-1"]);
        assert!(store.list_summaries(Some("20261120"), Some("20261125")).unwrap().is_empty());

        store.delete_summary("s-2").unwrap();
        let after_delete = store.list_summaries(Some("20261104"), Some("20261104")).unwrap();
        assert_eq!(after_delete.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["s-1"]);

        let cleaned = store.cleanup_oldest_summaries(None).unwrap();
        assert_eq!(cleaned.deleted_count, 1);
        assert!(store.list_summaries(Some("20261101"), Some("20261110")).unwrap().is_empty());
    }
}
