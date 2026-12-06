//! File-system operations used by the desktop shell's Tauri commands.
//!
//! Kept free of Tauri (and of any dependency) so it compiles and is tested with plain `cargo test`, including
//! in CI containers without webkit2gtk. The TypeScript side is `FileSystemPort` in `packages/programmers`.

use std::fs::{self, OpenOptions};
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
    if let Ok(d) = fs::File::open(dir) {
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
    // `mount` with no arguments prints the mount table (getmntinfo). Parsing its text keeps this crate free of
    // FFI struct layouts; the parser is unit-tested with captured output.
    match std::process::Command::new("/sbin/mount").output() {
        Ok(out) if out.status.success() => parse_macos_mount(&String::from_utf8_lossy(&out.stdout)),
        _ => Vec::new(),
    }
}

#[cfg(windows)]
fn platform_volumes() -> Vec<Volume> {
    select_windows_volumes(&win::drives())
}

/// File-system types (as macOS `mount` prints them) a FAT-formatted USB drive such as the Sandbox's uses.
const MACOS_REMOVABLE_FS: &[&str] = &["msdos", "exfat"];

/// Parse macOS `mount` output, keeping FAT/exFAT volumes mounted directly under `/Volumes`. Each line reads
/// `<device> on <mount point> (<fstype>, <flags>...)`; the mount point may contain spaces.
///
/// The label is the mount folder's name: macOS names the folder after the volume label. When two mounted
/// volumes share a label, macOS gives the second folder a different name (UNVERIFIED exact form, e.g.
/// "SANDBOX-FX 1"), so the TS side also checks the marker file rather than trusting the label alone.
pub fn parse_macos_mount(text: &str) -> Vec<Volume> {
    let mut out = Vec::new();
    for line in text.lines() {
        let Some((head, opts)) = line.rsplit_once(" (") else {
            continue;
        };
        let fstype = opts
            .trim_end_matches(')')
            .split(',')
            .next()
            .unwrap_or("")
            .trim();
        if !MACOS_REMOVABLE_FS.contains(&fstype) {
            continue;
        }
        let Some((_, mount)) = head.split_once(" on ") else {
            continue;
        };
        let Some(name) = mount.strip_prefix("/Volumes/") else {
            continue;
        };
        if name.is_empty() || name.contains('/') {
            continue;
        }
        out.push(Volume {
            path: mount.to_string(),
            label: Some(name.to_string()),
        });
    }
    out
}

/// Win32 `GetDriveTypeW` results (fileapi.h).
pub const DRIVE_REMOVABLE: u32 = 2;
pub const DRIVE_FIXED: u32 = 3;

/// One drive letter as Windows reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinDrive {
    /// Root path, e.g. `E:\`.
    pub root: String,
    /// `GetDriveTypeW` result.
    pub drive_type: u32,
    /// `GetVolumeInformationW` results; `None` when it failed (e.g. a card reader with no card).
    pub info: Option<WinVolumeInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinVolumeInfo {
    pub label: String,
    /// File-system name, e.g. "FAT", "FAT32", "exFAT", "NTFS".
    pub fs_name: String,
}

/// Keep drives that could be a USB mass-storage pedal: removable drives with media in them, plus fixed drives
/// formatted FAT/FAT32/exFAT (some USB devices report themselves as fixed disks; Windows system and data
/// drives are NTFS or ReFS). CD-ROM, network and RAM drives are dropped.
pub fn select_windows_volumes(drives: &[WinDrive]) -> Vec<Volume> {
    drives
        .iter()
        .filter_map(|d| {
            let info = d.info.as_ref()?;
            let fs = info.fs_name.to_ascii_uppercase();
            let fat = ["FAT", "FAT32", "EXFAT"].contains(&fs.as_str());
            let keep = d.drive_type == DRIVE_REMOVABLE || (d.drive_type == DRIVE_FIXED && fat);
            keep.then(|| Volume {
                path: d.root.clone(),
                label: (!info.label.is_empty()).then(|| info.label.clone()),
            })
        })
        .collect()
}

#[cfg(windows)]
mod win {
    //! Minimal kernel32 bindings (signatures from the Win32 API docs), so the crate stays dependency-free.
    use super::{WinDrive, WinVolumeInfo};

    const SEM_FAILCRITICALERRORS: u32 = 0x0001;
    const BUF: usize = 261; // MAX_PATH + 1

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(root: *const u16) -> u32;
        fn GetVolumeInformationW(
            root: *const u16,
            volume_name: *mut u16,
            volume_name_size: u32,
            serial: *mut u32,
            max_component_len: *mut u32,
            fs_flags: *mut u32,
            fs_name: *mut u16,
            fs_name_size: u32,
        ) -> i32;
        fn SetThreadErrorMode(new_mode: u32, old_mode: *mut u32) -> i32;
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn from_wide(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    pub fn drives() -> Vec<WinDrive> {
        let mut out = Vec::new();
        // Without this, probing an empty card reader can pop up a "There is no disk in the drive" dialog.
        let mut old_mode = 0u32;
        // SAFETY: plain Win32 calls with valid, NUL-terminated input and output buffers of the stated sizes;
        // the optional out-pointers are documented as nullable.
        unsafe {
            SetThreadErrorMode(SEM_FAILCRITICALERRORS, &mut old_mode);
            let mask = GetLogicalDrives();
            for i in 0..26u8 {
                if mask & (1u32 << i) == 0 {
                    continue;
                }
                let root = format!("{}:\\", (b'A' + i) as char);
                let w = wide(&root);
                let drive_type = GetDriveTypeW(w.as_ptr());
                let mut name = [0u16; BUF];
                let mut fs = [0u16; BUF];
                let ok = GetVolumeInformationW(
                    w.as_ptr(),
                    name.as_mut_ptr(),
                    BUF as u32,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    fs.as_mut_ptr(),
                    BUF as u32,
                ) != 0;
                out.push(WinDrive {
                    root,
                    drive_type,
                    info: ok.then(|| WinVolumeInfo {
                        label: from_wide(&name),
                        fs_name: from_wide(&fs),
                    }),
                });
            }
            SetThreadErrorMode(old_mode, std::ptr::null_mut());
        }
        out
    }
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

    #[test]
    fn list_volumes_never_offers_the_system_drive() {
        let v = list_volumes();
        assert!(
            !v.iter()
                .any(|x| x.path == "/" || x.path.eq_ignore_ascii_case("C:\\")),
            "{v:?}"
        );
    }

    // Mount table in the format macOS `/sbin/mount` prints: "<device> on <mount point> (<fstype>, <flags>)".
    const MACOS_MOUNT: &str = "\
/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
devfs on /dev (devfs, local, nobrowse)
/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)
map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)
/dev/disk4s1 on /Volumes/SANDBOX-FX (msdos, local, nodev, nosuid, noowners, noatime, fskit)
/dev/disk5s1 on /Volumes/MY STICK (exfat, local, nodev, nosuid, noowners)
/dev/disk6s1 on /Volumes/odd on (name) (msdos, local, nodev, nosuid, noowners)
/dev/disk7s2 on /Volumes/Time Machine (apfs, local, nodev, nosuid, journaled, noowners)
/dev/disk8s1 on /Volumes/CIRCUITPY (msdos, local, nodev, nosuid, noowners)
//user@nas/share on /Volumes/share (smbfs, nodev, nosuid, mounted by user)
/dev/disk9s1 on /private/tmp/fat (msdos, local, nodev, nosuid, noowners)
";

    #[test]
    fn parses_macos_mount_table() {
        let v = parse_macos_mount(MACOS_MOUNT);
        let got: Vec<(&str, Option<&str>)> = v
            .iter()
            .map(|x| (x.path.as_str(), x.label.as_deref()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("/Volumes/SANDBOX-FX", Some("SANDBOX-FX")),
                ("/Volumes/MY STICK", Some("MY STICK")),
                ("/Volumes/odd on (name)", Some("odd on (name)")),
                ("/Volumes/CIRCUITPY", Some("CIRCUITPY")),
            ]
        );
    }

    #[test]
    fn macos_parser_ignores_garbage() {
        assert!(parse_macos_mount("").is_empty());
        assert!(parse_macos_mount("no parens here\n(msdos)\n on /Volumes/x\n").is_empty());
        assert!(parse_macos_mount("x on /Volumes/ (msdos, local)\n").is_empty());
    }

    fn drive(root: &str, drive_type: u32, info: Option<(&str, &str)>) -> WinDrive {
        WinDrive {
            root: root.into(),
            drive_type,
            info: info.map(|(label, fs_name)| WinVolumeInfo {
                label: label.into(),
                fs_name: fs_name.into(),
            }),
        }
    }

    #[test]
    fn selects_windows_drives() {
        const CDROM: u32 = 5;
        const REMOTE: u32 = 4;
        let drives = vec![
            drive("C:\\", DRIVE_FIXED, Some(("Windows", "NTFS"))),
            drive("D:\\", DRIVE_FIXED, Some(("Data", "NTFS"))),
            drive("E:\\", DRIVE_REMOVABLE, Some(("SANDBOX-FX", "FAT"))),
            drive("F:\\", DRIVE_REMOVABLE, None), // card reader, no card
            drive("G:\\", DRIVE_FIXED, Some(("CIRCUITPY", "FAT32"))),
            drive("H:\\", CDROM, Some(("DVD", "CDFS"))),
            drive("I:\\", REMOTE, Some(("share", "FAT32"))),
            drive("J:\\", DRIVE_REMOVABLE, Some(("", "exFAT"))),
            drive("K:\\", DRIVE_REMOVABLE, Some(("USB", "NTFS"))),
        ];
        assert_eq!(
            select_windows_volumes(&drives),
            vec![
                Volume {
                    path: "E:\\".into(),
                    label: Some("SANDBOX-FX".into())
                },
                Volume {
                    path: "G:\\".into(),
                    label: Some("CIRCUITPY".into())
                },
                Volume {
                    path: "J:\\".into(),
                    label: None
                },
                Volume {
                    path: "K:\\".into(),
                    label: Some("USB".into())
                },
            ]
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_reports_the_system_drive_as_fixed_ntfs() {
        // Checks the kernel32 bindings against the real machine: C: exists, is fixed and has a file system.
        let c = win::drives()
            .into_iter()
            .find(|d| d.root.eq_ignore_ascii_case("C:\\"))
            .expect("C:\\ listed");
        assert_eq!(c.drive_type, DRIVE_FIXED);
        let info = c.info.expect("volume info for C:");
        assert!(!info.fs_name.is_empty(), "{info:?}");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_mount_output_has_the_expected_shape() {
        // Checks the parser's format assumption against the real `mount`: the root line is "... on / (apfs, ...".
        let out = std::process::Command::new("/sbin/mount").output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(
            text.lines().any(|l| l.contains(" on / (apfs")),
            "unexpected mount output:\n{text}"
        );
    }

    /// End-to-end on a real mounted FAT volume. CI mounts one (macOS: hdiutil image; Windows: diskpart VHD) and
    /// sets FSOPS_EXPECT_VOLUME / FSOPS_EXPECT_LABEL; without them this test does nothing.
    #[test]
    fn real_fat_volume_is_listed_and_writable() {
        let Ok(want) = std::env::var("FSOPS_EXPECT_VOLUME") else {
            return;
        };
        let label = std::env::var("FSOPS_EXPECT_LABEL").ok();
        let vols = list_volumes();
        let v = vols
            .iter()
            .find(|v| v.path == want)
            .unwrap_or_else(|| panic!("{want} not in {vols:?}"));
        assert_eq!(v.label, label);
        let target = Path::new(&want).join("output.hex");
        assert!(is_within_volumes(&target, &vols));
        write_file_atomic(&target, b":00000001FF\r\n").unwrap();
        write_file_atomic(&target, b"").unwrap(); // replace on FAT, then the empty "exit RAM mode" file
        assert_eq!(fs::read(&target).unwrap(), Vec::<u8>::new());
        let leftovers: Vec<String> = entries(Path::new(&want))
            .into_iter()
            .filter(|n| n.contains("fxstudio-tmp"))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
        fs::remove_file(&target).unwrap();
    }
}
