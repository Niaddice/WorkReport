mod ai;
mod appearance;
mod cloud_backup;
mod database;
mod excel;
mod file_rules;
mod git;
mod git_auth;
mod git_client;
mod git_credentials;
mod git_install;
mod github_auth;
mod holidays;
mod icloud_backup;
mod network;
mod report_export;
mod settings;
#[cfg(all(test, unix))]
mod test_support;
mod ui;
mod updates;
mod workspace;

use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use workspace::{
    AppInfo, AppStore, DailyActivity, Document, Entry, Format, Preview, SearchResultItem,
};

#[derive(Default)]
struct AppState(Arc<Mutex<Option<AppStore>>>);
#[derive(Default)]
struct GitCommitRuntime(ai::Runtime);

fn with_store<T>(
    state: &State<'_, AppState>,
    action: impl FnOnce(&mut AppStore) -> Result<T, String>,
) -> Result<T, String> {
    with_locked_store(&state.0, action)
}

fn with_locked_store<T>(
    state: &Mutex<Option<AppStore>>,
    action: impl FnOnce(&mut AppStore) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = state.lock().map_err(|_| "存储服务忙，请重试".to_string())?;
    action(guard.as_mut().ok_or("应用尚未完成初始化，请稍后重试")?)
}

async fn run_store<T: Send + 'static>(
    state: Arc<Mutex<Option<AppStore>>>,
    action: impl FnOnce(&mut AppStore) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || with_locked_store(&state, action))
        .await
        .map_err(|_| "存储操作未能完成，请重试".to_string())?
}

fn config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|error| error.to_string())
}

pub(crate) fn legacy_config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    config_dir(app)
}

fn install_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            return parent.to_path_buf();
        }
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
}

fn ensure_store_initialized(app: &tauri::AppHandle, state: &State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "存储服务忙，请重试".to_string())?;
    if guard.is_none() {
        let cfg = config_dir(app)?;
        let inst = install_dir(app);
        *guard = Some(AppStore::open(cfg, inst)?);
    }
    Ok(())
}

#[tauri::command]
async fn get_app_info(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<AppInfo, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| Ok(store.info())).await
}

#[tauri::command]
async fn load_holiday_data(
    app: tauri::AppHandle,
    runtime: State<'_, holidays::Runtime>,
) -> Result<holidays::HolidayState, String> {
    runtime.load(&config_dir(&app)?).await
}

#[tauri::command]
async fn sync_holiday_year(
    app: tauri::AppHandle,
    runtime: State<'_, holidays::Runtime>,
    year: i32,
) -> Result<holidays::HolidayState, String> {
    runtime.sync(&config_dir(&app)?, year).await
}

#[tauri::command]
async fn list_entries(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<Vec<Entry>, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| store.list()).await
}

#[tauri::command]
async fn search_records(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchResultItem>, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| store.search(&query, limit.unwrap_or(50))).await
}

#[tauri::command]
async fn list_previews(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    dates: Vec<String>,
) -> Result<Vec<Preview>, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| store.previews(&dates)).await
}

#[tauri::command]
async fn list_daily_activity(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    dates: Vec<String>,
) -> Result<Vec<DailyActivity>, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| store.daily_activity(&dates)).await
}

#[tauri::command]
async fn read_entry(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    date: String,
    format: Format,
) -> Result<Document, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| store.read(&date, format)).await
}

#[tauri::command]
async fn create_entry(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    date: String,
    format: Format,
    content: String,
) -> Result<Document, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        store.create_with_content(&date, format, &content)
    })
    .await
}

#[tauri::command]
async fn append_git_reports(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    reports: Vec<workspace::GitReportAppend>,
) -> Result<workspace::GitReportAppendResult, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| store.append_git_reports(reports)).await
}

#[tauri::command]
async fn save_entry(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    date: String,
    content: String,
    format: Format,
    expected_revision: String,
    automatic: Option<bool>,
) -> Result<Document, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        store.save_with_mode(&date, format, &content, &expected_revision, automatic.unwrap_or(false))
    })
    .await
}

#[tauri::command]
async fn checkpoint_entry_history(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    date: String,
    format: Format,
) -> Result<(), String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| store.checkpoint_history(&date, format)).await
}

#[tauri::command]
async fn switch_entry_format(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    date: String,
    from: Format,
    to: Format,
    expected_revision: String,
) -> Result<Document, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        store.switch_format(&date, from, to, &expected_revision)
    })
    .await
}

#[tauri::command]
async fn list_entry_history(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    date: Option<String>,
) -> Result<Vec<database::HistoryVersion>, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| store.list_history(date.as_deref())).await
}

#[tauri::command]
async fn read_entry_history(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    date: String,
    id: String,
) -> Result<String, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| store.read_history(&date, &id)).await
}

#[tauri::command]
async fn list_summaries(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    start_date: Option<String>,
    end_date: Option<String>,
) -> Result<Vec<database::SummaryRecord>, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        store.list_summaries(start_date.as_deref(), end_date.as_deref())
    })
    .await
}

#[tauri::command]
async fn save_summary(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    record: database::SummaryRecord,
) -> Result<database::SummaryRecord, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| store.save_summary(&record)).await
}

#[tauri::command]
async fn delete_summary(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| store.delete_summary(&id)).await
}

#[tauri::command]
async fn get_summary_storage_stats(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    limit_bytes: Option<u64>,
) -> Result<database::SummaryStorageStats, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        store.summary_storage_stats(limit_bytes)
    })
    .await
}

#[tauri::command]
async fn cleanup_oldest_summary_history(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    limit_bytes: Option<u64>,
) -> Result<database::CleanupSummaryResult, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        store.cleanup_oldest_summaries(limit_bytes)
    })
    .await
}

#[tauri::command]
async fn export_text_file(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        workspace::write_exported_file(std::path::Path::new(&path), &content)
    })
    .await
    .map_err(|_| "导出操作未能完成，请重试".to_string())?
}

#[tauri::command]
async fn export_all_to_zip(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
    include_journals: Option<bool>,
    include_summaries: Option<bool>,
    include_history: Option<bool>,
) -> Result<workspace::ExportAllZipResult, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        store.export_all_to_zip(
            std::path::Path::new(&path),
            include_journals.unwrap_or(true),
            include_summaries.unwrap_or(true),
            include_history.unwrap_or(true),
        )
    })
    .await
}

#[tauri::command]
fn copy_content(app: tauri::AppHandle, content: String) -> Result<(), String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard()
        .write_text(content)
        .map_err(|_| "无法写入剪贴板".into())
}

#[tauri::command]
fn read_clipboard_text(app: tauri::AppHandle) -> Result<String, String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard()
        .read_text()
        .map_err(|_| "无法读取剪贴板中的文本".into())
}

#[tauri::command]
async fn load_ai_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<ai::Settings, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| Ok(store.stored_settings()?.ai)).await
}

#[tauri::command]
async fn load_appearance_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<appearance::Settings, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| Ok(store.stored_settings()?.appearance)).await
}

#[tauri::command]
async fn load_editor_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<settings::EditorSettings, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| Ok(store.stored_settings()?.editor)).await
}

#[tauri::command]
async fn load_excel_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<excel::Settings, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| Ok(store.stored_settings()?.excel)).await
}

#[tauri::command]
async fn load_git_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<git::Settings, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| Ok(store.stored_settings()?.git)).await
}

#[tauri::command]
async fn load_database_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<database::Settings, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| Ok(store.database_settings().clone())).await
}

#[tauri::command]
async fn load_ui_preferences(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<ui::Preferences, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| {
        Ok(ui::normalize(
            store.stored_settings()?.ui.unwrap_or_default(),
        ))
    })
    .await
}

#[tauri::command]
async fn save_ui_preferences(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    preferences: ui::Preferences,
) -> Result<(), String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        let mut stored = store.stored_settings()?;
        stored.ui = Some(ui::normalize(preferences));
        if store.connected_database().is_ok() {
            store.save_app_settings_to_db(&stored)
        } else {
            settings::save(&store.settings_path(), &stored)
        }
    })
    .await
}

#[tauri::command]
async fn load_app_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<settings::StoredSettings, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| store.stored_settings()).await
}

fn save_app_settings_at(
    store: &mut AppStore,
    mut stored: settings::StoredSettings,
) -> Result<settings::StoredSettings, String> {
    appearance::validate(&stored.appearance)?;
    ai::validate(&stored.ai)?;
    git::validate(&stored.git)?;
    settings::validate_editor_settings(&stored.editor)?;
    validate_excel_settings(&stored.excel, &stored.ai)?;
    let path = store.settings_path();
    let current = store.stored_settings()?;
    if stored.ui.is_none() {
        stored.ui = current.ui;
    }
    let was_cloud_enabled = current.database.cloud_backup_enabled;
    stored.database.sqlite_path = String::new();
    let same_target = store.same_database_destination(&stored.database);
    let (database_settings, connection, target_had_settings) =
        store.prepare_database_settings(&stored.database)?;
    stored.database = database_settings.clone();
    let final_stored = if !same_target && target_had_settings {
        if let Some(ref db) = connection {
            if let Some(existing) = database::run_blocking(|| db.load_app_settings())? {
                workspace::merge_db_settings_with_connection(existing, &database_settings)
            } else {
                database::run_blocking(|| db.save_app_settings(&stored))?;
                stored
            }
        } else {
            stored
        }
    } else {
        if let Some(ref db) = connection {
            database::run_blocking(|| db.save_app_settings(&stored))?;
        }
        stored
    };
    settings::save_bootstrap_database(&path, &final_stored.database)?;
    store.accept_database(final_stored.database.clone(), connection);
    if !was_cloud_enabled && final_stored.database.cloud_backup_enabled {
        store.trigger_icloud_backup_now();
    } else {
        store.maybe_auto_icloud_backup();
    }
    Ok(final_stored)
}

#[tauri::command]
async fn save_app_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: settings::StoredSettings,
) -> Result<settings::StoredSettings, String> {
    ensure_store_initialized(&app, &state)?;
    let git_settings = settings.git.clone();
    let changed_git = run_store(state.0.clone(), move |store| {
        let current = store.stored_settings()?;
        Ok(current.git.executable != git_settings.executable
            || current.git.repositories != git_settings.repositories)
    })
    .await?;
    if changed_git {
        git::validate_repositories(&settings.git).await?;
    }
    run_store(state.0.clone(), move |store| save_app_settings_at(store, settings)).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DatabaseConnectionResult {
    message: String,
    counts: database::DatabaseCounts,
}

#[tauri::command]
async fn test_database_connection(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    mut settings: database::Settings,
) -> Result<DatabaseConnectionResult, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        settings.enabled = true;
        settings = database::validate(&settings)?;
        let connection =
            database::run_blocking(|| database::Database::connect(store.install_dir(), &settings))?;
        let counts = database::run_blocking(|| connection.counts())?;
        Ok(DatabaseConnectionResult {
            message: "连接成功".into(),
            counts,
        })
    })
    .await
}

#[tauri::command]
async fn get_database_counts(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<database::DatabaseCounts, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), |store| store.database_counts()).await
}

#[tauri::command]
async fn open_sqlite_directory(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    ensure_store_initialized(&app, &state)?;
    let dir = with_store(&state, |store| {
        let path = database::resolve_sqlite_file(
            store.install_dir(),
            &store.database_settings().sqlite_path,
        )?;
        Ok(path
            .parent()
            .map(std::path::Path::to_path_buf)
            .unwrap_or_else(|| store.install_dir().to_path_buf()))
    })?;
    app.opener()
        .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("无法打开数据库所在目录：{error}"))
}

fn effective_sqlite_icloud_settings(
    store: &AppStore,
    override_settings: Option<database::Settings>,
) -> Result<database::Settings, String> {
    let settings = match override_settings {
        Some(candidate) => database::validate(&candidate)?,
        None => store.database_settings().clone(),
    };
    if settings.engine != database::Engine::Sqlite {
        return Err("仅在使用 SQLite 数据库时支持 iCloud 备份功能".into());
    }
    Ok(settings)
}

#[tauri::command]
async fn get_sqlite_icloud_status(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: Option<database::Settings>,
) -> Result<icloud_backup::ICloudStatus, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        let effective = effective_sqlite_icloud_settings(store, settings)?;
        Ok(icloud_backup::inspect_status(&effective.icloud_backup_directory))
    })
    .await
}

#[tauri::command]
async fn list_sqlite_icloud_backups(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: Option<database::Settings>,
) -> Result<Vec<icloud_backup::ICloudBackupEntry>, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        let effective = effective_sqlite_icloud_settings(store, settings)?;
        let dir = icloud_backup::resolve_backup_dir(&effective.icloud_backup_directory, false)?;
        icloud_backup::list_backups_in_dir(&dir)
    })
    .await
}

#[tauri::command]
async fn backup_sqlite_to_icloud(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: Option<database::Settings>,
) -> Result<icloud_backup::ICloudBackupResult, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        store.backup_sqlite_to_icloud(settings.as_ref())
    })
    .await
}

#[tauri::command]
async fn restore_sqlite_from_icloud(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    filename: String,
    settings: Option<database::Settings>,
) -> Result<icloud_backup::ICloudRestoreResult, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        let effective = effective_sqlite_icloud_settings(store, settings)?;
        if store.database_settings().engine != database::Engine::Sqlite {
            return Err("请先将当前数据库引擎切换并保存为 SQLite，再从 iCloud 备份恢复".into());
        }
        let dir = icloud_backup::resolve_backup_dir(&effective.icloud_backup_directory, false)?;
        store.restore_sqlite_from_icloud(&dir, &filename)
    })
    .await
}

#[tauri::command]
async fn delete_sqlite_icloud_backup(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    filename: String,
    settings: Option<database::Settings>,
) -> Result<(), String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        let effective = effective_sqlite_icloud_settings(store, settings)?;
        let dir = icloud_backup::resolve_backup_dir(&effective.icloud_backup_directory, false)?;
        icloud_backup::delete_backup_in_dir(&dir, &filename)
    })
    .await
}

#[tauri::command]
async fn open_sqlite_icloud_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: Option<database::Settings>,
) -> Result<(), String> {
    ensure_store_initialized(&app, &state)?;
    let dir = with_store(&state, move |store| {
        let effective = effective_sqlite_icloud_settings(store, settings)?;
        icloud_backup::resolve_backup_dir(&effective.icloud_backup_directory, true)
    })?;
    app.opener()
        .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("无法打开 iCloud 备份目录：{error}"))
}

fn effective_cloud_settings(
    store: &AppStore,
    override_settings: Option<database::Settings>,
    require_remote_config: bool,
) -> Result<database::Settings, String> {
    let mut candidate = match override_settings {
        Some(value) => value,
        None => store.database_settings().clone(),
    };
    if !require_remote_config {
        candidate.cloud_backup_enabled = false;
    }
    let validated = database::validate(&candidate)?;
    if require_remote_config {
        match validated.cloud_backup_provider {
            database::CloudProvider::Webdav if validated.webdav_url.trim().is_empty() => {
                return Err("请先填写有效的 WebDAV 服务器地址".into());
            }
            database::CloudProvider::Dropbox
                if validated.dropbox_access_token.trim().is_empty() =>
            {
                return Err("请先填写有效的 Dropbox Access Token".into());
            }
            database::CloudProvider::Github if validated.github_repo.trim().is_empty() => {
                return Err("请先填写有效的 GitHub 备份仓库（如 owner/repo）".into());
            }
            _ => {}
        }
    }
    Ok(validated)
}

fn unready_cloud_probe(
    provider: database::CloudProvider,
    reason: String,
    local_modified_at: Option<u64>,
    local_counts: database::DatabaseCounts,
) -> cloud_backup::CloudBackupProbe {
    cloud_backup::CloudBackupProbe {
        provider,
        ready: false,
        reason,
        has_cloud_backup: false,
        cloud_filename: None,
        cloud_modified_at: None,
        cloud_size: None,
        local_modified_at,
        local_counts,
    }
}

fn ready_cloud_probe(
    provider: database::CloudProvider,
    (has_cloud_backup, cloud_filename, cloud_modified_at, cloud_size): (
        bool,
        Option<String>,
        Option<u64>,
        Option<u64>,
    ),
    local_modified_at: Option<u64>,
    local_counts: database::DatabaseCounts,
) -> cloud_backup::CloudBackupProbe {
    cloud_backup::CloudBackupProbe {
        provider,
        ready: true,
        reason: String::new(),
        has_cloud_backup,
        cloud_filename,
        cloud_modified_at,
        cloud_size,
        local_modified_at,
        local_counts,
    }
}

#[tauri::command]
async fn inspect_cloud_backup(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: Option<database::Settings>,
) -> Result<cloud_backup::CloudBackupProbe, String> {
    ensure_store_initialized(&app, &state)?;
    let cfg_dir = config_dir(&app)?;
    let (effective, local_modified_at, local_counts) = run_store(state.0.clone(), move |store| {
        let effective = effective_cloud_settings(store, settings, false)?;
        let (local_modified_at, local_counts) = store.local_backup_state()?;
        Ok((effective, local_modified_at, local_counts))
    })
    .await?;

    match effective.cloud_backup_provider {
        database::CloudProvider::Icloud => {
            let dir_setting = effective.icloud_backup_directory.clone();
            let (status, newest) = tokio::task::spawn_blocking(move || {
                let status = icloud_backup::inspect_status(&dir_setting);
                let newest = if status.ready {
                    icloud_backup::resolve_backup_dir(&dir_setting, false)
                        .ok()
                        .and_then(|dir| icloud_backup::list_backups_in_dir(&dir).ok())
                        .and_then(|entries| entries.into_iter().next())
                } else {
                    None
                };
                (status, newest)
            })
            .await
            .map_err(|_| "检查 iCloud 备份状态失败".to_string())?;

            Ok(cloud_backup::CloudBackupProbe {
                provider: database::CloudProvider::Icloud,
                ready: status.ready,
                reason: status.reason,
                has_cloud_backup: newest.is_some(),
                cloud_filename: newest.as_ref().map(|item| item.filename.clone()),
                cloud_modified_at: newest.as_ref().map(|item| item.created_at),
                cloud_size: newest.as_ref().map(|item| item.size),
                local_modified_at,
                local_counts,
            })
        }
        database::CloudProvider::Webdav => {
            if effective.webdav_url.trim().is_empty() {
                return Ok(unready_cloud_probe(
                    database::CloudProvider::Webdav,
                    "请先填写有效的 WebDAV 服务器地址".into(),
                    local_modified_at,
                    local_counts,
                ));
            }
            let meta = cloud_backup::inspect_webdav_backup(&effective).await?;
            Ok(ready_cloud_probe(
                database::CloudProvider::Webdav,
                meta,
                local_modified_at,
                local_counts,
            ))
        }
        database::CloudProvider::Dropbox => {
            if effective.dropbox_access_token.trim().is_empty() {
                return Ok(unready_cloud_probe(
                    database::CloudProvider::Dropbox,
                    "请先填写有效的 Dropbox Access Token".into(),
                    local_modified_at,
                    local_counts,
                ));
            }
            let meta = cloud_backup::inspect_dropbox_backup(&effective).await?;
            Ok(ready_cloud_probe(
                database::CloudProvider::Dropbox,
                meta,
                local_modified_at,
                local_counts,
            ))
        }
        database::CloudProvider::Github => {
            if effective.github_repo.trim().is_empty() {
                return Ok(unready_cloud_probe(
                    database::CloudProvider::Github,
                    "请先填写有效的 GitHub 备份仓库（如 owner/repo）".into(),
                    local_modified_at,
                    local_counts,
                ));
            }
            let token = match tokio::task::spawn_blocking({
                let effective = effective.clone();
                move || cloud_backup::resolve_github_token(&effective, &cfg_dir)
            })
            .await
            {
                Ok(Ok(token)) => token,
                Ok(Err(reason)) => {
                    return Ok(unready_cloud_probe(
                        database::CloudProvider::Github,
                        reason,
                        local_modified_at,
                        local_counts,
                    ));
                }
                Err(_) => return Err("读取 GitHub 凭据失败".into()),
            };
            let meta = cloud_backup::inspect_github_backup(&effective, &token).await?;
            Ok(ready_cloud_probe(
                database::CloudProvider::Github,
                meta,
                local_modified_at,
                local_counts,
            ))
        }
    }
}

#[tauri::command]
async fn backup_to_cloud(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: Option<database::Settings>,
) -> Result<cloud_backup::CloudBackupResult, String> {
    ensure_store_initialized(&app, &state)?;
    let cfg_dir = config_dir(&app)?;
    let (effective, provider) = with_store(&state, move |store| {
        let mut effective = effective_cloud_settings(store, settings, true)?;
        effective.cloud_backup_enabled = true;
        let provider = effective.cloud_backup_provider;
        Ok((effective, provider))
    })?;

    match provider {
        database::CloudProvider::Icloud => {
            run_store(state.0.clone(), move |store| {
                let res = store.backup_sqlite_to_icloud(Some(&effective))?;
                Ok(cloud_backup::CloudBackupResult {
                    provider: database::CloudProvider::Icloud,
                    filename: res.entry.filename,
                    created_at: res.entry.created_at,
                    size: res.entry.size,
                    counts: res.counts,
                })
            })
            .await
        }
        database::CloudProvider::Webdav => {
            let (bytes, counts) = run_store(state.0.clone(), |store| store.snapshot_bytes()).await?;
            let (filename, created_at, size) =
                cloud_backup::upload_webdav_backup(&effective, bytes).await?;
            Ok(cloud_backup::CloudBackupResult {
                provider,
                filename,
                created_at,
                size,
                counts,
            })
        }
        database::CloudProvider::Dropbox => {
            let (bytes, counts) = run_store(state.0.clone(), |store| store.snapshot_bytes()).await?;
            let (filename, created_at, size) =
                cloud_backup::upload_dropbox_backup(&effective, bytes).await?;
            Ok(cloud_backup::CloudBackupResult {
                provider,
                filename,
                created_at,
                size,
                counts,
            })
        }
        database::CloudProvider::Github => {
            let token = tokio::task::spawn_blocking({
                let effective = effective.clone();
                move || cloud_backup::resolve_github_token(&effective, &cfg_dir)
            })
            .await
            .map_err(|_| "读取 GitHub 凭据失败".to_string())??;
            let (bytes, counts) = run_store(state.0.clone(), |store| store.snapshot_bytes()).await?;
            let (filename, created_at, size) =
                cloud_backup::upload_github_backup(&effective, &token, bytes).await?;
            Ok(cloud_backup::CloudBackupResult {
                provider,
                filename,
                created_at,
                size,
                counts,
            })
        }
    }
}

#[tauri::command]
async fn restore_from_cloud(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: Option<database::Settings>,
) -> Result<cloud_backup::CloudRestoreResult, String> {
    ensure_store_initialized(&app, &state)?;
    let cfg_dir = config_dir(&app)?;
    let effective = with_store(&state, move |store| {
        let mut effective = effective_cloud_settings(store, settings, true)?;
        effective.cloud_backup_enabled = true;
        Ok(effective)
    })?;

    let (staging, staged_copy, counts, filename) = match effective.cloud_backup_provider {
        database::CloudProvider::Icloud => {
            let dir_setting = effective.icloud_backup_directory.clone();
            tokio::task::spawn_blocking(move || {
                let dir = icloud_backup::resolve_backup_dir(&dir_setting, false)?;
                let entries = icloud_backup::list_backups_in_dir(&dir)?;
                let newest = entries
                    .into_iter()
                    .next()
                    .ok_or_else(|| "iCloud 备份目录中未找到可用快照".to_string())?;
                icloud_backup::prepare_verified_backup_copy(&dir, &newest.filename)
            })
            .await
            .map_err(|_| "读取 iCloud 备份任务失败".to_string())??
        }
        database::CloudProvider::Webdav => cloud_backup::download_webdav_backup(&effective).await?,
        database::CloudProvider::Dropbox => cloud_backup::download_dropbox_backup(&effective).await?,
        database::CloudProvider::Github => {
            let token = tokio::task::spawn_blocking({
                let effective = effective.clone();
                move || cloud_backup::resolve_github_token(&effective, &cfg_dir)
            })
            .await
            .map_err(|_| "读取 GitHub 凭据失败".to_string())??;
            cloud_backup::download_github_backup(&effective, &token).await?
        }
    };

    let provider = effective.cloud_backup_provider;
    run_store(state.0.clone(), move |store| {
        let restored = store.restore_sqlite_from_verified_copy(staging, staged_copy, counts, filename)?;
        if let Ok(mut loaded) = store.stored_settings() {
            loaded.database.cloud_backup_enabled = true;
            loaded.database.cloud_backup_provider = provider;
            loaded.database.webdav_url = effective.webdav_url.clone();
            loaded.database.webdav_username = effective.webdav_username.clone();
            loaded.database.webdav_password = effective.webdav_password.clone();
            loaded.database.dropbox_access_token = effective.dropbox_access_token.clone();
            loaded.database.dropbox_path = effective.dropbox_path.clone();
            loaded.database.github_repo = effective.github_repo.clone();
            loaded.database.github_branch = effective.github_branch.clone();
            loaded.database.github_path = effective.github_path.clone();
            loaded.database.github_token = effective.github_token.clone();
            loaded.database.sqlite_path = String::new();
            let _ = store.save_app_settings_to_db(&loaded);
            let pool = store.connected_database().ok();
            store.accept_database(loaded.database, pool);
        }
        Ok(cloud_backup::CloudRestoreResult {
            provider,
            filename: restored.filename,
            counts: restored.counts,
        })
    })
    .await
}

fn normalize_optional_arg(value: Option<String>) -> Option<String> {
    value
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
}

fn resolve_ai_provider(
    settings: &ai::Settings,
    requested_provider_id: Option<&str>,
) -> Result<ai::Provider, String> {
    let requested = requested_provider_id
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let Some(target_id) = requested else {
        return ai::default_provider(settings);
    };
    let provider = settings
        .providers
        .iter()
        .find(|provider| provider.id == target_id)
        .ok_or_else(|| "所选 AI 不存在或已被移除，请重新选择".to_string())?
        .clone();
    ai::validate(&ai::Settings {
        providers: vec![provider.clone()],
        default_provider_id: Some(provider.id.clone()),
        ..ai::Settings::default()
    })?;
    Ok(provider)
}

fn validate_excel_settings_with_overrides(
    settings: &excel::Settings,
    ai_settings: &ai::Settings,
    requested_provider_id: Option<&str>,
) -> Result<Option<ai::Provider>, String> {
    let provider = if settings.enabled {
        Some(
            resolve_ai_provider(ai_settings, requested_provider_id).map_err(|error| {
                if requested_provider_id
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
                    .is_some()
                {
                    error
                } else {
                    format!("启用 Excel 输出需要先配置默认 AI：{error}")
                }
            })?,
        )
    } else {
        None
    };
    excel::validate_settings(settings)?;
    if settings.enabled {
        let template = std::path::Path::new(settings.template_path.trim());
        if !template.is_absolute() || !template.is_file() {
            return Err("Excel 模板不存在，请重新选择模板文件".into());
        }
    }
    Ok(provider)
}

fn validate_excel_settings(
    settings: &excel::Settings,
    ai_settings: &ai::Settings,
) -> Result<(), String> {
    validate_excel_settings_with_overrides(settings, ai_settings, None).map(|_| ())
}

#[tauri::command]
async fn save_excel_output_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    output_directory: String,
) -> Result<excel::Settings, String> {
    ensure_store_initialized(&app, &state)?;
    run_store(state.0.clone(), move |store| {
        let canonical = excel::prepare_output_directory(&output_directory)?;
        let mut stored = store.stored_settings()?;
        stored.excel.output_directory = canonical.to_string_lossy().into_owned();
        store.save_app_settings_to_db(&stored)?;
        Ok(stored.excel)
    })
    .await
}

#[tauri::command]
async fn open_excel_output_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    ensure_store_initialized(&app, &state)?;
    let directory = with_store(&state, |store| {
        let stored = store.stored_settings()?;
        excel::prepare_output_directory(&stored.excel.output_directory)
    })?;
    app.opener()
        .open_path(directory.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("无法打开 Excel 输出目录：{error}"))
}

struct ExcelSnapshot {
    settings: excel::Settings,
    provider: ai::Provider,
    content: String,
    source_revision: String,
    start: String,
    end: String,
}

fn excel_snapshot_with_overrides(
    store: &AppStore,
    mut stored: settings::StoredSettings,
    dates: &[String],
    provider_id: Option<&str>,
    template_path: Option<&str>,
) -> Result<ExcelSnapshot, String> {
    let (start, end) = excel::validate_dates(dates)?;
    if stored.excel.output_directory.trim().is_empty() {
        return Err("使用 Excel 模块前，请先选定输出目录".into());
    }
    if !stored.excel.enabled {
        return Err("请先在 Excel 设置中启用 Excel 输出".into());
    }
    if let Some(template_path) = template_path.map(str::trim).filter(|path| !path.is_empty()) {
        stored.excel.template_path = template_path.to_string();
    }
    let provider = validate_excel_settings_with_overrides(&stored.excel, &stored.ai, provider_id)?
        .ok_or_else(|| "请先在 Excel 设置中启用 Excel 输出".to_string())?;
    let entries = store.list()?;
    let mut selected = dates.to_vec();
    selected.sort();
    selected.dedup();
    let mut reports = Vec::new();
    let mut sources = Vec::new();
    let mut content_bytes = 0;
    for date in &selected {
        let Some(entry) = entries.iter().find(|entry| entry.date == *date) else {
            sources.push(serde_json::json!({ "date": date, "report": null }));
            continue;
        };
        let document = store.read(date, entry.format)?;
        sources.push(serde_json::json!({
            "date": document.date, "format": document.format, "content": document.content,
        }));
        if document.content.trim().is_empty() {
            continue;
        }
        content_bytes += document.content.len();
        if content_bytes > 500_000 {
            return Err("所选日报内容超过 500 KB，请缩小范围后重试".into());
        }
        reports.push(serde_json::json!({
            "date": document.date,
            "format": document.format,
            "content": document.content,
        }));
    }
    if reports.is_empty() {
        return Err("所选日期没有可输出的日报内容".into());
    }
    let content = serde_json::to_string(&serde_json::json!({
        "selectedDates": selected,
        "start": start,
        "end": end,
        "reports": reports,
    }))
    .map_err(|_| "无法准备 Excel 输出内容")?;
    if content.len() > 500_000 {
        return Err("所选日报内容超过 500 KB，请缩小范围后重试".into());
    }
    Ok(ExcelSnapshot {
        settings: stored.excel,
        provider,
        content,
        source_revision: {
            use sha2::{Digest, Sha256};
            format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&sources).map_err(|_| "无法检查 Excel 日报内容")?)
            )
        },
        start,
        end,
    })
}

fn excel_request_snapshot_with_overrides(
    store: &AppStore,
    mut stored: settings::StoredSettings,
    dates: &[String],
    prompt: Option<String>,
    provider_id: Option<&str>,
    template_path: Option<&str>,
) -> Result<(ExcelSnapshot, excel::Settings), String> {
    let saved_settings = stored.excel.clone();
    if let Some(prompt) = prompt {
        stored.excel.prompt = prompt;
    }
    let snapshot =
        excel_snapshot_with_overrides(store, stored, dates, provider_id, template_path)?;
    Ok((snapshot, saved_settings))
}

fn excel_content_snapshot_with_overrides(
    store: &AppStore,
    mut stored: settings::StoredSettings,
    dates: &[String],
    prompt: Option<String>,
    provider_id: Option<&str>,
    template_path: Option<&str>,
) -> Result<ExcelSnapshot, String> {
    if let Some(prompt) = prompt {
        stored.excel.content_prompt = prompt;
    }
    excel_snapshot_with_overrides(store, stored, dates, provider_id, template_path)
}

fn excel_confirmed_content(dates: &[String], content: &str) -> Result<String, String> {
    if content.trim().is_empty() || content.len() > 500_000 {
        return Err("请确认需要填充的 Excel 内容，正文不能为空或超过 500 KB".into());
    }
    let (start, end) = excel::validate_dates(dates)?;
    let mut selected = dates.to_vec();
    selected.sort();
    selected.dedup();
    let payload = serde_json::to_string(&serde_json::json!({
        "selectedDates": selected,
        "start": start,
        "end": end,
        "confirmedContent": content,
    }))
    .map_err(|_| "无法准备已确认的 Excel 内容")?;
    if payload.len() > 500_000 {
        return Err("已确认的 Excel 内容超过 500 KB，请精简内容后重试".into());
    }
    Ok(payload)
}

#[tauri::command]
async fn generate_excel_content(
    app: tauri::AppHandle,
    state: State<'_, ai::Runtime>,
    store_state: State<'_, AppState>,
    dates: Vec<String>,
    request_id: String,
    prompt: Option<String>,
    provider_id: Option<String>,
    template_path: Option<String>,
) -> Result<String, String> {
    ensure_store_initialized(&app, &store_state)?;
    let override_provider_id = normalize_optional_arg(provider_id);
    let override_template_path = normalize_optional_arg(template_path);
    let token = state.begin(request_id.clone())?;
    let result = async {
        let snapshot = run_store(store_state.0.clone(), move |store| {
            let stored = store.stored_settings()?;
            excel_content_snapshot_with_overrides(
                store,
                stored,
                &dates,
                prompt,
                override_provider_id.as_deref(),
                override_template_path.as_deref(),
            )
        })
        .await?;
        if token.is_cancelled() {
            return Err("已取消 Excel 内容生成".into());
        }
        let content = ai::generate_excel_content(
            &snapshot.provider,
            &snapshot.content,
            &snapshot.settings.content_prompt,
            token.clone(),
        )
        .await?;
        if token.is_cancelled() {
            return Err("已取消 Excel 内容生成".into());
        }
        Ok(content)
    }
    .await;
    state.finish(&request_id);
    result
}

#[tauri::command]
async fn prepare_excel(
    app: tauri::AppHandle,
    state: State<'_, ai::Runtime>,
    runtime: State<'_, excel::Runtime>,
    store_state: State<'_, AppState>,
    dates: Vec<String>,
    request_id: String,
    prompt: Option<String>,
    content: String,
    provider_id: Option<String>,
    template_path: Option<String>,
) -> Result<excel::ExcelPreview, String> {
    ensure_store_initialized(&app, &store_state)?;
    let confirmed_content = excel_confirmed_content(&dates, &content)?;
    let override_provider_id = normalize_optional_arg(provider_id);
    let override_template_path = normalize_optional_arg(template_path);
    let token = state.begin(request_id.clone())?;
    let result = async {
        let snapshot_dates = dates.clone();
        let snapshot_provider = override_provider_id.clone();
        let snapshot_template = override_template_path.clone();
        let (snapshot, saved_settings) = run_store(store_state.0.clone(), move |store| {
            let stored = store.stored_settings()?;
            excel_request_snapshot_with_overrides(
                store,
                stored,
                &snapshot_dates,
                prompt,
                snapshot_provider.as_deref(),
                snapshot_template.as_deref(),
            )
        })
        .await?;
        if token.is_cancelled() {
            return Err("已取消 Excel 预览".into());
        }
        let template_path = snapshot.settings.template_path.trim().to_string();
        let template = tauri::async_runtime::spawn_blocking(move || {
            excel::read_template(std::path::Path::new(&template_path))
        })
        .await
        .map_err(|_| "无法读取 Excel 模板")??;
        let template_fingerprint = template.fingerprint().to_string();
        let context = template.context()?;
        let response = ai::fill_excel(
            &snapshot.provider,
            &context,
            &confirmed_content,
            &snapshot.settings.prompt,
            token.clone(),
        )
        .await?;
        if token.is_cancelled() {
            return Err("已取消 Excel 预览".into());
        }
        let provenance = excel::Provenance {
            output_directory: saved_settings.output_directory.clone(),
            filename_template: saved_settings.filename_template.clone(),
            dates,
            settings: saved_settings,
            prompt: Some(snapshot.settings.prompt),
            provider_id: override_provider_id,
            template_path: override_template_path,
            source_revision: snapshot.source_revision,
            template_fingerprint,
        };
        let render_token = token.clone();
        let pending = tauri::async_runtime::spawn_blocking(move || {
            excel::prepare(
                template,
                &response,
                provenance,
                snapshot.start,
                snapshot.end,
                render_token,
            )
        })
        .await
        .map_err(|_| "无法生成 Excel 预览")??;
        let preview = runtime.insert(pending)?;
        if token.is_cancelled() {
            runtime.discard(&preview.id);
            return Err("已取消 Excel 预览".into());
        }
        Ok(preview)
    }
    .await;
    state.finish(&request_id);
    result
}

fn validate_excel_confirmation(
    store: &AppStore,
    mut stored: settings::StoredSettings,
    provenance: &excel::Provenance,
) -> Result<(), String> {
    let regenerate = |reason: String| format!("{reason}。请重新生成 Excel 预览");
    if stored.excel != provenance.settings {
        return Err("Excel 输出设置已修改，请重新生成 Excel 预览".into());
    }
    if let Some(prompt) = &provenance.prompt {
        stored.excel.prompt = prompt.clone();
    }
    let current = excel_snapshot_with_overrides(
        store,
        stored,
        &provenance.dates,
        provenance.provider_id.as_deref(),
        provenance.template_path.as_deref(),
    )
    .map_err(regenerate)?;
    if current.source_revision != provenance.source_revision {
        return Err("所选日报内容已修改，请重新生成 Excel 预览".into());
    }
    let template_path = provenance
        .template_path
        .as_deref()
        .unwrap_or(provenance.settings.template_path.as_str())
        .trim();
    let fingerprint = excel::template_fingerprint(std::path::Path::new(template_path)).map_err(regenerate)?;
    if fingerprint != provenance.template_fingerprint {
        return Err("Excel 模板已修改，请重新生成 Excel 预览".into());
    }
    Ok(())
}

#[tauri::command]
async fn confirm_excel(
    app: tauri::AppHandle,
    runtime: State<'_, excel::Runtime>,
    store_state: State<'_, AppState>,
    preview_id: String,
) -> Result<excel::ExportResult, String> {
    ensure_store_initialized(&app, &store_state)?;
    let runtime = runtime.inner().clone();
    run_store(store_state.0.clone(), move |store| {
        runtime.confirm(&preview_id, |provenance| {
            let stored = store
                .stored_settings()
                .map_err(|error| format!("{error}。请重新生成 Excel 预览"))?;
            validate_excel_confirmation(store, stored, provenance)
        })
    })
    .await
}

#[tauri::command]
fn discard_excel_preview(runtime: State<'_, excel::Runtime>, preview_id: String) {
    runtime.discard(&preview_id);
}

#[tauri::command]
async fn list_excel_exports(
    app: tauri::AppHandle,
    store_state: State<'_, AppState>,
) -> Result<Vec<excel::ExportFile>, String> {
    ensure_store_initialized(&app, &store_state)?;
    run_store(store_state.0.clone(), move |store| {
        let stored = store.stored_settings()?;
        if stored.excel.output_directory.trim().is_empty() {
            return Ok(Vec::new());
        }
        let directory = excel::prepare_output_directory(&stored.excel.output_directory)?;
        excel::list_exports(&directory)
    })
    .await
}

#[tauri::command]
async fn read_excel_export(
    app: tauri::AppHandle,
    store_state: State<'_, AppState>,
    path: String,
) -> Result<excel::ExportPreview, String> {
    ensure_store_initialized(&app, &store_state)?;
    run_store(store_state.0.clone(), move |store| {
        let stored = store.stored_settings()?;
        let canonical_directory = excel::prepare_output_directory(&stored.excel.output_directory)?;
        let target = std::fs::canonicalize(&path).map_err(|_| "Excel 文件不存在".to_string())?;
        if !target.starts_with(&canonical_directory) {
            return Err("只能预览 Excel 输出目录中的文件".into());
        }
        let sheets = excel::read_export(&target)?;
        Ok(excel::ExportPreview {
            filename: target
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or_default()
                .to_string(),
            path: target.to_string_lossy().into_owned(),
            sheets,
        })
    })
    .await
}

#[tauri::command]
async fn read_git_daily_log(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    date: String,
    end_date: Option<String>,
    repository_ids: Option<Vec<String>>,
) -> Result<git::DailyLog, String> {
    ensure_store_initialized(&app, &state)?;
    let configuration = run_store(state.0.clone(), move |store| Ok(store.stored_settings()?.git)).await?;
    let mut query_configuration = configuration.clone();
    if let Some(ids) = repository_ids {
        if ids.is_empty() {
            return Err("请至少选择一个 Git 仓库".into());
        }
        let selected: std::collections::HashSet<&str> = ids.iter().map(|id| id.as_str()).collect();
        query_configuration
            .repositories
            .retain(|repository| selected.contains(repository.id.as_str()));
        if query_configuration.repositories.is_empty() {
            return Err("所选 Git 仓库不存在或已被移除，请重新选择".into());
        }
    }
    let result = if let Some(end_date) = end_date {
        git::range_log(query_configuration, date, end_date).await?
    } else {
        git::daily_log(query_configuration, date).await?
    };
    run_store(state.0.clone(), move |store| {
        let current = store.stored_settings()?.git;
        if current != configuration {
            return Err("Git 配置已修改，请重新获取提交".into());
        }
        Ok(result)
    })
    .await
}

async fn git_configuration(state: Arc<Mutex<Option<AppStore>>>) -> Result<git::Settings, String> {
    run_store(state, move |store| Ok(store.stored_settings()?.git)).await
}

async fn validate_git_configuration(
    state: Arc<Mutex<Option<AppStore>>>,
    configuration: git::Settings,
) -> Result<(), String> {
    if git_configuration(state).await? != configuration {
        return Err("Git 配置已修改，请刷新后重试".into());
    }
    Ok(())
}

#[tauri::command]
async fn read_git_repository(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    repository_id: String,
) -> Result<git_client::Repository, String> {
    ensure_store_initialized(&app, &state)?;
    let configuration = git_configuration(state.0.clone()).await?;
    let result = git_client::repository(&configuration, &repository_id).await?;
    validate_git_configuration(state.0.clone(), configuration).await?;
    Ok(result)
}

#[tauri::command]
async fn read_git_history(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    repository_id: String,
    query: String,
    reference: String,
    skip: usize,
) -> Result<git_client::History, String> {
    ensure_store_initialized(&app, &state)?;
    let configuration = git_configuration(state.0.clone()).await?;
    let result = git_client::history(&configuration, &repository_id, &query, &reference, skip).await?;
    validate_git_configuration(state.0.clone(), configuration).await?;
    Ok(result)
}

#[tauri::command]
async fn read_git_diff(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    repository_id: String,
    path: String,
    staged: bool,
    commit: String,
) -> Result<git_client::Diff, String> {
    ensure_store_initialized(&app, &state)?;
    let configuration = git_configuration(state.0.clone()).await?;
    let result = git_client::diff(&configuration, &repository_id, &path, staged, &commit).await?;
    validate_git_configuration(state.0.clone(), configuration).await?;
    Ok(result)
}

#[tauri::command]
async fn git_repository_action(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    repository_id: String,
    request: git_client::Action,
) -> Result<String, String> {
    ensure_store_initialized(&app, &state)?;
    let configuration = git_configuration(state.0.clone()).await?;
    let _guard = git_client::repository_lock(&configuration, &repository_id).await?;
    validate_git_configuration(state.0.clone(), configuration.clone()).await?;
    let origins =
        git_client::authentication_origins(&configuration, &repository_id, &request.operation).await?;
    let storage = Arc::new(git_credentials::LocalStore(config_dir(&app)));
    git_credentials::execute(request, storage, origins, |request, cached| {
        let state = state.0.clone();
        let configuration = configuration.clone();
        let repository_id = repository_id.clone();
        async move {
            validate_git_configuration(state, configuration.clone()).await?;
            git_client::action_with_credentials(&configuration, &repository_id, request, &cached).await
        }
    })
    .await
}

#[tauri::command]
async fn list_git_credentials(
    app: tauri::AppHandle,
) -> Result<Vec<git_credentials::Metadata>, String> {
    let directory = config_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || git_credentials::list(&directory))
        .await
        .map_err(|_| "读取本机 Git 凭据失败")?
}

#[tauri::command]
async fn forget_git_credential(
    app: tauri::AppHandle,
    origin: Option<String>,
) -> Result<(), String> {
    let directory = config_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || git_credentials::forget(&directory, origin.as_deref()))
        .await
        .map_err(|_| "清除本机 Git 凭据失败")?
}

#[tauri::command]
fn cancel_git_commit_message(runtime: State<'_, GitCommitRuntime>, request_id: String) {
    runtime.0.cancel(&request_id);
}

#[tauri::command]
async fn generate_git_commit_message(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    runtime: State<'_, GitCommitRuntime>,
    repository_id: String,
    request_id: String,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<String, String> {
    ensure_store_initialized(&app, &state)?;
    let token = runtime.0.begin(request_id.clone())?;
    let result = async {
        let (configuration, provider) = run_store(state.0.clone(), move |store| {
            let stored = store.stored_settings()?;
            let provider = ai::default_provider(&stored.ai)?;
            Ok((stored.git, provider))
        })
        .await?;
        let source = git_client::commit_source(&configuration, &repository_id).await?;
        validate_git_configuration(state.0.clone(), configuration.clone()).await?;
        let cb = move |chunk: &str| {
            let _ = on_chunk.send(chunk.to_string());
        };
        let message = ai::git_commit_message_with_stream(
            &provider,
            &source.content,
            &configuration.commit_prompt,
            token.clone(),
            Some(&cb),
        )
        .await?;
        if token.is_cancelled() {
            return Err("已取消生成 Git 提交说明".into());
        }
        validate_git_configuration(state.0.clone(), configuration.clone()).await?;
        let current = git_client::commit_source(&configuration, &repository_id).await?;
        if source.revision != current.revision {
            return Err("暂存区或分支已变化，请重新生成提交说明".into());
        }
        Ok(message)
    }
    .await;
    runtime.0.finish(&request_id);
    result
}

#[tauri::command]
async fn detect_ai_clis() -> Vec<ai::DetectedCli> {
    ai::detect().await
}

#[tauri::command]
async fn open_ai_client_app(target: String) -> Result<(), String> {
    ai::open_desktop_client(&target).await
}

#[tauri::command]
async fn list_ai_models(
    base_url: String,
    api_key: String,
    kind: ai::ProviderKind,
) -> Result<Vec<ai::ModelInfo>, String> {
    match kind {
        ai::ProviderKind::Anthropic => ai::list_anthropic_models(&base_url, &api_key).await,
        _ => ai::list_models(&base_url, &api_key).await,
    }
}

#[tauri::command]
async fn list_cli_models(
    kind: ai::ProviderKind,
    executable: String,
) -> Result<Vec<ai::ModelInfo>, String> {
    ai::list_cli_models(&kind, &executable).await
}

#[tauri::command]
async fn test_ai_provider(provider: ai::Provider) -> Result<ai::TestProviderResult, String> {
    ai::test_provider(&provider).await
}

#[tauri::command]
fn cancel_ai(state: State<'_, ai::Runtime>, request_id: String) {
    state.cancel(&request_id);
}

#[tauri::command]
async fn polish_entry(
    app: tauri::AppHandle,
    state: State<'_, ai::Runtime>,
    store_state: State<'_, AppState>,
    content: String,
    format: Format,
    request_id: String,
    prompt: Option<String>,
    provider_id: Option<String>,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<String, String> {
    ensure_store_initialized(&app, &store_state)?;
    let settings = run_store(store_state.0.clone(), |store| Ok(store.stored_settings()?.ai)).await?;
    let provider = resolve_ai_provider(&settings, provider_id.as_deref())?;
    let token = state.begin(request_id.clone())?;
    let preference = prompt
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .unwrap_or(&settings.generation_preference);
    let cb = move |chunk: &str| {
        let _ = on_chunk.send(chunk.to_string());
    };
    let result = ai::polish_with_stream(
        &provider,
        &content,
        format.extension(),
        preference,
        token,
        Some(&cb),
    )
    .await;
    state.finish(&request_id);
    result
}

#[tauri::command]
async fn summarize_entries(
    app: tauri::AppHandle,
    state: State<'_, ai::Runtime>,
    store_state: State<'_, AppState>,
    content: String,
    request_id: String,
    prompt: Option<String>,
    provider_id: Option<String>,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<String, String> {
    ensure_store_initialized(&app, &store_state)?;
    let settings = run_store(store_state.0.clone(), |store| Ok(store.stored_settings()?.ai)).await?;
    let prompt = ai::summary_request_prompt(&settings.summary_prompt, prompt)?;
    let provider = resolve_ai_provider(&settings, provider_id.as_deref())?;
    let token = state.begin(request_id.clone())?;
    let cb = move |chunk: &str| {
        let _ = on_chunk.send(chunk.to_string());
    };
    let result = ai::summarize_with_stream(&provider, &content, &prompt, token, Some(&cb)).await;
    state.finish(&request_id);
    result
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if let Ok(directory) = config_dir(app.handle()) {
                network::initialize(directory.clone());
                let inst = install_dir(app.handle());
                if let Ok(store) = AppStore::open(directory, inst) {
                    if let Ok(mut guard) = app.state::<AppState>().0.lock() {
                        *guard = Some(store);
                    }
                }
            }
            #[cfg(target_os = "macos")]
            {
                if let Some(menu) = app.menu() {
                    if let Ok(items) = menu.items() {
                        if let Some(edit) = items.into_iter().find_map(|item| match item {
                            tauri::menu::MenuItemKind::Submenu(submenu)
                                if submenu.text().ok().as_deref() == Some("Edit") =>
                            {
                                Some(submenu)
                            }
                            _ => None,
                        }) {
                            let _ = edit.remove_at(0);
                            let _ = edit.remove_at(0);
                            let undo = tauri::menu::MenuItem::with_id(
                                app,
                                "history-undo",
                                "撤销",
                                true,
                                Some("CmdOrCtrl+Z"),
                            )?;
                            let redo = tauri::menu::MenuItem::with_id(
                                app,
                                "history-redo",
                                "重做",
                                true,
                                Some("CmdOrCtrl+Shift+Z"),
                            )?;
                            edit.insert_items(&[&undo, &redo], 0)?;
                        }
                    }
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let action = match event.id().as_ref() {
                "history-undo" => "undo",
                "history-redo" => "redo",
                _ => return,
            };
            let _ = app.emit("history-action", action);
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(ai::Runtime::default())
        .manage(GitCommitRuntime::default())
        .manage(github_auth::Runtime::default())
        .manage(excel::Runtime::default())
        .manage(holidays::Runtime::default())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            updates::check_channel_update,
            network::load_proxy_settings,
            network::save_proxy_settings,
            network::test_proxy_settings,
            updates::open_update_download,
            get_app_info,
            load_holiday_data,
            sync_holiday_year,
            list_entries,
            search_records,
            list_previews,
            list_daily_activity,
            read_entry,
            create_entry,
            append_git_reports,
            save_entry,
            checkpoint_entry_history,
            list_entry_history,
            read_entry_history,
            switch_entry_format,
            list_summaries,
            save_summary,
            delete_summary,
            get_summary_storage_stats,
            cleanup_oldest_summary_history,
            export_text_file,
            export_all_to_zip,
            copy_content,
            read_clipboard_text,
            load_ai_settings,
            load_appearance_settings,
            load_editor_settings,
            load_excel_settings,
            load_git_settings,
            load_database_settings,
            load_ui_preferences,
            save_ui_preferences,
            load_app_settings,
            save_app_settings,
            test_database_connection,
            get_database_counts,
            open_sqlite_directory,
            get_sqlite_icloud_status,
            list_sqlite_icloud_backups,
            backup_sqlite_to_icloud,
            restore_sqlite_from_icloud,
            delete_sqlite_icloud_backup,
            open_sqlite_icloud_directory,
            inspect_cloud_backup,
            backup_to_cloud,
            restore_from_cloud,
            open_excel_output_directory,
            save_excel_output_directory,
            generate_excel_content,
            prepare_excel,
            confirm_excel,
            discard_excel_preview,
            list_excel_exports,
            read_excel_export,
            read_git_daily_log,
            read_git_repository,
            read_git_history,
            read_git_diff,
            git_repository_action,
            git_install::detect_git,
            git_install::install_git,
            github_auth::start_github_login,
            github_auth::read_github_login,
            github_auth::cancel_github_login,
            github_auth::open_github_login_browser,
            list_git_credentials,
            forget_git_credential,
            generate_git_commit_message,
            cancel_git_commit_message,
            detect_ai_clis,
            open_ai_client_app,
            list_ai_models,
            list_cli_models,
            test_ai_provider,
            cancel_ai,
            polish_entry,
            summarize_entries
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 WorkReport");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn test_store() -> (tempfile::TempDir, tempfile::TempDir, AppStore) {
        let cfg = tempfile::tempdir().unwrap();
        let inst = tempfile::tempdir().unwrap();
        let store = AppStore::open(cfg.path().to_path_buf(), inst.path().to_path_buf()).unwrap();
        (cfg, inst, store)
    }

    fn configured_settings(root: &std::path::Path) -> settings::StoredSettings {
        let template = root.join("weekly.xlsx");
        let output_dir = root.join("excel");
        fs::create_dir_all(&output_dir).unwrap();
        umya_spreadsheet::writer::xlsx::write(&umya_spreadsheet::new_file(), &template).unwrap();
        let provider = ai::Provider {
            id: "default".into(),
            name: "HTTP".into(),
            kind: ai::ProviderKind::Http,
            executable: String::new(),
            model: "model".into(),
            base_url: "https://example.com/v1".into(),
            api_key: String::new(),
        };
        settings::StoredSettings {
            excel: excel::Settings {
                enabled: true,
                template_path: template.to_string_lossy().into_owned(),
                output_directory: output_dir.to_string_lossy().into_owned(),
                filename_template: excel::DEFAULT_FILENAME_TEMPLATE.into(),
                prompt: "将工作内容填写到日报模板".into(),
                ..excel::Settings::default()
            },
            ai: ai::Settings {
                providers: vec![provider],
                default_provider_id: Some("default".into()),
                ..ai::Settings::default()
            },
            ..settings::StoredSettings::default()
        }
    }

    #[test]
    fn app_settings_save_and_excel_require_output_directory() {
        let (_cfg, inst, mut store) = test_store();
        let mut proposed = configured_settings(inst.path());
        proposed.appearance.scale = 120;
        let saved = save_app_settings_at(&mut store, proposed).unwrap();
        assert_eq!(saved.appearance.scale, 120);
        assert!(saved.excel.enabled);

        let mut missing_dir = configured_settings(inst.path());
        missing_dir.excel.output_directory.clear();
        assert!(save_app_settings_at(&mut store, missing_dir).is_err());
    }

    #[test]
    fn excel_confirmation_revalidates_sources_settings_and_template() {
        let (_cfg, inst, mut store) = test_store();
        let stored = configured_settings(inst.path());
        let stored = save_app_settings_at(&mut store, stored).unwrap();
        store.create_with_content("20261020", Format::Md, "生成时的日报正文").unwrap();

        let dates = vec!["20261020".into()];
        let snapshot = excel_snapshot_with_overrides(&store, stored.clone(), &dates, None, None).unwrap();
        let template = excel::read_template(std::path::Path::new(&stored.excel.template_path)).unwrap();
        let provenance = excel::Provenance {
            output_directory: stored.excel.output_directory.clone(),
            filename_template: stored.excel.filename_template.clone(),
            dates: dates.clone(),
            settings: stored.excel.clone(),
            prompt: None,
            provider_id: None,
            template_path: None,
            source_revision: snapshot.source_revision.clone(),
            template_fingerprint: template.fingerprint().into(),
        };
        let pending = excel::prepare(
            template,
            &serde_json::json!({"cells":[{"sheet":"Sheet1","cell":"B2","value":"确认内容"}]}).to_string(),
            provenance,
            snapshot.start,
            snapshot.end,
            tokio_util::sync::CancellationToken::new(),
        )
        .unwrap();
        let runtime = excel::Runtime::default();
        let preview = runtime.insert(pending).unwrap();

        // Confirm writes to the selected output directory without touching DB
        let exported = runtime
            .confirm(&preview.id, |prov| validate_excel_confirmation(&store, stored.clone(), prov))
            .unwrap();
        assert!(std::path::Path::new(&exported.path).is_file());
    }
}
