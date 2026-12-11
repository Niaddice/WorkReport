//! Legacy workspace scanner and importer for migrating old WorkReport folders
//! (files, `.workreport-files.json`, `.history/`, `summary/`, `总结/`, and optional
//! legacy SQLite files) into the current SQLite database storage.

use crate::database::{content_revision, now_millis, HistoryRecord, JournalRecord, SummaryRecord};
use crate::workspace::Format;
use chrono::{Local, NaiveDate, NaiveDateTime, TimeZone};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    ConnectOptions,
};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Component, Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};

const MAX_SCAN_DEPTH: usize = 6;
const MAX_JOURNAL_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_SUMMARY_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_HISTORY_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyWorkspacePreview {
    pub source_path: String,
    pub journals_found: usize,
    pub journals_new: usize,
    pub journals_conflicting: usize,
    pub journals_identical: usize,
    pub summaries_found: usize,
    pub summaries_new: usize,
    pub summaries_existing: usize,
    pub history_found: usize,
    pub history_new: usize,
    pub history_existing: usize,
    pub has_legacy_sqlite: bool,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyImportOptions {
    #[serde(default = "default_true")]
    pub include_journals: bool,
    #[serde(default = "default_true")]
    pub include_summaries: bool,
    #[serde(default = "default_true")]
    pub include_history: bool,
    #[serde(default)]
    pub overwrite_existing: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyImportResult {
    pub source_path: String,
    pub journals_imported: usize,
    pub journals_overwritten: usize,
    pub journals_skipped: usize,
    pub summaries_imported: usize,
    pub summaries_skipped: usize,
    pub history_imported: usize,
    pub history_skipped: usize,
}

#[derive(Debug, Default)]
pub struct ScannedWorkspace {
    pub source_path: String,
    pub journals: Vec<JournalRecord>,
    pub summaries: Vec<SummaryRecord>,
    pub history: Vec<HistoryRecord>,
    pub has_legacy_sqlite: bool,
    pub warnings: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyCatalog {
    #[serde(default)]
    files: Vec<LegacyCatalogEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyCatalogEntry {
    feature: String,
    relative_path: String,
    #[serde(default)]
    date: String,
    #[serde(default)]
    start_date: String,
    #[serde(default)]
    end_date: String,
    #[serde(default)]
    stamp: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct LegacySettingsHint {
    summary: LegacySummaryHint,
    files: LegacyFilesHint,
    database: LegacyDatabaseHint,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct LegacySummaryHint {
    output_directory: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct LegacyFilesHint {
    summary: LegacyRuleHint,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct LegacyRuleHint {
    directory: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct LegacyDatabaseHint {
    sqlite_path: String,
}

pub fn validate_source_dir(source_dir: &Path) -> Result<PathBuf, String> {
    let raw = source_dir.to_string_lossy();
    if raw.trim().is_empty() || raw.contains('\0') {
        return Err("请选择有效的旧工作空间目录".into());
    }
    if !source_dir.is_absolute() {
        return Err("旧工作空间路径必须是绝对路径".into());
    }
    let meta = fs::symlink_metadata(source_dir)
        .map_err(|error| format!("无法访问所选工作空间目录：{error}"))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("所选路径不是有效的工作空间目录".into());
    }
    fs::canonicalize(source_dir).map_err(|error| format!("无法解析所选工作空间目录：{error}"))
}

fn is_valid_date(date: &str) -> bool {
    date.len() == 8
        && date.bytes().all(|b| b.is_ascii_digit())
        && NaiveDate::parse_from_str(date, "%Y%m%d").is_ok()
}

fn parse_format_ext(ext: Option<&str>) -> Option<Format> {
    match ext.map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("md") => Some(Format::Md),
        Some("txt") => Some(Format::Txt),
        _ => None,
    }
}

fn safe_relative_subpath(root: &Path, relative: &str) -> Option<PathBuf> {
    let trimmed = relative.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let rel_path = Path::new(&trimmed);
    if rel_path.is_absolute() {
        return None;
    }
    let mut joined = root.to_path_buf();
    for comp in rel_path.components() {
        match comp {
            Component::Normal(part) => joined.push(part),
            Component::CurDir => {}
            _ => return None,
        }
    }
    let meta = fs::symlink_metadata(&joined).ok()?;
    if meta.file_type().is_symlink() {
        return None;
    }
    let canonical = fs::canonicalize(&joined).ok()?;
    if !canonical.starts_with(root) {
        return None;
    }
    Some(canonical)
}

fn read_text_file_bounded(path: &Path, max_bytes: u64) -> Result<(String, u64), String> {
    let meta = fs::symlink_metadata(path).map_err(|error| format!("无法读取文件元数据：{error}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("不是普通文件".into());
    }
    if meta.len() > max_bytes {
        return Err("文件体积超过导入上限".into());
    }
    let content = fs::read_to_string(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::InvalidData {
            "文件不是有效的 UTF-8 文本".into()
        } else {
            format!("读取文件失败：{error}")
        }
    })?;
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok((content, mtime_ms))
}

fn short_hash(content: &str) -> String {
    let digest = Sha256::digest(content.as_bytes());
    digest.iter().take(4).map(|byte| format!("{byte:02x}")).collect()
}

pub fn deterministic_summary_id(start_date: &str, end_date: &str, content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(start_date.as_bytes());
    hasher.update(b"|");
    hasher.update(end_date.as_bytes());
    hasher.update(b"|");
    hasher.update(content.as_bytes());
    let hex_digest = format!("{:x}", hasher.finalize());
    format!("legacy-{}", &hex_digest[..29])
}

pub fn summary_dedup_key(start_date: &str, end_date: &str, content: &str) -> (String, String, String) {
    (
        start_date.to_string(),
        end_date.to_string(),
        content_revision(content),
    )
}

fn expand_summary_dates(start_date: &str, end_date: &str) -> Vec<String> {
    let Ok(start) = NaiveDate::parse_from_str(start_date, "%Y%m%d") else {
        return vec![start_date.to_string()];
    };
    let Ok(end) = NaiveDate::parse_from_str(end_date, "%Y%m%d") else {
        return vec![start_date.to_string()];
    };
    if start > end {
        return vec![start_date.to_string()];
    }
    let span = end.signed_duration_since(start).num_days();
    if span > 366 {
        return if start_date == end_date {
            vec![start_date.to_string()]
        } else {
            vec![start_date.to_string(), end_date.to_string()]
        };
    }
    let mut dates = Vec::with_capacity((span + 1) as usize);
    let mut current = start;
    while current <= end {
        dates.push(current.format("%Y%m%d").to_string());
        let Some(next) = current.succ_opt() else {
            break;
        };
        current = next;
    }
    dates
}

fn parse_stamp_millis(stamp: &str) -> Option<u64> {
    let naive = NaiveDateTime::parse_from_str(stamp.trim(), "%Y%m%d_%H%M%S").ok()?;
    let local_dt = Local.from_local_datetime(&naive).earliest()?;
    u64::try_from(local_dt.timestamp_millis()).ok()
}

fn parse_history_filename(name: &str) -> Option<(u64, String, Format)> {
    let (stamp, rest) = name.split_once('-')?;
    if !(10..=15).contains(&stamp.len()) || !stamp.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let (hash, ext) = rest.rsplit_once('.')?;
    if hash.len() != 8 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let format = parse_format_ext(Some(ext))?;
    let saved_at: u64 = stamp.parse().ok()?;
    Some((saved_at, hash.to_ascii_lowercase(), format))
}

fn parse_summary_filename(stem: &str) -> Option<(String, String, Option<String>)> {
    let bytes = stem.as_bytes();
    if bytes.len() < 17 {
        return None;
    }
    for i in 0..=bytes.len() - 17 {
        if !stem.is_char_boundary(i) || !stem.is_char_boundary(i + 17) {
            continue;
        }
        let slice = &stem[i..i + 17];
        if !slice.is_ascii() {
            continue;
        }
        let parts: Vec<&str> = slice.split('-').collect();
        if parts.len() == 2 && is_valid_date(parts[0]) && is_valid_date(parts[1]) && parts[0] <= parts[1]
        {
            let rest = &stem[i + 17..];
            let stamp = rest
                .strip_prefix('_')
                .and_then(|s| s.get(..15))
                .filter(|candidate| NaiveDateTime::parse_from_str(candidate, "%Y%m%d_%H%M%S").is_ok())
                .map(str::to_string);
            return Some((parts[0].to_string(), parts[1].to_string(), stamp));
        }
    }
    None
}

fn record_journal_candidate(
    journals: &mut BTreeMap<String, JournalRecord>,
    candidate: JournalRecord,
    prefer_replace: bool,
) {
    match journals.get(&candidate.date) {
        None => {
            journals.insert(candidate.date.clone(), candidate);
        }
        Some(existing) => {
            if prefer_replace {
                journals.insert(candidate.date.clone(), candidate);
                return;
            }
            let upgrade_format = existing.format == Format::Txt && candidate.format == Format::Md;
            let same_format_newer = existing.format == candidate.format
                && candidate.updated_at > existing.updated_at
                && !candidate.content.trim().is_empty();
            let fill_empty = existing.content.trim().is_empty() && !candidate.content.trim().is_empty();
            if upgrade_format || same_format_newer || fill_empty {
                journals.insert(candidate.date.clone(), candidate);
            }
        }
    }
}

fn collect_history_root(
    history_root: &Path,
    workspace_root: &Path,
    history_map: &mut HashMap<(String, String), HistoryRecord>,
    warnings: &mut Vec<String>,
) {
    let Ok(meta) = fs::symlink_metadata(history_root) else {
        return;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return;
    }
    let Ok(canonical_dir) = fs::canonicalize(history_root) else {
        return;
    };
    if !canonical_dir.starts_with(workspace_root) {
        return;
    }
    let Ok(day_entries) = fs::read_dir(&canonical_dir) else {
        return;
    };
    for day_entry in day_entries.flatten() {
        let Ok(day_meta) = fs::symlink_metadata(day_entry.path()) else {
            continue;
        };
        if day_meta.file_type().is_symlink() || !day_meta.is_dir() {
            continue;
        }
        let date = day_entry.file_name().to_string_lossy().into_owned();
        if !is_valid_date(&date) {
            continue;
        }
        let Ok(files) = fs::read_dir(day_entry.path()) else {
            continue;
        };
        for file_entry in files.flatten() {
            let file_name = file_entry.file_name().to_string_lossy().into_owned();
            let Some((saved_at, _parsed_hash, format)) = parse_history_filename(&file_name) else {
                continue;
            };
            let key = (date.clone(), file_name.clone());
            if history_map.contains_key(&key) {
                continue;
            }
            match read_text_file_bounded(&file_entry.path(), MAX_HISTORY_FILE_BYTES) {
                Ok((content, _)) => {
                    if content.trim().is_empty() {
                        continue;
                    }
                    let bytes = content.len();
                    let content_hash = short_hash(&content);
                    history_map.insert(
                        key,
                        HistoryRecord {
                            id: file_name,
                            date: date.clone(),
                            saved_at,
                            format,
                            content_hash,
                            bytes,
                            content,
                        },
                    );
                }
                Err(reason) => {
                    if warnings.len() < 20 {
                        warnings.push(format!("已跳过历史文件 {date}/{file_name}：{reason}"));
                    }
                }
            }
        }
    }
}

fn collect_summary_dir(
    dir: &Path,
    workspace_root: &Path,
    seen_paths: &mut HashSet<PathBuf>,
    summaries_by_key: &mut HashMap<(String, String, String), SummaryRecord>,
    warnings: &mut Vec<String>,
) {
    let Ok(meta) = fs::symlink_metadata(dir) else {
        return;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return;
    }
    let Ok(canonical_dir) = fs::canonicalize(dir) else {
        return;
    };
    if !canonical_dir.starts_with(workspace_root) {
        return;
    }
    let Ok(entries) = fs::read_dir(&canonical_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if file_meta.file_type().is_symlink() || !file_meta.is_file() {
            continue;
        }
        let Ok(canonical_file) = fs::canonicalize(&path) else {
            continue;
        };
        if !canonical_file.starts_with(workspace_root) || !seen_paths.insert(canonical_file.clone()) {
            continue;
        }
        let Some(format) = parse_format_ext(path.extension().and_then(|e| e.to_str())) else {
            continue;
        };
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some((start_date, end_date, stamp)) = parse_summary_filename(stem) else {
            continue;
        };
        match read_text_file_bounded(&canonical_file, MAX_SUMMARY_FILE_BYTES) {
            Ok((content, mtime_ms)) => {
                if content.trim().is_empty() {
                    continue;
                }
                let ts = stamp
                    .as_deref()
                    .and_then(parse_stamp_millis)
                    .unwrap_or(if mtime_ms > 0 { mtime_ms } else { now_millis() });
                let key = summary_dedup_key(&start_date, &end_date, &content);
                summaries_by_key.entry(key).or_insert_with(|| SummaryRecord {
                    id: deterministic_summary_id(&start_date, &end_date, &content),
                    dates: expand_summary_dates(&start_date, &end_date),
                    start_date,
                    end_date,
                    mode: if format == Format::Txt { "direct" } else { "ai" }.into(),
                    prompt: String::new(),
                    provider_name: "历史导入".into(),
                    content,
                    created_at: ts,
                    updated_at: ts,
                });
            }
            Err(reason) => {
                if warnings.len() < 20 {
                    warnings.push(format!(
                        "已跳过总结文件 {}：{reason}",
                        path.file_name().unwrap_or_default().to_string_lossy()
                    ));
                }
            }
        }
    }
}

fn should_skip_journal_dir(name: &str, summary_dir_names: &HashSet<String>) -> bool {
    if name.starts_with('.') {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "node_modules" | "target" | "dist" | "excel" | "summary" | "summaries" | "history"
    ) || name == "总结"
        || summary_dir_names.contains(&lower)
}

fn walk_fallback_journals(
    dir: &Path,
    workspace_root: &Path,
    depth: usize,
    summary_dir_names: &HashSet<String>,
    seen_paths: &mut HashSet<PathBuf>,
    journals: &mut BTreeMap<String, JournalRecord>,
    warnings: &mut Vec<String>,
) {
    if depth > MAX_SCAN_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if meta.is_dir() {
            if should_skip_journal_dir(&name, summary_dir_names) {
                continue;
            }
            walk_fallback_journals(
                &path,
                workspace_root,
                depth + 1,
                summary_dir_names,
                seen_paths,
                journals,
                warnings,
            );
            continue;
        }
        if !meta.is_file() || name.starts_with('.') {
            continue;
        }
        let Some(format) = parse_format_ext(path.extension().and_then(|e| e.to_str())) else {
            continue;
        };
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !is_valid_date(stem) {
            continue;
        }
        let Ok(canonical) = fs::canonicalize(&path) else {
            continue;
        };
        if !canonical.starts_with(workspace_root) || !seen_paths.insert(canonical.clone()) {
            continue;
        }
        match read_text_file_bounded(&canonical, MAX_JOURNAL_FILE_BYTES) {
            Ok((content, mtime_ms)) => {
                let record = JournalRecord {
                    date: stem.to_string(),
                    format,
                    revision: content_revision(&content),
                    content,
                    updated_at: mtime_ms,
                };
                record_journal_candidate(journals, record, false);
            }
            Err(reason) => {
                if warnings.len() < 20 {
                    warnings.push(format!("已跳过日报文件 {name}：{reason}"));
                }
            }
        }
    }
}

async fn read_legacy_sqlite(
    db_path: &Path,
    journals: &mut BTreeMap<String, JournalRecord>,
    summaries_by_key: &mut HashMap<(String, String, String), SummaryRecord>,
    history_map: &mut HashMap<(String, String), HistoryRecord>,
    warnings: &mut Vec<String>,
) -> bool {
    let options = SqliteConnectOptions::new()
        .filename(db_path)
        .read_only(true)
        .busy_timeout(Duration::from_secs(3))
        .disable_statement_logging();
    let Ok(pool) = SqlitePoolOptions::new()
        .max_connections(1)
        .acquire_timeout(Duration::from_secs(5))
        .connect_with(options)
        .await
    else {
        return false;
    };

    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('workreport_journal', 'workreport_summary', 'workreport_history')",
    )
    .fetch_all(&pool)
    .await
    .unwrap_or_default();
    if tables.is_empty() {
        pool.close().await;
        return false;
    }

    if tables.iter().any(|t| t == "workreport_journal") {
        let cols: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info('workreport_journal')")
            .fetch_all(&pool)
            .await
            .unwrap_or_default();
        let has_updated_at = cols.iter().any(|c| c == "updated_at");
        let sql = if has_updated_at {
            "SELECT journal_date, format, content, updated_at FROM workreport_journal"
        } else {
            "SELECT journal_date, format, content, 0 FROM workreport_journal"
        };
        if let Ok(rows) = sqlx::query_as::<_, (String, String, String, i64)>(sql)
            .fetch_all(&pool)
            .await
        {
            for (date, format_raw, content, updated_at) in rows {
                if !is_valid_date(&date) {
                    continue;
                }
                let Some(format) = parse_format_ext(Some(format_raw.trim())) else {
                    continue;
                };
                let record = JournalRecord {
                    date,
                    format,
                    revision: content_revision(&content),
                    content,
                    updated_at: u64::try_from(updated_at).unwrap_or(0),
                };
                record_journal_candidate(journals, record, false);
            }
        } else if warnings.len() < 20 {
            warnings.push("读取旧工作空间 SQLite 日报表时部分记录格式不兼容".into());
        }
    }

    if tables.iter().any(|t| t == "workreport_summary") {
        if let Ok(rows) = sqlx::query_as::<_, (String, String, String, String, String, String, String, String, i64, i64)>(
            "SELECT id, start_date, end_date, dates_json, mode, prompt, provider_name, content, created_at, updated_at FROM workreport_summary",
        )
        .fetch_all(&pool)
        .await
        {
            for (id, start_date, end_date, dates_json, mode, prompt, provider_name, content, created_at, updated_at) in rows {
                if !is_valid_date(&start_date)
                    || !is_valid_date(&end_date)
                    || start_date > end_date
                    || content.trim().is_empty()
                {
                    continue;
                }
                let dates: Vec<String> = serde_json::from_str(&dates_json)
                    .unwrap_or_else(|_| expand_summary_dates(&start_date, &end_date));
                let key = summary_dedup_key(&start_date, &end_date, &content);
                let normalized_id = if !id.trim().is_empty() && id.len() <= 36 {
                    id
                } else {
                    deterministic_summary_id(&start_date, &end_date, &content)
                };
                summaries_by_key.entry(key).or_insert_with(|| SummaryRecord {
                    id: normalized_id,
                    start_date,
                    end_date,
                    dates,
                    mode,
                    prompt,
                    provider_name,
                    content,
                    created_at: u64::try_from(created_at).unwrap_or(0),
                    updated_at: u64::try_from(updated_at).unwrap_or(0),
                });
            }
        }
    }

    if tables.iter().any(|t| t == "workreport_history") {
        if let Ok(rows) = sqlx::query_as::<_, (String, String, i64, String, String, i64, String)>(
            "SELECT id, journal_date, saved_at, format, content_hash, bytes, content FROM workreport_history",
        )
        .fetch_all(&pool)
        .await
        {
            for (id, date, saved_at, format_raw, content_hash, bytes, content) in rows {
                if !is_valid_date(&date) || id.trim().is_empty() || content.trim().is_empty() {
                    continue;
                }
                let Some(format) = parse_format_ext(Some(format_raw.trim())) else {
                    continue;
                };
                history_map
                    .entry((date.clone(), id.clone()))
                    .or_insert_with(|| HistoryRecord {
                        id,
                        date,
                        saved_at: u64::try_from(saved_at).unwrap_or(0),
                        format,
                        content_hash: if content_hash.is_empty() {
                            short_hash(&content)
                        } else {
                            content_hash
                        },
                        bytes: usize::try_from(bytes).unwrap_or_else(|_| content.len()),
                        content,
                    });
            }
        }
    }

    pool.close().await;
    true
}

pub async fn scan_workspace(
    source_dir: &Path,
    active_sqlite_path: Option<&Path>,
) -> Result<ScannedWorkspace, String> {
    let root = validate_source_dir(source_dir)?;
    let mut warnings = Vec::new();
    let mut journals: BTreeMap<String, JournalRecord> = BTreeMap::new();
    let mut summaries_by_key: HashMap<(String, String, String), SummaryRecord> = HashMap::new();
    let mut history_map: HashMap<(String, String), HistoryRecord> = HashMap::new();
    let mut seen_journal_paths: HashSet<PathBuf> = HashSet::new();
    let mut seen_summary_paths: HashSet<PathBuf> = HashSet::new();

    let mut summary_dirs = vec![
        root.join("summary"),
        root.join("summaries"),
        root.join("总结"),
    ];
    let mut summary_dir_names = HashSet::new();
    let mut sqlite_candidates = vec![root.join("workreport.sqlite"), root.join("workreport.db")];

    if let Some(settings_path) = safe_relative_subpath(&root, "workreport.json") {
        if let Ok((raw, _)) = read_text_file_bounded(&settings_path, MAX_JOURNAL_FILE_BYTES) {
            if let Ok(hint) = serde_json::from_str::<LegacySettingsHint>(&raw) {
                for custom_summary in [
                    hint.summary.output_directory.trim(),
                    hint.files.summary.directory.trim(),
                ] {
                    if !custom_summary.is_empty() {
                        if let Some(resolved) = safe_relative_subpath(&root, custom_summary) {
                            if let Some(name) = resolved.file_name().and_then(|n| n.to_str()) {
                                summary_dir_names.insert(name.to_ascii_lowercase());
                            }
                            if !summary_dirs.contains(&resolved) {
                                summary_dirs.push(resolved);
                            }
                        }
                    }
                }
                let sqlite_hint = hint.database.sqlite_path.trim();
                if !sqlite_hint.is_empty() {
                    if let Some(resolved) = safe_relative_subpath(&root, sqlite_hint) {
                        if !sqlite_candidates.contains(&resolved) {
                            sqlite_candidates.push(resolved);
                        }
                    }
                }
            }
        }
    }

    // 1. Read `.workreport-files.json` catalog if present.
    if let Some(catalog_path) = safe_relative_subpath(&root, crate::file_rules::CATALOG_FILE) {
        match read_text_file_bounded(&catalog_path, MAX_JOURNAL_FILE_BYTES) {
            Ok((raw, _)) => match serde_json::from_str::<LegacyCatalog>(&raw) {
                Ok(catalog) => {
                    for entry in catalog.files {
                        let Some(file_path) = safe_relative_subpath(&root, &entry.relative_path)
                        else {
                            continue;
                        };
                        let Some(format) =
                            parse_format_ext(file_path.extension().and_then(|e| e.to_str()))
                        else {
                            continue;
                        };
                        match entry.feature.as_str() {
                            "journal" => {
                                if !is_valid_date(&entry.date) {
                                    continue;
                                }
                                seen_journal_paths.insert(file_path.clone());
                                match read_text_file_bounded(&file_path, MAX_JOURNAL_FILE_BYTES) {
                                    Ok((content, mtime_ms)) => {
                                        let record = JournalRecord {
                                            date: entry.date,
                                            format,
                                            revision: content_revision(&content),
                                            content,
                                            updated_at: mtime_ms,
                                        };
                                        record_journal_candidate(&mut journals, record, false);
                                    }
                                    Err(reason) => {
                                        if warnings.len() < 20 {
                                            warnings.push(format!(
                                                "已跳过日报 {}：{reason}",
                                                entry.relative_path
                                            ));
                                        }
                                    }
                                }
                            }
                            "summary" => {
                                if !is_valid_date(&entry.start_date)
                                    || !is_valid_date(&entry.end_date)
                                    || entry.start_date > entry.end_date
                                {
                                    continue;
                                }
                                seen_summary_paths.insert(file_path.clone());
                                match read_text_file_bounded(&file_path, MAX_SUMMARY_FILE_BYTES) {
                                    Ok((content, mtime_ms)) => {
                                        if content.trim().is_empty() {
                                            continue;
                                        }
                                        let ts = parse_stamp_millis(&entry.stamp).unwrap_or(
                                            if mtime_ms > 0 { mtime_ms } else { now_millis() },
                                        );
                                        let key = summary_dedup_key(
                                            &entry.start_date,
                                            &entry.end_date,
                                            &content,
                                        );
                                        summaries_by_key.entry(key).or_insert_with(|| {
                                            SummaryRecord {
                                                id: deterministic_summary_id(
                                                    &entry.start_date,
                                                    &entry.end_date,
                                                    &content,
                                                ),
                                                dates: expand_summary_dates(
                                                    &entry.start_date,
                                                    &entry.end_date,
                                                ),
                                                start_date: entry.start_date,
                                                end_date: entry.end_date,
                                                mode: if format == Format::Txt {
                                                    "direct"
                                                } else {
                                                    "ai"
                                                }
                                                .into(),
                                                prompt: String::new(),
                                                provider_name: "历史导入".into(),
                                                content,
                                                created_at: ts,
                                                updated_at: ts,
                                            }
                                        });
                                    }
                                    Err(reason) => {
                                        if warnings.len() < 20 {
                                            warnings.push(format!(
                                                "已跳过总结 {}：{reason}",
                                                entry.relative_path
                                            ));
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                Err(_) => warnings.push("旧目录索引 .workreport-files.json 格式无效，已回退目录扫描".into()),
            },
            Err(reason) => warnings.push(format!("无法读取索引文件 .workreport-files.json：{reason}")),
        }
    }

    // 2. Collect history snapshots from `.history/` and `history/`.
    collect_history_root(&root.join(".history"), &root, &mut history_map, &mut warnings);
    collect_history_root(&root.join("history"), &root, &mut history_map, &mut warnings);

    // 3. Collect summary files from known/custom summary directories.
    for dir in summary_dirs {
        collect_summary_dir(
            &dir,
            &root,
            &mut seen_summary_paths,
            &mut summaries_by_key,
            &mut warnings,
        );
    }

    // 4. Fallback recursive walk for journals (`YYYYMMDD.md` / `YYYYMMDD.txt`).
    walk_fallback_journals(
        &root,
        &root,
        0,
        &summary_dir_names,
        &mut seen_journal_paths,
        &mut journals,
        &mut warnings,
    );

    // 5. Optional legacy SQLite inside old workspace (skip if identical to active SQLite file).
    let active_canonical = active_sqlite_path.and_then(|p| fs::canonicalize(p).ok());
    let mut has_legacy_sqlite = false;
    for candidate in sqlite_candidates {
        let Ok(meta) = fs::symlink_metadata(&candidate) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        let Ok(canonical_db) = fs::canonicalize(&candidate) else {
            continue;
        };
        if !canonical_db.starts_with(&root) {
            continue;
        }
        if active_canonical.as_ref() == Some(&canonical_db) {
            continue;
        }
        if read_legacy_sqlite(
            &canonical_db,
            &mut journals,
            &mut summaries_by_key,
            &mut history_map,
            &mut warnings,
        )
        .await
        {
            has_legacy_sqlite = true;
        }
    }

    let mut summaries: Vec<SummaryRecord> = summaries_by_key.into_values().collect();
    summaries.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| b.start_date.cmp(&a.start_date))
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut history: Vec<HistoryRecord> = history_map.into_values().collect();
    history.sort_by(|a, b| {
        b.date
            .cmp(&a.date)
            .then_with(|| b.saved_at.cmp(&a.saved_at))
            .then_with(|| b.id.cmp(&a.id))
    });

    Ok(ScannedWorkspace {
        source_path: root.to_string_lossy().into_owned(),
        journals: journals.into_values().collect(),
        summaries,
        history,
        has_legacy_sqlite,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;

    #[test]
    fn scans_classic_workspace_with_catalog_history_and_summaries() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        fs::create_dir_all(root.join("2026")).unwrap();
        fs::create_dir_all(root.join("summary")).unwrap();
        fs::create_dir_all(root.join("总结")).unwrap();
        fs::create_dir_all(root.join(".history/20261102")).unwrap();
        fs::create_dir_all(root.join(".backup-20261021")).unwrap();
        fs::create_dir_all(root.join("excel")).unwrap();

        fs::write(root.join("2026/20261008.txt"), "10月8日工作内容").unwrap();
        fs::write(root.join("2026/20261009.md"), "# 10月9日\n- 完成登录页").unwrap();
        // Uncataloged journal discovered via fallback scan
        fs::write(root.join("2026/20261120.md"), "# 11月20日\n- 收尾").unwrap();
        // Backup directory must be ignored
        fs::write(root.join(".backup-20261021/20261008.txt"), "旧备份内容").unwrap();

        fs::write(
            root.join("summary/总结_20261102-20261106_20261106_171515.md"),
            "## 按项目总结\n- 项目A上线",
        )
        .unwrap();
        fs::write(
            root.join("总结/总结_20261023-20261023_20261028_145934.txt"),
            "10月23日总结",
        )
        .unwrap();

        fs::write(
            root.join(".history/20261102/1793580386153-e86dd77a.md"),
            "历史草稿1",
        )
        .unwrap();
        fs::write(
            root.join(".history/20261102/1793609887464-9d7ba7e4.md"),
            "历史草稿2",
        )
        .unwrap();

        fs::write(
            root.join(".workreport-files.json"),
            r#"{
  "version": 1,
  "files": [
    {
      "feature": "journal",
      "relativePath": "2026/20261008.txt",
      "date": "20261008",
      "startDate": "20261008",
      "endDate": "20261008",
      "stamp": "20261008_000000"
    },
    {
      "feature": "journal",
      "relativePath": "2026/20261009.md",
      "date": "20261009",
      "startDate": "20261009",
      "endDate": "20261009",
      "stamp": "20261009_000000"
    },
    {
      "feature": "summary",
      "relativePath": "summary/总结_20261102-20261106_20261106_171515.md",
      "date": "20261106",
      "startDate": "20261102",
      "endDate": "20261106",
      "stamp": "20261106_171515"
    }
  ]
}"#,
        )
        .unwrap();

        let scanned = crate::database::run_blocking(|| async move {
            scan_workspace(root, None).await
        })
        .unwrap();

        assert_eq!(scanned.journals.len(), 3);
        assert_eq!(scanned.journals[0].date, "20261008");
        assert_eq!(scanned.journals[0].format, Format::Txt);
        assert_eq!(scanned.journals[0].content, "10月8日工作内容");
        assert_eq!(scanned.journals[1].date, "20261009");
        assert_eq!(scanned.journals[1].format, Format::Md);
        assert_eq!(scanned.journals[2].date, "20261120");
        assert!(!scanned.has_legacy_sqlite);

        assert_eq!(scanned.summaries.len(), 2);
        let weekly = scanned
            .summaries
            .iter()
            .find(|s| s.start_date == "20261102")
            .unwrap();
        assert_eq!(weekly.end_date, "20261106");
        assert_eq!(weekly.dates.len(), 5);
        assert_eq!(weekly.mode, "ai");

        let daily_sum = scanned
            .summaries
            .iter()
            .find(|s| s.start_date == "20261023")
            .unwrap();
        assert_eq!(daily_sum.mode, "direct");

        assert_eq!(scanned.history.len(), 2);
        assert_eq!(scanned.history[0].date, "20261102");
    }

    #[test]
    fn scans_legacy_sqlite_inside_old_workspace_without_touching_active_db() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let db_file = root.join("workreport.sqlite");
        let db_settings = crate::database::Settings {
            sqlite_path: db_file.to_string_lossy().into_owned(),
            ..Default::default()
        };

        crate::database::run_blocking(|| async {
            let db = Database::connect(root, &db_settings).await?;
            db.save(&JournalRecord::new("20261001", Format::Md, "旧库日报"), None)
                .await?;
            db.save_summary(&SummaryRecord {
                id: "sum-1".into(),
                start_date: "20261001".into(),
                end_date: "20261001".into(),
                dates: vec!["20261001".into()],
                mode: "ai".into(),
                prompt: "p".into(),
                provider_name: "OpenAI".into(),
                content: "旧库总结".into(),
                created_at: 1000,
                updated_at: 1000,
            })
            .await?;
            db.record_history_at("20261001", Format::Md, "旧库历史", 1024 * 1024, 1700000000000, 0)
                .await?;
            db.close().await;
            Ok(())
        })
        .unwrap();

        let scanned = crate::database::run_blocking(|| async move {
            scan_workspace(root, None).await
        })
        .unwrap();

        assert!(scanned.has_legacy_sqlite);
        assert_eq!(scanned.journals.len(), 1);
        assert_eq!(scanned.journals[0].content, "旧库日报");
        assert_eq!(scanned.summaries.len(), 1);
        assert_eq!(scanned.summaries[0].id, "sum-1");
        assert_eq!(scanned.history.len(), 1);
        assert_eq!(scanned.history[0].content, "旧库历史");
    }
}
