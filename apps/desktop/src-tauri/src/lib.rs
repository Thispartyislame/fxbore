//! FXCore Studio desktop shell. Commands here back `createTauriFileSystemPort` and `createTauriSaveFile` in
//! `packages/programmers` (names and argument shapes must match; Tauri turns the snake_case Rust argument
//! names into camelCase for JavaScript). The logic lives in the `fxstudio-fsops` crate so it can be tested
//! without Tauri.
//!
//! Two kinds of file access, kept apart on purpose:
//! - **Pedal drive** (`write_file_atomic`, `remove_program_file`, `list_dir`, `read_text_file`,
//!   `path_exists`): only inside the removable volumes `list_volumes` reports. Writes and removals are further
//!   limited to the files the Sandbox firmware reads (`output.hex`, `0.hex`..`F.hex`) in the drive's top
//!   folder, so the page can never overwrite the pedal's `code.py`/`boot.py`.
//! - **User files** (`save_text_file`, `save_bytes_file`): the page passes only a suggested name, an extension
//!   and the contents. The path comes from the OS save dialog the user answers, never from the page.

use std::path::{Path, PathBuf};

use fxstudio_fsops as fsops;
use fxstudio_fsops::webperm;
use serde::Serialize;
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize)]
struct VolumeDto {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
}

fn check_on_volume(path: &str) -> Result<(), String> {
    if fsops::is_within_volumes(Path::new(path), &fsops::list_volumes()) {
        Ok(())
    } else {
        Err(format!("{path} is not on a removable drive"))
    }
}

fn check_program_file(path: &str) -> Result<(), String> {
    fsops::check_sandbox_program_path(Path::new(path), &fsops::list_volumes())
        .map_err(|why| format!("{path}: {why}"))
}

#[tauri::command]
fn list_volumes() -> Vec<VolumeDto> {
    fsops::list_volumes()
        .into_iter()
        .map(|v| VolumeDto {
            path: v.path,
            label: v.label,
        })
        .collect()
}

/// Write a Sandbox program file (`output.hex` or `0.hex`..`F.hex`) in a removable drive's top folder.
#[tauri::command]
fn write_file_atomic(path: String, contents: String) -> Result<(), String> {
    check_program_file(&path)?;
    fsops::write_file_atomic(Path::new(&path), contents.as_bytes()).map_err(|e| e.to_string())
}

/// Remove a Sandbox program file. Returns false if it was already gone.
#[tauri::command]
fn remove_program_file(path: String) -> Result<bool, String> {
    check_program_file(&path)?;
    fsops::remove_file_if_exists(Path::new(&path)).map_err(|e| e.to_string())
}

/// Names of the files in a removable drive's top folder.
#[tauri::command]
fn list_dir(path: String) -> Result<Vec<String>, String> {
    if !fsops::is_volume_root(Path::new(&path), &fsops::list_volumes()) {
        return Err(format!("{path} is not the top folder of a removable drive"));
    }
    fsops::list_file_names(Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    check_on_volume(&path)?;
    fsops::read_text_file(Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    check_on_volume(&path).is_ok() && Path::new(&path).exists()
}

/// Ask the user where to save, with `suggested_name` pre-filled and a filter for `.extension` files. Returns
/// the chosen path, or `None` if the user cancelled.
async fn ask_save_path(
    app: &AppHandle,
    suggested_name: &str,
    extension: &str,
    filter_name: &str,
    title: Option<String>,
) -> Result<Option<PathBuf>, String> {
    let ext = fsops::normalize_extension(extension)?;
    let mut builder = app
        .dialog()
        .file()
        .set_file_name(fsops::suggested_file_name(suggested_name, &ext))
        .add_filter(filter_name, &[ext.as_str()])
        .set_can_create_directories(true);
    if let Some(t) = title {
        builder = builder.set_title(t);
    }
    // Non-blocking form plus a channel: the dialog runs on the main thread (required on macOS) while this
    // command waits on the async runtime. `try_send` never blocks or panics, whichever thread calls back.
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    builder.save_file(move |picked| {
        let _ = tx.try_send(picked);
    });
    let Some(picked) = rx.recv().await.flatten() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    fsops::enforce_extension(&path, &ext).map(Some)
}

async fn save_with_dialog(
    app: AppHandle,
    suggested_name: String,
    extension: String,
    filter_name: String,
    title: Option<String>,
    contents: &[u8],
) -> Result<Option<String>, String> {
    let Some(path) = ask_save_path(&app, &suggested_name, &extension, &filter_name, title).await?
    else {
        return Ok(None);
    };
    fsops::write_file_atomic(&path, contents)
        .map_err(|e| format!("Writing {} failed: {e}", path.display()))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Save text (a project, `.fxc` or `.hex`) where the user chooses in the OS save dialog.
#[tauri::command]
async fn save_text_file(
    app: AppHandle,
    suggested_name: String,
    extension: String,
    filter_name: String,
    title: Option<String>,
    contents: String,
) -> Result<Option<String>, String> {
    save_with_dialog(
        app,
        suggested_name,
        extension,
        filter_name,
        title,
        contents.as_bytes(),
    )
    .await
}

/// Like `save_text_file` for binary contents (e.g. a zipped bank). JavaScript passes a plain number array.
#[tauri::command]
async fn save_bytes_file(
    app: AppHandle,
    suggested_name: String,
    extension: String,
    filter_name: String,
    title: Option<String>,
    contents: Vec<u8>,
) -> Result<Option<String>, String> {
    save_with_dialog(
        app,
        suggested_name,
        extension,
        filter_name,
        title,
        &contents,
    )
    .await
}

/// Live guitar input (ADR-018): the page's `getUserMedia` request reaches the web view's permission handler.
/// Policy and per-platform defaults are documented in `fsops::webperm`.
fn on_permission<R: Runtime>(
    webview: tauri::Webview<R>,
    kind: PermissionKind,
) -> PermissionResponse {
    let kind = match kind {
        PermissionKind::Microphone => webperm::Kind::Microphone,
        PermissionKind::Camera => webperm::Kind::Camera,
        PermissionKind::DisplayCapture => webperm::Kind::DisplayCapture,
        _ => webperm::Kind::Other,
    };
    match webperm::decide(kind, webview.label()) {
        webperm::Decision::Allow => PermissionResponse::Allow,
        webperm::Decision::Deny => PermissionResponse::Deny,
        webperm::Decision::Default => PermissionResponse::Default,
    }
}

/// Keeps every web view on the app's own pages, so the microphone permission only ever reaches them.
fn navigation_guard<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("fxstudio-navigation")
        .on_navigation(|webview, url| {
            let dev_url = if cfg!(debug_assertions) {
                webview
                    .config()
                    .build
                    .dev_url
                    .as_ref()
                    .map(|u| u.as_str().to_owned())
            } else {
                None
            };
            webperm::is_app_url(url.as_str(), dev_url.as_deref())
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .on_permission_request(on_permission)
        .plugin(navigation_guard())
        // Registered for Rust-side use only: the capability file grants the page no dialog permissions.
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            list_volumes,
            write_file_atomic,
            remove_program_file,
            list_dir,
            read_text_file,
            path_exists,
            save_text_file,
            save_bytes_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running FXCore Studio");
}
