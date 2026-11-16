//! Runs the local `claude` CLI headless and streams its stream-json output
//! to the frontend through a Tauri `Channel`.
//!
//! Each book gets its own working directory under
//! `<app data>/claude-sessions/<book hash>/` that holds only `book.txt`, so the
//! CLI can search the book with its read-only tools and `--resume` finds the
//! sessions for that book (the CLI keys sessions by cwd).

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{ipc::Channel, AppHandle, Manager, Runtime, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::{Child, Command};

const CLI_NOT_FOUND: &str = "Claude CLI not found. Set its path in Settings > AI.";
const ALLOWED_TOOLS: &str = "Grep,Read";
const STDERR_TAIL_CHARS: usize = 500;
/// Cap for the error text carried by `Done`. Tauri Channel payloads of 8 KiB
/// or more are delivered by a separate fetch and can land after the command
/// resolves, so `Done` must stay small.
const MAX_ERROR_RESULT_CHARS: usize = 2000;
/// Front matter line every notes file written by `claude_write_notes` carries.
const NOTES_TAG: &str = "tags: [reading-notes]";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ClaudeEvent {
    Delta {
        text: String,
    },
    Tool {
        name: String,
    },
    #[serde(rename_all = "camelCase")]
    Done {
        session_id: Option<String>,
        is_error: bool,
        result: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeChatRequest {
    pub request_id: String,
    pub book_hash: String,
    pub prompt: String,
    pub system_append: String,
    pub session_id: Option<String>,
    pub model: Option<String>,
    pub cli_path: Option<String>,
    pub ephemeral: bool,
}

/// Running CLI children, keyed by request id, so `claude_cancel` can kill them.
#[derive(Default)]
pub struct ClaudeProcs(Mutex<HashMap<String, Child>>);

/// Error text of a failed `result` line: its `result`, else its `errors`
/// list (the CLI puts e.g. a missing `--resume` session there), capped so
/// the event stays well under the Channel's direct-delivery size.
fn error_text(v: &Value) -> Option<String> {
    let text = v
        .get("result")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .or_else(|| {
            let errors: Vec<&str> = v
                .get("errors")?
                .as_array()?
                .iter()
                .filter_map(Value::as_str)
                .collect();
            (!errors.is_empty()).then(|| errors.join("\n"))
        })?;
    Some(text.chars().take(MAX_ERROR_RESULT_CHARS).collect())
}

/// Map one stream-json line to the event the frontend cares about.
/// Lines that carry nothing for the UI (init, full assistant messages,
/// rate limit notices, non-JSON) give `None`.
pub fn parse_stream_line(line: &str) -> Option<ClaudeEvent> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    match v.get("type")?.as_str()? {
        "stream_event" => {
            let event = v.get("event")?;
            match event.get("type")?.as_str()? {
                "content_block_delta" => {
                    let delta = event.get("delta")?;
                    if delta.get("type")?.as_str()? != "text_delta" {
                        return None;
                    }
                    let text = delta.get("text")?.as_str()?.to_string();
                    Some(ClaudeEvent::Delta { text })
                }
                "content_block_start" => {
                    let block = event.get("content_block")?;
                    if block.get("type")?.as_str()? != "tool_use" {
                        return None;
                    }
                    let name = block.get("name")?.as_str()?.to_string();
                    Some(ClaudeEvent::Tool { name })
                }
                _ => None,
            }
        }
        "result" => {
            let is_error = v.get("is_error").and_then(Value::as_bool).unwrap_or(false);
            Some(ClaudeEvent::Done {
                session_id: v
                    .get("session_id")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                is_error,
                result: if is_error { error_text(&v) } else { None },
            })
        }
        _ => None,
    }
}

/// Keep only `[A-Za-z0-9_-]` so the hash is safe as a single path segment.
pub fn sanitize_book_hash(h: &str) -> String {
    let s: String = h
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if s.is_empty() {
        "unknown".to_string()
    } else {
        s
    }
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
}

pub fn expand_tilde(p: &str) -> PathBuf {
    if p == "~" {
        if let Some(home) = home_dir() {
            return home;
        }
    } else if let Some(rest) = p.strip_prefix("~/") {
        if let Some(home) = home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(p)
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

/// Settings override (only if its file name is `name`), then `$PATH`, then
/// the given fallbacks.
pub fn resolve_binary(
    name: &str,
    override_path: Option<&str>,
    fallbacks: &[PathBuf],
) -> Option<PathBuf> {
    if let Some(p) = override_path.map(str::trim).filter(|p| !p.is_empty()) {
        let p = expand_tilde(p);
        // The override comes from the webview; only accept a binary of the expected name.
        if p.file_name() == Some(name.as_ref()) && p.is_file() {
            return Some(p);
        }
    }
    find_in_path(name).or_else(|| fallbacks.iter().find(|p| p.is_file()).cloned())
}

fn claude_fallbacks() -> Vec<PathBuf> {
    let mut v = Vec::new();
    if let Some(home) = home_dir() {
        v.push(home.join(".local/bin/claude"));
    }
    v.push(PathBuf::from("/opt/homebrew/bin/claude"));
    v.push(PathBuf::from("/usr/local/bin/claude"));
    v
}

fn resolve_claude(override_path: Option<&str>) -> Option<PathBuf> {
    resolve_binary("claude", override_path, &claude_fallbacks())
}

fn build_args(req: &ClaudeChatRequest) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-p".into(),
        req.prompt.clone(),
        "--output-format".into(),
        "stream-json".into(),
        "--verbose".into(),
        "--include-partial-messages".into(),
        "--setting-sources".into(),
        String::new(),
        "--strict-mcp-config".into(),
        "--tools".into(),
        ALLOWED_TOOLS.into(),
    ];
    if !req.system_append.is_empty() {
        args.push("--append-system-prompt".into());
        args.push(req.system_append.clone());
    }
    if let Some(id) = req.session_id.as_deref().filter(|s| !s.is_empty()) {
        args.push("--resume".into());
        args.push(id.to_string());
    }
    if let Some(model) = req.model.as_deref().filter(|s| !s.is_empty()) {
        args.push("--model".into());
        args.push(model.to_string());
    }
    if req.ephemeral {
        args.push("--no-session-persistence".into());
    }
    args
}

/// POSIX single-quote a string for a shell command line.
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

fn session_dir<R: Runtime>(app: &AppHandle<R>, book_hash: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("claude-sessions")
        .join(sanitize_book_hash(book_hash));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn tail_chars(s: &str, n: usize) -> &str {
    let count = s.chars().count();
    if count <= n {
        return s;
    }
    let start = s.char_indices().nth(count - n).map(|(i, _)| i).unwrap_or(0);
    &s[start..]
}

fn cancel_proc(procs: &ClaudeProcs, request_id: &str) -> Result<(), String> {
    let child = procs
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .remove(request_id);
    if let Some(mut child) = child {
        child.start_kill().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn write_notes(
    folder: &str,
    file_name: &str,
    header: &str,
    section: &str,
) -> Result<String, String> {
    if !file_name.ends_with(".md")
        || file_name.starts_with('.')
        || Path::new(file_name).file_name() != Some(file_name.as_ref())
    {
        return Err(format!("Invalid notes file name: {file_name}"));
    }
    let folder = expand_tilde(folder);
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = folder.join(file_name);
    let is_new = !path.exists();
    // Never append to a file this feature did not create.
    if !is_new {
        let existing = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        if !existing.contains(NOTES_TAG) {
            return Err(format!(
                "{} exists and is not a reading notes file.",
                path.display()
            ));
        }
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    if is_new {
        file.write_all(header.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    file.write_all(section.as_bytes())
        .map_err(|e| e.to_string())?;
    let abs = std::fs::canonicalize(&path).unwrap_or(path);
    Ok(abs.to_string_lossy().into_owned())
}

/// Write the book text into its session folder (only when missing or its
/// size changed) and return the folder path.
#[tauri::command]
pub async fn claude_prepare_book<R: Runtime>(
    app: AppHandle<R>,
    book_hash: String,
    content: String,
) -> Result<String, String> {
    let dir = session_dir(&app, &book_hash)?;
    let book = dir.join("book.txt");
    let unchanged = tokio::fs::metadata(&book)
        .await
        .map(|m| m.len() == content.len() as u64)
        .unwrap_or(false);
    if !unchanged {
        tokio::fs::write(&book, content.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(dir.to_string_lossy().into_owned())
}

/// Run one headless CLI turn and stream its events. Resolves once the
/// process exits; the last event sent is always `Done` or `Error`.
#[tauri::command]
pub async fn claude_chat<R: Runtime>(
    app: AppHandle<R>,
    procs: State<'_, ClaudeProcs>,
    request: ClaudeChatRequest,
    on_event: Channel<ClaudeEvent>,
) -> Result<(), String> {
    let send_error = |message: String| {
        let _ = on_event.send(ClaudeEvent::Error { message });
    };

    let Some(bin) = resolve_claude(request.cli_path.as_deref()) else {
        send_error(CLI_NOT_FOUND.to_string());
        return Ok(());
    };
    let dir = match session_dir(&app, &request.book_hash) {
        Ok(d) => d,
        Err(e) => {
            send_error(e);
            return Ok(());
        }
    };

    let mut child = match Command::new(&bin)
        .args(build_args(&request))
        .current_dir(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            send_error(format!("Failed to start Claude CLI: {e}"));
            return Ok(());
        }
    };

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    procs
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .insert(request.request_id.clone(), child);

    // Drain stderr concurrently so a full pipe cannot stall the child.
    let stderr_task = tokio::spawn(async move {
        let mut buf = String::new();
        if let Some(mut err) = stderr {
            let _ = err.read_to_string(&mut buf).await;
        }
        buf
    });

    let mut saw_done = false;
    if let Some(out) = stdout {
        let mut lines = BufReader::new(out).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(event) = parse_stream_line(&line) {
                saw_done |= matches!(event, ClaudeEvent::Done { .. });
                let _ = on_event.send(event);
            }
        }
    }

    let child = procs
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&request.request_id);
    let cancelled = child.is_none();
    let status = match child {
        Some(mut c) => c.wait().await.ok(),
        None => None,
    };
    let stderr_text = stderr_task.await.unwrap_or_default();

    if !saw_done {
        let tail = tail_chars(stderr_text.trim(), STDERR_TAIL_CHARS);
        let message = if cancelled {
            "Cancelled".to_string()
        } else if !tail.is_empty() {
            tail.to_string()
        } else {
            match status {
                Some(s) => format!("Claude CLI exited without a result ({s})."),
                None => "Claude CLI exited without a result.".to_string(),
            }
        };
        send_error(message);
    }
    Ok(())
}

#[tauri::command]
pub async fn claude_cancel(
    procs: State<'_, ClaudeProcs>,
    request_id: String,
) -> Result<(), String> {
    cancel_proc(&procs, &request_id)
}

/// Open the session interactively in a new cmux workspace.
#[tauri::command]
pub async fn claude_open_in_cmux<R: Runtime>(
    app: AppHandle<R>,
    book_hash: String,
    session_id: String,
    title: String,
    cli_path: Option<String>,
) -> Result<(), String> {
    let claude = resolve_claude(cli_path.as_deref()).ok_or_else(|| CLI_NOT_FOUND.to_string())?;
    let cmux = resolve_binary(
        "cmux",
        None,
        &[PathBuf::from(
            "/Applications/cmux.app/Contents/Resources/bin/cmux",
        )],
    )
    .ok_or_else(|| "cmux not found.".to_string())?;
    let dir = session_dir(&app, &book_hash)?;
    let command = format!(
        "{} --resume {}",
        shell_quote(&claude.to_string_lossy()),
        shell_quote(&session_id)
    );
    let output = Command::new(cmux)
        .arg("new-workspace")
        .arg("--name")
        .arg(&title)
        .arg("--cwd")
        .arg(&dir)
        .arg("--command")
        .arg(command)
        .stdin(Stdio::null())
        .output()
        .await
        .map_err(|e| format!("Failed to run cmux: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "cmux failed: {}",
            tail_chars(err.trim(), STDERR_TAIL_CHARS)
        ));
    }
    Ok(())
}

/// Append a notes section to `<folder>/<file_name>` (a non-hidden `.md`
/// name), writing `header` first when the file is new. An existing file is
/// only appended to if it is a reading notes file. Returns the absolute path.
#[tauri::command]
pub async fn claude_write_notes(
    folder: String,
    file_name: String,
    header: String,
    section: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_notes(&folder, &file_name, &header, &section)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn parses_text_delta() {
        let line = r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}},"session_id":"s"}"#;
        assert_eq!(
            parse_stream_line(line),
            Some(ClaudeEvent::Delta { text: "ok".into() })
        );
    }

    #[test]
    fn parses_tool_start() {
        let line = r#"{"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","name":"Grep","id":"t"}}}"#;
        assert_eq!(
            parse_stream_line(line),
            Some(ClaudeEvent::Tool {
                name: "Grep".into()
            })
        );
    }

    #[test]
    fn parses_result() {
        let line = r#"{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"abc"}"#;
        assert_eq!(
            parse_stream_line(line),
            Some(ClaudeEvent::Done {
                session_id: Some("abc".into()),
                is_error: false,
                result: None,
            })
        );
    }

    #[test]
    fn success_result_drops_answer_text() {
        let long = "x".repeat(20_000);
        let line = format!(
            r#"{{"type":"result","subtype":"success","is_error":false,"result":"{long}","session_id":"abc"}}"#
        );
        assert_eq!(
            parse_stream_line(&line),
            Some(ClaudeEvent::Done {
                session_id: Some("abc".into()),
                is_error: false,
                result: None,
            })
        );
    }

    #[test]
    fn error_result_is_capped() {
        let long = "y".repeat(20_000);
        let line = format!(
            r#"{{"type":"result","subtype":"error","is_error":true,"result":"{long}","session_id":"abc"}}"#
        );
        match parse_stream_line(&line) {
            Some(ClaudeEvent::Done {
                is_error: true,
                result: Some(r),
                ..
            }) => assert_eq!(r.chars().count(), MAX_ERROR_RESULT_CHARS),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn error_result_falls_back_to_errors_list() {
        // Shape printed by claude 2.1.326 for `--resume` with an unknown id.
        let line = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"0000","errors":["No conversation found with session ID: 0000"]}"#;
        assert_eq!(
            parse_stream_line(line),
            Some(ClaudeEvent::Done {
                session_id: Some("0000".into()),
                is_error: true,
                result: Some("No conversation found with session ID: 0000".into()),
            })
        );
    }

    #[test]
    fn ignores_other_lines() {
        assert_eq!(
            parse_stream_line(r#"{"type":"system","subtype":"init"}"#),
            None
        );
        assert_eq!(
            parse_stream_line(r#"{"type":"assistant","message":{}}"#),
            None
        );
        assert_eq!(parse_stream_line("not json"), None);
    }

    #[test]
    fn done_serializes_camel_case() {
        let ev = ClaudeEvent::Done {
            session_id: Some("s".into()),
            is_error: false,
            result: None,
        };
        let v = serde_json::to_value(&ev).unwrap();
        assert_eq!(v["type"], "done");
        assert_eq!(v["sessionId"], "s");
        assert_eq!(v["isError"], false);
    }

    #[test]
    fn sanitizes_hash() {
        assert_eq!(sanitize_book_hash("ab/../c d"), "abcd");
        assert_eq!(sanitize_book_hash(""), "unknown");
    }

    #[test]
    fn resolve_prefers_override() {
        let dir = std::env::temp_dir().join(format!("claude_code_resolve_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let name = "definitely-not-a-real-binary-xyz";
        let existing = dir.join(name);
        std::fs::write(&existing, b"").unwrap();
        let missing = dir.join("missing").join(name);

        assert_eq!(
            resolve_binary(name, Some(existing.to_str().unwrap()), &[]),
            Some(existing.clone())
        );
        assert_eq!(
            resolve_binary(name, Some(missing.to_str().unwrap()), &[existing.clone()]),
            Some(existing.clone())
        );
        assert_eq!(
            resolve_binary(name, Some(missing.to_str().unwrap()), &[missing.clone()]),
            None
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn expand_tilde_home() {
        let home = std::env::var("HOME").unwrap();
        assert_eq!(expand_tilde("~/x"), PathBuf::from(home).join("x"));
        assert_eq!(expand_tilde("/abs"), PathBuf::from("/abs"));
    }

    #[test]
    fn builds_args() {
        let mut req = ClaudeChatRequest {
            request_id: "r".into(),
            book_hash: "h".into(),
            prompt: "hi".into(),
            system_append: String::new(),
            session_id: None,
            model: None,
            cli_path: None,
            ephemeral: false,
        };
        let args = build_args(&req);
        assert!(!args.iter().any(|a| a == "--append-system-prompt"));
        assert!(!args.iter().any(|a| a == "--no-session-persistence"));
        assert_eq!(&args[0..2], &["-p".to_string(), "hi".to_string()]);

        req.system_append = "sys".into();
        req.session_id = Some("sid".into());
        req.model = Some("opus".into());
        req.ephemeral = true;
        let args = build_args(&req);
        let after = |flag: &str| {
            let i = args.iter().position(|a| a == flag).unwrap();
            args[i + 1].clone()
        };
        assert_eq!(after("--append-system-prompt"), "sys");
        assert_eq!(after("--resume"), "sid");
        assert_eq!(after("--model"), "opus");
        assert_eq!(after("--tools"), "Grep,Read");
        assert_eq!(after("--setting-sources"), "");
        assert!(args.iter().any(|a| a == "--no-session-persistence"));
    }

    #[test]
    fn shell_quotes() {
        assert_eq!(shell_quote("abc"), "'abc'");
        assert_eq!(shell_quote("a b'c"), r#"'a b'\''c'"#);
    }

    #[test]
    fn write_notes_header_once() {
        let dir = std::env::temp_dir().join(format!("claude_code_notes_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let folder = dir.join("nested");
        let f = folder.to_str().unwrap().to_string();
        let header = "tags: [reading-notes]\n";
        let p1 = write_notes(&f, "notes.md", header, "one\n").unwrap();
        let p2 = write_notes(&f, "notes.md", header, "two\n").unwrap();
        assert_eq!(p1, p2);
        assert!(PathBuf::from(&p1).is_absolute());
        assert_eq!(
            std::fs::read_to_string(&p1).unwrap(),
            "tags: [reading-notes]\none\ntwo\n"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn write_notes_rejects_bad_names() {
        let dir = std::env::temp_dir().join(format!("claude_code_names_{}", std::process::id()));
        let f = dir.to_str().unwrap().to_string();
        for bad in [
            "notes.txt",
            ".bashrc",
            ".hidden.md",
            "a/b.md",
            "../x.md",
            "",
            "md",
        ] {
            assert!(write_notes(&f, bad, "# H\n", "s\n").is_err(), "{bad}");
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn write_notes_appends_only_to_notes_files() {
        let dir = std::env::temp_dir().join(format!("claude_code_foreign_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.to_str().unwrap().to_string();
        let foreign = dir.join("Other.md");
        std::fs::write(&foreign, "# Not mine\n").unwrap();
        assert!(write_notes(&f, "Other.md", "H", "s\n").is_err());
        assert_eq!(std::fs::read_to_string(&foreign).unwrap(), "# Not mine\n");

        let ours = dir.join("Ours.md");
        std::fs::write(&ours, "---\ntags: [reading-notes]\n---\n").unwrap();
        assert!(write_notes(&f, "Ours.md", "H", "s\n").is_ok());
        assert!(std::fs::read_to_string(&ours).unwrap().ends_with("s\n"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolve_ignores_override_with_other_name() {
        let dir = std::env::temp_dir().join(format!("claude_code_override_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let other = dir.join("sh");
        std::fs::write(&other, b"").unwrap();
        let name = "definitely-not-a-real-binary-xyz";
        assert_eq!(
            resolve_binary(name, Some(other.to_str().unwrap()), &[]),
            None
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn cancel_unknown_ok() {
        let procs = ClaudeProcs::default();
        assert!(cancel_proc(&procs, "nope").is_ok());
    }
}
