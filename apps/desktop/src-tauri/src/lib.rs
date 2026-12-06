//! FXCore Studio desktop shell. Commands here back `createTauriFileSystemPort` in `packages/programmers`
//! (names and argument shapes must match). The logic lives in the `fxstudio-fsops` crate so it can be tested
//! without Tauri.
//!
//! Every path-taking command is confined to the removable volumes `list_volumes` reports, so the webview
//! cannot read or write arbitrary files. (Bank export to a user-chosen folder will go through a save dialog.)

use std::path::Path;

use fxstudio_fsops as fsops;
use serde::Serialize;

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

#[tauri::command]
fn write_file_atomic(path: String, contents: String) -> Result<(), String> {
    check_on_volume(&path)?;
    fsops::write_file_atomic(Path::new(&path), contents.as_bytes()).map_err(|e| e.to_string())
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            list_volumes,
            write_file_atomic,
            read_text_file,
            path_exists
        ])
        .run(tauri::generate_context!())
        .expect("error while running FXCore Studio");
}
