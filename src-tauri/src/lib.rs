mod ai;
mod appearance;
mod database;
mod excel;
mod git;
mod git_auth;
mod git_credentials;
mod git_install;
mod github_auth;
mod git_client;
mod history;
mod holidays;
mod report_export;
mod settings;
mod summary;
mod ui;
mod updates;
mod network;
mod workspace;
mod file_rules;
mod directory_ops;
mod workspace_document;
mod file_migration;

use std::{fs, io::Write, sync::{Arc, Mutex}};
use tauri::{Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use workspace::{DailyActivity, Document, Entry, FileNode, Format, Preview, SearchResultItem, Workspace, WorkspaceInfo};

#[derive(Default)]
struct AppState(Arc<Mutex<Option<Workspace>>>);
#[derive(Default)]
struct GitCommitRuntime(ai::Runtime);

fn with_workspace<T>(
    state: &State<'_, AppState>,
    action: impl FnOnce(&mut Workspace) -> Result<T, String>,
) -> Result<T, String> {
    with_locked_workspace(&state.0, action)
}

fn with_locked_workspace<T>(
    state: &Mutex<Option<Workspace>>,
    action: impl FnOnce(&mut Workspace) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = state
        .lock()
        .map_err(|_| "工作空间忙，请重试".to_string())?;
    action(guard.as_mut().ok_or("请先选择工作空间")?)
}

/// Database operations run away from the webview/UI thread.
async fn run_workspace<T: Send + 'static>(
    state: Arc<Mutex<Option<Workspace>>>,
    action: impl FnOnce(&mut Workspace) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || with_locked_workspace(&state, action))
        .await.map_err(|_| "存储操作未能完成，请重试".to_string())?
}

async fn run_optional_workspace<T: Send + 'static>(
    state: Arc<Mutex<Option<Workspace>>>,
    action: impl FnOnce(Option<&Workspace>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let guard = state.lock().map_err(|_| "工作空间忙，请重试".to_string())?;
        action(guard.as_ref())
    }).await.map_err(|_| "读取工作空间设置失败".to_string())?
}

fn workspace_root(state: &State<'_, AppState>) -> Result<std::path::PathBuf, String> {
    with_workspace(state, |workspace| Ok(workspace.root().to_path_buf()))
}

fn settings_path(state: &State<'_, AppState>) -> Result<std::path::PathBuf, String> {
    Ok(workspace_root(state)?.join(settings::FILE_NAME))
}

fn legacy_config_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|error| error.to_string())
}

/// 设置保存在工作空间根目录；未打开工作空间或文件尚未创建时，
/// 回退读取旧版应用配置目录，保证升级后原有配置仍然可用。
fn read_ai_settings(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> Result<ai::Settings, String> {
    if let Ok(path) = settings_path(state) {
        if let Some(stored) = settings::load(&path)? {
            return Ok(stored.ai);
        }
    }
    ai::load(&legacy_config_dir(app)?)
}

/// 首次保存时以旧版配置为底稿，避免只保存其中一段就把另一段清空。
fn stored_settings_at(
    app: &tauri::AppHandle,
    root: &std::path::Path,
) -> Result<settings::StoredSettings, String> {
    let path = root.join(settings::FILE_NAME);
    if let Some(stored) = settings::load(&path)? {
        return Ok(stored);
    }
    let legacy = legacy_config_dir(app)?;
    Ok(settings::StoredSettings {
        files: None,
        // 旧版应用配置目录里没有界面布局，首次保存时留空，由界面回退默认布局。
        ui: None,
        appearance: appearance::load(&legacy)?,
        ai: ai::load(&legacy)?,
        excel: excel::Settings::default(),
        summary: summary::Settings::default(),
        database: database::Settings::default(),
        git: git::Settings::default(),
        editor: settings::EditorSettings::default(),
    })
}

#[tauri::command]
fn recent_workspace(app: tauri::AppHandle) -> Option<String> {
    let path = app.path().app_config_dir().ok()?.join("workspace.json");
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

#[tauri::command]
async fn load_holiday_data(
    app: tauri::AppHandle,
    runtime: State<'_, holidays::Runtime>,
) -> Result<holidays::HolidayState, String> {
    runtime.load(&legacy_config_dir(&app)?).await
}

#[tauri::command]
async fn sync_holiday_year(
    app: tauri::AppHandle,
    runtime: State<'_, holidays::Runtime>,
    year: i32,
) -> Result<holidays::HolidayState, String> {
    runtime.sync(&legacy_config_dir(&app)?, year).await
}

#[tauri::command]
async fn open_workspace(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
    sync_settings_from: Option<String>,
) -> Result<WorkspaceInfo, String> {
    let shared = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
    let mut current = shared.lock().map_err(|_| "工作空间忙，请重试")?;
    let source_settings = if let Some(expected) = sync_settings_from {
        let source = current.as_ref().ok_or("原工作空间已关闭，请重新选择")?;
        summary::validate_workspace(source.root(), &expected)
            .map_err(|_| "原工作空间已切换，请重新选择目标文件夹".to_string())?;
        let mut stored = stored_settings_at(&app, source.root())?;
        stored.summary = summary::normalize_settings(source.root(), &stored.summary)?;
        Some((source.root().to_path_buf(), stored))
    } else { None };
    let mut workspace = Workspace::open(&path)?;
    // Validate the index before replacing the currently active workspace.
    workspace.validate_open()?;
    let info = workspace.info();
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&config).map_err(|e| e.to_string())?;
    // Prepare the recent-workspace record before modifying any target settings.
    let mut recent = tempfile::NamedTempFile::new_in(&config).map_err(|e| e.to_string())?;
    recent.write_all(serde_json::to_string(&info.path).map_err(|e| e.to_string())?.as_bytes())
        .map_err(|e| e.to_string())?;
    recent.as_file().sync_all().map_err(|e| e.to_string())?;
    let mut synced = false;
    if let Some((source_root, stored)) = source_settings {
        if source_root != workspace.root() {
            sync_workspace_settings_at(&mut workspace, stored)?;
            synced = true;
        }
    }
    recent.persist(config.join("workspace.json")).map_err(|e| {
        if synced { format!("设置已同步，但无法记录新的工作空间，当前仍使用原工作空间：{}", e.error) }
        else { format!("无法记录新的工作空间：{}", e.error) }
    })?;
    *current = Some(workspace);
    Ok(info)
    }).await.map_err(|_| "无法打开工作空间".to_string())?
}

#[tauri::command]
async fn list_entries(state: State<'_, AppState>) -> Result<Vec<Entry>, String> {
    run_workspace(state.0.clone(), Workspace::list).await
}

#[tauri::command]
async fn list_workspace_files(state: State<'_, AppState>) -> Result<Vec<FileNode>, String> {
    run_workspace(state.0.clone(), Workspace::list_workspace_files).await
}

#[tauri::command]
async fn search_workspace(
    state: State<'_, AppState>,
    workspace_path: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchResultItem>, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        workspace.search(&query, limit.unwrap_or(50))
    })
    .await
}

#[tauri::command]
async fn preview_workspace_file_change(state: State<'_, AppState>, workspace_path: String, request: directory_ops::Request) -> Result<directory_ops::Plan, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        directory_ops::preview(workspace, &request)
    }).await
}
#[tauri::command]
async fn apply_workspace_file_change(state: State<'_, AppState>, workspace_path: String, request: directory_ops::Request, token: String) -> Result<directory_ops::ChangeResult, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        directory_ops::apply(workspace, &request, &token)
    }).await
}
#[tauri::command]
async fn list_workspace_trash(state: State<'_, AppState>, workspace_path: String) -> Result<Vec<directory_ops::TrashEntry>, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        directory_ops::list_trash(workspace.root())
    }).await
}
#[tauri::command]
async fn open_workspace_item(app: tauri::AppHandle, state: State<'_, AppState>, workspace_path: String, path: String, parent: bool) -> Result<(), String> {
    let target = with_workspace(&state, |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        let target = directory_ops::visible_path(workspace.root(), &path, true)?;
        if !target.exists() { return Err("文件或目录已不存在，请刷新后重试".into()); }
        if parent && !path.is_empty() { Ok(target.parent().ok_or("上级目录不存在")?.to_path_buf()) } else { Ok(target) }
    })?;
    app.opener().open_path(target.to_string_lossy().into_owned(), None::<&str>).map_err(|error| format!("无法打开文件或目录：{error}"))
}

#[tauri::command]
async fn list_previews(state: State<'_, AppState>, dates: Vec<String>) -> Result<Vec<Preview>, String> {
    run_workspace(state.0.clone(), move |workspace| workspace.previews(&dates)).await
}

#[tauri::command]
async fn list_daily_activity(state: State<'_, AppState>, workspace_path: String, dates: Vec<String>) -> Result<Vec<DailyActivity>, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        workspace.daily_activity(&dates)
    }).await
}

#[tauri::command]
async fn open_workspace_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let path = with_workspace(&state, |workspace| Ok(workspace.info().path))?;
    if !std::path::Path::new(&path).is_dir() {
        return Err("工作空间目录已不存在，请在设置中重新选择".into());
    }
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|error| format!("无法打开工作空间目录：{error}"))
}

#[tauri::command]
async fn read_entry(
    state: State<'_, AppState>,
    date: String,
    format: Format,
) -> Result<Document, String> {
    run_workspace(state.0.clone(), move |workspace| workspace.read(&date, format)).await
}

#[tauri::command]
async fn create_entry(
    state: State<'_, AppState>,
    date: String,
    format: Format,
    content: String,
) -> Result<Document, String> {
    run_workspace(state.0.clone(), move |workspace| {
        workspace.create_with_content(&date, format, &content)
    }).await
}

fn append_git_reports_at(
    workspace: &mut Workspace,
    workspace_path: &str,
    reports: Vec<workspace::GitReportAppend>,
) -> Result<workspace::GitReportAppendResult, String> {
    summary::validate_workspace(workspace.root(), workspace_path)?;
    workspace.append_git_reports(reports)
}

#[tauri::command]
async fn append_git_reports(
    state: State<'_, AppState>,
    workspace_path: String,
    reports: Vec<workspace::GitReportAppend>,
) -> Result<workspace::GitReportAppendResult, String> {
    run_workspace(state.0.clone(), move |workspace| {
        append_git_reports_at(workspace, &workspace_path, reports)
    }).await
}

#[tauri::command]
async fn list_entry_history(
    state: State<'_, AppState>,
    date: Option<String>,
) -> Result<Vec<history::Version>, String> {
    with_workspace(&state, |workspace| history::list(workspace.root(), date.as_deref()))
}

#[tauri::command]
async fn read_entry_history(
    state: State<'_, AppState>,
    date: String,
    id: String,
) -> Result<String, String> {
    with_workspace(&state, |workspace| history::read(workspace.root(), &date, &id))
}

#[tauri::command]
async fn save_entry(
    state: State<'_, AppState>,
    date: String,
    content: String,
    format: Format,
    expected_revision: String,
    automatic: Option<bool>,
) -> Result<Document, String> {
    run_workspace(state.0.clone(), move |workspace| {
        workspace.save_with_mode(&date, format, &content, &expected_revision, automatic.unwrap_or(false))
    }).await
}

#[tauri::command]
async fn checkpoint_entry_history(
    state: State<'_, AppState>,
    date: String,
    format: Format,
) -> Result<(), String> {
    run_workspace(state.0.clone(), move |workspace| workspace.checkpoint_history(&date, format)).await
}

#[tauri::command]
async fn switch_entry_format(
    state: State<'_, AppState>,
    date: String,
    from: Format,
    to: Format,
    expected_revision: String,
) -> Result<Document, String> {
    run_workspace(state.0.clone(), move |workspace| {
        workspace.switch_format(&date, from, to, &expected_revision)
    }).await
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
    app.clipboard().read_text().map_err(|_| "无法读取剪贴板中的文本".into())
}
#[tauri::command]
async fn load_ai_settings(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<ai::Settings, String> {
    run_optional_workspace(state.0.clone(), move |workspace| {
        if let Some(workspace) = workspace {
            if let Some(stored) = settings::load(&workspace.root().join(settings::FILE_NAME))? { return Ok(stored.ai); }
        }
        ai::load(&legacy_config_dir(&app)?)
    }).await
}

#[tauri::command]
async fn load_appearance_settings(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<appearance::Settings, String> {
    run_optional_workspace(state.0.clone(), move |workspace| {
        if let Some(workspace) = workspace {
            if let Some(stored) = settings::load(&workspace.root().join(settings::FILE_NAME))? { return Ok(stored.appearance); }
        }
        appearance::load(&legacy_config_dir(&app)?)
    }).await
}

#[tauri::command]
async fn load_summary_settings(state: State<'_, AppState>) -> Result<summary::Settings, String> {
    run_optional_workspace(state.0.clone(), |workspace| {
        let Some(workspace) = workspace else { return Ok(summary::Settings::default()); };
        let stored = settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default();
        if let Some(files) = stored.files { Ok(summary::Settings { output_directory: files.summary.directory }) }
        else { summary::normalize_settings(workspace.root(), &stored.summary) }
    }).await
}

#[tauri::command]
async fn load_editor_settings(state: State<'_, AppState>) -> Result<settings::EditorSettings, String> {
    run_optional_workspace(state.0.clone(), |workspace| {
        let Some(workspace) = workspace else { return Ok(settings::EditorSettings::default()); };
        Ok(settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default().editor)
    }).await
}

#[tauri::command]
async fn open_summary_output_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    workspace_path: String,
) -> Result<(), String> {
    let directory = with_workspace(&state, |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        let stored =
            settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default();
        summary::prepare_directory(workspace.root(), &stored.summary)
    })?;
    app.opener()
        .open_path(directory.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("无法打开总结输出目录：{error}"))
}

#[tauri::command]
async fn export_summary(
    state: State<'_, AppState>,
    workspace_path: String,
    dates: Vec<String>,
    content: String,
    format: Format,
) -> Result<summary::ExportResult, String> {
    with_workspace(&state, |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        let stored =
            settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default();
        summary::export(workspace.root(), &stored.summary, &dates, &content, format)
    })
}

#[tauri::command]
async fn load_excel_settings(state: State<'_, AppState>) -> Result<excel::Settings, String> {
    run_optional_workspace(state.0.clone(), |workspace| {
        let Some(workspace) = workspace else { return Ok(excel::Settings::default()); };
        Ok(settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default().excel)
    }).await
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
async fn load_ui_preferences(state: State<'_, AppState>) -> Result<ui::Preferences, String> {
    with_workspace(&state, |workspace| {
        let path = workspace.root().join(settings::FILE_NAME);
        Ok(ui::normalize(
            settings::load(&path)?.and_then(|stored| stored.ui).unwrap_or_default(),
        ))
    })
}

#[tauri::command]
async fn save_ui_preferences(
    state: State<'_, AppState>,
    workspace_path: String,
    preferences: ui::Preferences,
) -> Result<(), String> {
    with_workspace(&state, |workspace| {
        // 迟到的布局保存不能写进已经切换的工作空间。
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        let path = workspace.root().join(settings::FILE_NAME);
        let mut stored = settings::load(&path)?.unwrap_or_default();
        stored.ui = Some(ui::normalize(preferences));
        settings::save(&path, &stored)
    })
}

fn effective_file_settings(root: &std::path::Path, stored: &settings::StoredSettings) -> Result<file_rules::Settings, String> {
    let mut files = file_rules::effective(stored);
    if stored.files.is_none() {
        files.summary.directory = summary::normalize_settings(root, &stored.summary)?.output_directory;
    }
    Ok(files)
}

#[tauri::command]
async fn load_file_settings(state: State<'_, AppState>) -> Result<file_rules::Settings, String> {
    run_optional_workspace(state.0.clone(), |workspace| {
        let Some(workspace) = workspace else { return Ok(file_rules::Settings::default()); };
        let stored = settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default();
        effective_file_settings(workspace.root(), &stored)
    }).await
}

#[tauri::command]
async fn preview_file_settings(state: State<'_, AppState>, workspace_path: String, files: file_rules::Settings) -> Result<file_migration::Plan, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        let stored = settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default();
        file_migration::preview(workspace.root(), &effective_file_settings(workspace.root(), &stored)?, &files)
    }).await
}

#[cfg(test)]
fn save_workspace_settings_at(workspace: &mut Workspace, workspace_path: &str, stored: settings::StoredSettings) -> Result<settings::StoredSettings, String> {
    save_workspace_settings_confirmed(workspace, workspace_path, stored, None, true)
}

fn save_workspace_settings_confirmed(
    workspace: &mut Workspace,
    workspace_path: &str,
    mut stored: settings::StoredSettings,
    confirmation: Option<&file_migration::Confirmation>,
    migrate_files: bool,
) -> Result<settings::StoredSettings, String> {
    summary::validate_workspace(workspace.root(), workspace_path)
        .map_err(|_| "工作空间已切换，请重新打开设置后重试".to_string())?;
    appearance::validate(&stored.appearance)?;
    ai::validate(&stored.ai)?;
    git::validate(&stored.git)?;
    settings::validate_editor_settings(&stored.editor)?;
    // Validate the dependency against this same save, so enabling Excel and
    // configuring its AI provider succeeds or fails as one transaction.
    validate_excel_settings(&stored.excel, &stored.ai)?;
    let path = workspace.root().join(settings::FILE_NAME);
    let current = settings::load(&path)?;
    // Match section saves: a damaged existing file must not be silently replaced.
    if let Some(current) = &current {
        if current.database != *workspace.database_settings() {
            return Err("数据库配置已被外部修改，请重新打开工作空间后重试".into());
        }
    }
    // 统一设置保存的载荷通常不带 ui 字段（反序列化为 None），此时沿用磁盘上已有的布局，
    // 避免“保存一次设置就把首页拖放结果清空”。只有从未保存过布局时才保持 None。
    if stored.ui.is_none() {
        stored.ui = current.as_ref().and_then(|current| current.ui.clone());
    }
    if stored.files.is_none() {
        stored.files = current.as_ref().and_then(|current| current.files.clone());
    }
    let before = current.as_ref().map(|current| effective_file_settings(workspace.root(), current)).transpose()?.unwrap_or_default();
    if let Some(files) = &stored.files {
        stored.files = Some(file_rules::normalize(workspace.root(), files)?);
        stored.summary.output_directory = stored.files.as_ref().unwrap().summary.directory.clone();
    } else {
        stored.summary = summary::normalize_settings(workspace.root(), &stored.summary)?;
    }
    let after = effective_file_settings(workspace.root(), &stored)?;
    let (database_settings, connection) = workspace.prepare_database_settings(&stored.database)?;
    stored.database = database_settings;
    if stored.files.is_some() && migrate_files {
        file_migration::apply(workspace.root(), &before, &after, confirmation, || settings::save(&path, &stored))?;
    } else {
        settings::save(&path, &stored)?;
    }
    workspace.accept_file_settings(after);
    workspace.accept_database(stored.database.clone(), connection);
    // 上限调小后立即整理历史版本，不必等到下一次写日报。
    crate::history::enforce(workspace.root(), stored.database.history_limit_bytes);
    Ok(stored)
}

/// Copy configuration only. The destination keeps its own database namespace,
/// so importing a connection never joins the source workspace's journal records.
fn sync_workspace_settings_at(
    workspace: &mut Workspace,
    mut stored: settings::StoredSettings,
) -> Result<settings::StoredSettings, String> {
    stored.database.workspace_id = workspace.database_settings().workspace_id.clone();
    stored.ui = Some(ui::normalize(stored.ui.unwrap_or_default()));
    let path = workspace.root().to_string_lossy().into_owned();
    save_workspace_settings_confirmed(workspace, &path, stored, None, false)
}

#[tauri::command]
async fn save_workspace_settings(
    state: State<'_, AppState>,
    workspace_path: String,
    settings: settings::StoredSettings,
    file_changes: Option<file_migration::Confirmation>,
) -> Result<settings::StoredSettings, String> {
    let expected_path = workspace_path.clone();
    let git_settings = settings.git.clone();
    let changed_git = run_optional_workspace(state.0.clone(), move |workspace| {
        let workspace = workspace.ok_or("请先选择工作空间")?;
        summary::validate_workspace(workspace.root(), &expected_path)?;
        let current = settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default();
        Ok(current.git.executable != git_settings.executable || current.git.repositories != git_settings.repositories)
    }).await?;
    if changed_git { git::validate_repositories(&settings.git).await?; }
    run_workspace(state.0.clone(), move |workspace| {
        save_workspace_settings_confirmed(workspace, &workspace_path, settings, file_changes.as_ref(), true)
    }).await
}

#[tauri::command]
async fn load_git_settings(state: State<'_, AppState>) -> Result<git::Settings, String> {
    run_optional_workspace(state.0.clone(), |workspace| {
        let Some(workspace) = workspace else { return Ok(git::Settings::default()); };
        Ok(settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default().git)
    }).await
}

#[tauri::command]
async fn read_git_daily_log(
    state: State<'_, AppState>,
    workspace_path: String,
    date: String,
    end_date: Option<String>,
    repository_ids: Option<Vec<String>>,
) -> Result<git::DailyLog, String> {
    let source_path = workspace_path.clone();
    let configuration = run_optional_workspace(state.0.clone(), move |workspace| {
        let workspace = workspace.ok_or("请先选择工作空间")?;
        summary::validate_workspace(workspace.root(), &source_path)?;
        Ok(settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default().git)
    }).await?;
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
    // Release the workspace lock before spawning Git, so editing and switching stay responsive.
    let result = if let Some(end_date) = end_date {
        git::range_log(query_configuration, date, end_date).await?
    } else {
        git::daily_log(query_configuration, date).await?
    };
    run_optional_workspace(state.0.clone(), move |workspace| {
        let workspace = workspace.ok_or("请先选择工作空间")?;
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        let current = settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default().git;
        if current != configuration { return Err("Git 配置已修改，请重新获取提交".into()); }
        Ok(result)
    }).await
}

async fn git_configuration(state: Arc<Mutex<Option<Workspace>>>, workspace_path: String) -> Result<git::Settings, String> {
    run_optional_workspace(state, move |workspace| {
        let workspace = workspace.ok_or("请先选择工作空间")?;
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        Ok(settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default().git)
    }).await
}

async fn validate_git_configuration(state: Arc<Mutex<Option<Workspace>>>, workspace_path: String, configuration: git::Settings) -> Result<(), String> {
    if git_configuration(state, workspace_path).await? != configuration {
        return Err("Git 配置已修改，请刷新后重试".into());
    }
    Ok(())
}

#[tauri::command]
async fn read_git_repository(state: State<'_, AppState>, workspace_path: String, repository_id: String) -> Result<git_client::Repository, String> {
    let configuration = git_configuration(state.0.clone(), workspace_path.clone()).await?;
    let result = git_client::repository(&configuration, &repository_id).await?;
    validate_git_configuration(state.0.clone(), workspace_path, configuration).await?;
    Ok(result)
}

#[tauri::command]
async fn read_git_history(state: State<'_, AppState>, workspace_path: String, repository_id: String, query: String, reference: String, skip: usize) -> Result<git_client::History, String> {
    let configuration = git_configuration(state.0.clone(), workspace_path.clone()).await?;
    let result = git_client::history(&configuration, &repository_id, &query, &reference, skip).await?;
    validate_git_configuration(state.0.clone(), workspace_path, configuration).await?;
    Ok(result)
}

#[tauri::command]
async fn read_git_diff(state: State<'_, AppState>, workspace_path: String, repository_id: String, path: String, staged: bool, commit: String) -> Result<git_client::Diff, String> {
    let configuration = git_configuration(state.0.clone(), workspace_path.clone()).await?;
    let result = git_client::diff(&configuration, &repository_id, &path, staged, &commit).await?;
    validate_git_configuration(state.0.clone(), workspace_path, configuration).await?;
    Ok(result)
}

#[tauri::command]
async fn git_repository_action(app: tauri::AppHandle, state: State<'_, AppState>, workspace_path: String, repository_id: String, request: git_client::Action) -> Result<String, String> {
    let configuration = git_configuration(state.0.clone(), workspace_path.clone()).await?;
    let _guard = git_client::repository_lock(&configuration, &repository_id).await?;
    validate_git_configuration(state.0.clone(), workspace_path.clone(), configuration.clone()).await?;
    let origins = git_client::authentication_origins(&configuration, &repository_id, &request.operation).await?;
    let storage = Arc::new(git_credentials::LocalStore(legacy_config_dir(&app)));
    git_credentials::execute(request, storage, origins, |request, cached| {
        let state = state.0.clone();
        let workspace_path = workspace_path.clone();
        let configuration = configuration.clone();
        let repository_id = repository_id.clone();
        async move {
            // Revalidate after waiting for the lock or decrypting a saved credential.
            validate_git_configuration(state, workspace_path, configuration.clone()).await?;
            git_client::action_with_credentials(&configuration, &repository_id, request, &cached).await
        }
    }).await
}

#[tauri::command]
async fn list_git_credentials(app: tauri::AppHandle) -> Result<Vec<git_credentials::Metadata>, String> {
    let directory = legacy_config_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || git_credentials::list(&directory))
        .await.map_err(|_| "读取本机 Git 凭据失败")?
}

#[tauri::command]
async fn forget_git_credential(app: tauri::AppHandle, origin: Option<String>) -> Result<(), String> {
    let directory = legacy_config_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || git_credentials::forget(&directory, origin.as_deref()))
        .await.map_err(|_| "清除本机 Git 凭据失败")?
}

#[tauri::command]
fn cancel_git_commit_message(runtime: State<'_, GitCommitRuntime>, request_id: String) {
    runtime.0.cancel(&request_id);
}

#[tauri::command]
async fn generate_git_commit_message(
    state: State<'_, AppState>, runtime: State<'_, GitCommitRuntime>,
    workspace_path: String, repository_id: String, request_id: String,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<String, String> {
    let token = runtime.0.begin(request_id.clone())?;
    let result = async {
        let path = workspace_path.clone();
        let (configuration, provider) = run_optional_workspace(state.0.clone(), move |workspace| {
            let workspace = workspace.ok_or("请先选择工作空间")?;
            summary::validate_workspace(workspace.root(), &path)?;
            let stored = settings::load(&workspace.root().join(settings::FILE_NAME))?.unwrap_or_default();
            let provider = ai::default_provider(&stored.ai)?;
            Ok((stored.git, provider))
        }).await?;
        let source = git_client::commit_source(&configuration, &repository_id).await?;
        validate_git_configuration(state.0.clone(), workspace_path.clone(), configuration.clone()).await?;
        let cb = move |chunk: &str| {
            let _ = on_chunk.send(chunk.to_string());
        };
        let message = ai::git_commit_message_with_stream(
            &provider,
            &source.content,
            &configuration.commit_prompt,
            token.clone(),
            Some(&cb),
        ).await?;
        if token.is_cancelled() { return Err("已取消生成 Git 提交说明".into()); }
        validate_git_configuration(state.0.clone(), workspace_path, configuration.clone()).await?;
        let current = git_client::commit_source(&configuration, &repository_id).await?;
        if source.revision != current.revision { return Err("暂存区或分支已变化，请重新生成提交说明".into()); }
        Ok(message)
    }.await;
    runtime.0.finish(&request_id);
    result
}

#[tauri::command]
async fn load_database_settings(state: State<'_, AppState>) -> Result<database::Settings, String> {
    run_optional_workspace(state.0.clone(), |workspace| {
        Ok(workspace.map(|workspace| workspace.database_settings().clone()).unwrap_or_default())
    }).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DatabaseConnectionResult { message: String, record_count: usize }

#[tauri::command]
async fn test_database_connection(
    state: State<'_, AppState>, workspace_path: String, mut settings: database::Settings,
) -> Result<DatabaseConnectionResult, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        if let Some(stored) = settings::load(&workspace.root().join(settings::FILE_NAME))? {
            if stored.database != *workspace.database_settings() {
                return Err("数据库配置已被外部修改，请重新打开工作空间后重试".into());
            }
        }
        settings.enabled = true;
        settings = database::validate(&settings)?;
        // A test never saves settings or joins another workspace's namespace.
        let saved_id = &workspace.database_settings().workspace_id;
        settings.workspace_id = if saved_id.is_empty() { uuid::Uuid::new_v4().to_string() } else { saved_id.clone() };
        let connection = database::run_blocking(|| database::Database::connect(workspace.root(), &settings, &settings.workspace_id))?;
        let records = database::run_blocking(|| connection.list())?;
        Ok(DatabaseConnectionResult { message: "连接成功".into(), record_count: records.len() })
    }).await
}

#[tauri::command]
async fn transfer_workspace_storage(
    state: State<'_, AppState>, workspace_path: String, direction: String, action: String, conflict_policy: String,
) -> Result<workspace::TransferResult, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        let path = workspace.root().join(settings::FILE_NAME);
        let mut stored = settings::load(&path)?.unwrap_or_default();
        // Use only the saved connection; drafts cannot redirect a transfer.
        if stored.database != *workspace.database_settings() {
            return Err("数据库设置已被外部修改，请重新打开工作空间后重试".into());
        }
        let (result, next_settings, connection) = workspace.prepare_transfer(&direction, &action, &conflict_policy)?;
        if action == "migrate" || next_settings != stored.database {
            stored.database = next_settings.clone();
            settings::save(&path, &stored)?;
        }
        workspace.accept_database(next_settings, connection);
        Ok(result)
    }).await
}

#[tauri::command]
async fn database_backup_warning(state: State<'_, AppState>) -> Result<Option<String>, String> {
    run_workspace(state.0.clone(), |workspace| Ok(workspace.backup_warning())).await
}

#[tauri::command]
async fn retry_database_backup(state: State<'_, AppState>, workspace_path: String) -> Result<workspace::TransferResult, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        workspace.retry_backup()
    }).await
}

#[tauri::command]
async fn open_excel_output_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let directory = with_workspace(&state, |workspace| {
        excel::prepare_directory(workspace.root())
    })?;
    app.opener()
        .open_path(directory.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|error| format!("无法打开 Excel 输出目录：{error}"))
}

struct ExcelSnapshot {
    file_rule: file_rules::Rule,
    settings: excel::Settings,
    provider: ai::Provider,
    content: String,
    source_revision: String,
    start: String,
    end: String,
}

/// Read only the selected workspace reports for the Excel AI preview.
/// Keep empty days in the selected range while reading only available reports.
#[cfg(test)]
fn excel_snapshot(
    workspace: &mut Workspace,
    stored: settings::StoredSettings,
    dates: &[String],
    workspace_path: &str,
) -> Result<ExcelSnapshot, String> {
    excel_snapshot_with_overrides(workspace, stored, dates, workspace_path, None, None)
}

fn excel_snapshot_with_overrides(
    workspace: &mut Workspace,
    mut stored: settings::StoredSettings,
    dates: &[String],
    workspace_path: &str,
    provider_id: Option<&str>,
    template_path: Option<&str>,
) -> Result<ExcelSnapshot, String> {
    summary::validate_workspace(workspace.root(), workspace_path)?;
    let (start, end) = excel::validate_dates(dates)?;
    if !stored.excel.enabled {
        return Err("请先在设置中启用 Excel 输出".into());
    }
    if let Some(template_path) = template_path.map(str::trim).filter(|path| !path.is_empty()) {
        stored.excel.template_path = template_path.to_string();
    }
    let provider = validate_excel_settings_with_overrides(&stored.excel, &stored.ai, provider_id)?
        .ok_or_else(|| "请先在设置中启用 Excel 输出".to_string())?;
    let entries = workspace.list()?;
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
        let document = workspace.read(date, entry.format)?;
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
        file_rule: file_rules::effective(&stored).excel,
        settings: stored.excel,
        provider,
        content,
        source_revision: {
            use sha2::{Digest, Sha256};
            format!("{:x}", Sha256::digest(serde_json::to_vec(&sources).map_err(|_| "无法检查 Excel 日报内容")?))
        },
        start,
        end,
    })
}

#[cfg(test)]
/// Apply one request's prompt to an in-memory snapshot, retaining the saved settings for confirmation checks.
fn excel_request_snapshot(
    workspace: &mut Workspace,
    stored: settings::StoredSettings,
    dates: &[String],
    workspace_path: &str,
    prompt: Option<String>,
) -> Result<(ExcelSnapshot, excel::Settings), String> {
    excel_request_snapshot_with_overrides(workspace, stored, dates, workspace_path, prompt, None, None)
}

fn excel_request_snapshot_with_overrides(
    workspace: &mut Workspace,
    mut stored: settings::StoredSettings,
    dates: &[String],
    workspace_path: &str,
    prompt: Option<String>,
    provider_id: Option<&str>,
    template_path: Option<&str>,
) -> Result<(ExcelSnapshot, excel::Settings), String> {
    let saved_settings = stored.excel.clone();
    if let Some(prompt) = prompt {
        stored.excel.prompt = prompt;
    }
    let snapshot = excel_snapshot_with_overrides(
        workspace,
        stored,
        dates,
        workspace_path,
        provider_id,
        template_path,
    )?;
    Ok((snapshot, saved_settings))
}

#[cfg(test)]
/// Content-generation overrides never alter either saved prompt.
fn excel_content_snapshot(
    workspace: &mut Workspace,
    stored: settings::StoredSettings,
    dates: &[String],
    workspace_path: &str,
    prompt: Option<String>,
) -> Result<ExcelSnapshot, String> {
    excel_content_snapshot_with_overrides(workspace, stored, dates, workspace_path, prompt, None, None)
}

fn excel_content_snapshot_with_overrides(
    workspace: &mut Workspace,
    mut stored: settings::StoredSettings,
    dates: &[String],
    workspace_path: &str,
    prompt: Option<String>,
    provider_id: Option<&str>,
    template_path: Option<&str>,
) -> Result<ExcelSnapshot, String> {
    if let Some(prompt) = prompt {
        stored.excel.content_prompt = prompt;
    }
    excel_snapshot_with_overrides(
        workspace,
        stored,
        dates,
        workspace_path,
        provider_id,
        template_path,
    )
}

/// Only the reviewed text and date context are exposed to the workbook-filling pass.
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
    })).map_err(|_| "无法准备已确认的 Excel 内容")?;
    if payload.len() > 500_000 {
        return Err("已确认的 Excel 内容超过 500 KB，请精简内容后重试".into());
    }
    Ok(payload)
}

#[tauri::command]
async fn generate_excel_content(
    app: tauri::AppHandle,
    state: State<'_, ai::Runtime>,
    workspace_state: State<'_, AppState>,
    dates: Vec<String>,
    workspace_path: String,
    request_id: String,
    prompt: Option<String>,
    provider_id: Option<String>,
    template_path: Option<String>,
) -> Result<String, String> {
    let override_provider_id = normalize_optional_arg(provider_id);
    let override_template_path = normalize_optional_arg(template_path);
    let token = state.begin(request_id.clone())?;
    let result = async {
        let snapshot = run_workspace(workspace_state.0.clone(), move |workspace| {
            summary::validate_workspace(workspace.root(), &workspace_path)?;
            let stored = stored_settings_at(&app, workspace.root())?;
            excel_content_snapshot_with_overrides(
                workspace,
                stored,
                &dates,
                &workspace_path,
                prompt,
                override_provider_id.as_deref(),
                override_template_path.as_deref(),
            )
        }).await?;
        if token.is_cancelled() {
            return Err("已取消 Excel 内容生成".into());
        }
        let content = ai::generate_excel_content(
            &snapshot.provider,
            &snapshot.content,
            &snapshot.settings.content_prompt,
            token.clone(),
        ).await?;
        if token.is_cancelled() {
            return Err("已取消 Excel 内容生成".into());
        }
        Ok(content)
    }.await;
    state.finish(&request_id);
    result
}

#[tauri::command]
async fn prepare_excel(
    app: tauri::AppHandle,
    state: State<'_, ai::Runtime>,
    runtime: State<'_, excel::Runtime>,
    workspace_state: State<'_, AppState>,
    dates: Vec<String>,
    workspace_path: String,
    request_id: String,
    prompt: Option<String>,
    content: String,
    provider_id: Option<String>,
    template_path: Option<String>,
) -> Result<excel::ExcelPreview, String> {
    let confirmed_content = excel_confirmed_content(&dates, &content)?;
    let override_provider_id = normalize_optional_arg(provider_id);
    let override_template_path = normalize_optional_arg(template_path);
    let token = state.begin(request_id.clone())?;
    let result = async {
        let snapshot_path = workspace_path.clone();
        let snapshot_dates = dates.clone();
        let snapshot_provider = override_provider_id.clone();
        let snapshot_template = override_template_path.clone();
        let (snapshot, saved_settings) = run_workspace(workspace_state.0.clone(), move |workspace| {
            summary::validate_workspace(workspace.root(), &snapshot_path)?;
            let stored = stored_settings_at(&app, workspace.root())?;
            excel_request_snapshot_with_overrides(
                workspace,
                stored,
                &snapshot_dates,
                &snapshot_path,
                prompt,
                snapshot_provider.as_deref(),
                snapshot_template.as_deref(),
            )
        }).await?;
        if token.is_cancelled() {
            return Err("已取消 Excel 预览".into());
        }
        let template_path = snapshot.settings.template_path.trim().to_string();
        let template = tauri::async_runtime::spawn_blocking(move || {
            excel::read_template(std::path::Path::new(&template_path))
        }).await.map_err(|_| "无法读取 Excel 模板")??;
        let template_fingerprint = template.fingerprint().to_string();
        let context = template.context()?;
        let response = ai::fill_excel(
            &snapshot.provider,
            &context,
            &confirmed_content,
            &snapshot.settings.prompt,
            token.clone(),
        ).await?;
        if token.is_cancelled() {
            return Err("已取消 Excel 预览".into());
        }
        let provenance = excel::Provenance {
            file_rule: snapshot.file_rule,
            workspace_path,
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
            excel::prepare(template, &response, provenance, snapshot.start, snapshot.end, render_token)
        }).await.map_err(|_| "无法生成 Excel 预览")??;
        let preview = runtime.insert(pending)?;
        if token.is_cancelled() {
            runtime.discard(&preview.id);
            return Err("已取消 Excel 预览".into());
        }
        Ok(preview)
    }.await;
    state.finish(&request_id);
    result
}

fn validate_excel_confirmation(
    workspace: &mut Workspace,
    mut stored: settings::StoredSettings,
    workspace_path: &str,
    provenance: &excel::Provenance,
) -> Result<(), String> {
    let regenerate = |reason: String| format!("{reason}。请重新生成 Excel 预览");
    if workspace_path != provenance.workspace_path {
        return Err("工作空间已切换，请重新生成 Excel 预览".into());
    }
    summary::validate_workspace(workspace.root(), workspace_path).map_err(regenerate)?;
    if stored.excel != provenance.settings {
        return Err("Excel 输出设置已修改，请重新生成 Excel 预览".into());
    }
    if let Some(prompt) = &provenance.prompt {
        stored.excel.prompt = prompt.clone();
    }
    let current = excel_snapshot_with_overrides(
        workspace,
        stored,
        &provenance.dates,
        workspace_path,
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
    let fingerprint = excel::template_fingerprint(std::path::Path::new(template_path))
        .map_err(regenerate)?;
    if fingerprint != provenance.template_fingerprint {
        return Err("Excel 模板已修改，请重新生成 Excel 预览".into());
    }
    Ok(())
}

#[tauri::command]
async fn confirm_excel(
    app: tauri::AppHandle,
    runtime: State<'_, excel::Runtime>,
    workspace_state: State<'_, AppState>,
    workspace_path: String,
    preview_id: String,
) -> Result<excel::ExportResult, String> {
    let runtime = runtime.inner().clone();
    run_workspace(workspace_state.0.clone(), move |workspace| {
        runtime.confirm(&preview_id, |provenance| {
            let stored = stored_settings_at(&app, workspace.root())
                .map_err(|error| format!("{error}。请重新生成 Excel 预览"))?;
            validate_excel_confirmation(workspace, stored, &workspace_path, provenance)
        })
    }).await
}

#[tauri::command]
fn discard_excel_preview(runtime: State<'_, excel::Runtime>, preview_id: String) {
    runtime.discard(&preview_id);
}
#[tauri::command]
async fn list_excel_exports(
    workspace_state: State<'_, AppState>,
    workspace_path: String,
) -> Result<Vec<excel::ExportFile>, String> {
    run_workspace(workspace_state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        let directory = excel::prepare_directory(workspace.root())?;
        let mut exports = excel::list_exports(&directory)?;
        let records = file_rules::catalog(workspace.root())?;
        for export in &mut exports {
            let relative = file_rules::relative_path(workspace.root(), std::path::Path::new(&export.path))?;
            if let Some(record) = records.iter().find(|record| record.feature == file_rules::Feature::Excel && record.relative_path == relative) {
                export.start_date = Some(record.start_date.clone());
                export.end_date = Some(record.end_date.clone());
            }
        }
        Ok(exports)
    })
    .await
}
#[tauri::command]
async fn read_excel_export(
    workspace_state: State<'_, AppState>,
    workspace_path: String,
    path: String,
) -> Result<excel::ExportPreview, String> {
    run_workspace(workspace_state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        let canonical_directory = excel::prepare_directory(workspace.root())?;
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
async fn read_workspace_document(state: State<'_, AppState>, workspace_path: String, path: String) -> Result<workspace_document::Document, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        workspace_document::read(workspace, &path)
    }).await
}
#[tauri::command]
async fn save_workspace_document(state: State<'_, AppState>, workspace_path: String, path: String, content: String, expected_revision: String) -> Result<workspace_document::Document, String> {
    run_workspace(state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        workspace_document::save(workspace, &path, &content, &expected_revision)
    }).await
}

#[tauri::command]
async fn read_workspace_excel(
    workspace_state: State<'_, AppState>,
    workspace_path: String,
    path: String,
) -> Result<excel::ExportPreview, String> {
    run_workspace(workspace_state.0.clone(), move |workspace| {
        summary::validate_workspace(workspace.root(), &workspace_path)?;
        let root = std::fs::canonicalize(workspace.root()).map_err(|_| "工作空间目录不存在".to_string())?;
        let target = std::fs::canonicalize(root.join(&path)).map_err(|_| "Excel 文件不存在".to_string())?;
        if !target.starts_with(&root) {
            return Err("只能预览工作空间内的文件".into());
        }
        let is_xlsx = target
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case("xlsx"));
        if !is_xlsx {
            return Err("仅支持预览 .xlsx 文件".into());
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
async fn detect_ai_clis() -> Vec<ai::DetectedCli> {
    ai::detect().await
}
#[tauri::command]
async fn open_ai_client_app(target: String) -> Result<(), String> {
    ai::open_desktop_client(&target).await
}
#[tauri::command]
async fn list_ai_models(base_url: String, api_key: String, kind: ai::ProviderKind) -> Result<Vec<ai::ModelInfo>, String> {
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
    workspace_state: State<'_, AppState>,
    content: String,
    format: Format,
    request_id: String,
    prompt: Option<String>,
    provider_id: Option<String>,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<String, String> {
    let settings = read_ai_settings(&app, &workspace_state)?;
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
    workspace_state: State<'_, AppState>,
    content: String,
    request_id: String,
    prompt: Option<String>,
    provider_id: Option<String>,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<String, String> {
    let settings = read_ai_settings(&app, &workspace_state)?;
    let prompt = ai::summary_request_prompt(&settings.summary_prompt, prompt)?;
    let provider = resolve_ai_provider(&settings, provider_id.as_deref())?;
    let token = state.begin(request_id.clone())?;
    let cb = move |chunk: &str| {
        let _ = on_chunk.send(chunk.to_string());
    };
    let result = ai::summarize_with_stream(
        &provider,
        &content,
        &prompt,
        token,
        Some(&cb),
    )
    .await;
    state.finish(&request_id);
    result
}
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|_app| {
            if let Ok(directory) = legacy_config_dir(_app.handle()) { network::initialize(directory); }
            #[cfg(target_os = "macos")]
            {
                // Native menu key equivalents are handled before WebKit keydown.
                // Replace the predefined Undo/Redo entries with menu items that
                // forward the action to the editor's own history.
                if let Some(menu) = _app.menu() {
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
                                _app,
                                "history-undo",
                                "撤销",
                                true,
                                Some("CmdOrCtrl+Z"),
                            )?;
                            let redo = tauri::menu::MenuItem::with_id(
                                _app,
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
            recent_workspace,
            load_holiday_data,
            sync_holiday_year,
            open_workspace,
            open_workspace_directory,
            list_entries,
            list_workspace_files,
            search_workspace,
            preview_workspace_file_change,
            apply_workspace_file_change,
            list_workspace_trash,
            open_workspace_item,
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
            copy_content,
            read_clipboard_text,
            load_ai_settings,
            load_appearance_settings,
            load_summary_settings,
            load_editor_settings,
            load_file_settings,
            preview_file_settings,
            open_summary_output_directory,
            export_summary,
            load_excel_settings,
            load_git_settings,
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
            load_ui_preferences,
            save_ui_preferences,
            save_workspace_settings,
            load_database_settings,
            test_database_connection,
            transfer_workspace_storage,
            retry_database_backup,
            database_backup_warning,
            open_excel_output_directory,
            generate_excel_content,
            prepare_excel,
            confirm_excel,
            discard_excel_preview,
            list_excel_exports,
            read_excel_export,
            read_workspace_excel,
            read_workspace_document,
            save_workspace_document,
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
mod git_append_command_tests {
    use super::*;

    #[test]
    fn git_append_rejects_a_switched_workspace_before_writing_any_date() {
        let original = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(target.path().to_str().unwrap()).unwrap();
        let reports = vec![workspace::GitReportAppend {
            date: "20261028".into(), content: "不能追加到另一个工作空间".into(),
        }];
        assert!(append_git_reports_at(
            &mut workspace, original.path().to_str().unwrap(), reports,
        ).is_err());
        assert!(workspace.list().unwrap().is_empty());
        assert!(!target.path().join("2026").exists());
    }
}

#[cfg(test)]
mod excel_integration_tests {
    use super::*;

    #[test]
    fn workspace_sync_copies_settings_and_layout_without_copying_source_journals() {
        let source = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let mut source_workspace = Workspace::open(source.path().to_str().unwrap()).unwrap();
        source_workspace.create_with_content("20261021", Format::Md, "源日报保持独立").unwrap();
        let mut stored = configured_settings(source.path());
        stored.appearance.scale = 120;
        stored.ai.generation_preference = "保留事实".into();
        stored.summary.output_directory = "归档/总结".into();
        stored.database.default_format = Format::Txt;
        stored.database.workspace_id = uuid::Uuid::new_v4().to_string();
        stored.ui = Some(serde_json::from_value(serde_json::json!({
            "skin": "default",
            "layout": { "type": "leaf", "id": "summary" }
        })).unwrap());
        let source_path = source.path().join(settings::FILE_NAME);
        settings::save(&source_path, &stored).unwrap();
        let original = fs::read(&source_path).unwrap();
        let mut workspace = Workspace::open(target.path().to_str().unwrap()).unwrap();
        workspace.create_with_content("20261020", Format::Md, "目标原有日报").unwrap();

        let saved = sync_workspace_settings_at(&mut workspace, stored.clone()).unwrap();
        stored.database.workspace_id.clear();
        stored.ui = Some(ui::normalize(stored.ui.unwrap_or_default()));
        assert_eq!(serde_json::to_value(saved).unwrap(), serde_json::to_value(stored).unwrap());
        assert_eq!(fs::read(source_path).unwrap(), original);
        assert_eq!(workspace.list().unwrap().len(), 1);
        assert_eq!(workspace.read("20261020", Format::Md).unwrap().content, "目标原有日报");
        assert!(!target.path().join("2026/20261021.md").exists());
    }

    #[test]
    fn workspace_sync_keeps_an_existing_target_database_identity_and_records() {
        let target = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(target.path().to_str().unwrap()).unwrap();
        let mut original = settings::StoredSettings::default();
        original.database.enabled = true;
        let original = save_workspace_settings_at(&mut workspace, target.path().to_str().unwrap(), original).unwrap();
        workspace.create_with_content("20261020", Format::Md, "目标数据库日报").unwrap();
        let mut imported = original.clone();
        imported.database.workspace_id = uuid::Uuid::new_v4().to_string();
        imported.appearance.scale = 110;
        let saved = sync_workspace_settings_at(&mut workspace, imported).unwrap();

        assert_eq!(saved.database.workspace_id, original.database.workspace_id);
        assert_eq!(workspace.read("20261020", Format::Md).unwrap().content, "目标数据库日报");
        assert_eq!(saved.appearance.scale, 110);
    }

    #[test]
    fn workspace_sync_generates_a_fresh_database_identity_for_a_new_target() {
        let target = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(target.path().to_str().unwrap()).unwrap();
        workspace.create_with_content("20261020", Format::Md, "只备份目标自己的日报").unwrap();
        let mut imported = settings::StoredSettings::default();
        imported.database.enabled = true;
        imported.database.workspace_id = uuid::Uuid::new_v4().to_string();
        let source_id = imported.database.workspace_id.clone();
        let saved = sync_workspace_settings_at(&mut workspace, imported).unwrap();

        database::validate_workspace_id(&saved.database.workspace_id).unwrap();
        assert_ne!(saved.database.workspace_id, source_id);
        let connection = database::run_blocking(|| database::Database::connect(target.path(), &saved.database, &saved.database.workspace_id)).unwrap();
        let records = database::run_blocking(|| connection.list()).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].content, "只备份目标自己的日报");
        assert!(saved.ui.is_some());
    }

    #[test]
    fn workspace_sync_validation_failure_preserves_target_settings_and_reports() {
        let target = tempfile::tempdir().unwrap();
        let path = target.path().join(settings::FILE_NAME);
        let mut original = settings::StoredSettings::default();
        original.appearance.scale = 90;
        settings::save(&path, &original).unwrap();
        let bytes = fs::read(&path).unwrap();
        let mut workspace = Workspace::open(target.path().to_str().unwrap()).unwrap();
        workspace.create_with_content("20261020", Format::Md, "原有日报").unwrap();
        let mut imported = settings::StoredSettings::default();
        imported.appearance.scale = 999;

        assert!(sync_workspace_settings_at(&mut workspace, imported).is_err());
        assert_eq!(fs::read(path).unwrap(), bytes);
        assert_eq!(workspace.read("20261020", Format::Md).unwrap().content, "原有日报");
        assert_eq!(workspace.database_settings(), &original.database);
    }

    fn configured_settings(root: &std::path::Path) -> settings::StoredSettings {
        let template = root.join("weekly.xlsx");
        fs::write(&template, "template parsed only during export").unwrap();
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
    fn unified_file_settings_require_confirmation_and_preserve_old_names_when_declined() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("2026")).unwrap();
        fs::write(root.path().join("2026/20261031.md"), "original content").unwrap();
        let path = root.path().join(settings::FILE_NAME);
        settings::save(&path, &settings::StoredSettings::default()).unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        let old = file_rules::Settings::default();
        let mut files = old.clone();
        files.journal.directory = "日报".into();
        files.journal.filename_template = "工作_{date}".into();
        files.summary.directory = "总结".into();
        let mut proposed = settings::StoredSettings::default();
        proposed.files = Some(files.clone());
        assert!(save_workspace_settings_at(&mut workspace, root.path().to_str().unwrap(), proposed.clone()).err().unwrap().contains("确认"));
        assert!(root.path().join("2026/20261031.md").is_file());
        let plan = file_migration::preview(workspace.root(), &old, &files).unwrap();
        let decision = file_migration::Confirmation { token: plan.token, rename_existing: Default::default() };
        let saved = save_workspace_settings_confirmed(&mut workspace, root.path().to_str().unwrap(), proposed, Some(&decision), true).unwrap();
        assert_eq!(saved.summary.output_directory, "总结");
        assert_eq!(workspace.file_settings(), &files);
        assert_eq!(workspace.read("20261031", Format::Md).unwrap().filename, "20261031.md");
        assert!(root.path().join("日报/2026/20261031.md").is_file());
        assert_eq!(workspace.create_with_content("20261101", Format::Md, "new content").unwrap().filename, "工作_20261101.md");
        let mut reopened = Workspace::open(root.path().to_str().unwrap()).unwrap();
        assert_eq!(reopened.list().unwrap().len(), 2);
        let old_document = reopened.read("20261031", Format::Md).unwrap();
        reopened.save("20261031", Format::Md, "edited", &old_document.revision).unwrap();
        assert_eq!(fs::read_to_string(root.path().join("日报/2026/20261031.md")).unwrap(), "edited");
        let mut legacy_payload = settings::load(&path).unwrap().unwrap();
        legacy_payload.files = None;
        legacy_payload.appearance.scale = 110;
        let saved = save_workspace_settings_at(&mut reopened, root.path().to_str().unwrap(), legacy_payload).unwrap();
        assert_eq!(saved.files, Some(files));
    }

    #[test]
    fn workspace_settings_save_all_sections_and_validate_excel_against_new_ai() {
        let root = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        let path = workspace.root().join(settings::FILE_NAME);
        settings::save(&path, &settings::StoredSettings::default()).unwrap();
        let mut proposed = configured_settings(root.path());
        proposed.appearance.scale = 120;
        proposed.ai.generation_preference = "简洁、突出结果".into();
        proposed.ai.summary_prompt = "按项目归类".into();
        proposed.summary.output_directory = workspace
            .root()
            .join("总结/每周")
            .to_string_lossy()
            .into_owned();

        let saved = save_workspace_settings_at(
            &mut workspace,
            root.path().to_str().unwrap(),
            proposed,
        )
        .unwrap();

        assert_eq!(saved.appearance.scale, 120);
        assert_eq!(saved.ai.generation_preference, "简洁、突出结果");
        assert_eq!(saved.ai.summary_prompt, "按项目归类");
        assert!(saved.excel.enabled);
        assert_eq!(saved.summary.output_directory, "总结/每周");
        let restored = settings::load(&path).unwrap().unwrap();
        assert_eq!(
            serde_json::to_value(saved).unwrap(),
            serde_json::to_value(restored).unwrap()
        );
        assert!(!workspace.root().join("总结").exists());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);
    }

    #[test]
    fn any_invalid_section_leaves_every_saved_section_unchanged() {
        let root = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        let path = workspace.root().join(settings::FILE_NAME);
        let original = configured_settings(root.path());
        settings::save(&path, &original).unwrap();
        let original_bytes = fs::read(&path).unwrap();

        for invalid_section in ["appearance", "ai", "excel", "excelAi", "summary", "database", "git"] {
            let mut proposed = original.clone();
            proposed.appearance.scale = 110;
            proposed.ai.summary_prompt = "尚未保存的新提示词".into();
            proposed.summary.output_directory = "新总结目录".into();
            match invalid_section {
                "appearance" => proposed.appearance.scale = 105,
                "ai" => proposed.ai.providers[0].base_url = "invalid-url".into(),
                "excel" => proposed.excel.template_path = "/missing-template.xlsx".into(),
                "excelAi" => proposed.ai.default_provider_id = None,
                "summary" => proposed.summary.output_directory = "../outside".into(),
                "database" => { proposed.database.enabled = true; proposed.database.sqlite_path = "../outside.sqlite".into(); },
                "git" => proposed.git.executable = "relative/git".into(),
                _ => unreachable!(),
            }

            assert!(
                save_workspace_settings_at(
                    &mut workspace,
                    root.path().to_str().unwrap(),
                    proposed,
                )
                .is_err(),
                "{invalid_section} must fail before any settings are saved"
            );
            assert_eq!(fs::read(&path).unwrap(), original_bytes);
            assert!(!workspace.root().join("新总结目录").exists());
            assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);
        }
    }

    #[test]
    fn workspace_settings_reject_stale_workspace_without_writing_either_workspace() {
        let current = tempfile::tempdir().unwrap();
        let previous = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(current.path().to_str().unwrap()).unwrap();
        let current_path = current.path().join(settings::FILE_NAME);
        let previous_path = previous.path().join(settings::FILE_NAME);
        settings::save(&current_path, &settings::StoredSettings::default()).unwrap();
        settings::save(&previous_path, &settings::StoredSettings::default()).unwrap();
        let current_bytes = fs::read(&current_path).unwrap();
        let previous_bytes = fs::read(&previous_path).unwrap();

        let error = save_workspace_settings_at(
            &mut workspace,
            previous.path().to_str().unwrap(),
            settings::StoredSettings::default(),
        )
        .err()
        .unwrap();

        assert!(error.contains("工作空间已切换"));
        assert_eq!(fs::read(&current_path).unwrap(), current_bytes);
        assert_eq!(fs::read(&previous_path).unwrap(), previous_bytes);
        assert_eq!(fs::read_dir(current.path()).unwrap().count(), 1);
        assert_eq!(fs::read_dir(previous.path()).unwrap().count(), 1);
    }

    #[test]
    fn workspace_settings_do_not_silently_replace_a_damaged_existing_file() {
        let root = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        let path = workspace.root().join(settings::FILE_NAME);
        fs::write(&path, "{ broken configuration").unwrap();

        assert!(save_workspace_settings_at(
            &mut workspace,
            root.path().to_str().unwrap(),
            settings::StoredSettings::default(),
        )
        .is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "{ broken configuration");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }

    #[test]
    fn unified_settings_save_backfills_sqlite_and_persists_its_generated_identity() {
        let root = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        workspace.create_with_content("20261022", Format::Md, "需要备份的日报").unwrap();
        let mut proposed = settings::StoredSettings::default();
        proposed.database.enabled = true;
        let saved = save_workspace_settings_at(&mut workspace, root.path().to_str().unwrap(), proposed).unwrap();
        database::validate_workspace_id(&saved.database.workspace_id).unwrap();
        assert!(root.path().join("workreport.sqlite").is_file());
        let restored = settings::load(&root.path().join(settings::FILE_NAME)).unwrap().unwrap();
        assert_eq!(restored.database, saved.database);
        assert_eq!(workspace.database_settings(), &saved.database);
        let connection = database::run_blocking(|| database::Database::connect(root.path(), &saved.database, &saved.database.workspace_id)).unwrap();
        let records = database::run_blocking(|| connection.list()).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].content, "需要备份的日报");
    }

    #[test]
    fn unified_settings_reject_external_database_redirection_before_copying_or_overwriting() {
        let root = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        let mut externally_changed = settings::StoredSettings::default();
        externally_changed.database.sqlite_path = "external.sqlite".into();
        let path = root.path().join(settings::FILE_NAME);
        settings::save(&path, &externally_changed).unwrap();
        let original = fs::read(&path).unwrap();
        let error = save_workspace_settings_at(&mut workspace, root.path().to_str().unwrap(), settings::StoredSettings::default()).err().unwrap();
        assert!(error.contains("外部修改"));
        assert_eq!(fs::read(&path).unwrap(), original);
        assert!(!root.path().join("external.sqlite").exists());
        assert!(!root.path().join("workreport.sqlite").exists());
    }

    #[test]
    fn enabling_excel_requires_a_valid_default_ai() {
        let root = tempfile::tempdir().unwrap();
        let mut stored = configured_settings(root.path());
        assert!(validate_excel_settings(&stored.excel, &stored.ai).is_ok());
        stored.ai.default_provider_id = None;
        let error = validate_excel_settings(&stored.excel, &stored.ai).unwrap_err();
        assert!(error.contains("默认 AI"));
        stored.excel.enabled = false;
        stored.excel.template_path.clear();
        stored.excel.prompt.clear();
        assert!(validate_excel_settings(&stored.excel, &stored.ai).is_ok());
    }

    #[test]
    fn excel_source_reads_only_selected_reports_without_requiring_a_summary() {
        let root = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        workspace
            .create_with_content("20261020", Format::Md, "完成接口测试")
            .unwrap();
        workspace
            .create_with_content("20261021", Format::Txt, "整理周报")
            .unwrap();
        workspace
            .create_with_content("20261022", Format::Md, "未选择的机密内容")
            .unwrap();
        let snapshot = excel_snapshot(
            &mut workspace,
            configured_settings(root.path()),
            &["20261021".into(), "20261020".into(), "20261021".into()],
            root.path().to_str().unwrap(),
        )
        .unwrap();
        let content: serde_json::Value = serde_json::from_str(&snapshot.content).unwrap();
        assert_eq!(snapshot.start, "20261020");
        assert_eq!(snapshot.end, "20261021");
        assert!(content.get("summary").is_none());
        assert_eq!(
            content["selectedDates"],
            serde_json::json!(["20261020", "20261021"])
        );
        assert_eq!(content["reports"].as_array().unwrap().len(), 2);
        assert_eq!(content["reports"][0]["date"], "20261020");
        assert_eq!(content["reports"][0]["format"], "md");
        assert_eq!(content["reports"][0]["content"], "完成接口测试");
        assert_eq!(content["reports"][1]["date"], "20261021");
        assert_eq!(content["reports"][1]["format"], "txt");
        assert_eq!(content["reports"][1]["content"], "整理周报");
        assert!(!snapshot.content.contains("未选择的机密内容"));
        assert!(!snapshot.content.contains(root.path().to_str().unwrap()));
    }

    #[test]
    fn excel_keeps_empty_days_in_cross_week_ranges() {
        let root = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        workspace
            .create_with_content("20261020", Format::Md, "工作记录")
            .unwrap();
        let snapshot = excel_snapshot(
            &mut workspace,
            configured_settings(root.path()),
            &["20261020".into(), "20261026".into()],
            root.path().to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(snapshot.start, "20261020");
        assert_eq!(snapshot.end, "20261026");
        let content: serde_json::Value = serde_json::from_str(&snapshot.content).unwrap();
        assert_eq!(content["selectedDates"], serde_json::json!(["20261020", "20261026"]));
        assert_eq!(content["reports"].as_array().unwrap().len(), 1);
        let error = excel_snapshot(
            &mut workspace,
            configured_settings(root.path()),
            &["20261023".into()],
            root.path().to_str().unwrap(),
        )
        .err()
        .unwrap();
        assert!(error.contains("没有可输出"));
    }

    #[test]
    fn excel_requires_nonempty_bounded_selected_reports() {
        let root = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        workspace
            .create_with_content("20261020", Format::Md, " \n\t")
            .unwrap();
        let error = excel_snapshot(
            &mut workspace,
            configured_settings(root.path()),
            &["20261020".into()],
            root.path().to_str().unwrap(),
        )
        .err()
        .unwrap();
        assert!(error.contains("没有可输出"));
        workspace
            .create_with_content("20261021", Format::Md, &"字".repeat(166_667))
            .unwrap();
        let error = excel_snapshot(
            &mut workspace,
            configured_settings(root.path()),
            &["20261021".into()],
            root.path().to_str().unwrap(),
        )
        .err()
        .unwrap();
        assert!(error.contains("500 KB"));
    }

    #[test]
    fn excel_rejects_export_after_workspace_switch() {
        let root = tempfile::tempdir().unwrap();
        let previous = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        workspace
            .create_with_content("20261020", Format::Md, "新工作空间日报")
            .unwrap();
        let error = excel_snapshot(
            &mut workspace,
            configured_settings(root.path()),
            &["20261020".into()],
            previous.path().to_str().unwrap(),
        )
        .err()
        .unwrap();
        assert!(error.contains("工作空间已切换"));
        // `.history` 是历史版本目录，不计入工作空间可见条目。
        let visible = fs::read_dir(root.path())
            .unwrap()
            .filter(|entry| !entry.as_ref().unwrap().file_name().to_string_lossy().starts_with('.'))
            .count();
        assert_eq!(visible, 2);
    }

    fn prepared_preview(
        workspace: &mut Workspace,
        stored: &settings::StoredSettings,
    ) -> (excel::Runtime, excel::ExcelPreview) {
        let workspace_path = workspace.root().to_string_lossy().into_owned();
        let dates = vec!["20261019".into(), "20261020".into(), "20261021".into()];
        let snapshot = excel_snapshot(workspace, stored.clone(), &dates, &workspace_path).unwrap();
        let template = excel::read_template(std::path::Path::new(&stored.excel.template_path)).unwrap();
        let provenance = excel::Provenance {
            file_rule: snapshot.file_rule,
            workspace_path, dates,
            prompt: None,
            provider_id: None,
            template_path: None,
            settings: stored.excel.clone(), source_revision: snapshot.source_revision,
            template_fingerprint: template.fingerprint().into(),
        };
        let pending = excel::prepare(template,
            &serde_json::json!({"cells":[{"sheet":"Sheet1","cell":"B2","value":"用户确认的内容"}]}).to_string(),
            provenance, snapshot.start, snapshot.end, tokio_util::sync::CancellationToken::new()).unwrap();
        let runtime = excel::Runtime::default();
        let preview = runtime.insert(pending).unwrap();
        (runtime, preview)
    }

    #[test]
    fn temporary_excel_prompt_is_request_scoped_and_does_not_invalidate_export_confirmation() {
        let root = tempfile::tempdir().unwrap();
        let (mut workspace, stored) = preview_fixture(root.path());
        let workspace_path = workspace.root().to_string_lossy().into_owned();
        let settings_path = root.path().join(settings::FILE_NAME);
        let saved_bytes = fs::read(&settings_path).unwrap();
        let dates = vec!["20261020".into()];
        let (snapshot, saved_settings) = excel_request_snapshot(
            &mut workspace,
            stored.clone(),
            &dates,
            &workspace_path,
            Some("仅本次按项目分类提炼".into()),
        ).unwrap();
        assert_eq!(snapshot.settings.prompt, "仅本次按项目分类提炼");
        assert_eq!(saved_settings, stored.excel);
        let template = excel::read_template(std::path::Path::new(&snapshot.settings.template_path)).unwrap();
        let provenance = excel::Provenance {
            file_rule: snapshot.file_rule,
            workspace_path: workspace_path.clone(), dates: dates.clone(), settings: saved_settings,
            prompt: Some(snapshot.settings.prompt),
            provider_id: None,
            template_path: None,
            source_revision: snapshot.source_revision,
            template_fingerprint: template.fingerprint().into(),
        };
        assert!(validate_excel_confirmation(&mut workspace, stored.clone(), &workspace_path, &provenance).is_ok());
        let mut changed = stored.clone();
        changed.excel.prompt = "外部修改了设置".into();
        assert!(validate_excel_confirmation(&mut workspace, changed, &workspace_path, &provenance).unwrap_err().contains("设置已修改"));
        let pending = excel::prepare(template,
            &serde_json::json!({"cells":[{"sheet":"Sheet1","cell":"B2","value":"临时规则生成的内容"}]}).to_string(),
            provenance, snapshot.start, snapshot.end, tokio_util::sync::CancellationToken::new()).unwrap();
        let runtime = excel::Runtime::default();
        let preview = runtime.insert(pending).unwrap();
        let exported = runtime.confirm(&preview.id, |provenance| {
            validate_excel_confirmation(&mut workspace, stored.clone(), &workspace_path, provenance)
        }).unwrap();
        assert!(std::path::Path::new(&exported.path).is_file());
        assert_eq!(fs::read(&settings_path).unwrap(), saved_bytes);
        let (next, _) = excel_request_snapshot(&mut workspace, stored.clone(), &dates, &workspace_path, None).unwrap();
        assert_eq!(next.settings.prompt, stored.excel.prompt);
    }

    #[test]
    fn request_scoped_ai_provider_and_template_overrides_do_not_mutate_saved_settings() {
        let root = tempfile::tempdir().unwrap();
        let (mut workspace, mut stored) = preview_fixture(root.path());
        stored.ai.providers.push(ai::Provider {
            id: "alt".into(),
            name: "备用 AI".into(),
            kind: ai::ProviderKind::Http,
            executable: String::new(),
            api_key: "sk-alt".into(),
            model: "gpt-4.1-mini".into(),
            base_url: "https://api.openai.com/v1".into(),
        });
        let alt_template = root.path().join("alt-template.xlsx");
        umya_spreadsheet::writer::xlsx::write(&umya_spreadsheet::new_file(), &alt_template).unwrap();
        settings::save(&root.path().join(settings::FILE_NAME), &stored).unwrap();
        let workspace_path = workspace.root().to_string_lossy().into_owned();
        let dates = vec!["20261020".into()];
        let alt_template_str = alt_template.to_string_lossy().into_owned();
        let (snapshot, saved_settings) = excel_request_snapshot_with_overrides(
            &mut workspace,
            stored.clone(),
            &dates,
            &workspace_path,
            None,
            Some("alt"),
            Some(&alt_template_str),
        )
        .unwrap();
        assert_eq!(snapshot.provider.id, "alt");
        assert_eq!(snapshot.settings.template_path, alt_template_str);
        assert_eq!(saved_settings.template_path, stored.excel.template_path);
        let template = excel::read_template(std::path::Path::new(&alt_template_str)).unwrap();
        let provenance = excel::Provenance {
            file_rule: snapshot.file_rule,
            workspace_path: workspace_path.clone(),
            dates: dates.clone(),
            settings: saved_settings,
            prompt: Some(snapshot.settings.prompt),
            provider_id: Some("alt".into()),
            template_path: Some(alt_template_str.clone()),
            source_revision: snapshot.source_revision,
            template_fingerprint: template.fingerprint().into(),
        };
        assert!(validate_excel_confirmation(&mut workspace, stored.clone(), &workspace_path, &provenance).is_ok());
        let pending = excel::prepare(
            template,
            &serde_json::json!({"cells":[{"sheet":"Sheet1","cell":"B2","value":"覆盖模板确认内容"}]}).to_string(),
            provenance,
            snapshot.start,
            snapshot.end,
            tokio_util::sync::CancellationToken::new(),
        )
        .unwrap();
        let runtime = excel::Runtime::default();
        let preview = runtime.insert(pending).unwrap();
        let exported = runtime
            .confirm(&preview.id, |provenance| {
                validate_excel_confirmation(&mut workspace, stored.clone(), &workspace_path, provenance)
            })
            .unwrap();
        assert!(std::path::Path::new(&exported.path).is_file());
    }

    #[test]
    fn temporary_excel_prompts_are_validated_without_saving_them() {
        let root = tempfile::tempdir().unwrap();
        let (mut workspace, stored) = preview_fixture(root.path());
        let path = workspace.root().to_string_lossy().into_owned();
        let settings_path = root.path().join(settings::FILE_NAME);
        let saved_bytes = fs::read(&settings_path).unwrap();
        for prompt in [" ".into(), "字".repeat(6001)] {
            assert!(excel_request_snapshot(&mut workspace, stored.clone(), &["20261020".into()], &path, Some(prompt)).is_err());
        }
        assert_eq!(fs::read(settings_path).unwrap(), saved_bytes);
    }

    #[test]
    fn content_generation_uses_its_own_request_prompt_without_parsing_the_template() {
        let root = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        workspace.create_with_content("20261020", Format::Md, "日报原文").unwrap();
        // configured_settings deliberately writes a non-workbook template. Step one
        // must still be usable because only the filling pass parses the workbook.
        let stored = configured_settings(root.path());
        let original = stored.excel.clone();
        let snapshot = excel_content_snapshot(
            &mut workspace, stored, &["20261020".into()], root.path().to_str().unwrap(),
            Some("先按项目归类，供用户核对".into()),
        ).unwrap();
        assert_eq!(snapshot.settings.content_prompt, "先按项目归类，供用户核对");
        assert_eq!(snapshot.settings.prompt, original.prompt);
        assert!(snapshot.content.contains("日报原文"));
        assert_eq!(original.content_prompt, excel::DEFAULT_CONTENT_PROMPT);
    }

    #[test]
    fn workbook_filling_payload_contains_only_reviewed_text_and_date_context() {
        let dates = vec!["20261021".into(), "20261020".into(), "20261021".into()];
        let payload: serde_json::Value = serde_json::from_str(
            &excel_confirmed_content(&dates, "用户修改并确认的成果\n保留这行").unwrap(),
        ).unwrap();
        assert_eq!(payload["confirmedContent"], "用户修改并确认的成果\n保留这行");
        assert_eq!(payload["selectedDates"], serde_json::json!(["20261020", "20261021"]));
        assert_eq!(payload["start"], "20261020");
        assert_eq!(payload["end"], "20261021");
        assert!(payload.get("reports").is_none());
        assert!(excel_confirmed_content(&dates, " \n ").is_err());
        assert!(excel_confirmed_content(&dates, &"x".repeat(500_001)).is_err());
        assert!(excel_confirmed_content(&["not-a-date".into()], "已确认").is_err());
    }

    fn preview_fixture(root: &std::path::Path) -> (Workspace, settings::StoredSettings) {
        let mut workspace = Workspace::open(root.to_str().unwrap()).unwrap();
        workspace.create_with_content("20261020", Format::Md, "生成时的日报正文").unwrap();
        workspace.create_with_content("20261021", Format::Txt, " ").unwrap();
        let stored = configured_settings(root);
        let output = root.join("excel");
        fs::create_dir(&output).unwrap();
        umya_spreadsheet::writer::xlsx::write(&umya_spreadsheet::new_file(), std::path::Path::new(&stored.excel.template_path)).unwrap();
        settings::save(&root.join(settings::FILE_NAME), &stored).unwrap();
        (workspace, stored)
    }

    #[test]
    fn excel_confirmation_revalidates_selected_sources_settings_template_and_active_workspace_before_writing() {
        for mutation in ["settings", "source", "empty-source", "missing-source", "template", "workspace"] {
            let root = tempfile::tempdir().unwrap();
            let switched = tempfile::tempdir().unwrap();
            let (mut workspace, mut stored) = preview_fixture(root.path());
            let (runtime, preview) = prepared_preview(&mut workspace, &stored);
            let workspace_path = workspace.root().to_string_lossy().into_owned();
            let output = root.path().join("excel");
            assert_eq!(fs::read_dir(&output).unwrap().count(), 0);
            match mutation {
                "settings" => {
                    stored.excel.prompt.push_str("修改后的提示词");
                    settings::save(&root.path().join(settings::FILE_NAME), &stored).unwrap();
                }
                "source" | "empty-source" => {
                    let (date, format, content) = if mutation == "source" { ("20261020", Format::Md, "修改后的正文") }
                        else { ("20261021", Format::Txt, "  ") };
                    let document = workspace.read(date, format).unwrap();
                    workspace.save(date, format, content, &document.revision).unwrap();
                }
                "missing-source" => { workspace.create_with_content("20261019", Format::Md, "新建选中日报").unwrap(); }
                "template" => {
                    let mut replacement = umya_spreadsheet::new_file();
                    replacement.sheet_by_name_mut("Sheet1").unwrap().cell_mut("A1").set_value_string("模板已修改");
                    umya_spreadsheet::writer::xlsx::write(&replacement, std::path::Path::new(&stored.excel.template_path)).unwrap();
                }
                "workspace" => { workspace = Workspace::open(switched.path().to_str().unwrap()).unwrap(); }
                _ => unreachable!(),
            }
            let current = settings::load(&root.path().join(settings::FILE_NAME)).unwrap().unwrap();
            let error = runtime.confirm(&preview.id, |provenance| {
                validate_excel_confirmation(&mut workspace, current, &workspace_path, provenance)
            }).unwrap_err();
            assert!(error.contains("重新生成"), "{mutation}: {error}");
            let expected = match mutation { "settings" => "设置", "template" => "模板", "workspace" => "工作空间", _ => "日报" };
            assert!(error.contains(expected), "{mutation}: {error}");
            assert_eq!(fs::read_dir(&output).unwrap().count(), 0, "{mutation}");
            assert!(runtime.confirm(&preview.id, |_| Ok(())).is_err(), "stale token must be discarded: {mutation}");
        }
    }

    #[test]
    fn excel_confirmation_keeps_approved_plan_when_only_unselected_reports_change() {
        let root = tempfile::tempdir().unwrap();
        let (mut workspace, stored) = preview_fixture(root.path());
        let (runtime, preview) = prepared_preview(&mut workspace, &stored);
        workspace.create_with_content("20261022", Format::Md, "未选中的新增日报").unwrap();
        let workspace_path = workspace.root().to_string_lossy().into_owned();
        let result = runtime.confirm(&preview.id, |provenance| {
            validate_excel_confirmation(&mut workspace, stored, &workspace_path, provenance)
        }).unwrap();
        assert_eq!(fs::read_dir(root.path().join("excel")).unwrap().count(), 1);
        assert!(std::path::Path::new(&result.path).is_file());
        assert_eq!(result.cells, 1);
    }

    #[test]
    fn unified_settings_save_without_ui_keeps_the_saved_layout() {
        let root = tempfile::tempdir().unwrap();
        let mut workspace = Workspace::open(root.path().to_str().unwrap()).unwrap();
        let path = workspace.root().join(settings::FILE_NAME);
        let layout = ui::normalize(ui::Preferences {
            columns: 1,
            modules: vec![ui::Placement { id: "editor".into() }, ui::Placement { id: "calendar".into() }],
            ..ui::Preferences::default()
        });
        settings::save(
            &path,
            &settings::StoredSettings {
                ui: Some(layout.clone()),
                ..settings::StoredSettings::default()
            },
        )
        .unwrap();

        // 设置页提交的统一设置载荷没有 ui 字段，反序列化后为 None；保存时必须沿用磁盘上的布局。
        let payload: settings::StoredSettings = serde_json::from_value(serde_json::json!({})).unwrap();
        assert!(payload.ui.is_none());
        let saved =
            save_workspace_settings_at(&mut workspace, root.path().to_str().unwrap(), payload).unwrap();
        assert_eq!(saved.ui, Some(layout.clone()));

        let restored = settings::load(&path).unwrap().unwrap();
        let ui = restored.ui.expect("保存统一设置不应清空已有布局");
        assert_eq!(ui, layout);
        assert_eq!(ui.columns, 1);
        assert_eq!(
            ui.modules.iter().map(|module| module.id.as_str()).collect::<Vec<_>>(),
            vec!["editor", "calendar"]
        );
    }

}
