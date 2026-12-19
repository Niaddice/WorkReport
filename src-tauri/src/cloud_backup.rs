use crate::database::{
    self, now_millis, CloudProvider, Database, DatabaseCounts, DatabaseSnapshot, HistoryRecord,
    JournalRecord, Settings, SummaryRecord,
};
use crate::icloud_backup;
use crate::network;
use crate::settings::StoredSettings;
use chrono::DateTime;
use quick_xml::events::Event;
use quick_xml::Reader;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

pub const WEBDAV_BACKUP_FILENAME: &str = "workreport-backup.sqlite";
const WEBDAV_TIMEOUT_SECS: u64 = 25;
const CLOUD_HTTP_TIMEOUT_SECS: u64 = 45;
const DROPBOX_SINGLE_UPLOAD_LIMIT: usize = 150 * 1024 * 1024;
const GITHUB_SINGLE_UPLOAD_LIMIT: usize = 70 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudBackupProbe {
    pub provider: CloudProvider,
    pub ready: bool,
    pub reason: String,
    pub has_cloud_backup: bool,
    pub cloud_filename: Option<String>,
    pub cloud_modified_at: Option<u64>,
    pub cloud_size: Option<u64>,
    pub local_modified_at: Option<u64>,
    pub local_counts: DatabaseCounts,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudBackupResult {
    pub provider: CloudProvider,
    pub filename: String,
    pub created_at: u64,
    pub size: u64,
    pub counts: DatabaseCounts,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudRestoreResult {
    pub provider: CloudProvider,
    pub filename: String,
    pub counts: DatabaseCounts,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CloudSyncDiffCategory {
    Journal,
    Summary,
    History,
    Settings,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CloudSyncDiffStatus {
    LocalOnly,
    CloudOnly,
    Modified,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncDiffItem {
    pub id: String,
    pub category: CloudSyncDiffCategory,
    pub status: CloudSyncDiffStatus,
    pub key: String,
    pub title: String,
    pub summary: String,
    pub local_updated_at: Option<u64>,
    pub cloud_updated_at: Option<u64>,
    pub local_content: Option<String>,
    pub cloud_content: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncComparison {
    pub enabled: bool,
    pub provider: CloudProvider,
    pub ready: bool,
    pub reason: String,
    pub has_cloud_backup: bool,
    pub in_sync: bool,
    pub cloud_filename: Option<String>,
    pub cloud_modified_at: Option<u64>,
    pub local_modified_at: Option<u64>,
    pub local_counts: DatabaseCounts,
    pub cloud_counts: Option<DatabaseCounts>,
    pub diff_count: usize,
    pub diffs: Vec<CloudSyncDiffItem>,
}

const MAX_SYNC_DIFF_ITEMS: usize = 200;
const MAX_DIFF_CONTENT_CHARS: usize = 50_000;

fn cap_preview_content(raw: &str) -> String {
    let mut chars = raw.chars();
    let preview: String = chars.by_ref().take(MAX_DIFF_CONTENT_CHARS).collect();
    if chars.next().is_some() {
        format!("{preview}\n\n…（内容过长，已截断预览）")
    } else {
        preview
    }
}

fn format_compact_date(raw: &str) -> String {
    if raw.len() == 8 && raw.chars().all(|ch| ch.is_ascii_digit()) {
        format!("{}-{}-{}", &raw[0..4], &raw[4..6], &raw[6..8])
    } else {
        raw.to_string()
    }
}

fn format_date_range(start: &str, end: &str) -> String {
    if start == end || end.is_empty() {
        format_compact_date(start)
    } else {
        format!("{} ~ {}", format_compact_date(start), format_compact_date(end))
    }
}

fn summary_display_text(record: &SummaryRecord) -> String {
    let mut lines = Vec::new();
    let scope = format_date_range(&record.start_date, &record.end_date);
    if !record.provider_name.trim().is_empty() {
        lines.push(format!("范围：{scope} · 模型：{}", record.provider_name.trim()));
    } else {
        lines.push(format!("范围：{scope}"));
    }
    if !record.prompt.trim().is_empty() {
        lines.push(format!("提示词：{}", record.prompt.trim()));
    }
    lines.push(String::new());
    lines.push(record.content.clone());
    lines.join("\n")
}

fn sanitize_settings_for_diff(stored: Option<&StoredSettings>) -> StoredSettings {
    let mut sanitized = stored.cloned().unwrap_or_default();
    sanitized.database = Settings::default();
    for provider in &mut sanitized.ai.providers {
        if !provider.api_key.trim().is_empty() {
            provider.api_key = "***".to_string();
        } else {
            provider.api_key.clear();
        }
    }
    sanitized.ui = sanitized.ui.map(crate::ui::normalize);
    sanitized
}

fn compare_settings_section<T: Serialize>(
    key: &str,
    title: &str,
    local: &T,
    cloud: &T,
) -> Option<CloudSyncDiffItem> {
    let local_val = serde_json::to_value(local).ok()?;
    let cloud_val = serde_json::to_value(cloud).ok()?;
    if local_val == cloud_val {
        return None;
    }
    let local_text = serde_json::to_string_pretty(&local_val).unwrap_or_default();
    let cloud_text = serde_json::to_string_pretty(&cloud_val).unwrap_or_default();
    Some(CloudSyncDiffItem {
        id: format!("settings:{key}"),
        category: CloudSyncDiffCategory::Settings,
        status: CloudSyncDiffStatus::Modified,
        key: key.to_string(),
        title: title.to_string(),
        summary: "本地与云端配置不一致".to_string(),
        local_updated_at: None,
        cloud_updated_at: None,
        local_content: Some(cap_preview_content(&local_text)),
        cloud_content: Some(cap_preview_content(&cloud_text)),
    })
}

pub fn load_snapshot_from_sqlite_file(path: &Path) -> Result<DatabaseSnapshot, String> {
    let parent = path
        .parent()
        .ok_or_else(|| "无法解析云端校验数据库目录".to_string())?;
    let verify_settings = Settings {
        sqlite_path: path.to_string_lossy().into_owned(),
        ..Settings::default()
    };
    let (snapshot, db) = database::run_blocking(|| async {
        let db = Database::connect(parent, &verify_settings).await?;
        let snapshot = db.load_snapshot().await?;
        Ok((snapshot, db))
    })?;
    database::run_blocking(|| async move {
        db.close().await;
        Ok(())
    })?;
    Ok(snapshot)
}

pub fn compare_database_snapshots(
    local: &DatabaseSnapshot,
    cloud: &DatabaseSnapshot,
    compare_settings: bool,
) -> (usize, Vec<CloudSyncDiffItem>) {
    let mut diffs = Vec::new();

    // 1. Journals (newest date first)
    let local_journals: BTreeMap<&str, &JournalRecord> =
        local.journals.iter().map(|r| (r.date.as_str(), r)).collect();
    let cloud_journals: BTreeMap<&str, &JournalRecord> =
        cloud.journals.iter().map(|r| (r.date.as_str(), r)).collect();
    let journal_dates: BTreeSet<&str> = local_journals
        .keys()
        .chain(cloud_journals.keys())
        .copied()
        .collect();
    for date in journal_dates.into_iter().rev() {
        let title = format!("{} 日报", format_compact_date(date));
        match (local_journals.get(date), cloud_journals.get(date)) {
            (Some(l), None) => {
                let chars = l.content.chars().count();
                diffs.push(CloudSyncDiffItem {
                    id: format!("journal:{date}"),
                    category: CloudSyncDiffCategory::Journal,
                    status: CloudSyncDiffStatus::LocalOnly,
                    key: date.to_string(),
                    title,
                    summary: format!("仅本地存在（{chars} 字）"),
                    local_updated_at: (l.updated_at > 0).then_some(l.updated_at),
                    cloud_updated_at: None,
                    local_content: Some(cap_preview_content(&l.content)),
                    cloud_content: None,
                });
            }
            (None, Some(c)) => {
                let chars = c.content.chars().count();
                diffs.push(CloudSyncDiffItem {
                    id: format!("journal:{date}"),
                    category: CloudSyncDiffCategory::Journal,
                    status: CloudSyncDiffStatus::CloudOnly,
                    key: date.to_string(),
                    title,
                    summary: format!("仅云端存在（{chars} 字）"),
                    local_updated_at: None,
                    cloud_updated_at: (c.updated_at > 0).then_some(c.updated_at),
                    local_content: None,
                    cloud_content: Some(cap_preview_content(&c.content)),
                });
            }
            (Some(l), Some(c)) => {
                if l.content != c.content {
                    let l_chars = l.content.chars().count();
                    let c_chars = c.content.chars().count();
                    diffs.push(CloudSyncDiffItem {
                        id: format!("journal:{date}"),
                        category: CloudSyncDiffCategory::Journal,
                        status: CloudSyncDiffStatus::Modified,
                        key: date.to_string(),
                        title,
                        summary: format!("本地 {l_chars} 字 · 云端 {c_chars} 字"),
                        local_updated_at: (l.updated_at > 0).then_some(l.updated_at),
                        cloud_updated_at: (c.updated_at > 0).then_some(c.updated_at),
                        local_content: Some(cap_preview_content(&l.content)),
                        cloud_content: Some(cap_preview_content(&c.content)),
                    });
                }
            }
            (None, None) => {}
        }
    }

    // 2. Summaries (newest end_date / updated_at first)
    let local_summaries: BTreeMap<&str, &SummaryRecord> =
        local.summaries.iter().map(|r| (r.id.as_str(), r)).collect();
    let cloud_summaries: BTreeMap<&str, &SummaryRecord> =
        cloud.summaries.iter().map(|r| (r.id.as_str(), r)).collect();
    let mut summary_keys: Vec<(&str, &str, u64)> = local_summaries
        .keys()
        .chain(cloud_summaries.keys())
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(|id| {
            let end = local_summaries
                .get(id)
                .or_else(|| cloud_summaries.get(id))
                .map(|r| r.end_date.as_str())
                .unwrap_or("");
            let ts = local_summaries
                .get(id)
                .map(|r| r.updated_at)
                .unwrap_or(0)
                .max(cloud_summaries.get(id).map(|r| r.updated_at).unwrap_or(0));
            (id, end, ts)
        })
        .collect();
    summary_keys.sort_by(|a, b| b.1.cmp(a.1).then_with(|| b.2.cmp(&a.2)).then_with(|| a.0.cmp(b.0)));

    for (id, _, _) in summary_keys {
        match (local_summaries.get(id), cloud_summaries.get(id)) {
            (Some(l), None) => {
                let chars = l.content.chars().count();
                diffs.push(CloudSyncDiffItem {
                    id: format!("summary:{id}"),
                    category: CloudSyncDiffCategory::Summary,
                    status: CloudSyncDiffStatus::LocalOnly,
                    key: id.to_string(),
                    title: format!("{} 总结", format_date_range(&l.start_date, &l.end_date)),
                    summary: format!("仅本地存在（{chars} 字）"),
                    local_updated_at: (l.updated_at > 0).then_some(l.updated_at),
                    cloud_updated_at: None,
                    local_content: Some(cap_preview_content(&l.content)),
                    cloud_content: None,
                });
            }
            (None, Some(c)) => {
                let chars = c.content.chars().count();
                diffs.push(CloudSyncDiffItem {
                    id: format!("summary:{id}"),
                    category: CloudSyncDiffCategory::Summary,
                    status: CloudSyncDiffStatus::CloudOnly,
                    key: id.to_string(),
                    title: format!("{} 总结", format_date_range(&c.start_date, &c.end_date)),
                    summary: format!("仅云端存在（{chars} 字）"),
                    local_updated_at: None,
                    cloud_updated_at: (c.updated_at > 0).then_some(c.updated_at),
                    local_content: None,
                    cloud_content: Some(cap_preview_content(&c.content)),
                });
            }
            (Some(l), Some(c)) => {
                let content_diff = l.content != c.content;
                let meta_diff = l.start_date != c.start_date
                    || l.end_date != c.end_date
                    || l.dates != c.dates
                    || l.mode != c.mode
                    || l.prompt != c.prompt
                    || l.provider_name != c.provider_name;
                if content_diff || meta_diff {
                    let l_chars = l.content.chars().count();
                    let c_chars = c.content.chars().count();
                    let summary = if content_diff {
                        format!("本地 {l_chars} 字 · 云端 {c_chars} 字")
                    } else {
                        "总结元数据或提示词不一致".to_string()
                    };
                    let (l_body, c_body) = if content_diff {
                        (l.content.clone(), c.content.clone())
                    } else {
                        (summary_display_text(l), summary_display_text(c))
                    };
                    diffs.push(CloudSyncDiffItem {
                        id: format!("summary:{id}"),
                        category: CloudSyncDiffCategory::Summary,
                        status: CloudSyncDiffStatus::Modified,
                        key: id.to_string(),
                        title: format!("{} 总结", format_date_range(&l.start_date, &l.end_date)),
                        summary,
                        local_updated_at: (l.updated_at > 0).then_some(l.updated_at),
                        cloud_updated_at: (c.updated_at > 0).then_some(c.updated_at),
                        local_content: Some(cap_preview_content(&l_body)),
                        cloud_content: Some(cap_preview_content(&c_body)),
                    });
                }
            }
            (None, None) => {}
        }
    }

    // 3. History versions (newest date & saved_at first)
    let local_history: BTreeMap<(&str, &str), &HistoryRecord> = local
        .history
        .iter()
        .map(|r| ((r.date.as_str(), r.id.as_str()), r))
        .collect();
    let cloud_history: BTreeMap<(&str, &str), &HistoryRecord> = cloud
        .history
        .iter()
        .map(|r| ((r.date.as_str(), r.id.as_str()), r))
        .collect();
    let mut history_keys: Vec<(&str, &str, u64)> = local_history
        .keys()
        .chain(cloud_history.keys())
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(|(date, id)| {
            let ts = local_history
                .get(&(date, id))
                .map(|r| r.saved_at)
                .unwrap_or(0)
                .max(
                    cloud_history
                        .get(&(date, id))
                        .map(|r| r.saved_at)
                        .unwrap_or(0),
                );
            (date, id, ts)
        })
        .collect();
    history_keys.sort_by(|a, b| b.0.cmp(a.0).then_with(|| b.2.cmp(&a.2)).then_with(|| b.1.cmp(a.1)));

    for (date, id, _) in history_keys {
        let title = format!("{} 历史版本", format_compact_date(date));
        let compound_key = format!("{date}/{id}");
        match (local_history.get(&(date, id)), cloud_history.get(&(date, id))) {
            (Some(l), None) => {
                let chars = l.content.chars().count();
                diffs.push(CloudSyncDiffItem {
                    id: format!("history:{compound_key}"),
                    category: CloudSyncDiffCategory::History,
                    status: CloudSyncDiffStatus::LocalOnly,
                    key: compound_key,
                    title,
                    summary: format!("仅本地存在（{chars} 字）"),
                    local_updated_at: (l.saved_at > 0).then_some(l.saved_at),
                    cloud_updated_at: None,
                    local_content: Some(cap_preview_content(&l.content)),
                    cloud_content: None,
                });
            }
            (None, Some(c)) => {
                let chars = c.content.chars().count();
                diffs.push(CloudSyncDiffItem {
                    id: format!("history:{compound_key}"),
                    category: CloudSyncDiffCategory::History,
                    status: CloudSyncDiffStatus::CloudOnly,
                    key: compound_key,
                    title,
                    summary: format!("仅云端存在（{chars} 字）"),
                    local_updated_at: None,
                    cloud_updated_at: (c.saved_at > 0).then_some(c.saved_at),
                    local_content: None,
                    cloud_content: Some(cap_preview_content(&c.content)),
                });
            }
            (Some(l), Some(c)) => {
                if l.content != c.content {
                    let l_chars = l.content.chars().count();
                    let c_chars = c.content.chars().count();
                    diffs.push(CloudSyncDiffItem {
                        id: format!("history:{compound_key}"),
                        category: CloudSyncDiffCategory::History,
                        status: CloudSyncDiffStatus::Modified,
                        key: compound_key,
                        title,
                        summary: format!("本地 {l_chars} 字 · 云端 {c_chars} 字"),
                        local_updated_at: (l.saved_at > 0).then_some(l.saved_at),
                        cloud_updated_at: (c.saved_at > 0).then_some(c.saved_at),
                        local_content: Some(cap_preview_content(&l.content)),
                        cloud_content: Some(cap_preview_content(&c.content)),
                    });
                }
            }
            (None, None) => {}
        }
    }

    // 4. Settings sections (sanitized, excluding machine-local database credentials)
    if compare_settings {
        let local_settings = sanitize_settings_for_diff(local.settings.as_ref());
        let cloud_settings = sanitize_settings_for_diff(cloud.settings.as_ref());
        for item in [
            compare_settings_section(
                "appearance",
                "外观设置",
                &local_settings.appearance,
                &cloud_settings.appearance,
            ),
            compare_settings_section("ai", "AI 设置", &local_settings.ai, &cloud_settings.ai),
            compare_settings_section(
                "excel",
                "Excel 设置",
                &local_settings.excel,
                &cloud_settings.excel,
            ),
            compare_settings_section("git", "Git 设置", &local_settings.git, &cloud_settings.git),
            compare_settings_section("ui", "界面布局", &local_settings.ui, &cloud_settings.ui),
        ]
        .into_iter()
        .flatten()
        {
            diffs.push(item);
        }
    }

    let total_count = diffs.len();
    diffs.truncate(MAX_SYNC_DIFF_ITEMS);
    (total_count, diffs)
}

fn webdav_client() -> Result<reqwest::Client, String> {
    network::client()?
        .timeout(Duration::from_secs(WEBDAV_TIMEOUT_SECS))
        .connect_timeout(Duration::from_secs(10))
        .user_agent("WorkReport/webdav-backup")
        .build()
        .map_err(|_| "无法初始化 WebDAV 网络客户端".into())
}

pub fn webdav_file_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    format!("{trimmed}/{WEBDAV_BACKUP_FILENAME}")
}

fn apply_auth(request: reqwest::RequestBuilder, settings: &Settings) -> reqwest::RequestBuilder {
    if !settings.webdav_username.is_empty() || !settings.webdav_password.is_empty() {
        let password = if settings.webdav_password.is_empty() {
            None
        } else {
            Some(settings.webdav_password.as_str())
        };
        request.basic_auth(&settings.webdav_username, password)
    } else {
        request
    }
}

fn parse_http_date_millis(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc2822(trimmed) {
        return u64::try_from(dt.timestamp_millis()).ok();
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return u64::try_from(dt.timestamp_millis()).ok();
    }
    None
}

fn local_xml_name(name: &[u8]) -> &[u8] {
    match name.iter().rposition(|b| *b == b':') {
        Some(idx) => &name[idx + 1..],
        None => name,
    }
}

pub fn parse_propfind_xml(xml: &str) -> (Option<u64>, Option<u64>) {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut current_tag: Option<Vec<u8>> = None;
    let mut modified_at = None;
    let mut content_length = None;

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let local = local_xml_name(event.name().as_ref()).to_vec();
                current_tag = Some(local);
            }
            Ok(Event::End(_)) => {
                current_tag = None;
            }
            Ok(Event::Text(text)) => {
                let Some(tag) = current_tag.as_deref() else {
                    continue;
                };
                let value = String::from_utf8_lossy(text.as_ref()).trim().to_string();
                if tag.eq_ignore_ascii_case(b"getlastmodified") && modified_at.is_none() {
                    modified_at = parse_http_date_millis(&value);
                } else if tag.eq_ignore_ascii_case(b"getcontentlength") && content_length.is_none()
                {
                    content_length = value.parse::<u64>().ok();
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    (modified_at, content_length)
}

fn webdav_status_error(status: reqwest::StatusCode, action: &str) -> String {
    match status.as_u16() {
        401 | 403 => "WebDAV 认证失败，请检查用户名或密码".into(),
        404 => format!("WebDAV 服务器路径不存在（HTTP 404），无法{action}"),
        405 | 409 => format!("WebDAV 目标目录不可用或权限不足（HTTP {}）", status.as_u16()),
        code => format!("WebDAV {action}失败（HTTP {code}）"),
    }
}

pub async fn inspect_webdav_backup(
    settings: &Settings,
) -> Result<(bool, Option<String>, Option<u64>, Option<u64>), String> {
    if settings.webdav_url.trim().is_empty() {
        return Err("请填写有效的 WebDAV 服务器地址".into());
    }
    let client = webdav_client()?;
    let file_url = webdav_file_url(&settings.webdav_url);

    let propfind_method = Method::from_bytes(b"PROPFIND")
        .map_err(|_| "无法构造 WebDAV PROPFIND 请求".to_string())?;
    let propfind_body = r#"<?xml version="1.0" encoding="utf-8" ?><D:propfind xmlns:D="DAV:"><D:prop><D:getlastmodified/><D:getcontentlength/></D:prop></D:propfind>"#;

    let propfind_res = apply_auth(
        client
            .request(propfind_method, &file_url)
            .header("Depth", "0")
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(propfind_body),
        settings,
    )
    .send()
    .await;

    if let Ok(resp) = propfind_res {
        let status = resp.status();
        if status.as_u16() == 404 {
            return Ok((false, None, None, None));
        }
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(webdav_status_error(status, "检测备份"));
        }
        if status.is_success() || status.as_u16() == 207 {
            let header_modified = resp
                .headers()
                .get(reqwest::header::LAST_MODIFIED)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_http_date_millis);
            let header_size = resp
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<u64>().ok());
            let text = resp.text().await.unwrap_or_default();
            let (xml_modified, xml_size) = parse_propfind_xml(&text);
            return Ok((
                true,
                Some(WEBDAV_BACKUP_FILENAME.to_string()),
                xml_modified.or(header_modified),
                xml_size.or(header_size),
            ));
        }
    }

    // Fallback to HEAD for servers without PROPFIND support.
    let head_resp = apply_auth(client.head(&file_url), settings)
        .send()
        .await
        .map_err(|_| "连接 WebDAV 服务器失败，请检查网络、代理或地址是否正确".to_string())?;
    let status = head_resp.status();
    if status.as_u16() == 404 {
        return Ok((false, None, None, None));
    }
    if !status.is_success() {
        return Err(webdav_status_error(status, "检测备份"));
    }
    let modified = head_resp
        .headers()
        .get(reqwest::header::LAST_MODIFIED)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_http_date_millis);
    let size = head_resp
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    Ok((
        true,
        Some(WEBDAV_BACKUP_FILENAME.to_string()),
        modified,
        size,
    ))
}

pub async fn upload_webdav_backup(
    settings: &Settings,
    bytes: Vec<u8>,
) -> Result<(String, u64, u64), String> {
    if settings.webdav_url.trim().is_empty() {
        return Err("请先填写有效的 WebDAV 地址".into());
    }
    let size = bytes.len() as u64;
    let client = webdav_client()?;
    let dir_url = settings.webdav_url.trim().trim_end_matches('/').to_string();
    let file_url = webdav_file_url(&dir_url);

    let first = apply_auth(
        client
            .put(&file_url)
            .header("Content-Type", "application/octet-stream")
            .body(bytes.clone()),
        settings,
    )
    .send()
    .await
    .map_err(|_| "上传备份到 WebDAV 失败，请检查网络连接".to_string())?;

    let status = first.status();
    let final_resp = if status.as_u16() == 404 || status.as_u16() == 409 {
        if let Ok(mkcol) = Method::from_bytes(b"MKCOL") {
            let _ = apply_auth(client.request(mkcol, &dir_url), settings)
                .send()
                .await;
        }
        apply_auth(
            client
                .put(&file_url)
                .header("Content-Type", "application/octet-stream")
                .body(bytes),
            settings,
        )
        .send()
        .await
        .map_err(|_| "上传备份到 WebDAV 失败，请检查网络连接".to_string())?
    } else {
        first
    };

    if !final_resp.status().is_success() {
        return Err(webdav_status_error(final_resp.status(), "上传备份"));
    }

    Ok((WEBDAV_BACKUP_FILENAME.to_string(), now_millis(), size))
}

pub async fn download_webdav_backup(
    settings: &Settings,
) -> Result<(tempfile::TempDir, PathBuf, DatabaseCounts, String), String> {
    if settings.webdav_url.trim().is_empty() {
        return Err("请先填写有效的 WebDAV 地址".into());
    }
    let client = webdav_client()?;
    let file_url = webdav_file_url(&settings.webdav_url);

    let resp = apply_auth(client.get(&file_url), settings)
        .send()
        .await
        .map_err(|_| "从 WebDAV 下载备份失败，请检查网络或服务器地址".to_string())?;

    if resp.status().as_u16() == 404 {
        return Err("WebDAV 云端暂未找到备份文件".into());
    }
    if !resp.status().is_success() {
        return Err(webdav_status_error(resp.status(), "下载备份"));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|_| "读取 WebDAV 备份文件流失败".to_string())?;
    if bytes.is_empty() {
        return Err("WebDAV 云端备份文件为空".into());
    }

    let download_dir =
        tempfile::tempdir().map_err(|error| format!("无法创建临时下载目录：{error}"))?;
    let downloaded_path = download_dir.path().join(WEBDAV_BACKUP_FILENAME);
    fs::write(&downloaded_path, &bytes)
        .map_err(|error| format!("写入临时备份文件失败：{error}"))?;

    let (staging, staged_copy, counts) =
        tokio::task::spawn_blocking(move || icloud_backup::verify_sqlite_backup_file(&downloaded_path))
            .await
            .map_err(|_| "校验云端 SQLite 备份任务失败".to_string())??;

    Ok((
        staging,
        staged_copy,
        counts,
        WEBDAV_BACKUP_FILENAME.to_string(),
    ))
}

fn cloud_http_client(user_agent: &str, label: &str) -> Result<reqwest::Client, String> {
    network::client()?
        .timeout(Duration::from_secs(CLOUD_HTTP_TIMEOUT_SECS))
        .connect_timeout(Duration::from_secs(12))
        .user_agent(user_agent)
        .build()
        .map_err(|_| format!("无法初始化 {label} 网络客户端"))
}

fn verify_downloaded_sqlite(
    filename: &str,
    bytes: &[u8],
) -> Result<(tempfile::TempDir, PathBuf, DatabaseCounts, String), String> {
    let download_dir =
        tempfile::tempdir().map_err(|error| format!("无法创建临时下载目录：{error}"))?;
    let downloaded_path = download_dir.path().join(WEBDAV_BACKUP_FILENAME);
    fs::write(&downloaded_path, bytes)
        .map_err(|error| format!("写入临时备份文件失败：{error}"))?;
    let (staging, staged_copy, counts) =
        icloud_backup::verify_sqlite_backup_file(&downloaded_path)?;
    Ok((staging, staged_copy, counts, filename.to_string()))
}

pub fn dropbox_file_path(folder: &str) -> String {
    let trimmed = folder.trim().trim_matches('/');
    if trimmed.is_empty() {
        format!("/{WEBDAV_BACKUP_FILENAME}")
    } else {
        format!("/{trimmed}/{WEBDAV_BACKUP_FILENAME}")
    }
}

pub fn ascii_json_header(value: &serde_json::Value) -> Result<String, String> {
    let raw = serde_json::to_string(value).map_err(|_| "无法构造 Dropbox 请求头参数".to_string())?;
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        let code = ch as u32;
        if code < 0x7f {
            out.push(ch);
        } else if code <= 0xffff {
            out.push_str(&format!("\\u{code:04x}"));
        } else {
            let mut buf = [0u16; 2];
            for unit in ch.encode_utf16(&mut buf) {
                out.push_str(&format!("\\u{unit:04x}"));
            }
        }
    }
    Ok(out)
}

fn dropbox_error_is_not_found(body: &str) -> bool {
    body.contains("not_found")
}

fn dropbox_status_error(status: reqwest::StatusCode, action: &str, body: &str) -> String {
    match status.as_u16() {
        401 => "Dropbox 访问令牌无效或已过期，请重新生成 Access Token".into(),
        403 => "Dropbox 权限不足，请确认应用具备 files.metadata.read 与 files.content.write/read 权限"
            .into(),
        409 if body.contains("insufficient_space") => "Dropbox 云端空间不足，无法完成上传".into(),
        code => format!("Dropbox {action}失败（HTTP {code}）"),
    }
}

pub async fn inspect_dropbox_backup(
    settings: &Settings,
) -> Result<(bool, Option<String>, Option<u64>, Option<u64>), String> {
    let token = settings.dropbox_access_token.trim();
    if token.is_empty() {
        return Err("请先填写有效的 Dropbox Access Token".into());
    }
    let client = cloud_http_client("WorkReport/dropbox-backup", "Dropbox")?;
    let file_path = dropbox_file_path(&settings.dropbox_path);
    let resp = client
        .post("https://api.dropboxapi.com/2/files/get_metadata")
        .bearer_auth(token)
        .json(&serde_json::json!({ "path": file_path }))
        .send()
        .await
        .map_err(|_| "连接 Dropbox 失败，请检查网络或代理设置".to_string())?;

    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if status.as_u16() == 409 && dropbox_error_is_not_found(&body) {
        return Ok((false, None, None, None));
    }
    if !status.is_success() {
        return Err(dropbox_status_error(status, "检测备份", &body));
    }
    let meta: serde_json::Value =
        serde_json::from_str(&body).map_err(|_| "Dropbox 返回的备份元数据无效".to_string())?;
    let tag = meta.get(".tag").and_then(|v| v.as_str()).unwrap_or("");
    if tag != "file" {
        return Err("Dropbox 目标路径不是有效的备份文件".into());
    }
    let name = meta
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or(WEBDAV_BACKUP_FILENAME)
        .to_string();
    let modified = meta
        .get("server_modified")
        .and_then(|v| v.as_str())
        .and_then(parse_http_date_millis);
    let size = meta.get("size").and_then(|v| v.as_u64());
    Ok((true, Some(name), modified, size))
}

pub async fn upload_dropbox_backup(
    settings: &Settings,
    bytes: Vec<u8>,
) -> Result<(String, u64, u64), String> {
    let token = settings.dropbox_access_token.trim();
    if token.is_empty() {
        return Err("请先填写有效的 Dropbox Access Token".into());
    }
    if bytes.len() > DROPBOX_SINGLE_UPLOAD_LIMIT {
        return Err("SQLite 备份体积超过 Dropbox 单次上传限制（150 MB）".into());
    }
    let size = bytes.len() as u64;
    let client = cloud_http_client("WorkReport/dropbox-backup", "Dropbox")?;
    let file_path = dropbox_file_path(&settings.dropbox_path);
    let api_arg = ascii_json_header(&serde_json::json!({
        "path": file_path,
        "mode": "overwrite",
        "autorename": false,
        "mute": true
    }))?;

    let resp = client
        .post("https://content.dropboxapi.com/2/files/upload")
        .bearer_auth(token)
        .header("Content-Type", "application/octet-stream")
        .header("Dropbox-API-Arg", api_arg)
        .body(bytes)
        .send()
        .await
        .map_err(|_| "上传备份到 Dropbox 失败，请检查网络连接".to_string())?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(dropbox_status_error(status, "上传备份", &body));
    }
    Ok((WEBDAV_BACKUP_FILENAME.to_string(), now_millis(), size))
}

pub async fn download_dropbox_backup(
    settings: &Settings,
) -> Result<(tempfile::TempDir, PathBuf, DatabaseCounts, String), String> {
    let token = settings.dropbox_access_token.trim();
    if token.is_empty() {
        return Err("请先填写有效的 Dropbox Access Token".into());
    }
    let client = cloud_http_client("WorkReport/dropbox-backup", "Dropbox")?;
    let file_path = dropbox_file_path(&settings.dropbox_path);
    let api_arg = ascii_json_header(&serde_json::json!({ "path": file_path }))?;

    let resp = client
        .post("https://content.dropboxapi.com/2/files/download")
        .bearer_auth(token)
        .header("Dropbox-API-Arg", api_arg)
        .send()
        .await
        .map_err(|_| "从 Dropbox 下载备份失败，请检查网络连接".to_string())?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        if status.as_u16() == 409 && dropbox_error_is_not_found(&body) {
            return Err("Dropbox 云端暂未找到备份文件".into());
        }
        return Err(dropbox_status_error(status, "下载备份", &body));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|_| "读取 Dropbox 备份文件流失败".to_string())?;
    if bytes.is_empty() {
        return Err("Dropbox 云端备份文件为空".into());
    }
    let raw = bytes.to_vec();
    tokio::task::spawn_blocking(move || verify_downloaded_sqlite(WEBDAV_BACKUP_FILENAME, &raw))
        .await
        .map_err(|_| "校验云端 SQLite 备份任务失败".to_string())?
}

pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = chunk.get(1).copied().unwrap_or(0) as usize;
        let b2 = chunk.get(2).copied().unwrap_or(0) as usize;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(triple >> 18) & 0x3f] as char);
        out.push(TABLE[(triple >> 12) & 0x3f] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(triple >> 6) & 0x3f] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[triple & 0x3f] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn percent_encode_component(raw: &str, keep_slash: bool) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.as_bytes() {
        let safe = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'~')
            || (keep_slash && *byte == b'/');
        if safe {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub fn resolve_github_token(settings: &Settings) -> Result<String, String> {
    let explicit = settings.github_token.trim();
    if !explicit.is_empty() {
        return Ok(explicit.to_string());
    }
    Err("请填写 GitHub Token".into())
}

fn github_status_error(status: reqwest::StatusCode, repo: &str, action: &str) -> String {
    match status.as_u16() {
        401 => "GitHub 认证失败，请检查 Access Token 或重新登录 GitHub".into(),
        403 => "GitHub 访问受限或权限不足，请确认 Token 具备仓库 Contents 读写权限".into(),
        404 => format!("未找到 GitHub 仓库 {repo} 或目标分支，请确认仓库名及 Token 权限"),
        409 | 422 => format!("GitHub 仓库提交冲突或参数无效（HTTP {}），请重试", status.as_u16()),
        code => format!("GitHub {action}失败（HTTP {code}）"),
    }
}

async fn resolve_github_repo_branch(
    client: &reqwest::Client,
    repo: &str,
    configured_branch: &str,
    token: &str,
) -> Result<(String, bool), String> {
    let repo_url = format!("https://api.github.com/repos/{repo}");
    let resp = client
        .get(&repo_url)
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|_| "连接 GitHub 失败，请检查网络或代理设置".to_string())?;

    let status = resp.status();
    if !status.is_success() {
        return Err(github_status_error(status, repo, "访问仓库"));
    }
    let meta: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "无法解析 GitHub 仓库信息".to_string())?;
    let default_branch = meta
        .get("default_branch")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("main")
        .to_string();
    let repo_empty = meta.get("size").and_then(|v| v.as_u64()).unwrap_or(0) == 0;
    let branch = if configured_branch.trim().is_empty() {
        default_branch
    } else {
        configured_branch.trim().to_string()
    };
    Ok((branch, repo_empty))
}

async fn fetch_github_file_meta(
    client: &reqwest::Client,
    repo: &str,
    path: &str,
    branch: &str,
    token: &str,
) -> Result<Option<(String, String, Option<u64>)>, String> {
    let encoded_path = percent_encode_component(path, true);
    let encoded_branch = percent_encode_component(branch, false);
    let url =
        format!("https://api.github.com/repos/{repo}/contents/{encoded_path}?ref={encoded_branch}");
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|_| "读取 GitHub 备份文件信息失败，请检查网络连接".to_string())?;

    let status = resp.status();
    if status.as_u16() == 404 {
        return Ok(None);
    }
    if !status.is_success() {
        return Err(github_status_error(status, repo, "检测备份"));
    }
    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "无法解析 GitHub 备份文件元数据".to_string())?;
    let item_type = body.get("type").and_then(|v| v.as_str()).unwrap_or("file");
    if item_type != "file" {
        return Err("GitHub 目标路径不是文件，请修改备份文件路径".into());
    }
    let sha = body
        .get("sha")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "GitHub 备份文件缺少校验 SHA".to_string())?
        .to_string();
    let name = body
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or(WEBDAV_BACKUP_FILENAME)
        .to_string();
    let size = body.get("size").and_then(|v| v.as_u64());
    Ok(Some((sha, name, size)))
}

async fn fetch_github_file_modified_at(
    client: &reqwest::Client,
    repo: &str,
    path: &str,
    branch: &str,
    token: &str,
) -> Option<u64> {
    let encoded_path = percent_encode_component(path, false);
    let encoded_branch = percent_encode_component(branch, false);
    let url = format!(
        "https://api.github.com/repos/{repo}/commits?path={encoded_path}&sha={encoded_branch}&per_page=1"
    );
    let resp = client
        .get(&url)
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let commits: serde_json::Value = resp.json().await.ok()?;
    let first = commits.as_array()?.first()?;
    let date = first
        .pointer("/commit/committer/date")
        .or_else(|| first.pointer("/commit/author/date"))
        .and_then(|v| v.as_str())?;
    parse_http_date_millis(date)
}

pub async fn inspect_github_backup(
    settings: &Settings,
    token: &str,
) -> Result<(bool, Option<String>, Option<u64>, Option<u64>), String> {
    let repo = settings.github_repo.trim();
    if repo.is_empty() {
        return Err("请先填写有效的 GitHub 备份仓库（如 owner/repo）".into());
    }
    let client = cloud_http_client("WorkReport/github-backup", "GitHub")?;
    let (branch, _) =
        resolve_github_repo_branch(&client, repo, &settings.github_branch, token).await?;
    let path = settings.github_path.trim();
    let Some((_, name, size)) =
        fetch_github_file_meta(&client, repo, path, &branch, token).await?
    else {
        return Ok((false, None, None, None));
    };
    let modified_at = fetch_github_file_modified_at(&client, repo, path, &branch, token).await;
    Ok((true, Some(name), modified_at, size))
}

pub async fn upload_github_backup(
    settings: &Settings,
    token: &str,
    bytes: Vec<u8>,
) -> Result<(String, u64, u64), String> {
    let repo = settings.github_repo.trim();
    if repo.is_empty() {
        return Err("请先填写有效的 GitHub 备份仓库（如 owner/repo）".into());
    }
    if bytes.len() > GITHUB_SINGLE_UPLOAD_LIMIT {
        return Err("SQLite 备份体积超过 GitHub 单文件上传限制（70 MB）".into());
    }
    let size = bytes.len() as u64;
    let client = cloud_http_client("WorkReport/github-backup", "GitHub")?;
    let (branch, repo_empty) =
        resolve_github_repo_branch(&client, repo, &settings.github_branch, token).await?;
    let path = settings.github_path.trim();
    let encoded_path = percent_encode_component(path, true);
    let url = format!("https://api.github.com/repos/{repo}/contents/{encoded_path}");

    let existing_sha = fetch_github_file_meta(&client, repo, path, &branch, token)
        .await?
        .map(|(sha, _, _)| sha);

    let encoded_content = encode_base64(&bytes);
    let mut payload = serde_json::json!({
        "message": "chore(backup): update workreport sqlite backup",
        "content": encoded_content,
    });
    if !repo_empty || !settings.github_branch.trim().is_empty() {
        payload["branch"] = serde_json::Value::String(branch.clone());
    }
    if let Some(sha) = existing_sha {
        payload["sha"] = serde_json::Value::String(sha);
    }

    let resp = client
        .put(&url)
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(&payload)
        .send()
        .await
        .map_err(|_| "上传备份到 GitHub 仓库失败，请检查网络连接".to_string())?;

    let status = resp.status();
    if !status.is_success() {
        return Err(github_status_error(status, repo, "上传备份"));
    }
    let filename = Path::new(path)
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or(WEBDAV_BACKUP_FILENAME)
        .to_string();
    Ok((filename, now_millis(), size))
}

pub async fn download_github_backup(
    settings: &Settings,
    token: &str,
) -> Result<(tempfile::TempDir, PathBuf, DatabaseCounts, String), String> {
    let repo = settings.github_repo.trim();
    if repo.is_empty() {
        return Err("请先填写有效的 GitHub 备份仓库（如 owner/repo）".into());
    }
    let client = cloud_http_client("WorkReport/github-backup", "GitHub")?;
    let (branch, _) =
        resolve_github_repo_branch(&client, repo, &settings.github_branch, token).await?;
    let path = settings.github_path.trim();
    let Some((sha, name, _)) =
        fetch_github_file_meta(&client, repo, path, &branch, token).await?
    else {
        return Err("GitHub 仓库中暂未找到备份文件".into());
    };

    let blob_url = format!("https://api.github.com/repos/{repo}/git/blobs/{sha}");
    let resp = client
        .get(&blob_url)
        .bearer_auth(token)
        .header("Accept", "application/vnd.github.raw+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|_| "从 GitHub 仓库下载备份失败，请检查网络连接".to_string())?;

    let status = resp.status();
    if !status.is_success() {
        return Err(github_status_error(status, repo, "下载备份"));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|_| "读取 GitHub 备份文件流失败".to_string())?;
    if bytes.is_empty() {
        return Err("GitHub 仓库中的备份文件为空".into());
    }
    let raw = bytes.to_vec();
    tokio::task::spawn_blocking(move || verify_downloaded_sqlite(&name, &raw))
        .await
        .map_err(|_| "校验云端 SQLite 备份任务失败".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_webdav_propfind_xml_timestamps_and_lengths() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
        <D:multistatus xmlns:D="DAV:">
          <D:response>
            <D:href>/dav/WorkReport/workreport-backup.sqlite</D:href>
            <D:propstat>
              <D:prop>
                <D:getlastmodified>Sun, 22 Nov 2026 06:15:00 GMT</D:getlastmodified>
                <D:getcontentlength>32768</D:getcontentlength>
              </D:prop>
              <D:status>HTTP/1.1 200 OK</D:status>
            </D:propstat>
          </D:response>
        </D:multistatus>"#;

        let (modified, size) = parse_propfind_xml(xml);
        assert!(modified.is_some());
        assert_eq!(size, Some(32768));
    }

    #[test]
    fn builds_webdav_file_url_without_double_slash() {
        assert_eq!(
            webdav_file_url("https://dav.example.com/WorkReport/"),
            "https://dav.example.com/WorkReport/workreport-backup.sqlite"
        );
    }

    #[test]
    fn builds_dropbox_file_path_and_ascii_header() {
        assert_eq!(
            dropbox_file_path("/WorkReport/"),
            "/WorkReport/workreport-backup.sqlite"
        );
        assert_eq!(dropbox_file_path("/"), "/workreport-backup.sqlite");
        let encoded = ascii_json_header(&serde_json::json!({ "path": "/工作日报/a.sqlite" }))
            .expect("ascii header");
        assert!(encoded.is_ascii());
        assert!(encoded.contains("\\u5de5\\u4f5c"));
    }

    #[test]
    fn encodes_base64_per_rfc4648() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn compares_database_snapshots_across_journals_summaries_history_and_settings() {
        use crate::ai::{Provider, ProviderKind};
        use crate::workspace::Format;

        let mut local_settings = StoredSettings::default();
        local_settings.ai.summary_prompt = "本地总结提示词".into();
        local_settings.ai.providers.push(Provider {
            id: "p1".into(),
            name: "Model".into(),
            kind: ProviderKind::Http,
            executable: String::new(),
            model: "gpt-5".into(),
            base_url: "https://example.test".into(),
            api_key: "sk-super-secret-local".into(),
        });
        local_settings.database.webdav_password = "local-secret-password".into();

        let mut cloud_settings = local_settings.clone();
        cloud_settings.ai.summary_prompt = "云端总结提示词".into();
        cloud_settings.database.webdav_password = "cloud-secret-password".into();

        let local = DatabaseSnapshot {
            journals: vec![
                JournalRecord {
                    date: "20261218".into(),
                    format: Format::Txt,
                    content: "本地 18 日工作内容".into(),
                    revision: "rev-l-18".into(),
                    updated_at: 2000,
                },
                JournalRecord {
                    date: "20261219".into(),
                    format: Format::Txt,
                    content: "仅本地 19 日工作内容".into(),
                    revision: "rev-l-19".into(),
                    updated_at: 3000,
                },
            ],
            summaries: vec![SummaryRecord {
                id: "s-1".into(),
                start_date: "20261214".into(),
                end_date: "20261218".into(),
                dates: vec!["20261218".into()],
                mode: "ai".into(),
                prompt: "总结".into(),
                provider_name: "Codex".into(),
                content: "本地周报总结".into(),
                created_at: 1000,
                updated_at: 2000,
            }],
            history: vec![HistoryRecord {
                id: "h-1".into(),
                date: "20261218".into(),
                saved_at: 1500,
                format: Format::Txt,
                content_hash: "11111111".into(),
                bytes: 12,
                content: "历史快照内容".into(),
            }],
            settings: Some(local_settings),
            counts: DatabaseCounts {
                journals: 2,
                summaries: 1,
                history: 1,
            },
            latest_modified_at: Some(3000),
        };

        let cloud = DatabaseSnapshot {
            journals: vec![
                JournalRecord {
                    date: "20261217".into(),
                    format: Format::Txt,
                    content: "仅云端 17 日工作内容".into(),
                    revision: "rev-c-17".into(),
                    updated_at: 1000,
                },
                JournalRecord {
                    date: "20261218".into(),
                    format: Format::Txt,
                    content: "云端 18 日工作内容".into(),
                    revision: "rev-c-18".into(),
                    updated_at: 1800,
                },
            ],
            summaries: vec![SummaryRecord {
                id: "s-1".into(),
                start_date: "20261214".into(),
                end_date: "20261218".into(),
                dates: vec!["20261218".into()],
                mode: "ai".into(),
                prompt: "总结".into(),
                provider_name: "Codex".into(),
                content: "云端周报总结".into(),
                created_at: 1000,
                updated_at: 1900,
            }],
            history: vec![HistoryRecord {
                id: "h-1".into(),
                date: "20261218".into(),
                saved_at: 1500,
                format: Format::Txt,
                content_hash: "11111111".into(),
                bytes: 12,
                content: "历史快照内容".into(),
            }],
            settings: Some(cloud_settings),
            counts: DatabaseCounts {
                journals: 2,
                summaries: 1,
                history: 1,
            },
            latest_modified_at: Some(1900),
        };

        // Identical snapshots yield zero diffs
        let (same_count, same_diffs) = compare_database_snapshots(&local, &local, true);
        assert_eq!(same_count, 0);
        assert!(same_diffs.is_empty());

        // Divergent snapshots report exact count, order, categories, and redact secrets
        let (count, diffs) = compare_database_snapshots(&local, &cloud, true);
        assert_eq!(count, 5);
        assert_eq!(diffs.len(), 5);
        assert_eq!(diffs[0].id, "journal:20261219");
        assert_eq!(diffs[0].status, CloudSyncDiffStatus::LocalOnly);
        assert_eq!(diffs[1].id, "journal:20261218");
        assert_eq!(diffs[1].status, CloudSyncDiffStatus::Modified);
        assert_eq!(diffs[2].id, "journal:20261217");
        assert_eq!(diffs[2].status, CloudSyncDiffStatus::CloudOnly);
        assert_eq!(diffs[3].id, "summary:s-1");
        assert_eq!(diffs[3].status, CloudSyncDiffStatus::Modified);
        assert_eq!(diffs[4].id, "settings:ai");
        assert_eq!(diffs[4].status, CloudSyncDiffStatus::Modified);
        assert!(!diffs[4]
            .local_content
            .as_deref()
            .unwrap_or("")
            .contains("sk-super-secret-local"));
        assert!(!diffs
            .iter()
            .any(|item| item.id.starts_with("settings:database")));
    }

    #[test]
    fn loads_and_compares_two_real_sqlite_backup_files() {
        use crate::workspace::Format;

        let dir = tempfile::tempdir().unwrap();
        let local_path = dir.path().join("local.sqlite");
        let cloud_path = dir.path().join("cloud.sqlite");

        database::run_blocking(|| async {
            let local_db = Database::connect(
                dir.path(),
                &Settings {
                    sqlite_path: local_path.to_string_lossy().into_owned(),
                    ..Settings::default()
                },
            )
            .await?;
            local_db
                .save(
                    &JournalRecord::new("20261218", Format::Txt, "本地 18 日内容"),
                    None,
                )
                .await?;
            local_db.close().await;

            let cloud_db = Database::connect(
                dir.path(),
                &Settings {
                    sqlite_path: cloud_path.to_string_lossy().into_owned(),
                    ..Settings::default()
                },
            )
            .await?;
            cloud_db
                .save(
                    &JournalRecord::new("20261218", Format::Txt, "云端 18 日内容"),
                    None,
                )
                .await?;
            cloud_db
                .save(
                    &JournalRecord::new("20261217", Format::Txt, "仅云端 17 日内容"),
                    None,
                )
                .await?;
            cloud_db.close().await;
            Ok(())
        })
        .unwrap();

        let local_snapshot = load_snapshot_from_sqlite_file(&local_path).unwrap();
        let cloud_snapshot = load_snapshot_from_sqlite_file(&cloud_path).unwrap();
        let (count, diffs) = compare_database_snapshots(&local_snapshot, &cloud_snapshot, true);
        assert_eq!(count, 2);
        assert_eq!(diffs[0].id, "journal:20261218");
        assert_eq!(diffs[0].status, CloudSyncDiffStatus::Modified);
        assert_eq!(diffs[1].id, "journal:20261217");
        assert_eq!(diffs[1].status, CloudSyncDiffStatus::CloudOnly);
    }
}
