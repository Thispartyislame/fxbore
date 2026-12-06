//! File-system operations used by the desktop shell's Tauri commands.
//!
//! Kept free of Tauri (and of any dependency) so it compiles and is tested with plain `cargo test`, including
//! in CI containers without webkit2gtk. The TypeScript side is `FileSystemPort` in `packages/programmers`.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// A mounted volume that could be a removable drive (e.g. the Sandbox pedal's USB drive).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Volume {
    pub path: String,
    pub label: Option<String>,
}

/// Largest file `read_text_file` will return. Marker and hex files are a few KiB.
pub const MAX_READ_BYTES: u64 = 1024 * 1024;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Write `contents` to `path` so that readers see either the old file or the complete new one, never a partial
/// write: write a temp file in the same directory, fsync it, rename it over the target, then fsync the
/// directory (where the platform supports it). The temp file is removed if anything fails.
pub fn write_file_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
    let file_name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?;
    let dir = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => PathBuf::from("."),
    };
    if !dir.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "parent directory does not exist",
        ));
    }
    if path.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "target is a directory",
        ));
    }

    let tmp = dir.join(temp_name(&file_name.to_string_lossy()));
    let result = (|| {
        let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(contents)?;
        f.sync_all()?;
        drop(f);
        // On Windows std::fs::rename replaces an existing file (MoveFileExW with MOVEFILE_REPLACE_EXISTING).
        fs::rename(&tmp, path)?;
        sync_dir(&dir);
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn temp_name(target: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let n = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    // Leading dot + unusual suffix: the Sandbox firmware only acts on output.hex and 0.hex..F.hex, so a stray
    // temp file left by a crash is ignored (Source: Sandbox-FXCore firmware/readme-firmware.txt).
    format!(".{target}.fxstudio-tmp-{}-{nanos}-{n}", std::process::id())
}

#[cfg(unix)]
fn sync_dir(dir: &Path) {
    // Persist the rename itself. Best effort: some file systems refuse fsync on a directory.
    if let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
}

#[cfg(not(unix))]
fn sync_dir(_dir: &Path) {}

/// Read a small UTF-8 text file.
pub fn read_text_file(path: &Path) -> io::Result<String> {
    let meta = fs::metadata(path)?;
    if meta.len() > MAX_READ_BYTES {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "file too large"));
    }
    fs::read_to_string(path)
}

/// True if `path` is `root` itself or lies inside it. Purely lexical; rejects any `..` component so a path
/// can't climb out of the volume.
pub fn is_within(path: &Path, root: &Path) -> bool {
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    path.starts_with(root)
}

/// True if `path` is inside one of `volumes`. The Tauri commands only touch paths that pass this check, so the
/// webview can't read or write arbitrary files.
pub fn is_within_volumes(path: &Path, volumes: &[Volume]) -> bool {
    volumes.iter().any(|v| is_within(path, Path::new(&v.path)))
}

/// Removable / external volumes currently mounted. Best effort per platform; the TypeScript backend decides
/// which of them is a Sandbox (by marker file and label).
pub fn list_volumes() -> Vec<Volume> {
    let mut v = platform_volumes();
    v.sort_by(|a, b| a.path.cmp(&b.path));
    v.dedup_by(|a, b| a.path == b.path);
    v
}

#[cfg(target_os = "linux")]
fn platform_volumes() -> Vec<Volume> {
    match fs::read_to_string("/proc/self/mountinfo") {
        Ok(text) => parse_linux_mountinfo(&text),
        Err(_) => Vec::new(),
    }
}

#[cfg(target_os = "macos")]
fn platform_volumes() -> Vec<Volume> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir("/Volumes") {
        for e in entries.flatten() {
            let p = e.path();
            // "/Volumes/Macintosh HD" is a symlink to "/": skip the boot volume.
            if fs::symlink_metadata(&p)
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(true)
            {
                continue;
            }
            out.push(Volume {
                path: p.to_string_lossy().into_owned(),
                label: Some(e.file_name().to_string_lossy().into_owned()),
            });
        }
    }
    out
}

#[cfg(windows)]
fn platform_volumes() -> Vec<Volume> {
    // Drive letters only; the volume label needs a Win32 call, so it is left to the TS side's marker check.
    // A and B (floppies) and C (system) are skipped.
    (b'D'..=b'Z')
        .map(|c| format!("{}:\\", c as char))
        .filter(|root| Path::new(root).is_dir())
        .map(|path| Volume { path, label: None })
        .collect()
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn platform_volumes() -> Vec<Volume> {
    Vec::new()
}

/// File-system types a USB mass-storage device like the Sandbox (FAT, per CircuitPython) would use.
const REMOVABLE_FS: &[&str] = &["vfat", "msdos", "exfat", "fuseblk", "ntfs", "ntfs3"];
/// Where desktop Linux auto-mounts removable media.
const REMOVABLE_ROOTS: &[&str] = &["/media/", "/run/media/", "/mnt/"];

/// Parse `/proc/self/mountinfo`, keeping FAT-like mounts under the usual removable-media roots. The label is
/// the mount folder's name, which is what udisks uses when the volume has a label.
pub fn parse_linux_mountinfo(text: &str) -> Vec<Volume> {
    let mut out = Vec::new();
    for line in text.lines() {
        // Format: id parent major:minor root mount-point options [optional fields...] - fstype source super-options
        let Some((left, right)) = line.split_once(" - ") else {
            continue;
        };
        let fields: Vec<&str> = left.split(' ').collect();
        let Some(mount) = fields.get(4) else { continue };
        let Some(fstype) = right.split(' ').next() else {
            continue;
        };
        if !REMOVABLE_FS.contains(&fstype) {
            continue;
        }
        let mount = unescape_mount(mount);
        if !REMOVABLE_ROOTS.iter().any(|r| mount.starts_with(r)) {
            continue;
        }
        let label = Path::new(&mount)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned());
        out.push(Volume { path: mount, label });
    }
    out
}

/// mountinfo escapes space, tab, newline and backslash as `\ooo` octal.
fn unescape_mount(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\\'
            && i + 3 < b.len()
            && b[i + 1..i + 4].iter().all(|c| (b'0'..=b'7').contains(c))
        {
            let v = (b[i + 1] - b'0') * 64 + (b[i + 2] - b'0') * 8 + (b[i + 3] - b'0');
            out.push(v);
            i += 4;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let n = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("fxstudio-fsops-{name}-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    #[test]
    fn atomic_write_creates_file_and_leaves_no_temp() {
        let dir = scratch("create");
        let target = dir.join("output.hex");
        write_file_atomic(&target, b":00000001FF\n").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), ":00000001FF\n");
        assert_eq!(entries(&dir), vec!["output.hex"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn atomic_write_replaces_existing_file() {
        let dir = scratch("replace");
        let target = dir.join("3.hex");
        fs::write(&target, "old contents that are longer").unwrap();
        write_file_atomic(&target, b"new").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert_eq!(entries(&dir), vec!["3.hex"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn atomic_write_handles_empty_and_binary_contents() {
        let dir = scratch("bytes");
        let target = dir.join("x.bin");
        write_file_atomic(&target, &[]).unwrap();
        assert_eq!(fs::read(&target).unwrap(), Vec::<u8>::new());
        write_file_atomic(&target, &[0, 255, 13, 10]).unwrap();
        assert_eq!(fs::read(&target).unwrap(), vec![0, 255, 13, 10]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn atomic_write_fails_cleanly_without_parent_dir() {
        let dir = scratch("noparent");
        let err = write_file_atomic(&dir.join("missing").join("a.hex"), b"x").unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::NotFound);
        assert!(entries(&dir).is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn atomic_write_refuses_a_directory_target_and_cleans_up() {
        let dir = scratch("dirtarget");
        fs::create_dir(dir.join("sub")).unwrap();
        assert!(write_file_atomic(&dir.join("sub"), b"x").is_err());
        assert_eq!(entries(&dir), vec!["sub"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn atomic_write_rejects_path_without_file_name() {
        assert_eq!(
            write_file_atomic(Path::new("/"), b"x").unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
    }

    #[test]
    fn temp_names_are_unique_and_hidden() {
        let a = temp_name("output.hex");
        let b = temp_name("output.hex");
        assert_ne!(a, b);
        assert!(a.starts_with(".output.hex.fxstudio-tmp-"));
    }

    #[test]
    fn read_text_file_reads_and_limits_size() {
        let dir = scratch("read");
        let small = dir.join("hardware_id.json");
        fs::write(&small, "{\"device_type\":\"FXCore Sandbox\"}").unwrap();
        assert!(read_text_file(&small).unwrap().contains("FXCore Sandbox"));
        let big = dir.join("big.txt");
        fs::write(&big, vec![b'a'; (MAX_READ_BYTES + 1) as usize]).unwrap();
        assert_eq!(
            read_text_file(&big).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn within_checks_are_lexical_and_reject_parent_dirs() {
        let vols = vec![Volume {
            path: "/media/u/SANDBOX-FX".into(),
            label: None,
        }];
        assert!(is_within_volumes(Path::new("/media/u/SANDBOX-FX"), &vols));
        assert!(is_within_volumes(
            Path::new("/media/u/SANDBOX-FX/output.hex"),
            &vols
        ));
        assert!(!is_within_volumes(
            Path::new("/media/u/SANDBOX-FX2/output.hex"),
            &vols
        ));
        assert!(!is_within_volumes(
            Path::new("/media/u/SANDBOX-FX/../x"),
            &vols
        ));
        assert!(!is_within_volumes(Path::new("/etc/passwd"), &vols));
    }

    #[test]
    fn parses_linux_mountinfo() {
        let text = "\
22 27 0:21 / /proc rw,relatime - proc proc rw
36 27 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw
90 36 8:17 / /media/steve/SANDBOX-FX rw,nosuid,nodev,relatime shared:50 - vfat /dev/sdb1 rw,uid=1000
91 36 8:33 / /run/media/steve/MY\\040STICK rw,relatime - exfat /dev/sdc1 rw
92 36 8:49 / /home/steve/fat rw,relatime - vfat /dev/sdd1 rw
";
        assert_eq!(
            parse_linux_mountinfo(text),
            vec![
                Volume {
                    path: "/media/steve/SANDBOX-FX".into(),
                    label: Some("SANDBOX-FX".into())
                },
                Volume {
                    path: "/run/media/steve/MY STICK".into(),
                    label: Some("MY STICK".into())
                },
            ]
        );
    }

    #[test]
    fn list_volumes_runs_and_is_sorted() {
        let v = list_volumes();
        assert!(v.windows(2).all(|w| w[0].path < w[1].path));
    }
}
