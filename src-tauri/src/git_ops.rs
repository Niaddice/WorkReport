//! Extended asynchronous Git operations for the OpenIDEA-style Git workbench.
use crate::git::Settings;
use crate::git_client::{
    args, checked, command, files, has_head, local_branch, read, resolve, root, tracking_target,
    upstream, utf8, valid_stash, validate_path, validate_reference, DIFF_LIMIT,
};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path};
use tokio::io::AsyncReadExt;

const DEFAULT_LOG_LIMIT: usize = 100;
const MAX_LOG_LIMIT: usize = 500;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusEntry {
    pub path: String,
    pub original_path: Option<String>,
    pub status: String,
    pub additions: usize,
    pub deletions: usize,
    pub binary: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusResult {
    pub root: String,
    pub branch: String,
    pub detached: bool,
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub remotes: Vec<String>,
    pub staged: Vec<GitStatusEntry>,
    pub unstaged: Vec<GitStatusEntry>,
    pub untracked: Vec<GitStatusEntry>,
    pub conflicted: Vec<GitStatusEntry>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffLineItem {
    pub kind: String,
    pub old_line: Option<usize>,
    pub new_line: Option<usize>,
    pub content: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub header: String,
    pub old_start: usize,
    pub old_lines: usize,
    pub new_start: usize,
    pub new_lines: usize,
    pub patch: String,
    pub lines: Vec<DiffLineItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiffPayload {
    pub path: String,
    pub staged: bool,
    pub commit: String,
    pub is_binary: bool,
    pub truncated: bool,
    pub raw_diff: String,
    pub original_content: String,
    pub modified_content: String,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub hash: String,
    pub output: String,
    pub pushed: bool,
    pub push_error: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitLogQuery {
    pub branch: Option<String>,
    pub author: Option<String>,
    pub query: Option<String>,
    pub path: Option<String>,
    pub since: Option<String>,
    pub until: Option<String>,
    #[serde(default)]
    pub skip: usize,
    pub limit: Option<usize>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitRefDecoration {
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLogCommit {
    pub hash: String,
    pub short_hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    pub timestamp: i64,
    pub committed_at: String,
    pub subject: String,
    pub body: String,
    pub raw_refs: String,
    pub refs: Vec<GitRefDecoration>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLogPage {
    pub commits: Vec<GitLogCommit>,
    pub has_more: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDetailFile {
    pub path: String,
    pub original_path: Option<String>,
    pub status: String,
    pub additions: usize,
    pub deletions: usize,
    pub binary: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDetail {
    pub hash: String,
    pub short_hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    pub timestamp: i64,
    pub committed_at: String,
    pub subject: String,
    pub body: String,
    pub raw_refs: String,
    pub refs: Vec<GitRefDecoration>,
    pub files: Vec<GitCommitDetailFile>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchItem {
    pub name: String,
    pub remote: bool,
    pub current: bool,
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub last_commit_hash: String,
    pub last_commit_subject: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchesResult {
    pub current: String,
    pub detached: bool,
    pub branches: Vec<GitBranchItem>,
    pub tags: Vec<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStashEntry {
    pub reference: String,
    pub index: usize,
    pub branch: String,
    pub message: String,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Default)]
struct Numstat {
    additions: usize,
    deletions: usize,
    binary: bool,
}

fn parse_numstat_z(bytes: &[u8]) -> HashMap<String, Numstat> {
    let text = String::from_utf8_lossy(bytes);
    let mut map = HashMap::new();
    let mut tokens = text.split('\0');
    while let Some(entry) = tokens.next() {
        if entry.is_empty() {
            continue;
        }
        let mut parts = entry.splitn(3, '\t');
        let Some(add_str) = parts.next() else {
            continue;
        };
        let Some(del_str) = parts.next() else {
            continue;
        };
        let Some(path_part) = parts.next() else {
            continue;
        };
        let stat = if add_str == "-" || del_str == "-" {
            Numstat {
                additions: 0,
                deletions: 0,
                binary: true,
            }
        } else {
            Numstat {
                additions: add_str.parse().unwrap_or(0),
                deletions: del_str.parse().unwrap_or(0),
                binary: false,
            }
        };
        let target_path = if path_part.is_empty() {
            // Rename/copy format in -z numstat: `add\tdel\t\0old_path\0new_path\0`
            let _old = tokens.next();
            let Some(new_path) = tokens.next() else {
                continue;
            };
            new_path.to_string()
        } else {
            path_part.to_string()
        };
        map.insert(target_path, stat);
    }
    map
}

async fn count_untracked_stat(root: &Path, path: &str) -> Numstat {
    let Ok(resolved) = std::fs::canonicalize(root.join(path)) else {
        return Numstat::default();
    };
    if !resolved.starts_with(root) || !resolved.is_file() {
        return Numstat::default();
    }
    let Ok(file) = tokio::fs::File::open(resolved).await else {
        return Numstat::default();
    };
    let mut bytes = Vec::new();
    if file
        .take((DIFF_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .is_err()
    {
        return Numstat::default();
    }
    if bytes.contains(&0) {
        return Numstat {
            additions: 0,
            deletions: 0,
            binary: true,
        };
    }
    let additions = String::from_utf8_lossy(&bytes).lines().count();
    Numstat {
        additions,
        deletions: 0,
        binary: false,
    }
}

pub async fn get_git_status(settings: &Settings, id: &str) -> Result<GitStatusResult, String> {
    let root = root(settings, id).await?;
    let head = command(
        settings,
        &root,
        &args(&["symbolic-ref", "--short", "--quiet", "HEAD"]),
    )
    .await?;
    let detached = !head.status.success();
    let branch = if detached {
        if has_head(settings, &root).await? {
            utf8(read(settings, &root, &["rev-parse", "--short", "HEAD"]).await?)?
                .trim()
                .into()
        } else {
            "HEAD".into()
        }
    } else {
        utf8(head.stdout)?.trim().into()
    };

    let upstream_branch = upstream(settings, &root).await?;
    let (ahead, behind) = if upstream_branch.is_some() {
        let counts = utf8(
            read(
                settings,
                &root,
                &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
            )
            .await?,
        )?;
        let mut iter = counts
            .split_whitespace()
            .map(|value| value.parse::<usize>().unwrap_or(0));
        (iter.next().unwrap_or(0), iter.next().unwrap_or(0))
    } else {
        (0, 0)
    };

    let remotes = utf8(read(settings, &root, &["remote"]).await?)?
        .lines()
        .map(String::from)
        .collect();

    let statuses = files(settings, &root).await?;
    let staged_stats = if statuses.iter().any(|f| {
        !f.conflicted && !matches!(f.index_status.as_str(), " " | "?" | "!")
    }) {
        let out = checked(
            command(
                settings,
                &root,
                &args(&[
                    "diff",
                    "--cached",
                    "--numstat",
                    "-z",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--",
                ]),
            )
            .await?,
        )?;
        parse_numstat_z(&out)
    } else {
        HashMap::new()
    };

    let unstaged_stats = if statuses.iter().any(|f| {
        !f.conflicted && !matches!(f.worktree_status.as_str(), " " | "?" | "!")
    }) {
        let out = checked(
            command(
                settings,
                &root,
                &args(&[
                    "diff",
                    "--numstat",
                    "-z",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--",
                ]),
            )
            .await?,
        )?;
        parse_numstat_z(&out)
    } else {
        HashMap::new()
    };

    let mut staged = Vec::new();
    let mut unstaged = Vec::new();
    let mut untracked = Vec::new();
    let mut conflicted = Vec::new();

    for file in statuses {
        if file.conflicted {
            conflicted.push(GitStatusEntry {
                path: file.path,
                original_path: file.original_path,
                status: "U".into(),
                additions: 0,
                deletions: 0,
                binary: false,
            });
            continue;
        }
        if file.index_status == "?" && file.worktree_status == "?" {
            let stat = count_untracked_stat(&root, &file.path).await;
            untracked.push(GitStatusEntry {
                path: file.path,
                original_path: file.original_path,
                status: "?".into(),
                additions: stat.additions,
                deletions: 0,
                binary: stat.binary,
            });
            continue;
        }
        if !matches!(file.index_status.as_str(), " " | "?" | "!") {
            let stat = staged_stats.get(&file.path).cloned().unwrap_or_default();
            staged.push(GitStatusEntry {
                path: file.path.clone(),
                original_path: file.original_path.clone(),
                status: file.index_status.clone(),
                additions: stat.additions,
                deletions: stat.deletions,
                binary: stat.binary,
            });
        }
        if !matches!(file.worktree_status.as_str(), " " | "?" | "!") {
            let stat = unstaged_stats.get(&file.path).cloned().unwrap_or_default();
            unstaged.push(GitStatusEntry {
                path: file.path,
                original_path: file.original_path,
                status: file.worktree_status,
                additions: stat.additions,
                deletions: stat.deletions,
                binary: stat.binary,
            });
        }
    }

    Ok(GitStatusResult {
        root: root.to_string_lossy().into(),
        branch,
        detached,
        upstream: upstream_branch,
        ahead,
        behind,
        remotes,
        staged,
        unstaged,
        untracked,
        conflicted,
    })
}

pub async fn stage_files(
    settings: &Settings,
    id: &str,
    paths: Vec<String>,
) -> Result<String, String> {
    crate::git_client::action(
        settings,
        id,
        crate::git_client::Action {
            operation: "stage".into(),
            paths,
            message: String::new(),
            reference: String::new(),
            patch: String::new(),
        },
    )
    .await
}

pub async fn unstage_files(
    settings: &Settings,
    id: &str,
    paths: Vec<String>,
) -> Result<String, String> {
    crate::git_client::action(
        settings,
        id,
        crate::git_client::Action {
            operation: "unstage".into(),
            paths,
            message: String::new(),
            reference: String::new(),
            patch: String::new(),
        },
    )
    .await
}

pub async fn rollback_files(
    settings: &Settings,
    id: &str,
    paths: Vec<String>,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    if paths.is_empty() {
        return Err("请先选择要还原的文件".into());
    }
    for path in &paths {
        validate_path(path)?;
    }
    let statuses = files(settings, &root).await?;
    let mut worktree_paths = Vec::new();
    let mut staged_reset_paths = Vec::new();
    let mut staged_untrack_paths = Vec::new();

    for path in &paths {
        let file = statuses
            .iter()
            .find(|item| item.path == *path)
            .ok_or("所选文件状态已变化，请刷新后重试")?;
        if file.conflicted {
            return Err("冲突文件请先手动解决后再还原".into());
        }
        if file.index_status == "?" {
            return Err("未跟踪的新文件不支持直接还原".into());
        }
        if !matches!(file.worktree_status.as_str(), " " | "?" | "!") {
            worktree_paths.push(path.clone());
        } else if file.index_status == "A" {
            staged_untrack_paths.push(path.clone());
        } else {
            staged_reset_paths.push(path.clone());
        }
    }

    if !worktree_paths.is_empty() {
        let mut cmd = args(&["restore", "--worktree", "--"]);
        cmd.extend(worktree_paths);
        checked(command(settings, &root, &cmd).await?)?;
    }
    if !staged_reset_paths.is_empty() {
        if has_head(settings, &root).await? {
            let mut cmd = args(&["restore", "--source=HEAD", "--staged", "--worktree", "--"]);
            cmd.extend(staged_reset_paths);
            checked(command(settings, &root, &cmd).await?)?;
        } else {
            let mut cmd = args(&["rm", "--cached", "--force", "--quiet", "--ignore-unmatch", "--"]);
            cmd.extend(staged_reset_paths);
            checked(command(settings, &root, &cmd).await?)?;
        }
    }
    if !staged_untrack_paths.is_empty() {
        let mut cmd = args(&["rm", "--cached", "--force", "--quiet", "--ignore-unmatch", "--"]);
        cmd.extend(staged_untrack_paths);
        checked(command(settings, &root, &cmd).await?)?;
    }

    Ok("已还原所选文件更改".into())
}

async fn read_git_blob_bytes(
    settings: &Settings,
    root: &Path,
    spec: &str,
) -> Result<(Vec<u8>, bool), String> {
    let output = command(settings, root, &args(&["show", spec])).await?;
    if !output.status.success() {
        return Ok((Vec::new(), false));
    }
    let truncated = output.stdout.len() > DIFF_LIMIT;
    let slice = &output.stdout[..output.stdout.len().min(DIFF_LIMIT)];
    Ok((slice.to_vec(), truncated))
}

async fn read_worktree_bytes(root: &Path, path: &str) -> (Vec<u8>, bool) {
    let Ok(resolved) = std::fs::canonicalize(root.join(path)) else {
        return (Vec::new(), false);
    };
    if !resolved.starts_with(root) || !resolved.is_file() {
        return (Vec::new(), false);
    }
    let Ok(file) = tokio::fs::File::open(resolved).await else {
        return (Vec::new(), false);
    };
    let mut bytes = Vec::new();
    if file
        .take((DIFF_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .is_err()
    {
        return (Vec::new(), false);
    }
    let truncated = bytes.len() > DIFF_LIMIT;
    bytes.truncate(DIFF_LIMIT);
    (bytes, truncated)
}

fn parse_hunk_header(line: &str) -> Option<(usize, usize, usize, usize)> {
    let rest = line.strip_prefix("@@ -")?;
    let (old_part, after_old) = rest.split_once(" +")?;
    let (new_part, _) = after_old.split_once(" @@")?;
    let (old_start, old_lines) = match old_part.split_once(',') {
        Some((s, l)) => (s.parse().ok()?, l.parse().ok()?),
        None => (old_part.parse().ok()?, 1),
    };
    let (new_start, new_lines) = match new_part.split_once(',') {
        Some((s, l)) => (s.parse().ok()?, l.parse().ok()?),
        None => (new_part.parse().ok()?, 1),
    };
    Some((old_start, old_lines, new_start, new_lines))
}

fn parse_hunks(raw_diff: &str) -> Vec<DiffHunk> {
    let mut hunks = Vec::new();
    let mut header_lines: Vec<&str> = Vec::new();
    let mut active_hunk: Option<DiffHunk> = None;
    let mut active_patch_lines: Vec<&str> = Vec::new();
    let mut old_cursor = 0usize;
    let mut new_cursor = 0usize;
    let mut old_remaining = 0usize;
    let mut new_remaining = 0usize;

    let finalize = |hunk: Option<DiffHunk>,
                    patch_lines: &mut Vec<&str>,
                    hdrs: &[&str],
                    out: &mut Vec<DiffHunk>| {
        if let Some(mut item) = hunk {
            if !hdrs.is_empty() && !patch_lines.is_empty() {
                item.patch = format!("{}\n{}\n", hdrs.join("\n"), patch_lines.join("\n"));
            }
            out.push(item);
        }
        patch_lines.clear();
    };

    for line in raw_diff.lines() {
        if line.starts_with("diff --git ") {
            finalize(
                active_hunk.take(),
                &mut active_patch_lines,
                &header_lines,
                &mut hunks,
            );
            header_lines = vec![line];
            continue;
        }
        if let Some((os, ol, ns, nl)) = parse_hunk_header(line) {
            finalize(
                active_hunk.take(),
                &mut active_patch_lines,
                &header_lines,
                &mut hunks,
            );
            old_cursor = os;
            old_remaining = ol;
            new_cursor = ns;
            new_remaining = nl;
            active_patch_lines.push(line);
            active_hunk = Some(DiffHunk {
                header: line.into(),
                old_start: os,
                old_lines: ol,
                new_start: ns,
                new_lines: nl,
                patch: String::new(),
                lines: Vec::new(),
            });
            continue;
        }
        if let Some(hunk) = active_hunk.as_mut() {
            active_patch_lines.push(line);
            if let Some(content) = line.strip_prefix('+') {
                let ln = if new_remaining > 0 {
                    let cur = new_cursor;
                    new_cursor += 1;
                    new_remaining -= 1;
                    Some(cur)
                } else {
                    None
                };
                hunk.lines.push(DiffLineItem {
                    kind: "add".into(),
                    old_line: None,
                    new_line: ln,
                    content: content.into(),
                });
            } else if let Some(content) = line.strip_prefix('-') {
                let ln = if old_remaining > 0 {
                    let cur = old_cursor;
                    old_cursor += 1;
                    old_remaining -= 1;
                    Some(cur)
                } else {
                    None
                };
                hunk.lines.push(DiffLineItem {
                    kind: "remove".into(),
                    old_line: ln,
                    new_line: None,
                    content: content.into(),
                });
            } else if let Some(content) = line.strip_prefix(' ') {
                let ol = if old_remaining > 0 {
                    let cur = old_cursor;
                    old_cursor += 1;
                    old_remaining -= 1;
                    Some(cur)
                } else {
                    None
                };
                let nl = if new_remaining > 0 {
                    let cur = new_cursor;
                    new_cursor += 1;
                    new_remaining -= 1;
                    Some(cur)
                } else {
                    None
                };
                hunk.lines.push(DiffLineItem {
                    kind: "context".into(),
                    old_line: ol,
                    new_line: nl,
                    content: content.into(),
                });
            }
        } else if !header_lines.is_empty() {
            header_lines.push(line);
        }
    }
    finalize(
        active_hunk.take(),
        &mut active_patch_lines,
        &header_lines,
        &mut hunks,
    );
    hunks
}

pub async fn get_file_diff(
    settings: &Settings,
    id: &str,
    path: &str,
    staged: bool,
    commit: &str,
) -> Result<FileDiffPayload, String> {
    validate_path(path)?;
    let root = root(settings, id).await?;
    let diff = crate::git_client::diff(settings, id, path, staged, commit).await?;

    let (orig_bytes, orig_trunc, mod_bytes, mod_trunc) = if !commit.is_empty() {
        let hash = resolve(settings, &root, commit).await?;
        let has_parent = command(
            settings,
            &root,
            &args(&["rev-parse", "--verify", "--quiet", &format!("{hash}^")]),
        )
        .await?
        .status
        .success();
        let (ob, ot) = if has_parent {
            read_git_blob_bytes(settings, &root, &format!("{hash}^:{path}")).await?
        } else {
            (Vec::new(), false)
        };
        let (mb, mt) = read_git_blob_bytes(settings, &root, &format!("{hash}:{path}")).await?;
        (ob, ot, mb, mt)
    } else if staged {
        let statuses = files(settings, &root).await?;
        let orig_path = statuses
            .iter()
            .find(|f| f.path == path)
            .and_then(|f| f.original_path.as_deref())
            .unwrap_or(path);
        let (ob, ot) = if has_head(settings, &root).await? {
            read_git_blob_bytes(settings, &root, &format!("HEAD:{orig_path}")).await?
        } else {
            (Vec::new(), false)
        };
        let (mb, mt) = read_git_blob_bytes(settings, &root, &format!(":{path}")).await?;
        (ob, ot, mb, mt)
    } else {
        let statuses = files(settings, &root).await?;
        let file_entry = statuses.iter().find(|f| f.path == path);
        let is_untracked = file_entry.is_some_and(|f| f.index_status == "?");
        let (ob, ot) = if is_untracked {
            (Vec::new(), false)
        } else if file_entry
            .is_some_and(|f| !matches!(f.index_status.as_str(), " " | "?" | "!"))
        {
            read_git_blob_bytes(settings, &root, &format!(":{path}")).await?
        } else if has_head(settings, &root).await? {
            read_git_blob_bytes(settings, &root, &format!("HEAD:{path}")).await?
        } else {
            (Vec::new(), false)
        };
        let (mb, mt) = read_worktree_bytes(&root, path).await;
        (ob, ot, mb, mt)
    };

    let is_binary = orig_bytes.contains(&0)
        || mod_bytes.contains(&0)
        || diff.text == "二进制文件，无法显示文本差异。";
    let (original_content, modified_content, hunks) = if is_binary {
        (String::new(), String::new(), Vec::new())
    } else {
        (
            String::from_utf8_lossy(&orig_bytes).into(),
            String::from_utf8_lossy(&mod_bytes).into(),
            parse_hunks(&diff.text),
        )
    };

    Ok(FileDiffPayload {
        path: path.into(),
        staged,
        commit: commit.into(),
        is_binary,
        truncated: diff.truncated || orig_trunc || mod_trunc,
        raw_diff: diff.text,
        original_content,
        modified_content,
        hunks,
    })
}

pub async fn apply_hunk(
    settings: &Settings,
    id: &str,
    operation: &str,
    patch: String,
) -> Result<String, String> {
    let op = match operation {
        "stage" | "stageHunk" => "stageHunk",
        "unstage" | "unstageHunk" => "unstageHunk",
        "rollback" | "discard" | "discardHunk" => "discardHunk",
        _ => return Err("不支持的代码块操作".into()),
    };
    crate::git_client::action(
        settings,
        id,
        crate::git_client::Action {
            operation: op.into(),
            paths: Vec::new(),
            message: String::new(),
            reference: String::new(),
            patch,
        },
    )
    .await
}

pub async fn commit_changes(
    settings: &Settings,
    id: &str,
    message: String,
    amend: bool,
    no_verify: bool,
    push: bool,
) -> Result<CommitResult, String> {
    let root = root(settings, id).await?;
    let head = command(settings, &root, &args(&["symbolic-ref", "--quiet", "HEAD"])).await?;
    if !head.status.success() {
        return Err("当前处于分离 HEAD 状态，请先创建或切换到本地分支，再提交".into());
    }
    if message.trim().is_empty() || message.len() > 20000 || message.contains('\0') {
        return Err("请填写有效的提交说明".into());
    }
    let statuses = files(settings, &root).await?;
    if statuses.iter().any(|file| file.conflicted) {
        return Err("请先解决冲突并暂存文件，再提交".into());
    }
    if amend {
        if !has_head(settings, &root).await? {
            return Err("当前仓库尚无提交，无法修改上一次提交".into());
        }
    } else if !statuses
        .iter()
        .any(|file| !matches!(file.index_status.as_str(), " " | "?" | "!"))
    {
        return Err("没有已暂存的修改，请先暂存文件".into());
    }

    let mut values = args(&["-c", "core.editor=true", "commit"]);
    if amend {
        values.push("--amend".into());
    }
    if no_verify {
        values.push("--no-verify".into());
    }
    values.extend(args(&["-m", &message]));
    let output = checked(command(settings, &root, &values).await?)?;
    let hash = utf8(read(settings, &root, &["rev-parse", "HEAD"]).await?)?
        .trim()
        .to_string();
    let commit_out = String::from_utf8_lossy(&output).trim().to_string();

    if push {
        match push_internal(settings, &root, false, false).await {
            Ok(push_out) => {
                let merged = [commit_out, push_out]
                    .into_iter()
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                return Ok(CommitResult {
                    hash,
                    output: merged,
                    pushed: true,
                    push_error: None,
                });
            }
            Err(err) => {
                return Ok(CommitResult {
                    hash,
                    output: commit_out,
                    pushed: false,
                    push_error: Some(err),
                });
            }
        }
    }

    Ok(CommitResult {
        hash,
        output: commit_out,
        pushed: false,
        push_error: None,
    })
}

async fn ref_sets(
    settings: &Settings,
    root: &Path,
) -> Result<(Vec<String>, Vec<String>), String> {
    let refs = utf8(
        read(
            settings,
            root,
            &[
                "for-each-ref",
                "--format=%(refname)",
                "refs/heads",
                "refs/remotes",
            ],
        )
        .await?,
    )?;
    let mut locals = Vec::new();
    let mut remotes = Vec::new();
    for line in refs.lines() {
        if let Some(name) = line.strip_prefix("refs/heads/") {
            locals.push(name.to_string());
        } else if let Some(name) = line.strip_prefix("refs/remotes/") {
            remotes.push(name.to_string());
        }
    }
    Ok((locals, remotes))
}

fn parse_ref_decorations(
    raw: &str,
    local_names: &[String],
    remote_names: &[String],
) -> Vec<GitRefDecoration> {
    if raw.trim().is_empty() {
        return Vec::new();
    }
    raw.split(',')
        .filter_map(|part| {
            let token = part.trim();
            if token.is_empty() {
                return None;
            }
            if let Some(branch) = token.strip_prefix("HEAD -> ") {
                return Some(GitRefDecoration {
                    name: branch.into(),
                    kind: "head".into(),
                });
            }
            if token == "HEAD" {
                return Some(GitRefDecoration {
                    name: "HEAD".into(),
                    kind: "head".into(),
                });
            }
            if let Some(tag) = token.strip_prefix("tag: ") {
                return Some(GitRefDecoration {
                    name: tag.into(),
                    kind: "tag".into(),
                });
            }
            let kind = if remote_names.iter().any(|r| r == token)
                || (!local_names.iter().any(|l| l == token)
                    && (token.starts_with("origin/") || token.starts_with("upstream/")))
            {
                "remote"
            } else {
                "local"
            };
            Some(GitRefDecoration {
                name: token.into(),
                kind: kind.into(),
            })
        })
        .collect()
}

pub async fn get_git_log(
    settings: &Settings,
    id: &str,
    options: GitLogQuery,
) -> Result<GitLogPage, String> {
    let limit = options.limit.unwrap_or(DEFAULT_LOG_LIMIT).clamp(1, MAX_LOG_LIMIT);
    let query = options.query.as_deref().unwrap_or("").trim();
    let author = options.author.as_deref().unwrap_or("").trim();
    let branch = options.branch.as_deref().unwrap_or("").trim();
    let path = options.path.as_deref().unwrap_or("").trim();
    let since = options.since.as_deref().unwrap_or("").trim();
    let until = options.until.as_deref().unwrap_or("").trim();

    if query.len() > 1000
        || author.len() > 500
        || since.len() > 100
        || until.len() > 100
        || query.chars().any(char::is_control)
        || author.chars().any(char::is_control)
        || since.chars().any(char::is_control)
        || until.chars().any(char::is_control)
        || options.skip > 1_000_000
    {
        return Err("提交搜索条件过长或参数无效".into());
    }
    if !path.is_empty() {
        validate_path(path)?;
    }

    let root = root(settings, id).await?;
    if branch.is_empty() && !has_head(settings, &root).await? {
        return Ok(GitLogPage {
            commits: Vec::new(),
            has_more: false,
        });
    }

    let (local_names, remote_names) = ref_sets(settings, &root).await?;

    let mut values = args(&[
        "log",
        "--no-color",
        "--no-notes",
        "--no-show-signature",
        "--encoding=UTF-8",
        "--date-order",
        "--format=%H%x00%h%x00%P%x00%an%x00%ae%x00%ct%x00%cI%x00%s%x00%b%x00%D%x00",
    ]);
    values.push(format!("--max-count={}", limit + 1));
    values.push(format!("--skip={}", options.skip));
    if !query.is_empty() || !author.is_empty() {
        values.extend(args(&["--fixed-strings", "--regexp-ignore-case"]));
    }
    if !query.is_empty() {
        values.push(format!("--grep={query}"));
    }
    if !author.is_empty() {
        values.push(format!("--author={author}"));
    }
    if !since.is_empty() {
        values.push(format!("--since={since}"));
    }
    if !until.is_empty() {
        values.push(format!("--until={until}"));
    }
    if branch == "__all__" {
        values.push("--all".into());
    } else {
        let target = if branch.is_empty() { "HEAD" } else { branch };
        values.push(resolve(settings, &root, target).await?);
    }
    values.push("--".into());
    if !path.is_empty() {
        values.push(path.into());
    }

    let text = utf8(checked(command(settings, &root, &values).await?)?)?;
    let mut fields = text.split('\0').collect::<Vec<_>>();
    if fields.last().is_some_and(|value| value.trim().is_empty()) {
        fields.pop();
    }
    if fields.len() % 10 != 0 {
        return Err("Git 提交日志格式无效".into());
    }

    let mut commits: Vec<GitLogCommit> = fields
        .chunks_exact(10)
        .map(|chunk| {
            let raw_refs = chunk[9].trim().to_string();
            GitLogCommit {
                hash: chunk[0].trim().into(),
                short_hash: chunk[1].trim().into(),
                parents: chunk[2].split_whitespace().map(String::from).collect(),
                author: chunk[3].into(),
                email: chunk[4].into(),
                timestamp: chunk[5].trim().parse::<i64>().unwrap_or(0),
                committed_at: chunk[6].trim().into(),
                subject: chunk[7].trim_end().into(),
                body: chunk[8].trim_end().into(),
                refs: parse_ref_decorations(&raw_refs, &local_names, &remote_names),
                raw_refs,
            }
        })
        .collect();

    let has_more = commits.len() > limit;
    commits.truncate(limit);
    Ok(GitLogPage { commits, has_more })
}

pub async fn get_commit_detail(
    settings: &Settings,
    id: &str,
    commit: &str,
) -> Result<GitCommitDetail, String> {
    let root = root(settings, id).await?;
    let hash = resolve(settings, &root, commit).await?;
    let (local_names, remote_names) = ref_sets(settings, &root).await?;

    let meta_raw = utf8(
        read(
            settings,
            &root,
            &[
                "show",
                "--no-patch",
                "--no-color",
                "--encoding=UTF-8",
                "--format=%H%x00%h%x00%P%x00%an%x00%ae%x00%ct%x00%cI%x00%s%x00%b%x00%D",
                &hash,
            ],
        )
        .await?,
    )?;
    let fields: Vec<&str> = meta_raw.split('\0').collect();
    if fields.len() < 10 {
        return Err("无法解析提交详情".into());
    }
    let raw_refs = fields[9].trim().to_string();

    let commit_files = crate::git_client::commit_files(settings, id, &hash).await?;
    let numstat_raw = checked(
        command(
            settings,
            &root,
            &args(&[
                "show",
                "--root",
                "--first-parent",
                "--format=",
                "--numstat",
                "-z",
                "-M",
                "--no-ext-diff",
                "--no-textconv",
                &hash,
            ]),
        )
        .await?,
    )?;
    let numstat_map = parse_numstat_z(&numstat_raw);

    let files = commit_files
        .into_iter()
        .map(|f| {
            let stat = numstat_map.get(&f.path).cloned().unwrap_or_default();
            GitCommitDetailFile {
                path: f.path,
                original_path: f.original_path,
                status: f.status,
                additions: stat.additions,
                deletions: stat.deletions,
                binary: stat.binary,
            }
        })
        .collect();

    Ok(GitCommitDetail {
        hash: fields[0].trim().into(),
        short_hash: fields[1].trim().into(),
        parents: fields[2].split_whitespace().map(String::from).collect(),
        author: fields[3].into(),
        email: fields[4].into(),
        timestamp: fields[5].trim().parse::<i64>().unwrap_or(0),
        committed_at: fields[6].trim().into(),
        subject: fields[7].trim_end().into(),
        body: fields[8].trim_end().into(),
        refs: parse_ref_decorations(&raw_refs, &local_names, &remote_names),
        raw_refs,
        files,
    })
}

fn parse_track_counts(track: &str) -> (usize, usize) {
    let mut ahead = 0;
    let mut behind = 0;
    let inner = track.trim().trim_start_matches('[').trim_end_matches(']');
    for segment in inner.split(',') {
        let seg = segment.trim();
        if let Some(n) = seg.strip_prefix("ahead ") {
            ahead = n.trim().parse().unwrap_or(0);
        } else if let Some(n) = seg.strip_prefix("behind ") {
            behind = n.trim().parse().unwrap_or(0);
        }
    }
    (ahead, behind)
}

pub async fn list_branches(settings: &Settings, id: &str) -> Result<GitBranchesResult, String> {
    let root = root(settings, id).await?;
    let head = command(
        settings,
        &root,
        &args(&["symbolic-ref", "--short", "--quiet", "HEAD"]),
    )
    .await?;
    let detached = !head.status.success();
    let current = if detached {
        if has_head(settings, &root).await? {
            utf8(read(settings, &root, &["rev-parse", "--short", "HEAD"]).await?)?
                .trim()
                .into()
        } else {
            "HEAD".into()
        }
    } else {
        utf8(head.stdout)?.trim().into()
    };

    let refs = utf8(
        read(
            settings,
            &root,
            &[
                "for-each-ref",
                "--format=%(refname)%00%(HEAD)%00%(upstream:short)%00%(upstream:track)%00%(objectname:short)%00%(contents:subject)%00%(symref)",
                "refs/heads",
                "refs/remotes",
            ],
        )
        .await?,
    )?;

    let mut branches = Vec::new();
    for line in refs.lines() {
        let fields = line.split('\0').collect::<Vec<_>>();
        if fields.len() != 7 || !fields[6].is_empty() {
            continue;
        }
        let remote = fields[0].starts_with("refs/remotes/");
        let prefix = if remote { "refs/remotes/" } else { "refs/heads/" };
        let name = fields[0].strip_prefix(prefix).unwrap_or(fields[0]);
        let (ahead, behind) = parse_track_counts(fields[3]);
        branches.push(GitBranchItem {
            name: name.into(),
            remote,
            current: fields[1] == "*",
            upstream: (!fields[2].is_empty()).then(|| fields[2].into()),
            ahead,
            behind,
            last_commit_hash: fields[4].into(),
            last_commit_subject: fields[5].into(),
        });
    }

    let tags_raw = utf8(read(settings, &root, &["tag", "--sort=-creatordate"]).await?)?;
    let tags = tags_raw
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();

    Ok(GitBranchesResult {
        current,
        detached,
        branches,
        tags,
    })
}

pub async fn checkout_branch(
    settings: &Settings,
    id: &str,
    reference: String,
) -> Result<String, String> {
    crate::git_client::action(
        settings,
        id,
        crate::git_client::Action {
            operation: "switchBranch".into(),
            paths: Vec::new(),
            message: String::new(),
            reference,
            patch: String::new(),
        },
    )
    .await
}

pub async fn create_branch(
    settings: &Settings,
    id: &str,
    name: String,
    start_point: Option<String>,
    checkout: bool,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    validate_reference(&name)?;
    read(
        settings,
        &root,
        &["check-ref-format", &format!("refs/heads/{name}")],
    )
    .await?;

    let mut values = if checkout {
        args(&["switch", "-c", &name])
    } else {
        args(&["branch", &name])
    };
    if let Some(sp) = start_point.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        values.push(resolve(settings, &root, sp).await?);
    }
    checked(command(settings, &root, &values).await?)?;
    Ok(if checkout {
        format!("已创建并切换到分支 {name}")
    } else {
        format!("已创建分支 {name}")
    })
}

pub async fn merge_branch(
    settings: &Settings,
    id: &str,
    reference: String,
    mode: Option<String>,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    validate_reference(&reference)?;
    let local_ref = format!("refs/heads/{reference}");
    let remote_ref = format!("refs/remotes/{reference}");
    let local = command(
        settings,
        &root,
        &args(&["show-ref", "--verify", "--quiet", &local_ref]),
    )
    .await?;
    let target = if local.status.success() {
        local_ref
    } else {
        read(settings, &root, &["show-ref", "--verify", &remote_ref]).await?;
        remote_ref
    };

    let mut values = args(&["-c", "core.editor=true", "merge", "--no-edit"]);
    match mode.as_deref().unwrap_or("default") {
        "ff-only" => values.push("--ff-only".into()),
        "no-ff" => values.push("--no-ff".into()),
        _ => {}
    }
    values.extend(args(&["--", &target]));
    let out = checked(command(settings, &root, &values).await?)?;
    let msg = String::from_utf8_lossy(&out).trim().to_string();
    Ok(if msg.is_empty() {
        format!("已合并 {reference}")
    } else {
        msg
    })
}

pub async fn rebase_branch(
    settings: &Settings,
    id: &str,
    onto: Option<String>,
    action_mode: Option<String>,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    let mut values = args(&["-c", "core.editor=true", "rebase"]);
    match action_mode.as_deref().unwrap_or("start") {
        "abort" => values.push("--abort".into()),
        "continue" => values.push("--continue".into()),
        "skip" => values.push("--skip".into()),
        "start" => {
            let target = onto
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("请指定要变基的目标分支")?;
            validate_reference(target)?;
            values.push(resolve(settings, &root, target).await?);
        }
        _ => return Err("不支持的 Rebase 操作".into()),
    }
    let out = checked(command(settings, &root, &values).await?)?;
    let msg = String::from_utf8_lossy(&out).trim().to_string();
    Ok(if msg.is_empty() {
        "Rebase 操作已完成".into()
    } else {
        msg
    })
}

pub async fn cherry_pick(
    settings: &Settings,
    id: &str,
    commit: Option<String>,
    action_mode: Option<String>,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    let mut values = args(&["-c", "core.editor=true", "cherry-pick"]);
    match action_mode.as_deref().unwrap_or("pick") {
        "abort" => values.push("--abort".into()),
        "continue" => values.push("--continue".into()),
        "skip" => values.push("--skip".into()),
        "pick" => {
            let target = commit
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("请指定要 Cherry-pick 的提交")?;
            values.push(resolve(settings, &root, target).await?);
        }
        _ => return Err("不支持的 Cherry-pick 操作".into()),
    }
    let out = checked(command(settings, &root, &values).await?)?;
    let msg = String::from_utf8_lossy(&out).trim().to_string();
    Ok(if msg.is_empty() {
        "Cherry-pick 操作已完成".into()
    } else {
        msg
    })
}

pub async fn delete_branch(
    settings: &Settings,
    id: &str,
    name: String,
    force: bool,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    local_branch(settings, &root, &name).await?;
    let flag = if force { "-D" } else { "-d" };
    checked(command(settings, &root, &args(&["branch", flag, "--", &name])).await?)?;
    Ok(format!("已删除分支 {name}"))
}

pub async fn rename_branch(
    settings: &Settings,
    id: &str,
    old_name: String,
    new_name: String,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    local_branch(settings, &root, &old_name).await?;
    validate_reference(&new_name)?;
    read(
        settings,
        &root,
        &["check-ref-format", &format!("refs/heads/{new_name}")],
    )
    .await?;
    checked(
        command(
            settings,
            &root,
            &args(&["branch", "-m", "--", &old_name, &new_name]),
        )
        .await?,
    )?;
    Ok(format!("已将分支 {old_name} 重命名为 {new_name}"))
}

pub async fn git_fetch(
    settings: &Settings,
    id: &str,
    remote: Option<String>,
    prune: bool,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    let remotes_out = utf8(read(settings, &root, &["remote"]).await?)?;
    let remotes: Vec<&str> = remotes_out.lines().filter(|s| !s.is_empty()).collect();
    if remotes.is_empty() {
        return Err("尚未配置远程仓库，请先添加 remote".into());
    }
    let mut values = args(&["fetch"]);
    if prune {
        values.push("--prune".into());
    }
    if let Some(r) = remote.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !remotes.contains(&r) {
            return Err(format!("远程仓库 {r} 不存在"));
        }
        values.extend(args(&["--", r]));
    } else {
        values.push("--all".into());
    }
    let output = command(settings, &root, &values).await?;
    if !output.status.success() {
        return checked(output).map(|_| String::new());
    }
    Ok("Fetch 完成".into())
}

pub async fn git_pull(settings: &Settings, id: &str, rebase: bool) -> Result<String, String> {
    let root = root(settings, id).await?;
    if !files(settings, &root).await?.is_empty() {
        return Err("请先提交或储藏工作区修改，再拉取更新".into());
    }
    let (remote, remote_ref) = tracking_target(settings, &root).await?;
    let values = if rebase {
        args(&["pull", "--rebase", "--no-autostash", "--", &remote, &remote_ref])
    } else {
        args(&[
            "pull",
            "--ff-only",
            "--no-rebase",
            "--no-autostash",
            "--",
            &remote,
            &remote_ref,
        ])
    };
    let out = checked(command(settings, &root, &values).await?)?;
    let text = String::from_utf8_lossy(&out).trim().to_string();
    Ok(if text.is_empty() {
        "Pull 完成".into()
    } else {
        text
    })
}

async fn push_internal(
    settings: &Settings,
    root: &Path,
    force_with_lease: bool,
    set_upstream: bool,
) -> Result<String, String> {
    let has_tracking = tracking_target(settings, root).await;
    let values = match has_tracking {
        Ok((remote, remote_ref)) => {
            let mut v = args(&[
                "-c",
                &format!("remote.{remote}.mirror=false"),
                "-c",
                "push.followTags=false",
                "push",
            ]);
            v.push(if force_with_lease {
                "--force-with-lease".into()
            } else {
                "--no-force".into()
            });
            v.extend(args(&[
                "--no-follow-tags",
                "--",
                &remote,
                &format!("HEAD:{remote_ref}"),
            ]));
            v
        }
        Err(err) => {
            if !set_upstream {
                return Err(err);
            }
            let remotes_out = utf8(read(settings, root, &["remote"]).await?)?;
            let remote = remotes_out
                .lines()
                .find(|s| !s.is_empty())
                .ok_or("尚未配置远程仓库，请先添加 remote")?
                .to_string();
            let branch = utf8(read(settings, root, &["symbolic-ref", "--short", "--quiet", "HEAD"]).await?)?
                .trim()
                .to_string();
            let mut v = args(&[
                "-c",
                &format!("remote.{remote}.mirror=false"),
                "-c",
                "push.followTags=false",
                "push",
                "-u",
            ]);
            if force_with_lease {
                v.push("--force-with-lease".into());
            }
            v.extend(args(&[
                "--no-follow-tags",
                "--",
                &remote,
                &format!("HEAD:refs/heads/{branch}"),
            ]));
            v
        }
    };
    let output = command(settings, root, &values).await?;
    if !output.status.success() {
        return checked(output).map(|_| String::new());
    }
    let text = [
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr),
    ]
    .iter()
    .map(|v| v.trim())
    .filter(|v| !v.is_empty())
    .collect::<Vec<_>>()
    .join("\n");
    Ok(if text.is_empty() {
        "推送成功".into()
    } else {
        text.chars().take(4000).collect()
    })
}

pub async fn git_push(
    settings: &Settings,
    id: &str,
    force_with_lease: bool,
    set_upstream: bool,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    push_internal(settings, &root, force_with_lease, set_upstream).await
}

pub async fn stash_save(
    settings: &Settings,
    id: &str,
    message: Option<String>,
    include_untracked: bool,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    if files(settings, &root).await?.is_empty() {
        return Err("工作区没有可储藏的修改".into());
    }
    let mut values = args(&["stash", "push"]);
    if include_untracked {
        values.push("--include-untracked".into());
    }
    if let Some(msg) = message.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if msg.len() > 2000 || msg.contains('\0') {
            return Err("Stash 说明过长或包含非法字符".into());
        }
        values.extend(args(&["-m", msg]));
    }
    checked(command(settings, &root, &values).await?)?;
    Ok("已储藏当前修改".into())
}

pub async fn stash_list(settings: &Settings, id: &str) -> Result<Vec<GitStashEntry>, String> {
    let root = root(settings, id).await?;
    let raw = utf8(
        read(
            settings,
            &root,
            &["stash", "list", "--format=%gd%x00%ct%x00%gs%x00", "-z"],
        )
        .await?,
    )?;
    let fields: Vec<&str> = raw.split('\0').filter(|s| !s.is_empty()).collect();
    let entries = fields
        .chunks_exact(3)
        .enumerate()
        .map(|(idx, chunk)| {
            let reference = chunk[0].trim_start_matches('\n').to_string();
            let timestamp = chunk[1].trim().parse::<i64>().unwrap_or(0);
            let subject = chunk[2].trim();
            let (branch, message) = if let Some(rest) = subject.strip_prefix("WIP on ") {
                rest.split_once(": ")
                    .map(|(b, m)| (b.to_string(), m.to_string()))
                    .unwrap_or_else(|| (String::new(), subject.to_string()))
            } else if let Some(rest) = subject.strip_prefix("On ") {
                rest.split_once(": ")
                    .map(|(b, m)| (b.to_string(), m.to_string()))
                    .unwrap_or_else(|| (String::new(), subject.to_string()))
            } else {
                (String::new(), subject.to_string())
            };
            GitStashEntry {
                reference,
                index: idx,
                branch,
                message,
                timestamp,
            }
        })
        .collect();
    Ok(entries)
}

pub async fn stash_apply(
    settings: &Settings,
    id: &str,
    reference: String,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    if !valid_stash(&reference) {
        return Err("请选择有效的 Stash 记录".into());
    }
    checked(command(settings, &root, &args(&["stash", "apply", &reference])).await?)?;
    Ok(format!("已应用 {reference}"))
}

pub async fn stash_pop(
    settings: &Settings,
    id: &str,
    reference: String,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    if !valid_stash(&reference) {
        return Err("请选择有效的 Stash 记录".into());
    }
    checked(command(settings, &root, &args(&["stash", "pop", &reference])).await?)?;
    Ok(format!("已弹出 {reference}"))
}

pub async fn stash_drop(
    settings: &Settings,
    id: &str,
    reference: String,
) -> Result<String, String> {
    let root = root(settings, id).await?;
    if !valid_stash(&reference) {
        return Err("请选择有效的 Stash 记录".into());
    }
    checked(command(settings, &root, &args(&["stash", "drop", &reference])).await?)?;
    Ok(format!("已丢弃 {reference}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git;

    fn run_git(path: &Path, values: &[&str]) -> String {
        let output = std::process::Command::new("git")
            .current_dir(path)
            .args(values)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {:?}: {}",
            values,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().into()
    }

    fn setup() -> (tempfile::TempDir, Settings) {
        let dir = tempfile::tempdir().unwrap();
        run_git(dir.path(), &["init", "-b", "main"]);
        run_git(dir.path(), &["config", "user.name", "测试作者"]);
        run_git(dir.path(), &["config", "user.email", "author@example.test"]);
        run_git(dir.path(), &["config", "commit.gpgsign", "false"]);
        let settings = Settings {
            repositories: vec![git::Repository {
                id: "repo".into(),
                name: "测试".into(),
                path: dir.path().to_string_lossy().into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        (dir, settings)
    }

    #[tokio::test]
    async fn status_diff_hunks_and_commit_detail_work() {
        let (dir, settings) = setup();
        std::fs::write(dir.path().join("app.txt"), "line1\nline2\n").unwrap();
        stage_files(&settings, "repo", vec!["app.txt".into()])
            .await
            .unwrap();
        let initial = commit_changes(&settings, "repo", "feat: initial".into(), false, false, false)
            .await
            .unwrap();
        assert!(!initial.hash.is_empty());

        // Modify app.txt (unstaged), stage extra.txt (staged), create note.txt (untracked)
        std::fs::write(dir.path().join("app.txt"), "line1\nline2-edit\nline3\n").unwrap();
        std::fs::write(dir.path().join("extra.txt"), "a\nb\n").unwrap();
        stage_files(&settings, "repo", vec!["extra.txt".into()])
            .await
            .unwrap();
        std::fs::write(dir.path().join("note.txt"), "hello\nworld\n").unwrap();

        let status = get_git_status(&settings, "repo").await.unwrap();
        assert_eq!(status.branch, "main");
        assert_eq!(status.staged.len(), 1);
        assert_eq!(status.staged[0].path, "extra.txt");
        assert_eq!(status.staged[0].additions, 2);
        assert_eq!(status.unstaged.len(), 1);
        assert_eq!(status.unstaged[0].path, "app.txt");
        assert_eq!(status.unstaged[0].additions, 2);
        assert_eq!(status.unstaged[0].deletions, 1);
        assert_eq!(status.untracked.len(), 1);
        assert_eq!(status.untracked[0].additions, 2);

        let diff_payload = get_file_diff(&settings, "repo", "app.txt", false, "")
            .await
            .unwrap();
        assert_eq!(diff_payload.original_content, "line1\nline2\n");
        assert_eq!(diff_payload.modified_content, "line1\nline2-edit\nline3\n");
        assert_eq!(diff_payload.hunks.len(), 1);

        // Stage hunk and commit with amend / log / detail
        apply_hunk(&settings, "repo", "stage", diff_payload.hunks[0].patch.clone())
            .await
            .unwrap();
        commit_changes(&settings, "repo", "feat: second\n\nbody text".into(), false, true, false)
            .await
            .unwrap();

        let log = get_git_log(
            &settings,
            "repo",
            GitLogQuery {
                query: Some("second".into()),
                path: Some("app.txt".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(log.commits.len(), 1);
        assert_eq!(log.commits[0].subject, "feat: second");
        assert_eq!(log.commits[0].body, "body text");
        assert_eq!(log.commits[0].parents.len(), 1);

        let detail = get_commit_detail(&settings, "repo", &log.commits[0].hash)
            .await
            .unwrap();
        assert_eq!(detail.files.len(), 2);

        // Rollback test on unstaged modification
        std::fs::write(dir.path().join("app.txt"), "dirty\n").unwrap();
        rollback_files(&settings, "repo", vec!["app.txt".into()])
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join("app.txt")).unwrap(),
            "line1\nline2-edit\nline3\n"
        );
    }

    #[tokio::test]
    async fn branch_rebase_cherry_pick_and_stash_lifecycle_work() {
        let (dir, settings) = setup();
        std::fs::write(dir.path().join("base.txt"), "base\n").unwrap();
        stage_files(&settings, "repo", vec!["base.txt".into()])
            .await
            .unwrap();
        commit_changes(&settings, "repo", "base commit".into(), false, false, false)
            .await
            .unwrap();

        create_branch(&settings, "repo", "feat/a".into(), None, true)
            .await
            .unwrap();
        std::fs::write(dir.path().join("a.txt"), "from a\n").unwrap();
        stage_files(&settings, "repo", vec!["a.txt".into()])
            .await
            .unwrap();
        let a_commit = commit_changes(&settings, "repo", "feat: a".into(), false, false, false)
            .await
            .unwrap();

        checkout_branch(&settings, "repo", "main".into())
            .await
            .unwrap();
        create_branch(&settings, "repo", "feat/b".into(), None, true)
            .await
            .unwrap();
        cherry_pick(&settings, "repo", Some(a_commit.hash.clone()), None)
            .await
            .unwrap();
        assert!(dir.path().join("a.txt").exists());

        // Stash save/list/pop
        std::fs::write(dir.path().join("wip.txt"), "wip\n").unwrap();
        stash_save(&settings, "repo", Some("wip work".into()), true)
            .await
            .unwrap();
        let stashes = stash_list(&settings, "repo").await.unwrap();
        assert_eq!(stashes.len(), 1);
        assert_eq!(stashes[0].message, "wip work");
        stash_pop(&settings, "repo", stashes[0].reference.clone())
            .await
            .unwrap();
        assert!(dir.path().join("wip.txt").exists());

        let branches = list_branches(&settings, "repo").await.unwrap();
        assert_eq!(branches.current, "feat/b");
        assert!(branches.branches.iter().any(|b| b.name == "feat/a"));
        checkout_branch(&settings, "repo", "main".into())
            .await
            .unwrap();
        merge_branch(&settings, "repo", "feat/a".into(), Some("ff-only".into()))
            .await
            .unwrap();
        delete_branch(&settings, "repo", "feat/a".into(), false)
            .await
            .unwrap();
    }
}
