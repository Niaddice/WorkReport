use crate::database::{self, now_millis, validate_icloud_directory, Database, DatabaseCounts, Settings};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use uuid::Uuid;

const BACKUP_FILE_PREFIX: &str = "workreport-";
pub const SINGLE_BACKUP_FILENAME: &str = "workreport-backup.sqlite";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ICloudStatus {
    pub supported_platform: bool,
    pub icloud_available: bool,
    pub default_directory: String,
    pub resolved_directory: String,
    pub using_custom_directory: bool,
    pub ready: bool,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ICloudBackupEntry {
    pub filename: String,
    pub path: String,
    pub created_at: u64,
    pub size: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ICloudBackupResult {
    pub entry: ICloudBackupEntry,
    pub counts: DatabaseCounts,
    pub pruned_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ICloudRestoreResult {
    pub filename: String,
    pub counts: DatabaseCounts,
}

pub fn default_icloud_drive_root() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let home = std::env::var_os("HOME").filter(|v| !v.is_empty())?;
    Some(
        PathBuf::from(home)
            .join("Library")
            .join("Mobile Documents")
            .join("com~apple~CloudDocs"),
    )
}

fn inspect_status_with_root(custom_dir: &str, icloud_root: Option<&Path>) -> ICloudStatus {
    let supported_platform = cfg!(target_os = "macos");
    let default_dir = icloud_root
        .map(|root| root.join("WorkReport"))
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();
    let icloud_available = icloud_root
        .map(|root| {
            fs::symlink_metadata(root)
                .map(|m| m.is_dir() && !m.file_type().is_symlink())
                .unwrap_or(false)
        })
        .unwrap_or(false);

    let trimmed = custom_dir.trim();
    if !trimmed.is_empty() {
        let validation = validate_icloud_directory(trimmed);
        return match validation {
            Ok(()) => ICloudStatus {
                supported_platform,
                icloud_available,
                default_directory: default_dir,
                resolved_directory: trimmed.to_string(),
                using_custom_directory: true,
                ready: true,
                reason: String::new(),
            },
            Err(err) => ICloudStatus {
                supported_platform,
                icloud_available,
                default_directory: default_dir,
                resolved_directory: trimmed.to_string(),
                using_custom_directory: true,
                ready: false,
                reason: err,
            },
        };
    }

    if let Some(root) = icloud_root {
        let target = root.join("WorkReport").to_string_lossy().into_owned();
        if icloud_available {
            return ICloudStatus {
                supported_platform: true,
                icloud_available: true,
                default_directory: target.clone(),
                resolved_directory: target,
                using_custom_directory: false,
                ready: true,
                reason: String::new(),
            };
        }
        return ICloudStatus {
            supported_platform,
            icloud_available: false,
            default_directory: target.clone(),
            resolved_directory: target,
            using_custom_directory: false,
            ready: false,
            reason: "未检测到本机 iCloud Drive，请确认已登录 Apple 账号并开启“iCloud 云盘”，或手动选择备份目录。".into(),
        };
    }

    ICloudStatus {
        supported_platform,
        icloud_available: false,
        default_directory: String::new(),
        resolved_directory: String::new(),
        using_custom_directory: false,
        ready: false,
        reason: if supported_platform {
            "无法定位本机 iCloud Drive 目录，请手动选择备份目录。".into()
        } else {
            "自动定位 iCloud Drive 仅支持 macOS；如需备份到网盘同步目录，请手动选择目录。".into()
        },
    }
}

pub fn inspect_status(custom_dir: &str) -> ICloudStatus {
    let root = default_icloud_drive_root();
    inspect_status_with_root(custom_dir, root.as_deref())
}

fn resolve_backup_dir_with_root(
    custom_dir: &str,
    icloud_root: Option<&Path>,
    ensure_exists: bool,
) -> Result<PathBuf, String> {
    let trimmed = custom_dir.trim();
    let target = if !trimmed.is_empty() {
        validate_icloud_directory(trimmed)?;
        PathBuf::from(trimmed)
    } else {
        let Some(root) = icloud_root else {
            return Err(if cfg!(target_os = "macos") {
                "无法定位本机 iCloud Drive，请手动选择备份目录".into()
            } else {
                "自动定位 iCloud Drive 仅支持 macOS，请先手动选择备份目录".into()
            });
        };
        let available = fs::symlink_metadata(root)
            .map(|m| m.is_dir() && !m.file_type().is_symlink())
            .unwrap_or(false);
        if !available {
            return Err(
                "未检测到本机 iCloud Drive，请确认已开启“iCloud 云盘”，或手动选择备份目录".into(),
            );
        }
        root.join("WorkReport")
    };

    if ensure_exists {
        fs::create_dir_all(&target).map_err(|error| format!("无法创建 iCloud 备份目录：{error}"))?;
    } else if !target.exists() {
        return Ok(target);
    }

    let meta = fs::symlink_metadata(&target)
        .map_err(|error| format!("无法访问 iCloud 备份目录：{error}"))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("iCloud 备份目录无效，不能为符号链接或文件".into());
    }
    fs::canonicalize(&target).map_err(|error| format!("无法解析 iCloud 备份目录：{error}"))
}

pub fn resolve_backup_dir(custom_dir: &str, ensure_exists: bool) -> Result<PathBuf, String> {
    let root = default_icloud_drive_root();
    resolve_backup_dir_with_root(custom_dir, root.as_deref(), ensure_exists)
}

fn is_sqlite_backup_name(name: &str) -> bool {
    if name.starts_with('.') || name.contains(['/', '\\', '\0']) {
        return false;
    }
    let ext = Path::new(name)
        .extension()
        .and_then(|item| item.to_str())
        .unwrap_or("");
    ext.eq_ignore_ascii_case("sqlite")
        || ext.eq_ignore_ascii_case("sqlite3")
        || ext.eq_ignore_ascii_case("db")
}

pub fn validate_backup_filename(filename: &str) -> Result<String, String> {
    let trimmed = filename.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || !is_sqlite_backup_name(trimmed)
    {
        return Err("备份文件名无效，须为有效的 .sqlite/.sqlite3/.db 文件名".into());
    }
    Ok(trimmed.to_string())
}

fn entry_from_path(path: &Path, filename: &str) -> Result<Option<ICloudBackupEntry>, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取备份文件信息：{error}")),
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() == 0 {
        return Ok(None);
    }
    let created_at = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|dur| dur.as_millis() as u64)
        .unwrap_or_else(now_millis);
    Ok(Some(ICloudBackupEntry {
        filename: filename.to_string(),
        path: path.to_string_lossy().into_owned(),
        created_at,
        size: meta.len(),
    }))
}

pub fn list_backups_in_dir(dir: &Path) -> Result<Vec<ICloudBackupEntry>, String> {
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let meta =
        fs::symlink_metadata(dir).map_err(|error| format!("无法访问 iCloud 备份目录：{error}"))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("iCloud 备份路径不是有效目录".into());
    }
    let canonical =
        fs::canonicalize(dir).map_err(|error| format!("无法读取 iCloud 备份目录：{error}"))?;
    let mut entries = Vec::new();
    let read_dir =
        fs::read_dir(&canonical).map_err(|error| format!("无法列出 iCloud 备份文件：{error}"))?;
    for item in read_dir {
        let Ok(item) = item else { continue };
        let name = item.file_name().to_string_lossy().into_owned();
        if !is_sqlite_backup_name(&name) {
            continue;
        }
        if let Some(entry) = entry_from_path(&item.path(), &name)? {
            entries.push(entry);
        }
    }
    entries.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| {
                (right.filename == SINGLE_BACKUP_FILENAME)
                    .cmp(&(left.filename == SINGLE_BACKUP_FILENAME))
            })
            .then_with(|| right.filename.cmp(&left.filename))
    });
    Ok(entries)
}

fn cleanup_legacy_backups(dir: &Path) -> usize {
    let Ok(entries) = list_backups_in_dir(dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries {
        if entry.filename != SINGLE_BACKUP_FILENAME && entry.filename.starts_with(BACKUP_FILE_PREFIX)
        {
            if fs::remove_file(&entry.path).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}

pub fn backup_sqlite_to_dir(
    database: &Database,
    dir: &Path,
    _retention_count: u32,
) -> Result<ICloudBackupResult, String> {
    fs::create_dir_all(dir).map_err(|error| format!("无法创建 iCloud 备份目录：{error}"))?;
    let canonical =
        fs::canonicalize(dir).map_err(|error| format!("无法解析 iCloud 备份目录：{error}"))?;
    let counts = database::run_blocking(|| database.counts())?;
    let temp_name = format!(".tmp-workreport-{}.sqlite", Uuid::new_v4());
    let temp_path = canonical.join(temp_name);

    let vacuum_result = database::run_blocking(|| database.sqlite_vacuum_into(&temp_path));
    if let Err(error) = vacuum_result {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }

    if let Ok(file) = File::open(&temp_path) {
        let _ = file.sync_all();
    }

    let filename = SINGLE_BACKUP_FILENAME.to_string();
    let dest_path = canonical.join(&filename);
    if let Err(error) = fs::rename(&temp_path, &dest_path) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("无法写入 iCloud 备份文件：{error}"));
    }

    let entry = entry_from_path(&dest_path, &filename)?
        .ok_or_else(|| "备份完成但无法读取生成的备份文件".to_string())?;
    let pruned_count = cleanup_legacy_backups(&canonical);
    Ok(ICloudBackupResult {
        entry,
        counts,
        pruned_count,
    })
}

pub fn snapshot_sqlite_bytes(database: &Database) -> Result<(Vec<u8>, DatabaseCounts), String> {
    let counts = database::run_blocking(|| database.counts())?;
    let temp_dir =
        tempfile::tempdir().map_err(|error| format!("无法创建临时快照目录：{error}"))?;
    let temp_path = temp_dir.path().join("snapshot.sqlite");
    database::run_blocking(|| database.sqlite_vacuum_into(&temp_path))?;
    let bytes =
        fs::read(&temp_path).map_err(|error| format!("读取 SQLite 快照失败：{error}"))?;
    if bytes.is_empty() {
        return Err("生成的 SQLite 快照为空".into());
    }
    Ok((bytes, counts))
}

pub fn verify_sqlite_backup_file(
    source: &Path,
) -> Result<(tempfile::TempDir, PathBuf, DatabaseCounts), String> {
    let staging =
        tempfile::tempdir().map_err(|error| format!("无法创建临时校验目录：{error}"))?;
    let staged_copy = staging.path().join("verified-restore.sqlite");
    fs::copy(source, &staged_copy)
        .map_err(|error| format!("读取备份文件失败：{error}"))?;

    let verify_settings = Settings {
        sqlite_path: staged_copy.to_string_lossy().into_owned(),
        ..Settings::default()
    };
    let (counts, verify_db) = database::run_blocking(|| async {
        let db = Database::connect(staging.path(), &verify_settings).await?;
        let counts = db.counts().await?;
        Ok((counts, db))
    })?;
    database::run_blocking(|| async move {
        verify_db.close().await;
        Ok(())
    })?;

    Ok((staging, staged_copy, counts))
}

pub fn prepare_verified_backup_copy(
    dir: &Path,
    filename: &str,
) -> Result<(tempfile::TempDir, PathBuf, DatabaseCounts, String), String> {
    let valid_name = validate_backup_filename(filename)?;
    let canonical_dir =
        fs::canonicalize(dir).map_err(|error| format!("无法访问 iCloud 备份目录：{error}"))?;
    let source = canonical_dir.join(&valid_name);
    let meta = fs::symlink_metadata(&source).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            "找不到所选的 iCloud 备份文件，可能尚未从云端下载完成或已被移除".to_string()
        } else {
            format!("无法读取所选的备份文件：{error}")
        }
    })?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("所选备份路径不是有效的数据库文件".into());
    }
    if meta.len() == 0 {
        return Err("所选备份文件为空，请先在访达中等待 iCloud 下载完成后重试".into());
    }

    let (staging, staged_copy, counts) = verify_sqlite_backup_file(&source)?;
    Ok((staging, staged_copy, counts, valid_name))
}

pub fn delete_backup_in_dir(dir: &Path, filename: &str) -> Result<(), String> {
    let valid_name = validate_backup_filename(filename)?;
    let canonical_dir =
        fs::canonicalize(dir).map_err(|error| format!("无法访问 iCloud 备份目录：{error}"))?;
    let target = canonical_dir.join(&valid_name);
    let meta = fs::symlink_metadata(&target).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            "备份文件不存在或已被删除".to_string()
        } else {
            format!("无法访问备份文件：{error}")
        }
    })?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("只能删除常规备份文件".into());
    }
    fs::remove_file(&target).map_err(|error| format!("删除备份文件失败：{error}"))
}

pub fn newest_backup_timestamp(dir: &Path) -> Option<u64> {
    list_backups_in_dir(dir)
        .ok()
        .and_then(|list| list.into_iter().next())
        .map(|entry| entry.created_at)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_detects_icloud_root_and_custom_directory() {
        let temp = tempfile::tempdir().unwrap();
        let missing_root = temp.path().join("missing-cloud");
        let missing = inspect_status_with_root("", Some(&missing_root));
        assert!(!missing.icloud_available);
        assert!(!missing.ready);
        assert!(!missing.reason.is_empty());

        let present_root = temp.path().join("com~apple~CloudDocs");
        fs::create_dir_all(&present_root).unwrap();
        let ready = inspect_status_with_root("", Some(&present_root));
        assert!(ready.icloud_available);
        assert!(ready.ready);
        assert_eq!(
            Path::new(&ready.resolved_directory),
            present_root.join("WorkReport")
        );

        let custom = temp.path().join("CustomSync");
        let custom_str = custom.to_string_lossy().into_owned();
        let custom_status = inspect_status_with_root(&custom_str, Some(&missing_root));
        assert!(custom_status.using_custom_directory);
        assert!(custom_status.ready);
        assert_eq!(custom_status.resolved_directory, custom_str);
    }

    #[test]
    fn backup_list_retention_and_verify_work_with_wal_sqlite() {
        let db_dir = tempfile::tempdir().unwrap();
        let backup_dir = tempfile::tempdir().unwrap();
        let settings = Settings::default();
        let db = database::run_blocking(|| Database::connect(db_dir.path(), &settings)).unwrap();

        let record = crate::database::JournalRecord::new(
            "20261122",
            crate::workspace::Format::Md,
            "# 今日工作\n\n- 完成 iCloud 备份测试",
        );
        database::run_blocking(|| db.save(&record, None)).unwrap();

        // Simulate an older legacy multi-file backup already present in directory.
        fs::write(
            backup_dir.path().join("workreport-20261121-100000.sqlite"),
            b"legacy",
        )
        .unwrap();

        let first = backup_sqlite_to_dir(&db, backup_dir.path(), 2).unwrap();
        assert_eq!(first.entry.filename, SINGLE_BACKUP_FILENAME);
        assert_eq!(first.counts.journals, 1);
        assert_eq!(first.pruned_count, 1);
        assert!(Path::new(&first.entry.path).is_file());

        let second = backup_sqlite_to_dir(&db, backup_dir.path(), 2).unwrap();
        let third = backup_sqlite_to_dir(&db, backup_dir.path(), 2).unwrap();
        assert_eq!(second.entry.filename, SINGLE_BACKUP_FILENAME);
        assert_eq!(third.entry.filename, SINGLE_BACKUP_FILENAME);

        let entries = list_backups_in_dir(backup_dir.path()).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].filename, SINGLE_BACKUP_FILENAME);

        let (_stage, staged_file, counts, _name) =
            prepare_verified_backup_copy(backup_dir.path(), &entries[0].filename).unwrap();
        assert_eq!(counts.journals, 1);
        assert!(staged_file.is_file());

        delete_backup_in_dir(backup_dir.path(), &entries[0].filename).unwrap();
        assert!(list_backups_in_dir(backup_dir.path()).unwrap().is_empty());
        assert!(validate_backup_filename("../escape.sqlite").is_err());

        database::run_blocking(|| async move {
            db.close().await;
            Ok(())
        })
        .unwrap();
    }
}
