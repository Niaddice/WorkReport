//! Database storage for journals, summaries, and history snapshots.
//! SQL parameters and connection options are bound separately from statement text.

use crate::workspace::Format;
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
    ConnectOptions, SqlitePool,
};
use std::{
    collections::HashSet,
    fmt,
    fs,
    future::Future,
    path::{Component, Path, PathBuf},
    sync::OnceLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
const QUERY_TIMEOUT: Duration = Duration::from_secs(30);
pub const DEFAULT_SQLITE_FILENAME: &str = "workreport.sqlite";
pub const MIN_ICLOUD_RETENTION: u32 = 1;
pub const MAX_ICLOUD_RETENTION: u32 = 50;
pub const DEFAULT_ICLOUD_RETENTION: u32 = 10;
/// 历史总结存储上限的可配置范围：100 MB – 1 GB，步进 100 MB，默认 100 MB。
pub const MIN_HISTORY_LIMIT_BYTES: u64 = 100 * 1024 * 1024;
pub const MAX_HISTORY_LIMIT_BYTES: u64 = 1024 * 1024 * 1024;
pub const DEFAULT_HISTORY_LIMIT_BYTES: u64 = 100 * 1024 * 1024;
const MAX_VERSIONS_PER_DAY: usize = 100;
const MAX_HISTORY_CONTENT_BYTES: usize = 2 * 1024 * 1024;
pub const AUTO_HISTORY_INTERVAL_MILLIS: u64 = 60_000;

#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    #[default]
    Sqlite,
}

impl<'de> Deserialize<'de> for Engine {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        match value.to_ascii_lowercase().as_str() {
            "sqlite" | "mysql" | "postgres" | "" => Ok(Self::Sqlite),
            _ => Err(serde::de::Error::custom(format!("不支持的数据库引擎：{value}"))),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CloudProvider {
    #[default]
    Icloud,
    Webdav,
    Dropbox,
    Github,
}

pub const DEFAULT_DROPBOX_PATH: &str = "/WorkReport";
pub const DEFAULT_GITHUB_BRANCH: &str = "main";
pub const DEFAULT_GITHUB_PATH: &str = "workreport-backup.sqlite";

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub engine: Engine,
    pub sqlite_path: String,
    /// 历史版本占用的最大字节数，超出后从最旧的一天开始清理。
    pub history_limit_bytes: u64,
    /// 是否开启云端自动备份。
    #[serde(alias = "icloudBackupEnabled")]
    pub cloud_backup_enabled: bool,
    /// 云端备份方式：iCloud、WebDAV、Dropbox 或 GitHub。
    pub cloud_backup_provider: CloudProvider,
    /// 自定义 iCloud 备份目录；留空时使用 macOS 默认 iCloud Drive 路径。
    pub icloud_backup_directory: String,
    /// iCloud 备份保留的最近份数。
    pub icloud_retention_count: u32,
    /// WebDAV 服务器地址（如 https://dav.example.com/dav/WorkReport）。
    pub webdav_url: String,
    /// WebDAV 用户名。
    pub webdav_username: String,
    /// WebDAV 密码 / 应用专用密码。
    pub webdav_password: String,
    /// Dropbox 访问令牌（OAuth Access Token）。
    pub dropbox_access_token: String,
    /// Dropbox 备份目录（默认 /WorkReport）。
    pub dropbox_path: String,
    /// GitHub 备份仓库（owner/repo）。
    pub github_repo: String,
    /// GitHub 备份分支（默认 main）。
    pub github_branch: String,
    /// GitHub 仓库内备份文件路径（默认 workreport-backup.sqlite）。
    pub github_path: String,
    /// GitHub 访问令牌（留空时回退读取本机已登录的 GitHub 凭据）。
    pub github_token: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            engine: Engine::Sqlite,
            sqlite_path: String::new(),
            history_limit_bytes: DEFAULT_HISTORY_LIMIT_BYTES,
            cloud_backup_enabled: false,
            cloud_backup_provider: CloudProvider::Icloud,
            icloud_backup_directory: String::new(),
            icloud_retention_count: DEFAULT_ICLOUD_RETENTION,
            webdav_url: String::new(),
            webdav_username: String::new(),
            webdav_password: String::new(),
            dropbox_access_token: String::new(),
            dropbox_path: DEFAULT_DROPBOX_PATH.to_string(),
            github_repo: String::new(),
            github_branch: DEFAULT_GITHUB_BRANCH.to_string(),
            github_path: DEFAULT_GITHUB_PATH.to_string(),
            github_token: String::new(),
        }
    }
}

impl fmt::Debug for Settings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Settings")
            .field("enabled", &self.enabled)
            .field("engine", &self.engine)
            .field("sqlite_path", &self.sqlite_path)
            .field("history_limit_bytes", &self.history_limit_bytes)
            .field("cloud_backup_enabled", &self.cloud_backup_enabled)
            .field("cloud_backup_provider", &self.cloud_backup_provider)
            .field("icloud_backup_directory", &self.icloud_backup_directory)
            .field("icloud_retention_count", &self.icloud_retention_count)
            .field("webdav_url", &self.webdav_url)
            .field("webdav_username", &self.webdav_username)
            .field(
                "webdav_password",
                &if self.webdav_password.is_empty() { "" } else { "***" },
            )
            .field(
                "dropbox_access_token",
                &if self.dropbox_access_token.is_empty() { "" } else { "***" },
            )
            .field("dropbox_path", &self.dropbox_path)
            .field("github_repo", &self.github_repo)
            .field("github_branch", &self.github_branch)
            .field("github_path", &self.github_path)
            .field(
                "github_token",
                &if self.github_token.is_empty() { "" } else { "***" },
            )
            .finish()
    }
}

pub fn default_sqlite_path(install_dir: &Path) -> PathBuf {
    install_dir.join(DEFAULT_SQLITE_FILENAME)
}

fn has_valid_sqlite_extension(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|ext| ext.to_str()),
        Some(ext) if ext.eq_ignore_ascii_case("sqlite")
            || ext.eq_ignore_ascii_case("sqlite3")
            || ext.eq_ignore_ascii_case("db")
    )
}

pub fn validate_sqlite_path(value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err("SQLite 保存路径包含无效字符".into());
    }
    let path = Path::new(trimmed);
    if !has_valid_sqlite_extension(path) || path.file_name().is_none() {
        return Err("SQLite 文件扩展名须为 .sqlite、.sqlite3 或 .db".into());
    }
    if !path.is_absolute() {
        if trimmed.contains('\\')
            || !path
                .components()
                .all(|part| matches!(part, Component::Normal(_)))
        {
            return Err("SQLite 相对路径不能包含上级目录 ..".into());
        }
    } else if path
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("SQLite 路径不能包含上级目录 ..".into());
    }
    Ok(())
}

pub fn validate_icloud_directory(value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err("iCloud 备份目录包含无效字符".into());
    }
    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Err("自定义 iCloud 备份目录必须为绝对路径".into());
    }
    if path
        .components()
        .any(|part| matches!(part, Component::ParentDir))
    {
        return Err("iCloud 备份目录不能包含上级目录 ..".into());
    }
    Ok(())
}

pub fn normalize_webdav_url(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.len() > 2048 || trimmed.chars().any(char::is_control) {
        return Err("WebDAV 地址过长或包含无效字符".into());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "请填写完整的 WebDAV 地址，例如 https://dav.example.com/dav/WorkReport".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("WebDAV 地址须为有效的 HTTP 或 HTTPS URL".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("WebDAV 地址中请勿包含账号密码，请填写在下方用户名与密码栏中".into());
    }
    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

pub fn normalize_dropbox_path(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(DEFAULT_DROPBOX_PATH.to_string());
    }
    if trimmed.len() > 512 || trimmed.chars().any(char::is_control) || trimmed.contains('\\') {
        return Err("Dropbox 备份目录过长或包含无效字符".into());
    }
    if trimmed == "/" {
        return Ok("/".to_string());
    }
    let normalized = trimmed.trim_matches('/');
    if normalized.is_empty() {
        return Ok("/".to_string());
    }
    if normalized
        .split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err("Dropbox 备份目录不能包含连续斜杠、. 或 ..".into());
    }
    Ok(format!("/{normalized}"))
}

fn valid_github_slug(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && segment.len() <= 100
        && segment
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

pub fn normalize_github_repo(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.len() > 512 || trimmed.chars().any(char::is_control) {
        return Err("GitHub 仓库格式过长或包含无效字符".into());
    }
    let slug = if let Some(rest) = trimmed.strip_prefix("git@github.com:") {
        rest.trim_end_matches(".git").trim_matches('/')
    } else if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        let parsed = reqwest::Url::parse(trimmed)
            .map_err(|_| "请填写有效的 GitHub 仓库（如 owner/repo 或仓库 URL）".to_string())?;
        if !matches!(parsed.host_str(), Some(host) if host.eq_ignore_ascii_case("github.com")) {
            return Err("当前仅支持 github.com 仓库作为云端备份目标".into());
        }
        let path = parsed.path().trim_matches('/');
        let path = path.strip_suffix(".git").unwrap_or(path);
        return validate_github_repo_slug(path);
    } else {
        trimmed.trim_end_matches(".git").trim_matches('/')
    };
    validate_github_repo_slug(slug)
}

fn validate_github_repo_slug(slug: &str) -> Result<String, String> {
    let parts: Vec<&str> = slug.split('/').collect();
    if parts.len() != 2 || !valid_github_slug(parts[0]) || !valid_github_slug(parts[1]) {
        return Err("GitHub 仓库须为 owner/repo 格式，例如 alice/workreport-backup".into());
    }
    Ok(format!("{}/{}", parts[0], parts[1]))
}

pub fn normalize_github_branch(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.len() > 256
        || trimmed.chars().any(|ch| ch.is_control() || ch.is_whitespace())
        || trimmed.contains('\\')
        || trimmed.starts_with('/')
        || trimmed.ends_with('/')
        || trimmed.contains("..")
    {
        return Err("GitHub 分支名称无效".into());
    }
    Ok(trimmed.to_string())
}

pub fn normalize_github_path(value: &str) -> Result<String, String> {
    let trimmed = value.trim().trim_start_matches('/');
    if trimmed.is_empty() {
        return Ok(DEFAULT_GITHUB_PATH.to_string());
    }
    if trimmed.len() > 512 || trimmed.chars().any(char::is_control) || trimmed.contains('\\') {
        return Err("GitHub 备份文件路径过长或包含无效字符".into());
    }
    let clean = trimmed.trim_end_matches('/');
    if clean.is_empty() {
        return Ok(DEFAULT_GITHUB_PATH.to_string());
    }
    if clean
        .split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err("GitHub 备份文件路径不能包含连续斜杠、. 或 ..".into());
    }
    if trimmed.ends_with('/') {
        Ok(format!("{clean}/{DEFAULT_GITHUB_PATH}"))
    } else {
        Ok(clean.to_string())
    }
}

pub fn validate(settings: &Settings) -> Result<Settings, String> {
    let mut settings = settings.clone();
    settings.enabled = true;
    settings.engine = Engine::Sqlite;
    settings.sqlite_path = settings.sqlite_path.trim().into();
    settings.icloud_backup_directory = settings.icloud_backup_directory.trim().into();
    settings.webdav_username = settings.webdav_username.trim().into();
    if settings.webdav_username.len() > 256 || settings.webdav_username.chars().any(char::is_control) {
        return Err("WebDAV 用户名过长或包含无效字符".into());
    }
    if settings.webdav_password.len() > 512 || settings.webdav_password.contains('\0') {
        return Err("WebDAV 密码过长或包含无效字符".into());
    }
    settings.webdav_url = normalize_webdav_url(&settings.webdav_url)?;
    settings.dropbox_access_token = settings.dropbox_access_token.trim().into();
    if settings.dropbox_access_token.len() > 2048
        || settings
            .dropbox_access_token
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err("Dropbox Access Token 格式无效或过长".into());
    }
    settings.dropbox_path = normalize_dropbox_path(&settings.dropbox_path)?;
    settings.github_repo = normalize_github_repo(&settings.github_repo)?;
    settings.github_branch = normalize_github_branch(&settings.github_branch)?;
    settings.github_path = normalize_github_path(&settings.github_path)?;
    settings.github_token = settings.github_token.trim().into();
    if settings.github_token.len() > 1024
        || settings
            .github_token
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err("GitHub Token 格式无效或过长".into());
    }
    if settings.cloud_backup_enabled {
        match settings.cloud_backup_provider {
            CloudProvider::Webdav if settings.webdav_url.is_empty() => {
                return Err("开启 WebDAV 云端备份前请填写有效的 WebDAV 地址".into());
            }
            CloudProvider::Dropbox if settings.dropbox_access_token.is_empty() => {
                return Err("开启 Dropbox 云端备份前请填写有效的 Access Token".into());
            }
            CloudProvider::Github if settings.github_repo.is_empty() => {
                return Err("开启 GitHub 云端备份前请填写有效的仓库名称（owner/repo）".into());
            }
            _ => {}
        }
    }
    if settings.icloud_retention_count == 0 {
        settings.icloud_retention_count = DEFAULT_ICLOUD_RETENTION;
    }
    settings.icloud_retention_count = settings
        .icloud_retention_count
        .clamp(MIN_ICLOUD_RETENTION, MAX_ICLOUD_RETENTION);
    settings.history_limit_bytes = settings
        .history_limit_bytes
        .clamp(MIN_HISTORY_LIMIT_BYTES, MAX_HISTORY_LIMIT_BYTES);

    validate_sqlite_path(&settings.sqlite_path)?;
    validate_icloud_directory(&settings.icloud_backup_directory)?;
    Ok(settings)
}

pub fn resolve_sqlite_file(install_dir: &Path, configured_path: &str) -> Result<PathBuf, String> {
    validate_sqlite_path(configured_path)?;
    let trimmed = configured_path.trim();
    let target = if trimmed.is_empty() {
        default_sqlite_path(install_dir)
    } else {
        let path = Path::new(trimmed);
        if path.is_absolute() {
            path.to_path_buf()
        } else {
            install_dir.join(path)
        }
    };
    let parent = target
        .parent()
        .ok_or_else(|| "无法确定 SQLite 数据库所在目录".to_string())?;
    let file_name = target
        .file_name()
        .ok_or_else(|| "SQLite 文件名无效".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建 SQLite 保存目录：{error}"))?;
    let canonical_parent =
        fs::canonicalize(parent).map_err(|error| format!("无法访问 SQLite 保存目录：{error}"))?;
    if !canonical_parent.is_dir() {
        return Err("SQLite 上级路径不是目录".into());
    }
    let resolved = canonical_parent.join(file_name);
    match fs::symlink_metadata(&resolved) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() {
                return Err("SQLite 文件不能为符号链接，请选择实际文件".into());
            }
            if !metadata.is_file() {
                return Err("SQLite 路径须指向文件".into());
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("无法访问 SQLite 文件：{error}")),
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut sidecar = resolved.as_os_str().to_os_string();
        sidecar.push(suffix);
        if fs::symlink_metadata(Path::new(&sidecar))
            .map(|metadata| metadata.file_type().is_symlink())
            .unwrap_or(false)
        {
            return Err("SQLite 辅助文件不能为符号链接，请检查数据库目录".into());
        }
    }
    Ok(resolved)
}

pub fn display_sqlite_path(install_dir: &Path, configured_path: &str) -> String {
    let trimmed = configured_path.trim();
    if trimmed.is_empty() {
        return default_sqlite_path(install_dir)
            .to_string_lossy()
            .into_owned();
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        trimmed.to_string()
    } else {
        install_dir.join(path).to_string_lossy().into_owned()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JournalRecord {
    pub date: String,
    pub format: Format,
    pub content: String,
    pub revision: String,
    #[serde(default)]
    pub updated_at: u64,
}

impl JournalRecord {
    pub fn new(date: impl Into<String>, format: Format, content: impl Into<String>) -> Self {
        let content = content.into();
        Self {
            date: date.into(),
            format,
            revision: content_revision(&content),
            content,
            updated_at: now_millis(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SummaryRecord {
    pub id: String,
    pub start_date: String,
    pub end_date: String,
    pub dates: Vec<String>,
    pub mode: String,
    pub prompt: String,
    pub provider_name: String,
    pub content: String,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SummaryIndexEntry {
    pub id: String,
    pub start_date: String,
    pub end_date: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SummaryStorageStats {
    pub used_bytes: u64,
    pub limit_bytes: u64,
    pub count: usize,
    pub near_limit: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CleanupSummaryResult {
    pub deleted_count: usize,
    pub freed_bytes: u64,
    pub stats: SummaryStorageStats,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRecord {
    pub id: String,
    pub date: String,
    pub saved_at: u64,
    pub format: Format,
    pub content_hash: String,
    pub bytes: usize,
    pub content: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryVersion {
    pub id: String,
    pub date: String,
    pub saved_at: u64,
    pub format: Format,
    pub bytes: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseCounts {
    pub journals: usize,
    pub summaries: usize,
    pub history: usize,
}

pub fn content_revision(content: &str) -> String {
    format!("{:x}", Sha256::digest(content.as_bytes()))
}

fn short_hash(content: &str) -> String {
    let digest = Sha256::digest(content.as_bytes());
    digest.iter().take(4).map(|byte| format!("{byte:02x}")).collect()
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub fn validate_date(date: &str) -> Result<(), String> {
    if date.len() != 8
        || !date.bytes().all(|byte| byte.is_ascii_digit())
        || NaiveDate::parse_from_str(date, "%Y%m%d").is_err()
    {
        return Err("日报日期必须为有效的 yyyymmdd 日期".into());
    }
    Ok(())
}

fn validate_record(record: &JournalRecord) -> Result<(), String> {
    validate_date(&record.date)?;
    if record.revision != content_revision(&record.content) {
        return Err(format!(
            "{} 数据库日报校验失败，内容与版本不一致，请检查数据库记录",
            record.date
        ));
    }
    Ok(())
}

fn parse_format(value: &str) -> Result<Format, String> {
    match value {
        "md" => Ok(Format::Md),
        "txt" => Ok(Format::Txt),
        _ => Err("数据库包含不支持的日报格式，请检查数据库记录".into()),
    }
}

fn decode_journal_row(row: (String, String, String, String, i64)) -> Result<JournalRecord, String> {
    let (date, format, content, revision, updated_at) = row;
    let format = parse_format(&format)?;
    let record = JournalRecord {
        date,
        format,
        content,
        revision,
        updated_at: u64::try_from(updated_at).unwrap_or(0),
    };
    validate_record(&record)?;
    Ok(record)
}

fn decode_summary_row(
    row: (String, String, String, String, String, String, String, String, i64, i64),
) -> Result<SummaryRecord, String> {
    let (id, start_date, end_date, dates_json, mode, prompt, provider_name, content, created_at, updated_at) =
        row;
    let dates: Vec<String> = serde_json::from_str(&dates_json).unwrap_or_default();
    Ok(SummaryRecord {
        id,
        start_date,
        end_date,
        dates,
        mode,
        prompt,
        provider_name,
        content,
        created_at: u64::try_from(created_at).unwrap_or(0),
        updated_at: u64::try_from(updated_at).unwrap_or(0),
    })
}

#[derive(Clone)]
pub struct Database {
    pool: SqlitePool,
}

impl fmt::Debug for Database {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Database").finish_non_exhaustive()
    }
}

fn database_error(error: sqlx::Error) -> String {
    if let Some(code) = error.as_database_error().and_then(|error| error.code()) {
        let code: String = code
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .take(10)
            .collect();
        return format!("数据库操作失败（{code}），请检查数据库文件权限与完整性");
    }
    match error {
        sqlx::Error::PoolTimedOut => "SQLite 数据库连接忙，请稍后重试".into(),
        sqlx::Error::Io(_) => "无法读写 SQLite 数据库文件，请检查目录权限".into(),
        sqlx::Error::Configuration(_) => "SQLite 数据库路径配置无效".into(),
        _ => "数据库操作失败，请检查 SQLite 文件与权限".into(),
    }
}

async fn bounded<T>(future: impl Future<Output = Result<T, String>>) -> Result<T, String> {
    tokio::time::timeout(QUERY_TIMEOUT, future)
        .await
        .map_err(|_| "数据库操作超时，请检查数据库状态后重试".to_string())?
}

impl Database {
    pub async fn connect(install_dir: &Path, settings: &Settings) -> Result<Self, String> {
        let settings = validate(settings)?;
        let future = async {
            let path = resolve_sqlite_file(install_dir, &settings.sqlite_path)?;
            let options = SqliteConnectOptions::new()
                .filename(path)
                .create_if_missing(true)
                .journal_mode(SqliteJournalMode::Wal)
                .busy_timeout(Duration::from_secs(5))
                .disable_statement_logging();
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .acquire_timeout(CONNECT_TIMEOUT)
                .connect_with(options)
                .await
                .map_err(database_error)?;
            let database = Self { pool };
            database.ensure_schema().await?;
            Ok(database)
        };
        tokio::time::timeout(CONNECT_TIMEOUT, future)
            .await
            .map_err(|_| "打开 SQLite 数据库超时，请重试".to_string())?
    }

    async fn ensure_schema(&self) -> Result<(), String> {
        let pool = &self.pool;
        // Migrate legacy workreport_journal if it still has workspace_id column.
        let has_workspace_id: Option<String> = sqlx::query_scalar(
            "SELECT name FROM pragma_table_info('workreport_journal') WHERE name = 'workspace_id'",
        )
        .fetch_optional(pool)
        .await
        .map_err(database_error)?;
        if has_workspace_id.is_some() {
            let mut tx = pool.begin().await.map_err(database_error)?;
            sqlx::query("ALTER TABLE workreport_journal RENAME TO workreport_journal_legacy")
                .execute(&mut *tx)
                .await
                .map_err(database_error)?;
            sqlx::query(
                "CREATE TABLE workreport_journal (journal_date CHAR(8) NOT NULL PRIMARY KEY, format VARCHAR(3) NOT NULL, content TEXT NOT NULL, revision CHAR(64) NOT NULL, updated_at BIGINT NOT NULL DEFAULT 0)",
            )
            .execute(&mut *tx)
            .await
            .map_err(database_error)?;
            sqlx::query(
                "INSERT OR IGNORE INTO workreport_journal (journal_date, format, content, revision, updated_at) SELECT journal_date, format, content, revision, 0 FROM workreport_journal_legacy",
            )
            .execute(&mut *tx)
            .await
            .map_err(database_error)?;
            sqlx::query("DROP TABLE workreport_journal_legacy")
                .execute(&mut *tx)
                .await
                .map_err(database_error)?;
            tx.commit().await.map_err(database_error)?;
        }

        for sql in [
            "CREATE TABLE IF NOT EXISTS workreport_journal (journal_date CHAR(8) NOT NULL PRIMARY KEY, format VARCHAR(3) NOT NULL, content TEXT NOT NULL, revision CHAR(64) NOT NULL, updated_at BIGINT NOT NULL DEFAULT 0)",
            "CREATE TABLE IF NOT EXISTS workreport_summary (id VARCHAR(36) NOT NULL PRIMARY KEY, start_date CHAR(8) NOT NULL, end_date CHAR(8) NOT NULL, dates_json TEXT NOT NULL, mode VARCHAR(16) NOT NULL, prompt TEXT NOT NULL, provider_name VARCHAR(128) NOT NULL, content TEXT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL)",
            "CREATE TABLE IF NOT EXISTS workreport_history (id VARCHAR(64) NOT NULL, journal_date CHAR(8) NOT NULL, saved_at BIGINT NOT NULL, format VARCHAR(3) NOT NULL, content_hash CHAR(8) NOT NULL, bytes BIGINT NOT NULL, content TEXT NOT NULL, PRIMARY KEY (journal_date, id))",
            "CREATE TABLE IF NOT EXISTS workreport_settings (setting_key VARCHAR(64) NOT NULL PRIMARY KEY, payload TEXT NOT NULL, updated_at BIGINT NOT NULL DEFAULT 0)",
        ] {
            sqlx::query(sql).execute(pool).await.map_err(database_error)?;
        }

        let has_updated_at: Option<String> = sqlx::query_scalar(
            "SELECT name FROM pragma_table_info('workreport_journal') WHERE name = 'updated_at'",
        )
        .fetch_optional(pool)
        .await
        .map_err(database_error)?;
        if has_updated_at.is_none() {
            sqlx::query("ALTER TABLE workreport_journal ADD COLUMN updated_at BIGINT NOT NULL DEFAULT 0")
                .execute(pool)
                .await
                .map_err(database_error)?;
        }

        sqlx::query(
            "CREATE INDEX IF NOT EXISTS idx_workreport_summary_range ON workreport_summary (start_date, end_date)",
        )
        .execute(pool)
        .await
        .map_err(database_error)?;
        sqlx::query(
            "CREATE INDEX IF NOT EXISTS idx_workreport_summary_end_start ON workreport_summary (end_date, start_date)",
        )
        .execute(pool)
        .await
        .map_err(database_error)?;
        sqlx::query(
            "CREATE INDEX IF NOT EXISTS idx_workreport_summary_updated ON workreport_summary (updated_at DESC, created_at DESC, id ASC)",
        )
        .execute(pool)
        .await
        .map_err(database_error)?;
        sqlx::query(
            "CREATE INDEX IF NOT EXISTS idx_workreport_history_date_time ON workreport_history (journal_date, saved_at DESC)",
        )
        .execute(pool)
        .await
        .map_err(database_error)?;

        for check in [
            "SELECT journal_date, format, content, revision, updated_at FROM workreport_journal WHERE 1 = 0",
            "SELECT id, start_date, end_date, dates_json, mode, prompt, provider_name, content, created_at, updated_at FROM workreport_summary WHERE 1 = 0",
            "SELECT id, journal_date, saved_at, format, content_hash, bytes, content FROM workreport_history WHERE 1 = 0",
            "SELECT setting_key, payload, updated_at FROM workreport_settings WHERE 1 = 0",
        ] {
            sqlx::query(check).execute(pool).await.map_err(database_error)?;
        }

        Ok(())
    }

    // ---- Journal Operations ----

    pub async fn list(&self) -> Result<Vec<JournalRecord>, String> {
        bounded(async {
            let rows = sqlx::query_as::<_, (String, String, String, String, i64)>(
                "SELECT journal_date, format, content, revision, updated_at FROM workreport_journal ORDER BY journal_date",
            )
            .fetch_all(&self.pool)
            .await
            .map_err(database_error)?;
            rows.into_iter().map(decode_journal_row).collect()
        })
        .await
    }

    pub async fn read(&self, date: &str) -> Result<Option<JournalRecord>, String> {
        validate_date(date)?;
        bounded(async {
            let row = sqlx::query_as::<_, (String, String, String, String, i64)>(
                "SELECT journal_date, format, content, revision, updated_at FROM workreport_journal WHERE journal_date = ?",
            )
            .bind(date)
            .fetch_optional(&self.pool)
            .await
            .map_err(database_error)?;
            row.map(decode_journal_row).transpose()
        })
        .await
    }

    pub async fn upsert_many(&self, records: &[JournalRecord], overwrite: bool) -> Result<(usize, usize), String> {
        self.write_records(records, WritePolicy::Copy { overwrite }).await
    }

    pub async fn save(&self, record: &JournalRecord, expected_revision: Option<&str>) -> Result<(), String> {
        self.write_records(
            std::slice::from_ref(record),
            WritePolicy::Save { expected_revision },
        )
        .await?;
        Ok(())
    }

    async fn write_records(
        &self,
        records: &[JournalRecord],
        policy: WritePolicy<'_>,
    ) -> Result<(usize, usize), String> {
        let mut dates = HashSet::new();
        for record in records {
            validate_record(record)?;
            if !dates.insert(&record.date) {
                return Err(format!("复制内容包含重复日期 {}，未写入数据库", record.date));
            }
        }
        bounded(async {
            let mut transaction = self.pool.begin().await.map_err(database_error)?;
            let mut copied = 0;
            let mut skipped = 0;
            for record in records {
                let existing = sqlx::query_as::<_, (String, String, String, String, i64)>(
                    "SELECT journal_date, format, content, revision, updated_at FROM workreport_journal WHERE journal_date = ?",
                )
                .bind(&record.date)
                .fetch_optional(&mut *transaction)
                .await
                .map_err(database_error)?
                .map(decode_journal_row)
                .transpose()?;
                let same_content = existing.as_ref().is_some_and(|current| {
                    current.date == record.date
                        && current.format == record.format
                        && current.content == record.content
                        && current.revision == record.revision
                });
                let changed = match (&policy, &existing) {
                    (WritePolicy::Copy { .. }, Some(_)) if same_content => false,
                    (WritePolicy::Copy { overwrite: false }, Some(_)) => return Err(conflict(&record.date)),
                    (WritePolicy::Save { expected_revision }, current) => {
                        if current.as_ref().map(|item| item.revision.as_str()) != *expected_revision {
                            return Err(conflict(&record.date));
                        }
                        !same_content
                    }
                    _ => true,
                };
                if !changed {
                    skipped += 1;
                    continue;
                }
                let updated_at = i64::try_from(if record.updated_at > 0 {
                    record.updated_at
                } else {
                    now_millis()
                })
                .unwrap_or(0);
                if let Some(current) = existing {
                    let result = sqlx::query(
                        "UPDATE workreport_journal SET format = ?, content = ?, revision = ?, updated_at = ? WHERE journal_date = ? AND revision = ?",
                    )
                    .bind(record.format.extension())
                    .bind(&record.content)
                    .bind(&record.revision)
                    .bind(updated_at)
                    .bind(&record.date)
                    .bind(&current.revision)
                    .execute(&mut *transaction)
                    .await
                    .map_err(database_error)?;
                    if result.rows_affected() != 1 {
                        return Err(conflict(&record.date));
                    }
                } else {
                    sqlx::query(
                        "INSERT INTO workreport_journal (journal_date, format, content, revision, updated_at) VALUES (?, ?, ?, ?, ?)",
                    )
                    .bind(&record.date)
                    .bind(record.format.extension())
                    .bind(&record.content)
                    .bind(&record.revision)
                    .bind(updated_at)
                    .execute(&mut *transaction)
                    .await
                    .map_err(database_error)?;
                }
                copied += 1;
            }
            transaction.commit().await.map_err(database_error)?;
            Ok((copied, skipped))
        })
        .await
    }

    // ---- Summary Operations ----

    /// List summaries that contain or intersect `[start_date, end_date]`, or all summaries if `None`.
    pub async fn list_summaries(
        &self,
        start_date: Option<&str>,
        end_date: Option<&str>,
    ) -> Result<Vec<SummaryRecord>, String> {
        if let (Some(start), Some(end)) = (start_date, end_date) {
            validate_date(start)?;
            validate_date(end)?;
            let (min_d, max_d) = if start <= end { (start, end) } else { (end, start) };
            bounded(async {
                let rows = sqlx::query_as::<_, (String, String, String, String, String, String, String, String, i64, i64)>(
                    "SELECT id, start_date, end_date, dates_json, mode, prompt, provider_name, content, created_at, updated_at FROM workreport_summary WHERE start_date <= ? AND end_date >= ? ORDER BY updated_at DESC, created_at DESC",
                )
                .bind(max_d)
                .bind(min_d)
                .fetch_all(&self.pool)
                .await
                .map_err(database_error)?;
                rows.into_iter().map(decode_summary_row).collect()
            })
            .await
        } else {
            bounded(async {
                let rows = sqlx::query_as::<_, (String, String, String, String, String, String, String, String, i64, i64)>(
                    "SELECT id, start_date, end_date, dates_json, mode, prompt, provider_name, content, created_at, updated_at FROM workreport_summary ORDER BY updated_at DESC, created_at DESC",
                )
                .fetch_all(&self.pool)
                .await
                .map_err(database_error)?;
                rows.into_iter().map(decode_summary_row).collect()
            })
            .await
        }
    }

    pub async fn list_summary_index(&self) -> Result<Vec<SummaryIndexEntry>, String> {
        bounded(async {
            let rows: Vec<(String, String, String)> = sqlx::query_as(
                "SELECT id, start_date, end_date FROM workreport_summary ORDER BY updated_at DESC, created_at DESC, id ASC",
            )
            .fetch_all(&self.pool)
            .await
            .map_err(database_error)?;
            Ok(rows
                .into_iter()
                .map(|(id, start_date, end_date)| SummaryIndexEntry {
                    id,
                    start_date,
                    end_date,
                })
                .collect())
        })
        .await
    }

    pub async fn read_summaries_by_ids(&self, ids: &[String]) -> Result<Vec<SummaryRecord>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        bounded(async {
            let mut by_id = std::collections::HashMap::with_capacity(ids.len());
            for chunk in ids.chunks(200) {
                let placeholders = std::iter::repeat_n("?", chunk.len())
                    .collect::<Vec<_>>()
                    .join(", ");
                let sql = format!(
                    "SELECT id, start_date, end_date, dates_json, mode, prompt, provider_name, content, created_at, updated_at FROM workreport_summary WHERE id IN ({placeholders})"
                );
                let mut query = sqlx::query_as::<_, (String, String, String, String, String, String, String, String, i64, i64)>(&sql);
                for id in chunk {
                    query = query.bind(id);
                }
                let rows = query.fetch_all(&self.pool).await.map_err(database_error)?;
                for row in rows {
                    let record = decode_summary_row(row)?;
                    by_id.insert(record.id.clone(), record);
                }
            }
            let mut ordered = Vec::with_capacity(by_id.len());
            for id in ids {
                if let Some(record) = by_id.remove(id) {
                    ordered.push(record);
                }
            }
            Ok(ordered)
        })
        .await
    }

    pub async fn save_summary(&self, record: &SummaryRecord) -> Result<SummaryRecord, String> {
        validate_date(&record.start_date)?;
        validate_date(&record.end_date)?;
        if record.start_date > record.end_date {
            return Err("总结开始日期不能晚于结束日期".into());
        }
        if record.id.trim().is_empty() || record.id.len() > 36 {
            return Err("总结记录标识无效".into());
        }
        if record.content.trim().is_empty() {
            return Err("总结内容为空，无法保存".into());
        }
        for d in &record.dates {
            validate_date(d)?;
        }
        let dates_json =
            serde_json::to_string(&record.dates).map_err(|_| "总结日期列表无法序列化".to_string())?;
        let created_at = i64::try_from(record.created_at).unwrap_or(0);
        let updated_at = i64::try_from(record.updated_at).unwrap_or(created_at);
        let saved = record.clone();
        bounded(async {
            let mut tx = self.pool.begin().await.map_err(database_error)?;
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM workreport_summary WHERE id = ?")
                .bind(&saved.id)
                .fetch_one(&mut *tx)
                .await
                .map_err(database_error)?;
            if count > 0 {
                sqlx::query(
                    "UPDATE workreport_summary SET start_date = ?, end_date = ?, dates_json = ?, mode = ?, prompt = ?, provider_name = ?, content = ?, updated_at = ? WHERE id = ?",
                )
                .bind(&saved.start_date)
                .bind(&saved.end_date)
                .bind(&dates_json)
                .bind(&saved.mode)
                .bind(&saved.prompt)
                .bind(&saved.provider_name)
                .bind(&saved.content)
                .bind(updated_at)
                .bind(&saved.id)
                .execute(&mut *tx)
                .await
                .map_err(database_error)?;
            } else {
                sqlx::query(
                    "INSERT INTO workreport_summary (id, start_date, end_date, dates_json, mode, prompt, provider_name, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                )
                .bind(&saved.id)
                .bind(&saved.start_date)
                .bind(&saved.end_date)
                .bind(&dates_json)
                .bind(&saved.mode)
                .bind(&saved.prompt)
                .bind(&saved.provider_name)
                .bind(&saved.content)
                .bind(created_at)
                .bind(updated_at)
                .execute(&mut *tx)
                .await
                .map_err(database_error)?;
            }
            tx.commit().await.map_err(database_error)?;
            Ok(saved)
        })
        .await
    }

    pub async fn delete_summary(&self, id: &str) -> Result<(), String> {
        if id.trim().is_empty() {
            return Err("总结标识无效".into());
        }
        bounded(async {
            sqlx::query("DELETE FROM workreport_summary WHERE id = ?")
                .bind(id)
                .execute(&self.pool)
                .await
                .map_err(database_error)?;
            Ok(())
        })
        .await
    }

    pub async fn summary_storage_stats(&self, limit_bytes: u64) -> Result<SummaryStorageStats, String> {
        let effective_limit = limit_bytes.max(1);
        bounded(async {
            let (used, count): (i64, i64) = sqlx::query_as(
                "SELECT CAST(COALESCE(SUM(LENGTH(CAST(content AS BLOB)) + LENGTH(CAST(prompt AS BLOB)) + LENGTH(CAST(dates_json AS BLOB))), 0) AS BIGINT), COUNT(*) FROM workreport_summary",
            )
            .fetch_one(&self.pool)
            .await
            .map_err(database_error)?;
            let used_bytes = u64::try_from(used.max(0)).unwrap_or(0);
            let near_limit = u128::from(used_bytes) * 100 >= u128::from(effective_limit) * 80;
            Ok(SummaryStorageStats {
                used_bytes,
                limit_bytes: effective_limit,
                count: usize::try_from(count.max(0)).unwrap_or(0),
                near_limit,
            })
        })
        .await
    }

    /// Delete the oldest historical summaries (`ORDER BY updated_at ASC, created_at ASC`).
    /// When usage is above 60% of `limit_bytes`, deletes oldest records until usage <= 60%;
    /// otherwise deletes the single oldest historical record if any exists.
    pub async fn cleanup_oldest_summaries(
        &self,
        limit_bytes: u64,
    ) -> Result<CleanupSummaryResult, String> {
        let effective_limit = limit_bytes.max(1);
        let target_bytes = (u128::from(effective_limit) * 60 / 100) as u64;
        let (deleted_count, freed_bytes) = bounded(async {
            let rows: Vec<(String, i64)> = sqlx::query_as(
                "SELECT id, CAST(LENGTH(CAST(content AS BLOB)) + LENGTH(CAST(prompt AS BLOB)) + LENGTH(CAST(dates_json AS BLOB)) AS BIGINT) FROM workreport_summary ORDER BY updated_at ASC, created_at ASC, id ASC",
            )
            .fetch_all(&self.pool)
            .await
            .map_err(database_error)?;
            if rows.is_empty() {
                return Ok((0usize, 0u64));
            }
            let total_before: u64 = rows
                .iter()
                .map(|(_, size)| u64::try_from((*size).max(0)).unwrap_or(0))
                .sum();
            let mut remaining = total_before;
            let mut to_delete: Vec<String> = Vec::new();
            let max_deletable = if rows.len() > 1 { rows.len() - 1 } else { 1 };
            for (idx, (id, raw_size)) in rows.into_iter().enumerate() {
                if idx >= max_deletable {
                    break;
                }
                let size = u64::try_from(raw_size.max(0)).unwrap_or(0);
                if to_delete.is_empty() || remaining > target_bytes {
                    to_delete.push(id);
                    remaining = remaining.saturating_sub(size);
                    if remaining <= target_bytes && !to_delete.is_empty() {
                        break;
                    }
                } else {
                    break;
                }
            }
            if to_delete.is_empty() {
                return Ok((0usize, 0u64));
            }
            let mut tx = self.pool.begin().await.map_err(database_error)?;
            for id in &to_delete {
                sqlx::query("DELETE FROM workreport_summary WHERE id = ?")
                    .bind(id)
                    .execute(&mut *tx)
                    .await
                    .map_err(database_error)?;
            }
            tx.commit().await.map_err(database_error)?;
            Ok((to_delete.len(), total_before.saturating_sub(remaining)))
        })
        .await?;
        let stats = self.summary_storage_stats(effective_limit).await?;
        Ok(CleanupSummaryResult {
            deleted_count,
            freed_bytes,
            stats,
        })
    }

    // ---- History Operations ----

    pub async fn record_history(
        &self,
        date: &str,
        format: Format,
        content: &str,
        limit_bytes: u64,
        interval_millis: u64,
    ) -> Result<(), String> {
        self.record_history_at(date, format, content, limit_bytes, now_millis(), interval_millis)
            .await
    }

    pub async fn record_history_at(
        &self,
        date: &str,
        format: Format,
        content: &str,
        limit_bytes: u64,
        timestamp: u64,
        interval_millis: u64,
    ) -> Result<(), String> {
        validate_date(date)?;
        if content.trim().is_empty() {
            return Ok(());
        }
        if content.len() > MAX_HISTORY_CONTENT_BYTES {
            return Err("日报内容超过历史记录上限".into());
        }
        let hash = short_hash(content);
        let bytes = content.len();
        bounded(async {
            let mut tx = self.pool.begin().await.map_err(database_error)?;
            let latest = sqlx::query_as::<_, (String, i64, String, String)>(
                "SELECT id, saved_at, format, content_hash FROM workreport_history WHERE journal_date = ? ORDER BY saved_at DESC, id DESC LIMIT 1",
            )
            .bind(date)
            .fetch_optional(&mut *tx)
            .await
            .map_err(database_error)?;
            let mut effective_ts = timestamp;
            if let Some((_, stamp_i64, latest_format, latest_hash)) = latest {
                let stamp = u64::try_from(stamp_i64).unwrap_or(0);
                let same_format = latest_format == format.extension();
                if same_format && latest_hash == hash {
                    return Ok(());
                }
                if same_format && timestamp >= stamp && timestamp - stamp < interval_millis {
                    return Ok(());
                }
                effective_ts = timestamp.max(stamp.saturating_add(1));
            }
            let id = format!("{effective_ts:013}-{hash}.{}", format.extension());
            sqlx::query(
                "INSERT INTO workreport_history (id, journal_date, saved_at, format, content_hash, bytes, content) VALUES (?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(&id)
            .bind(date)
            .bind(i64::try_from(effective_ts).unwrap_or(i64::MAX))
            .bind(format.extension())
            .bind(&hash)
            .bind(i64::try_from(bytes).unwrap_or(0))
            .bind(content)
            .execute(&mut *tx)
            .await
            .map_err(database_error)?;
            let all_day_ids: Vec<String> = sqlx::query_scalar(
                "SELECT id FROM workreport_history WHERE journal_date = ? ORDER BY saved_at DESC, id DESC",
            )
            .bind(date)
            .fetch_all(&mut *tx)
            .await
            .map_err(database_error)?;
            if all_day_ids.len() > MAX_VERSIONS_PER_DAY {
                for old_id in all_day_ids.into_iter().skip(MAX_VERSIONS_PER_DAY) {
                    sqlx::query("DELETE FROM workreport_history WHERE journal_date = ? AND id = ?")
                        .bind(date)
                        .bind(&old_id)
                        .execute(&mut *tx)
                        .await
                        .map_err(database_error)?;
                }
            }
            tx.commit().await.map_err(database_error)?;
            self.enforce_history_limit_keeping(limit_bytes, date).await;
            Ok(())
        })
        .await
    }

    pub async fn enforce_history_limit(&self, limit_bytes: u64) {
        self.enforce_history_limit_keeping(limit_bytes, "").await;
    }

    async fn enforce_history_limit_keeping(&self, limit_bytes: u64, keep_date: &str) {
        let limit = i64::try_from(limit_bytes.max(1)).unwrap_or(i64::MAX);
        loop {
            let total: i64 = match sqlx::query_scalar::<_, Option<i64>>(
                "SELECT CAST(COALESCE(SUM(bytes), 0) AS BIGINT) FROM workreport_history",
            )
            .fetch_one(&self.pool)
            .await
            {
                Ok(Some(v)) => v,
                Ok(None) => 0,
                Err(_) => return,
            };
            if total <= limit {
                return;
            }
            let oldest_other: Option<String> = sqlx::query_scalar(
                "SELECT journal_date FROM workreport_history WHERE journal_date != ? ORDER BY journal_date ASC LIMIT 1",
            )
            .bind(keep_date)
            .fetch_optional(&self.pool)
            .await
            .unwrap_or(None);
            if let Some(day) = oldest_other {
                let ok = sqlx::query("DELETE FROM workreport_history WHERE journal_date = ?")
                    .bind(&day)
                    .execute(&self.pool)
                    .await
                    .is_ok();
                if !ok {
                    return;
                }
                continue;
            }
            let oldest_one: Option<String> = sqlx::query_scalar(
                "SELECT id FROM workreport_history WHERE journal_date = ? ORDER BY saved_at ASC, id ASC LIMIT 1",
            )
            .bind(keep_date)
            .fetch_optional(&self.pool)
            .await
            .unwrap_or(None);
            let Some(id) = oldest_one else {
                return;
            };
            let ok = sqlx::query("DELETE FROM workreport_history WHERE journal_date = ? AND id = ?")
                .bind(keep_date)
                .bind(&id)
                .execute(&self.pool)
                .await
                .is_ok();
            if !ok {
                return;
            }
        }
    }

    pub async fn list_history(&self, date: Option<&str>) -> Result<Vec<HistoryVersion>, String> {
        if let Some(date) = date {
            validate_date(date)?;
        }
        let date_owned = date.map(str::to_string);
        bounded(async {
            let rows = match &date_owned {
                Some(d) => {
                    sqlx::query_as::<_, (String, String, i64, String, i64)>(
                        "SELECT id, journal_date, saved_at, format, bytes FROM workreport_history WHERE journal_date = ? ORDER BY journal_date DESC, saved_at DESC, id DESC",
                    )
                    .bind(d)
                    .fetch_all(&self.pool)
                    .await
                    .map_err(database_error)?
                }
                None => {
                    sqlx::query_as::<_, (String, String, i64, String, i64)>(
                        "SELECT id, journal_date, saved_at, format, bytes FROM workreport_history ORDER BY journal_date DESC, saved_at DESC, id DESC",
                    )
                    .fetch_all(&self.pool)
                    .await
                    .map_err(database_error)?
                }
            };
            let mut versions = Vec::with_capacity(rows.len());
            for (id, date, saved_at, format, bytes) in rows {
                versions.push(HistoryVersion {
                    id,
                    date,
                    saved_at: u64::try_from(saved_at).unwrap_or(0),
                    format: parse_format(&format)?,
                    bytes: usize::try_from(bytes).unwrap_or(0),
                });
            }
            Ok(versions)
        })
        .await
    }

    pub async fn read_history(&self, date: &str, id: &str) -> Result<String, String> {
        validate_date(date)?;
        if id.trim().is_empty() {
            return Err("历史版本标识无效".into());
        }
        bounded(async {
            let content: Option<String> = sqlx::query_scalar(
                "SELECT content FROM workreport_history WHERE journal_date = ? AND id = ?",
            )
            .bind(date)
            .bind(id)
            .fetch_optional(&self.pool)
            .await
            .map_err(database_error)?;
            content.ok_or_else(|| "历史版本不存在".to_string())
        })
        .await
    }

    pub async fn list_all_history_records(&self) -> Result<Vec<HistoryRecord>, String> {
        bounded(async {
            let rows = sqlx::query_as::<_, (String, String, i64, String, String, i64, String)>(
                "SELECT id, journal_date, saved_at, format, content_hash, bytes, content FROM workreport_history ORDER BY journal_date DESC, saved_at DESC, id DESC",
            )
            .fetch_all(&self.pool)
            .await
            .map_err(database_error)?;
            let mut records = Vec::with_capacity(rows.len());
            for (id, date, saved_at, format, content_hash, bytes, content) in rows {
                records.push(HistoryRecord {
                    id,
                    date,
                    saved_at: u64::try_from(saved_at).unwrap_or(0),
                    format: parse_format(&format)?,
                    content_hash,
                    bytes: usize::try_from(bytes).unwrap_or(0),
                    content,
                });
            }
            Ok(records)
        })
        .await
    }

    pub async fn upsert_history_records(&self, records: &[HistoryRecord]) -> Result<usize, String> {
        if records.is_empty() {
            return Ok(0);
        }
        bounded(async {
            let mut tx = self.pool.begin().await.map_err(database_error)?;
            let mut inserted = 0;
            for record in records {
                let count: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM workreport_history WHERE journal_date = ? AND id = ?",
                )
                .bind(&record.date)
                .bind(&record.id)
                .fetch_one(&mut *tx)
                .await
                .map_err(database_error)?;
                if count > 0 {
                    continue;
                }
                sqlx::query(
                    "INSERT INTO workreport_history (id, journal_date, saved_at, format, content_hash, bytes, content) VALUES (?, ?, ?, ?, ?, ?, ?)",
                )
                .bind(&record.id)
                .bind(&record.date)
                .bind(i64::try_from(record.saved_at).unwrap_or(i64::MAX))
                .bind(record.format.extension())
                .bind(&record.content_hash)
                .bind(i64::try_from(record.bytes).unwrap_or(0))
                .bind(&record.content)
                .execute(&mut *tx)
                .await
                .map_err(database_error)?;
                inserted += 1;
            }
            tx.commit().await.map_err(database_error)?;
            Ok(inserted)
        })
        .await
    }

    pub async fn counts(&self) -> Result<DatabaseCounts, String> {
        bounded(async {
            let journals: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM workreport_journal")
                .fetch_one(&self.pool)
                .await
                .map_err(database_error)?;
            let summaries: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM workreport_summary")
                .fetch_one(&self.pool)
                .await
                .map_err(database_error)?;
            let history: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM workreport_history")
                .fetch_one(&self.pool)
                .await
                .map_err(database_error)?;
            Ok(DatabaseCounts {
                journals: usize::try_from(journals).unwrap_or(0),
                summaries: usize::try_from(summaries).unwrap_or(0),
                history: usize::try_from(history).unwrap_or(0),
            })
        })
        .await
    }

    pub async fn latest_content_timestamp(&self) -> Result<Option<u64>, String> {
        bounded(async {
            let max_journal: Option<i64> =
                sqlx::query_scalar("SELECT MAX(updated_at) FROM workreport_journal")
                    .fetch_one(&self.pool)
                    .await
                    .map_err(database_error)?;
            let max_summary: Option<i64> =
                sqlx::query_scalar("SELECT MAX(updated_at) FROM workreport_summary")
                    .fetch_one(&self.pool)
                    .await
                    .map_err(database_error)?;
            let max_history: Option<i64> =
                sqlx::query_scalar("SELECT MAX(saved_at) FROM workreport_history")
                    .fetch_one(&self.pool)
                    .await
                    .map_err(database_error)?;
            let best = [max_journal, max_summary, max_history]
                .into_iter()
                .flatten()
                .filter(|value| *value > 0)
                .max()
                .and_then(|value| u64::try_from(value).ok());
            Ok(best)
        })
        .await
    }

    pub async fn load_app_settings(&self) -> Result<Option<crate::settings::StoredSettings>, String> {
        bounded(async {
            let payload: Option<String> = sqlx::query_scalar(
                "SELECT payload FROM workreport_settings WHERE setting_key = ?",
            )
            .bind("app")
            .fetch_optional(&self.pool)
            .await
            .map_err(database_error)?;
            let Some(raw) = payload else {
                return Ok(None);
            };
            let mut stored: crate::settings::StoredSettings = serde_json::from_str(&raw)
                .map_err(|_| "数据库中的 app 设置内容无效，请检查 workreport_settings 表".to_string())?;
            stored.ui = stored.ui.map(crate::ui::normalize);
            stored.database.enabled = true;
            stored.database.engine = Engine::Sqlite;
            Ok(Some(stored))
        })
        .await
    }

    pub async fn save_app_settings(
        &self,
        settings: &crate::settings::StoredSettings,
    ) -> Result<(), String> {
        let mut sanitized = settings.clone();
        sanitized.ui = sanitized.ui.map(crate::ui::normalize);
        sanitized.database.enabled = true;
        sanitized.database.engine = Engine::Sqlite;
        let payload =
            serde_json::to_string(&sanitized).map_err(|_| "app 设置内容无法序列化".to_string())?;
        let now = i64::try_from(now_millis()).unwrap_or(i64::MAX);
        bounded(async {
            sqlx::query(
                "INSERT INTO workreport_settings (setting_key, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at",
            )
            .bind("app")
            .bind(&payload)
            .bind(now)
            .execute(&self.pool)
            .await
            .map_err(database_error)?;
            Ok(())
        })
        .await
    }

    /// Copy journals, summaries, history, and app settings into an empty (or target) database.
    pub async fn copy_all_to(&self, target: &Database) -> Result<DatabaseCounts, String> {
        let journals = self.list().await?;
        let summaries = self.list_summaries(None, None).await?;
        let history = self.list_all_history_records().await?;
        let (copied_journals, _) = target.upsert_many(&journals, false).await?;
        let mut copied_summaries = 0;
        for summary in &summaries {
            target.save_summary(summary).await?;
            copied_summaries += 1;
        }
        let copied_history = target.upsert_history_records(&history).await?;
        if let Some(app_settings) = self.load_app_settings().await? {
            if target.load_app_settings().await?.is_none() {
                target.save_app_settings(&app_settings).await?;
            }
        }
        Ok(DatabaseCounts {
            journals: copied_journals,
            summaries: copied_summaries,
            history: copied_history,
        })
    }

    pub async fn inspect_legacy_conflicts(
        &self,
        scanned: &crate::legacy_import::ScannedWorkspace,
    ) -> Result<crate::legacy_import::LegacyWorkspacePreview, String> {
        bounded(async {
            let journal_rows: Vec<(String, String, String)> = sqlx::query_as(
                "SELECT journal_date, format, revision FROM workreport_journal",
            )
            .fetch_all(&self.pool)
            .await
            .map_err(database_error)?;
            let existing_journals: std::collections::HashMap<String, (String, String)> =
                journal_rows
                    .into_iter()
                    .map(|(date, fmt, rev)| (date, (fmt, rev)))
                    .collect();

            let mut journals_new = 0usize;
            let mut journals_conflicting = 0usize;
            let mut journals_identical = 0usize;
            for record in &scanned.journals {
                match existing_journals.get(&record.date) {
                    None => journals_new += 1,
                    Some((fmt, rev))
                        if fmt == record.format.extension() && rev == &record.revision =>
                    {
                        journals_identical += 1;
                    }
                    Some(_) => journals_conflicting += 1,
                }
            }

            let summary_rows: Vec<(String, String, String, String)> = sqlx::query_as(
                "SELECT id, start_date, end_date, content FROM workreport_summary",
            )
            .fetch_all(&self.pool)
            .await
            .map_err(database_error)?;
            let mut existing_summary_ids: HashSet<String> = HashSet::new();
            let mut existing_summary_keys: HashSet<(String, String, String)> = HashSet::new();
            for (id, start_date, end_date, content) in summary_rows {
                existing_summary_ids.insert(id);
                existing_summary_keys.insert(crate::legacy_import::summary_dedup_key(
                    &start_date,
                    &end_date,
                    &content,
                ));
            }
            let mut summaries_new = 0usize;
            let mut summaries_existing = 0usize;
            for summary in &scanned.summaries {
                let key = crate::legacy_import::summary_dedup_key(
                    &summary.start_date,
                    &summary.end_date,
                    &summary.content,
                );
                if existing_summary_ids.contains(&summary.id) || existing_summary_keys.contains(&key)
                {
                    summaries_existing += 1;
                } else {
                    summaries_new += 1;
                }
            }

            let history_rows: Vec<(String, String)> =
                sqlx::query_as("SELECT journal_date, id FROM workreport_history")
                    .fetch_all(&self.pool)
                    .await
                    .map_err(database_error)?;
            let existing_history: HashSet<(String, String)> = history_rows.into_iter().collect();
            let mut history_new = 0usize;
            let mut history_existing = 0usize;
            for item in &scanned.history {
                if existing_history.contains(&(item.date.clone(), item.id.clone())) {
                    history_existing += 1;
                } else {
                    history_new += 1;
                }
            }

            Ok(crate::legacy_import::LegacyWorkspacePreview {
                source_path: scanned.source_path.clone(),
                journals_found: scanned.journals.len(),
                journals_new,
                journals_conflicting,
                journals_identical,
                summaries_found: scanned.summaries.len(),
                summaries_new,
                summaries_existing,
                history_found: scanned.history.len(),
                history_new,
                history_existing,
                has_legacy_sqlite: scanned.has_legacy_sqlite,
                warnings: scanned.warnings.clone(),
            })
        })
        .await
    }

    pub async fn import_legacy_data(
        &self,
        scanned: &crate::legacy_import::ScannedWorkspace,
        options: &crate::legacy_import::LegacyImportOptions,
        history_limit_bytes: u64,
    ) -> Result<crate::legacy_import::LegacyImportResult, String> {
        for record in &scanned.journals {
            validate_record(record)?;
        }
        let result = bounded(async {
            let mut tx = self.pool.begin().await.map_err(database_error)?;
            let mut journals_imported = 0usize;
            let mut journals_overwritten = 0usize;
            let mut journals_skipped = 0usize;
            let mut summaries_imported = 0usize;
            let mut summaries_skipped = 0usize;
            let mut history_imported = 0usize;
            let mut history_skipped = 0usize;

            if options.include_journals {
                let rows: Vec<(String, String, String, String, i64)> = sqlx::query_as(
                    "SELECT journal_date, format, content, revision, updated_at FROM workreport_journal",
                )
                .fetch_all(&mut *tx)
                .await
                .map_err(database_error)?;
                let mut existing = std::collections::HashMap::new();
                for row in rows {
                    let decoded = decode_journal_row(row)?;
                    existing.insert(decoded.date.clone(), decoded);
                }

                for record in &scanned.journals {
                    let updated_at = i64::try_from(if record.updated_at > 0 {
                        record.updated_at
                    } else {
                        now_millis()
                    })
                    .unwrap_or(0);
                    match existing.get(&record.date) {
                        Some(current) => {
                            if current.format == record.format
                                && current.content == record.content
                                && current.revision == record.revision
                            {
                                journals_skipped += 1;
                                continue;
                            }
                            if !options.overwrite_existing {
                                journals_skipped += 1;
                                continue;
                            }
                            if !current.content.trim().is_empty()
                                && current.content.len() <= MAX_HISTORY_CONTENT_BYTES
                            {
                                let snap_ts = now_millis();
                                let snap_hash = short_hash(&current.content);
                                let snap_id = format!(
                                    "{snap_ts:013}-{snap_hash}.{}",
                                    current.format.extension()
                                );
                                sqlx::query(
                                    "INSERT OR IGNORE INTO workreport_history (id, journal_date, saved_at, format, content_hash, bytes, content) VALUES (?, ?, ?, ?, ?, ?, ?)",
                                )
                                .bind(&snap_id)
                                .bind(&current.date)
                                .bind(i64::try_from(snap_ts).unwrap_or(i64::MAX))
                                .bind(current.format.extension())
                                .bind(&snap_hash)
                                .bind(i64::try_from(current.content.len()).unwrap_or(0))
                                .bind(&current.content)
                                .execute(&mut *tx)
                                .await
                                .map_err(database_error)?;
                            }
                            sqlx::query(
                                "UPDATE workreport_journal SET format = ?, content = ?, revision = ?, updated_at = ? WHERE journal_date = ?",
                            )
                            .bind(record.format.extension())
                            .bind(&record.content)
                            .bind(&record.revision)
                            .bind(updated_at)
                            .bind(&record.date)
                            .execute(&mut *tx)
                            .await
                            .map_err(database_error)?;
                            journals_overwritten += 1;
                        }
                        None => {
                            sqlx::query(
                                "INSERT INTO workreport_journal (journal_date, format, content, revision, updated_at) VALUES (?, ?, ?, ?, ?)",
                            )
                            .bind(&record.date)
                            .bind(record.format.extension())
                            .bind(&record.content)
                            .bind(&record.revision)
                            .bind(updated_at)
                            .execute(&mut *tx)
                            .await
                            .map_err(database_error)?;
                            journals_imported += 1;
                        }
                    }
                }
            }

            if options.include_summaries {
                let rows: Vec<(String, String, String, String)> = sqlx::query_as(
                    "SELECT id, start_date, end_date, content FROM workreport_summary",
                )
                .fetch_all(&mut *tx)
                .await
                .map_err(database_error)?;
                let mut existing_ids: HashSet<String> = HashSet::new();
                let mut existing_keys: HashSet<(String, String, String)> = HashSet::new();
                for (id, start_date, end_date, content) in rows {
                    existing_ids.insert(id);
                    existing_keys.insert(crate::legacy_import::summary_dedup_key(
                        &start_date,
                        &end_date,
                        &content,
                    ));
                }

                for summary in &scanned.summaries {
                    if summary.content.trim().is_empty()
                        || summary.id.trim().is_empty()
                        || summary.id.len() > 36
                        || validate_date(&summary.start_date).is_err()
                        || validate_date(&summary.end_date).is_err()
                        || summary.start_date > summary.end_date
                    {
                        summaries_skipped += 1;
                        continue;
                    }
                    let key = crate::legacy_import::summary_dedup_key(
                        &summary.start_date,
                        &summary.end_date,
                        &summary.content,
                    );
                    if existing_ids.contains(&summary.id) || existing_keys.contains(&key) {
                        summaries_skipped += 1;
                        continue;
                    }
                    let dates_json = serde_json::to_string(&summary.dates)
                        .map_err(|_| "总结日期列表无法序列化".to_string())?;
                    let created_at = i64::try_from(summary.created_at).unwrap_or(0);
                    let updated_at = i64::try_from(summary.updated_at).unwrap_or(created_at);
                    sqlx::query(
                        "INSERT INTO workreport_summary (id, start_date, end_date, dates_json, mode, prompt, provider_name, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    )
                    .bind(&summary.id)
                    .bind(&summary.start_date)
                    .bind(&summary.end_date)
                    .bind(&dates_json)
                    .bind(&summary.mode)
                    .bind(&summary.prompt)
                    .bind(&summary.provider_name)
                    .bind(&summary.content)
                    .bind(created_at)
                    .bind(updated_at)
                    .execute(&mut *tx)
                    .await
                    .map_err(database_error)?;
                    existing_ids.insert(summary.id.clone());
                    existing_keys.insert(key);
                    summaries_imported += 1;
                }
            }

            if options.include_history {
                let rows: Vec<(String, String)> =
                    sqlx::query_as("SELECT journal_date, id FROM workreport_history")
                        .fetch_all(&mut *tx)
                        .await
                        .map_err(database_error)?;
                let mut existing_history: HashSet<(String, String)> = rows.into_iter().collect();

                for item in &scanned.history {
                    if item.content.trim().is_empty()
                        || item.content.len() > MAX_HISTORY_CONTENT_BYTES
                        || validate_date(&item.date).is_err()
                        || item.id.trim().is_empty()
                    {
                        history_skipped += 1;
                        continue;
                    }
                    let key = (item.date.clone(), item.id.clone());
                    if existing_history.contains(&key) {
                        history_skipped += 1;
                        continue;
                    }
                    sqlx::query(
                        "INSERT INTO workreport_history (id, journal_date, saved_at, format, content_hash, bytes, content) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    )
                    .bind(&item.id)
                    .bind(&item.date)
                    .bind(i64::try_from(item.saved_at).unwrap_or(i64::MAX))
                    .bind(item.format.extension())
                    .bind(&item.content_hash)
                    .bind(i64::try_from(item.bytes).unwrap_or(0))
                    .bind(&item.content)
                    .execute(&mut *tx)
                    .await
                    .map_err(database_error)?;
                    existing_history.insert(key);
                    history_imported += 1;
                }
            }

            tx.commit().await.map_err(database_error)?;
            Ok(crate::legacy_import::LegacyImportResult {
                source_path: scanned.source_path.clone(),
                journals_imported,
                journals_overwritten,
                journals_skipped,
                summaries_imported,
                summaries_skipped,
                history_imported,
                history_skipped,
            })
        })
        .await?;

        if result.history_imported > 0 || result.journals_overwritten > 0 {
            self.enforce_history_limit(history_limit_bytes).await;
        }
        Ok(result)
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }

    /// Create an atomic, self-contained SQLite backup file using `VACUUM INTO`.
    pub async fn sqlite_vacuum_into(&self, dest: &Path) -> Result<(), String> {
        let dest_str = dest
            .to_str()
            .ok_or_else(|| "备份目标路径包含无法识别的编码字符".to_string())?;
        bounded(async {
            sqlx::query("VACUUM INTO ?")
                .bind(dest_str)
                .execute(&self.pool)
                .await
                .map_err(database_error)?;
            Ok(())
        })
        .await
    }
}

enum WritePolicy<'a> {
    Copy { overwrite: bool },
    Save { expected_revision: Option<&'a str> },
}

fn conflict(date: &str) -> String {
    format!("{date} 的数据库日报与当前内容冲突，未覆盖数据。请先检查两份内容后再复制或保存。")
}

pub fn run_blocking<T, F, Fut>(operation: F) -> Result<T, String>
where
    T: Send,
    F: FnOnce() -> Fut + Send,
    Fut: Future<Output = Result<T, String>>,
{
    static RUNTIME: OnceLock<Result<tokio::runtime::Runtime, String>> = OnceLock::new();
    let runtime = RUNTIME
        .get_or_init(|| {
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .map_err(|_| "无法启动数据库运行环境".to_string())
        })
        .as_ref()
        .map_err(Clone::clone)?;
    std::thread::scope(|scope| {
        scope
            .spawn(move || runtime.block_on(operation()))
            .join()
            .map_err(|_| "数据库任务未能完成，请重试".to_string())?
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings() -> Settings {
        Settings::default()
    }

    #[test]
    fn defaults_to_sqlite_enabled_in_install_dir_and_deserializes_legacy_engines() {
        let restored: Settings = serde_json::from_str("{}").unwrap();
        assert!(restored.enabled);
        assert_eq!(restored.engine, Engine::Sqlite);
        assert_eq!(restored.sqlite_path, "");

        let legacy_remote: Settings = serde_json::from_str(
            r#"{"engine":"postgres","host":"10.0.0.1","port":5432,"password":"ignored"}"#,
        )
        .unwrap();
        assert_eq!(legacy_remote.engine, Engine::Sqlite);
    }

    #[test]
    fn ignores_removed_markdown_default_settings() {
        let restored: Settings = serde_json::from_str(r#"{"defaultFormat":"md","historyLimitBytes":104857600}"#).unwrap();
        assert_eq!(restored.history_limit_bytes, DEFAULT_HISTORY_LIMIT_BYTES);
        assert!(serde_json::to_value(restored).unwrap().get("defaultFormat").is_none());
    }

    #[test]
    fn defaults_and_clamps_the_history_limit() {
        let restored: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(restored.history_limit_bytes, DEFAULT_HISTORY_LIMIT_BYTES);
        let mut small = settings();
        small.history_limit_bytes = 1;
        assert_eq!(validate(&small).unwrap().history_limit_bytes, MIN_HISTORY_LIMIT_BYTES);
        let mut large = settings();
        large.history_limit_bytes = u64::MAX;
        assert_eq!(validate(&large).unwrap().history_limit_bytes, MAX_HISTORY_LIMIT_BYTES);
    }

    #[test]
    fn validates_sqlite_paths() {
        let dir = tempfile::tempdir().unwrap();
        let abs = dir.path().join("custom.sqlite").to_string_lossy().into_owned();
        let mut ok_abs = settings();
        ok_abs.sqlite_path = abs;
        assert!(validate(&ok_abs).is_ok());

        for bad in ["../escape.db", "a/../../escape.sqlite", "workreport.json", "a\\b.sqlite", "."] {
            let mut value = settings();
            value.sqlite_path = bad.into();
            assert!(validate(&value).is_err(), "{bad}");
        }
    }

    #[test]
    fn sqlite_persists_journals_summaries_and_history_in_three_tables() {
        let root = tempfile::tempdir().unwrap();
        let db = run_blocking(|| async { Database::connect(root.path(), &settings()).await }).unwrap();
        assert!(root.path().join(DEFAULT_SQLITE_FILENAME).is_file());

        // Journal
        let record = JournalRecord::new("20261022", Format::Md, "# 工作\n\n完成数据库支持");
        run_blocking(|| db.save(&record, None)).unwrap();
        assert_eq!(run_blocking(|| db.read("20261022")).unwrap(), Some(record.clone()));

        // Summary (overlapping / containing query)
        let s1 = SummaryRecord {
            id: "s1".into(),
            start_date: "20261020".into(),
            end_date: "20261025".into(),
            dates: vec!["20261020".into(), "20261022".into()],
            mode: "ai".into(),
            prompt: "周报".into(),
            provider_name: "DeepSeek".into(),
            content: "本周总结".into(),
            created_at: 1000,
            updated_at: 1000,
        };
        let s2 = SummaryRecord {
            id: "s2".into(),
            start_date: "20261001".into(),
            end_date: "20261007".into(),
            dates: vec!["20261001".into()],
            mode: "ai".into(),
            prompt: "国庆周".into(),
            provider_name: "DeepSeek".into(),
            content: "早期总结".into(),
            created_at: 500,
            updated_at: 500,
        };
        run_blocking(|| db.save_summary(&s1)).unwrap();
        run_blocking(|| db.save_summary(&s2)).unwrap();
        // Single day 20261022 -> matches s1 (contains 20261022), not s2
        let matched = run_blocking(|| db.list_summaries(Some("20261022"), Some("20261022"))).unwrap();
        assert_eq!(matched, vec![s1.clone()]);
        // Range 20261005..20261021 -> intersects both s1 and s2
        let both = run_blocking(|| db.list_summaries(Some("20261005"), Some("20261021"))).unwrap();
        assert_eq!(both.len(), 2);

        // History
        run_blocking(|| db.record_history_at("20261022", Format::Md, "初版", u64::MAX, 1_700_000_000_000, 0)).unwrap();
        run_blocking(|| db.record_history_at("20261022", Format::Md, "终版", u64::MAX, 1_700_000_000_000, 0)).unwrap();
        let versions = run_blocking(|| db.list_history(Some("20261022"))).unwrap();
        assert_eq!(versions.len(), 2);
        assert_eq!(run_blocking(|| db.read_history("20261022", &versions[0].id)).unwrap(), "终版");
        assert_eq!(run_blocking(|| db.read_history("20261022", &versions[1].id)).unwrap(), "初版");

        let counts = run_blocking(|| db.counts()).unwrap();
        assert_eq!(counts, DatabaseCounts { journals: 1, summaries: 2, history: 2 });
    }

    #[test]
    fn custom_sqlite_path_and_legacy_table_migration_work() {
        let root = tempfile::tempdir().unwrap();
        let custom_dir = tempfile::tempdir().unwrap();
        let custom_file = custom_dir.path().join("my-reports.db");

        // Create legacy table with workspace_id
        run_blocking(|| async {
            let options = SqliteConnectOptions::new().filename(&custom_file).create_if_missing(true);
            let pool = SqlitePoolOptions::new().max_connections(1).connect_with(options).await.unwrap();
            sqlx::query("CREATE TABLE workreport_journal (workspace_id VARCHAR(36) NOT NULL, journal_date CHAR(8) NOT NULL, format VARCHAR(3) NOT NULL, content TEXT NOT NULL, revision CHAR(64) NOT NULL, PRIMARY KEY (workspace_id, journal_date))").execute(&pool).await.unwrap();
            let rev = content_revision("旧版内容");
            sqlx::query("INSERT INTO workreport_journal VALUES ('ws1', '20261022', 'md', '旧版内容', ?)").bind(rev).execute(&pool).await.unwrap();
            Ok::<(), String>(())
        }).unwrap();

        let cfg = Settings {
            sqlite_path: custom_file.to_string_lossy().into_owned(),
            ..settings()
        };
        let db = run_blocking(|| Database::connect(root.path(), &cfg)).unwrap();
        let list = run_blocking(|| db.list()).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].content, "旧版内容");
    }

    #[test]
    fn history_respects_dedup_interval_day_cap_and_size_limit() {
        let root = tempfile::tempdir().unwrap();
        let cfg = settings();
        let db = run_blocking(|| Database::connect(root.path(), &cfg)).unwrap();
        let start = 1_700_000_000_000;
        run_blocking(|| db.record_history_at("20261024", Format::Md, "初版", u64::MAX, start, AUTO_HISTORY_INTERVAL_MILLIS)).unwrap();
        run_blocking(|| db.record_history_at("20261024", Format::Md, "中间版", u64::MAX, start + 10_000, AUTO_HISTORY_INTERVAL_MILLIS)).unwrap();
        run_blocking(|| db.record_history_at("20261024", Format::Md, "一分钟版", u64::MAX, start + AUTO_HISTORY_INTERVAL_MILLIS, AUTO_HISTORY_INTERVAL_MILLIS)).unwrap();
        let versions = run_blocking(|| db.list_history(Some("20261024"))).unwrap();
        assert_eq!(versions.len(), 2);

        // Enforce byte limit across days
        let content_a = "a".repeat(100);
        let content_b = "b".repeat(100);
        run_blocking(|| db.record_history_at("20261020", Format::Md, &content_a, u64::MAX, start, 0)).unwrap();
        run_blocking(|| db.record_history_at("20261025", Format::Md, &content_b, 150, start, 0)).unwrap();
        assert!(run_blocking(|| db.list_history(Some("20261020"))).unwrap().is_empty());
        assert_eq!(run_blocking(|| db.list_history(Some("20261025"))).unwrap().len(), 1);
    }

    #[test]
    fn validates_and_normalizes_dropbox_and_github_cloud_backup_settings() {
        assert_eq!(normalize_dropbox_path("").unwrap(), "/WorkReport");
        assert_eq!(normalize_dropbox_path("WorkReport/").unwrap(), "/WorkReport");
        assert_eq!(normalize_dropbox_path("/").unwrap(), "/");
        assert!(normalize_dropbox_path("../escape").is_err());

        assert_eq!(
            normalize_github_repo("https://github.com/alice/workreport.git").unwrap(),
            "alice/workreport"
        );
        assert_eq!(
            normalize_github_repo("git@github.com:alice/workreport.git").unwrap(),
            "alice/workreport"
        );
        assert!(normalize_github_repo("https://gitlab.com/alice/workreport").is_err());
        assert!(normalize_github_repo("invalid-repo").is_err());

        assert_eq!(normalize_github_path("").unwrap(), "workreport-backup.sqlite");
        assert_eq!(
            normalize_github_path("/backups/").unwrap(),
            "backups/workreport-backup.sqlite"
        );
        assert!(normalize_github_path("../secret.sqlite").is_err());

        let mut dropbox_missing = settings();
        dropbox_missing.cloud_backup_enabled = true;
        dropbox_missing.cloud_backup_provider = CloudProvider::Dropbox;
        assert!(validate(&dropbox_missing).is_err());

        dropbox_missing.dropbox_access_token = "sl.example-token".into();
        let ok_dropbox = validate(&dropbox_missing).unwrap();
        assert_eq!(ok_dropbox.dropbox_path, "/WorkReport");

        let mut github_missing = settings();
        github_missing.cloud_backup_enabled = true;
        github_missing.cloud_backup_provider = CloudProvider::Github;
        assert!(validate(&github_missing).is_err());

        github_missing.github_repo = "https://github.com/alice/notes".into();
        let ok_github = validate(&github_missing).unwrap();
        assert_eq!(ok_github.github_repo, "alice/notes");
        assert_eq!(ok_github.github_branch, "main");
        assert_eq!(ok_github.github_path, "workreport-backup.sqlite");
    }

    #[test]
    fn summary_storage_stats_and_oldest_cleanup_respect_80_percent_threshold() {
        let root = tempfile::tempdir().unwrap();
        let db = run_blocking(|| async { Database::connect(root.path(), &settings()).await }).unwrap();

        for (idx, updated_at) in [(1, 1000u64), (2, 2000u64), (3, 3000u64)] {
            let record = SummaryRecord {
                id: format!("sum-{idx}"),
                start_date: "20261122".into(),
                end_date: "20261122".into(),
                dates: vec!["20261122".into()],
                mode: "ai".into(),
                prompt: "prompt".into(),
                provider_name: "Test".into(),
                content: "x".repeat(40),
                created_at: updated_at,
                updated_at,
            };
            run_blocking(|| db.save_summary(&record)).unwrap();
        }

        // Each record ~ 40 + 6 + 12 = 58 bytes -> 3 records = 174 bytes
        let stats_over = run_blocking(|| db.summary_storage_stats(200)).unwrap();
        assert_eq!(stats_over.count, 3);
        assert!(stats_over.near_limit); // 174 * 100 >= 200 * 80

        let cleanup = run_blocking(|| db.cleanup_oldest_summaries(200)).unwrap();
        // Target 60% of 200 = 120; deleting sum-1 leaves 116 <= 120
        assert_eq!(cleanup.deleted_count, 1);
        assert!(cleanup.freed_bytes > 0);
        assert!(!cleanup.stats.near_limit);
        let remaining = run_blocking(|| db.list_summaries(None, None)).unwrap();
        let ids: Vec<&str> = remaining.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, vec!["sum-3", "sum-2"]);
    }
}
