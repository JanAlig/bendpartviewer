//! Native side of BPV: file access, settings and start-up arguments.
//! All geometry and rendering lives in the web frontend.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use flate2::read::GzDecoder;
use serde::Serialize;
use tauri::{ipc::Request, AppHandle, Manager};

const SETTINGS_FILE: &str = "settings.json";

#[derive(Serialize)]
struct FileEntry {
    name: String,
    path: String,
    size: u64,
    modified: u64,
}

#[derive(Serialize)]
struct LoadedFile {
    name: String,
    path: String,
    folder: Option<String>,
    xml: String,
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// Bendpart files are XML, optionally gzip-compressed.
fn decode_bendpart(raw: Vec<u8>) -> Result<String, String> {
    let bytes = if raw.starts_with(&[0x1f, 0x8b]) {
        let mut out = Vec::new();
        GzDecoder::new(raw.as_slice()).read_to_end(&mut out).map_err(err)?;
        out
    } else {
        raw
    };
    let text = String::from_utf8_lossy(&bytes);
    Ok(text.trim_start_matches('\u{feff}').to_string())
}

/// Reads a file without ever locking it: read access only, and other programs
/// (BySoft) may keep reading, writing, renaming or deleting it meanwhile.
fn read_shared(path: &Path) -> std::io::Result<Vec<u8>> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 0x1;
        const FILE_SHARE_WRITE: u32 = 0x2;
        const FILE_SHARE_DELETE: u32 = 0x4;
        options.share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE);
    }
    let mut file = options.open(path)?;
    let mut data = Vec::new();
    file.read_to_end(&mut data)?;
    Ok(data)
}

#[tauri::command]
fn read_bendpart(path: String) -> Result<LoadedFile, String> {
    let p = PathBuf::from(&path);
    let raw = read_shared(&p).map_err(|e| format!("{}: {}", path, e))?;
    Ok(LoadedFile {
        name: p
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default(),
        folder: p.parent().map(|f| f.to_string_lossy().to_string()),
        path,
        xml: decode_bendpart(raw)?,
    })
}

#[tauri::command]
fn list_folder(path: String) -> Result<Vec<FileEntry>, String> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(&path).map_err(err)? {
        let Ok(entry) = entry else { continue };
        let p = entry.path();
        let is_bendpart = p
            .extension()
            .map(|e| e.to_string_lossy().eq_ignore_ascii_case("bendpart"))
            .unwrap_or(false);
        if !is_bendpart || !p.is_file() {
            continue;
        }
        let meta = entry.metadata().ok();
        entries.push(FileEntry {
            name: p
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default(),
            path: p.to_string_lossy().to_string(),
            size: meta.as_ref().map(|m| m.len()).unwrap_or(0),
            modified: meta
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
        });
    }
    entries.sort_by_key(|e| e.name.to_lowercase());
    Ok(entries)
}

#[derive(Serialize)]
struct LibraryFolder {
    name: String,
    files: Vec<String>,
}

/// Overview of the BySoft system folder (tools, back gauges, ...): the
/// sub-folders and the files in them. Only lists, never opens a file.
#[tauri::command]
fn bysoft_scan(root: String) -> Result<Vec<LibraryFolder>, String> {
    let mut out = Vec::new();
    for entry in fs::read_dir(&root).map_err(|e| format!("{}: {}", root, e))? {
        let Ok(entry) = entry else { continue };
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let mut files: Vec<String> = fs::read_dir(&p)
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .filter(|e| e.path().is_file())
                    .map(|e| e.file_name().to_string_lossy().to_string())
                    .collect()
            })
            .unwrap_or_default();
        files.sort_by_key(|f| f.to_lowercase());
        out.push(LibraryFolder {
            name: entry.file_name().to_string_lossy().to_string(),
            files,
        });
    }
    out.sort_by_key(|f| f.name.to_lowercase());
    Ok(out)
}

/// Reads one file of the BySoft system folder, read-only and without locking.
/// `rel` must stay inside `root`.
#[tauri::command]
fn bysoft_read(root: String, rel: String) -> Result<tauri::ipc::Response, String> {
    let rel_path = Path::new(&rel);
    if rel_path.is_absolute()
        || rel_path
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err(format!("invalid path: {}", rel));
    }
    let path = Path::new(&root).join(rel_path);
    let data = read_shared(&path).map_err(|e| format!("{}: {}", path.display(), e))?;
    Ok(tauri::ipc::Response::new(data))
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(err)?;
    fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.join(SETTINGS_FILE))
}

#[tauri::command]
fn load_settings(app: AppHandle) -> Result<serde_json::Value, String> {
    let path = settings_path(&app)?;
    match fs::read_to_string(&path) {
        Ok(text) => Ok(serde_json::from_str(&text).unwrap_or(serde_json::Value::Null)),
        Err(_) => Ok(serde_json::Value::Null),
    }
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: serde_json::Value) -> Result<(), String> {
    let path = settings_path(&app)?;
    let text = serde_json::to_string_pretty(&settings).map_err(err)?;
    fs::write(path, text).map_err(err)
}

/// File or folder given on the command line (e.g. via file association).
#[tauri::command]
fn startup_path() -> Option<String> {
    std::env::args()
        .skip(1)
        .find(|a| !a.starts_with('-') && Path::new(a).exists())
}

#[tauri::command]
fn is_dir(path: String) -> bool {
    Path::new(&path).is_dir()
}

/// Writes raw bytes (PNG, DXF, ...). Path comes in the `path` header,
/// the content as the raw request body.
#[tauri::command]
fn write_file(request: Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .ok_or("missing path header")?;
    let path = percent_decode(&path);
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => fs::write(&path, bytes).map_err(err),
        tauri::ipc::InvokeBody::Json(_) => Err("expected raw body".into()),
    }
}

/// Header values must be ASCII, so the frontend percent-encodes the path.
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&input[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_bendpart,
            list_folder,
            load_settings,
            save_settings,
            startup_path,
            is_dir,
            write_file,
            bysoft_scan,
            bysoft_read
        ])
        .run(tauri::generate_context!())
        .expect("error while running BPV");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_sample() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../samples");
        let raw = fs::read(dir.join("test_5050x5.bendpart")).unwrap();
        let xml = decode_bendpart(raw).unwrap();
        assert!(xml.contains("<BendPart"));
    }

    #[test]
    fn reads_shared_and_rejects_escapes() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../samples");
        assert!(read_shared(&dir.join("test_5050x5.bendpart")).unwrap().len() > 100);
        let root = dir.to_string_lossy().to_string();
        assert!(bysoft_read(root.clone(), "../package.json".into()).is_err());
        assert!(bysoft_read(root, "test_5050x5.bendpart".into()).is_ok());
    }

    #[test]
    fn percent_decoding() {
        assert_eq!(percent_decode("C%3A%5CTeil%20%C3%BC.dxf"), "C:\\Teil ü.dxf");
        assert_eq!(percent_decode("/tmp/a.png"), "/tmp/a.png");
    }
}
