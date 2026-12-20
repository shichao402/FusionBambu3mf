use serde::Serialize;
use tauri::Manager;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeStatus {
    source_hash: String,
    installed_hash: String,
    dest: String,
    copied: bool,
    version: String,
}

fn dev_repo_root() -> Option<PathBuf> {
    let current = std::env::current_dir().ok()?;
    let candidates = [
        current.join("../../bridge"),
        current.join("../bridge"),
        current.join("bridge"),
    ];
    for candidate in candidates {
        if candidate.join("FusionBambuBridge.py").exists() {
            return candidate.parent().map(|path| path.to_path_buf());
        }
    }
    None
}

fn packaged_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    let dir = app.path().resource_dir().ok()?;
    if dir.join("bridge").join("FusionBambuBridge.py").exists() {
        return Some(dir);
    }
    None
}

fn product_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = dev_repo_root() {
        return Ok(dir);
    }
    packaged_root(app).ok_or_else(|| "找不到随安装包附带的 bridge".to_string())
}

fn version_text(root: &Path) -> String {
    let path = root.join("VERSION.json");
    let raw = fs::read_to_string(path).unwrap_or_else(|_| "{\"version\":\"0.1.0\"}".to_string());
    serde_json::from_str::<serde_json::Value>(&raw)
        .ok()
        .and_then(|value| value.get("version").and_then(|item| item.as_str()).map(|item| item.to_string()))
        .unwrap_or_else(|| "0.1.0".to_string())
}

fn addins_dir() -> PathBuf {
    let mut bases = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        bases.push(PathBuf::from(appdata).join("Autodesk"));
    }
    if let Ok(home) = std::env::var("HOME") {
        bases.push(
            PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("Autodesk"),
        );
    }
    for base in &bases {
        for name in ["Autodesk Fusion", "Autodesk Fusion 360"] {
            let dir = base.join(name).join("API").join("AddIns");
            if dir.is_dir() {
                return dir.join("FusionBambuBridge");
            }
        }
    }
    if cfg!(windows) {
        let appdata = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
        return PathBuf::from(appdata)
            .join("Autodesk")
            .join("Autodesk Fusion")
            .join("API")
            .join("AddIns")
            .join("FusionBambuBridge");
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home)
        .join("Library")
        .join("Application Support")
        .join("Autodesk")
        .join("Autodesk Fusion")
        .join("API")
        .join("AddIns")
        .join("FusionBambuBridge")
}

fn collect(dir: &Path, files: &mut Vec<PathBuf>) -> Result<(), String> {
    let mut entries = fs::read_dir(dir).map_err(|error| error.to_string())?.filter_map(|entry| entry.ok()).collect::<Vec<_>>();
    entries.sort_by_key(|entry| entry.file_name());
    let mut directories = Vec::new();
    let mut filenames = Vec::new();
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        if entry.path().is_dir() {
            if name != "__pycache__" {
                directories.push(entry.path());
            }
        } else if name != "payload.hash" && !name.ends_with(".pyc") {
            filenames.push(entry.path());
        }
    }
    filenames.sort();
    directories.sort();
    files.extend(filenames);
    for directory in directories {
        collect(&directory, files)?;
    }
    Ok(())
}

fn digest(dir: &Path) -> Result<String, String> {
    let mut files = Vec::new();
    collect(dir, &mut files)?;
    let mut hasher = Sha256::new();
    for path in files {
        let rel = path.strip_prefix(dir).map_err(|error| error.to_string())?;
        let rel = rel.to_string_lossy().replace('\\', "/");
        hasher.update(rel.as_bytes());
        hasher.update([0]);
        hasher.update(fs::read(&path).map_err(|error| error.to_string())?);
        hasher.update([0]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn copy_tree(from: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|error| error.to_string())?;
    for entry in fs::read_dir(from).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name == "__pycache__" || name.ends_with(".pyc") {
            continue;
        }
        let target = to.join(&name);
        if entry.path().is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn write_manifest_version(dest: &Path, version: &str) -> Result<(), String> {
    let path = dest.join("FusionBambuBridge.manifest");
    let raw = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    let mut value: serde_json::Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
    if let Some(object) = value.as_object_mut() {
        object.insert("version".to_string(), serde_json::Value::String(version.to_string()));
        object.insert("runOnStartup".to_string(), serde_json::Value::Bool(true));
    }
    fs::write(path, serde_json::to_string_pretty(&value).map_err(|error| error.to_string())?).map_err(|error| error.to_string())
}

#[tauri::command]
fn sync_bridge(app: tauri::AppHandle) -> Result<BridgeStatus, String> {
    let root = product_root(&app)?;
    let source = root.join("bridge");
    let dest = addins_dir();
    let source_hash = digest(&source)?;
    let installed_hash = fs::read_to_string(dest.join("payload.hash")).unwrap_or_default().trim().to_string();
    let version = version_text(&root);
    let copied = installed_hash != source_hash;
    if copied {
        copy_tree(&source, &dest)?;
        fs::write(dest.join("payload.hash"), format!("{source_hash}\n")).map_err(|error| error.to_string())?;
        let manifest = dest.join("FusionBambuBridge.manifest");
        let raw = fs::read_to_string(&manifest).unwrap_or_default();
        if !raw.contains(&format!("\"version\": \"{version}\"")) && !raw.contains(&format!("\"version\":\t\"{version}\"")) {
            write_manifest_version(&dest, &version)?;
        }
    }
    Ok(BridgeStatus {
        source_hash,
        installed_hash: fs::read_to_string(dest.join("payload.hash")).unwrap_or_default().trim().to_string(),
        dest: dest.display().to_string(),
        copied,
        version,
    })
}

fn percent_decode_utf8(input: &str) -> Result<String, String> {
    let raw = input.as_bytes();
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' {
            if i + 2 >= raw.len() {
                return Err("路径头编码无效".to_string());
            }
            let hi = (raw[i + 1] as char).to_digit(16).ok_or_else(|| "路径头编码无效".to_string())?;
            let lo = (raw[i + 2] as char).to_digit(16).ok_or_else(|| "路径头编码无效".to_string())?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(raw[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "路径头不是有效的 UTF-8".to_string())
}

#[tauri::command]
fn read_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn write_bytes(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let encoded_path = request
        .headers()
        .get("x-file-path")
        .ok_or_else(|| "缺少 x-file-path 请求头".to_string())?
        .to_str()
        .map_err(|_| "x-file-path 不是有效字符串".to_string())?;
    let path = percent_decode_utf8(encoded_path)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("write_bytes 需要原始字节请求体".to_string());
    };
    let target = PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    fs::write(target, bytes).map_err(|error| error.to_string())
}

#[tauri::command]
fn pick_open() -> Option<String> {
    rfd::FileDialog::new().add_filter("3MF", &["3mf"]).pick_file().map(|path| path.display().to_string())
}

#[tauri::command]
fn pick_save() -> Option<String> {
    rfd::FileDialog::new().add_filter("3MF", &["3mf"]).save_file().map(|path| path.display().to_string())
}

#[tauri::command]
fn pick_dir() -> Option<String> {
    rfd::FileDialog::new().pick_folder().map(|path| path.display().to_string())
}

#[tauri::command]
fn host_platform() -> String {
    if cfg!(windows) { "windows".to_string() } else { "posix".to_string() }
}

#[tauri::command]
fn initial_file() -> Option<String> {
    std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|path| {
            path.extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("3mf"))
                .unwrap_or(false)
                && path.is_file()
        })
        .map(|path| path.to_string_lossy().to_string())
}

#[tauri::command]
fn open_in_bambu(path: String) -> Result<String, String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err(format!("文件不存在: {path}"));
    }
    #[cfg(target_os = "windows")]
    {
        let mut candidates = vec![
            PathBuf::from(r"C:\Program Files\Bambu Studio\bambu-studio.exe"),
        ];
        if let Ok(pf) = std::env::var("ProgramFiles") {
            candidates.push(PathBuf::from(pf).join("Bambu Studio").join("bambu-studio.exe"));
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            candidates.push(PathBuf::from(local).join("Programs").join("Bambu Studio").join("bambu-studio.exe"));
        }
        for exe in candidates {
            if exe.is_file() {
                std::process::Command::new(&exe)
                    .arg(&target)
                    .spawn()
                    .map_err(|error| error.to_string())?;
                return Ok("Bambu Studio".to_string());
            }
        }
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path])
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok("系统默认程序".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .args(["-a", "BambuStudio", &path])
            .status();
        if matches!(status, Ok(s) if s.success()) {
            return Ok("Bambu Studio".to_string());
        }
        std::process::Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok("系统默认程序".to_string());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok("系统默认程序".to_string());
    }
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err(format!("路径不存在: {path}"));
    }
    #[cfg(target_os = "windows")]
    {
        if target.is_file() {
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{}", target.display()))
                .spawn()
                .map_err(|error| error.to_string())?;
        } else {
            std::process::Command::new("explorer.exe")
                .arg(&target)
                .spawn()
                .map_err(|error| error.to_string())?;
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        if target.is_file() {
            std::process::Command::new("open")
                .args(["-R", &path])
                .spawn()
                .map_err(|error| error.to_string())?;
        } else {
            std::process::Command::new("open")
                .arg(&target)
                .spawn()
                .map_err(|error| error.to_string())?;
        }
        return Ok(());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let dir = if target.is_file() { target.parent().unwrap_or(&target) } else { &target };
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|error| error.to_string())?;
        return Ok(());
    }
}

#[tauri::command]
fn file_exists(path: String) -> bool {
    PathBuf::from(path).is_file()
}

#[tauri::command]
fn launch_fusion() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let local = std::env::var("LOCALAPPDATA").map_err(|_| "没有 LOCALAPPDATA 环境变量".to_string())?;
        let prod_dir = PathBuf::from(local).join("Autodesk").join("webdeploy").join("production");
        let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
        if let Ok(entries) = fs::read_dir(&prod_dir) {
            for entry in entries.flatten() {
                let dir = entry.path();
                if !dir.is_dir() {
                    continue;
                }
                for candidate_name in ["FusionLauncher.exe", "Fusion360.exe"] {
                    let candidate = dir.join(candidate_name);
                    if candidate.is_file() {
                        let mtime = fs::metadata(&candidate)
                            .and_then(|m| m.modified())
                            .unwrap_or(std::time::UNIX_EPOCH);
                        if best.as_ref().map(|(t, _)| mtime > *t).unwrap_or(true) {
                            best = Some((mtime, candidate));
                        }
                        break;
                    }
                }
            }
        }
        let exe = best
            .map(|(_, path)| path)
            .ok_or_else(|| "找不到本机 Autodesk Fusion 启动程序，请先手动打开 Fusion。".to_string())?;
        std::process::Command::new(&exe)
            .spawn()
            .map_err(|error| format!("启动 Fusion 失败: {error}"))?;
        return Ok("Autodesk Fusion".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        for app_name in ["Autodesk Fusion", "Autodesk Fusion 360"] {
            let status = std::process::Command::new("open")
                .args(["-a", app_name])
                .status();
            if matches!(status, Ok(s) if s.success()) {
                return Ok(app_name.to_string());
            }
        }
        return Err("找不到本机 Autodesk Fusion 应用，请先手动打开 Fusion。".to_string());
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        return Err("当前平台暂不支持自动启动 Fusion。".to_string());
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceProjectEntry {
    name: String,
    folder_path: String,
    source_path: String,
    has_f3d: bool,
    modified_ms: u64,
}

fn sanitize_folder_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        "未命名项目".to_string()
    } else {
        trimmed.to_string()
    }
}

fn workspace_config_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|error| error.to_string())?;
    Ok(dir.join("workspace.json"))
}

fn default_workspace_path(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(doc_dir) = app.path().document_dir() {
        return doc_dir.join("FusionBambu3mf");
    }
    if let Ok(home) = app.path().home_dir() {
        return home.join("Documents").join("FusionBambu3mf");
    }
    PathBuf::from("FusionBambu3mf")
}

fn folder_has_3mf(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else { return false };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_file() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.to_lowercase().ends_with(".3mf") && !name.to_lowercase().ends_with(".bak") {
                return true;
            }
        }
    }
    false
}

fn allocate_project_folder(workspace_dir: &Path, project_name: &str) -> Result<(String, PathBuf), String> {
    fs::create_dir_all(workspace_dir).map_err(|error| error.to_string())?;
    let base = sanitize_folder_name(project_name);
    for idx in 1..=999 {
        let candidate_name = if idx == 1 {
            base.clone()
        } else {
            format!("{base} ({idx})")
        };
        let folder = workspace_dir.join(&candidate_name);
        if !folder.exists() || !folder_has_3mf(&folder) {
            fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
            return Ok((candidate_name, folder));
        }
    }
    Err("无法在工作目录中分配新的项目文件夹".to_string())
}

#[tauri::command]
fn get_workspace_dir(app: tauri::AppHandle) -> Result<String, String> {
    let config_path = workspace_config_file(&app)?;
    let chosen = fs::read_to_string(&config_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|v| v.get("workspaceDir").and_then(|item| item.as_str()).map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default_workspace_path(&app));
    fs::create_dir_all(&chosen).map_err(|error| format!("无法创建工作目录 {}: {error}", chosen.display()))?;
    Ok(chosen.display().to_string())
}

#[tauri::command]
fn set_workspace_dir(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("工作目录路径不能为空".to_string());
    }
    let dir = PathBuf::from(trimmed);
    fs::create_dir_all(&dir).map_err(|error| format!("无法创建工作目录: {error}"))?;
    let config_path = workspace_config_file(&app)?;
    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let value = serde_json::json!({ "workspaceDir": dir.display().to_string() });
    fs::write(&config_path, serde_json::to_string_pretty(&value).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())?;
    Ok(dir.display().to_string())
}

#[tauri::command]
fn scan_workspace(dir: String) -> Result<Vec<WorkspaceProjectEntry>, String> {
    let root = PathBuf::from(dir.trim());
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let mut results = Vec::new();
    let entries = fs::read_dir(&root).map_err(|error| error.to_string())?;
    for entry in entries.flatten() {
        let folder = entry.path();
        if !folder.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().to_string();
        if dir_name.starts_with('.') {
            continue;
        }
        let preferred = folder.join(format!("{dir_name}.3mf"));
        let mut source_path: Option<PathBuf> = if preferred.is_file() { Some(preferred) } else { None };
        let mut has_f3d = false;
        if let Ok(children) = fs::read_dir(&folder) {
            for child in children.flatten() {
                let p = child.path();
                if !p.is_file() {
                    continue;
                }
                let fname = child.file_name().to_string_lossy().to_string();
                let lower = fname.to_lowercase();
                if lower.ends_with(".bak") {
                    continue;
                }
                if lower.ends_with(".f3d") {
                    has_f3d = true;
                } else if source_path.is_none() && lower.ends_with(".3mf") {
                    source_path = Some(p);
                }
            }
        }
        if let Some(src) = source_path {
            let modified_ms = fs::metadata(&src)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            results.push(WorkspaceProjectEntry {
                name: dir_name,
                folder_path: folder.display().to_string(),
                source_path: src.display().to_string(),
                has_f3d,
                modified_ms,
            });
        }
    }
    results.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    Ok(results)
}

#[tauri::command]
fn create_workspace_project_path(workspace_dir: String, project_name: String) -> Result<String, String> {
    let ws = PathBuf::from(workspace_dir.trim());
    let (folder_name, folder) = allocate_project_folder(&ws, &project_name)?;
    Ok(folder.join(format!("{folder_name}.3mf")).display().to_string())
}

#[tauri::command]
fn import_to_workspace(source_3mf: String, workspace_dir: String) -> Result<String, String> {
    let src = PathBuf::from(source_3mf.trim());
    if !src.is_file() {
        return Err(format!("源文件不存在: {source_3mf}"));
    }
    let stem = src
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "未命名项目".to_string());
    let ws = PathBuf::from(workspace_dir.trim());
    let (folder_name, folder) = allocate_project_folder(&ws, &stem)?;
    let target = folder.join(format!("{folder_name}.3mf"));
    fs::copy(&src, &target).map_err(|error| format!("复制工程文件失败: {error}"))?;

    if let Some(parent) = src.parent() {
        let f3d_src = parent.join(format!("{stem}.f3d"));
        if f3d_src.is_file() {
            let f3d_dst = folder.join(format!("{folder_name}.f3d"));
            let _ = fs::copy(&f3d_src, &f3d_dst);
        }
        let variants_src = parent.join("变体");
        if variants_src.is_dir() {
            let variants_dst = folder.join("变体");
            let _ = copy_tree(&variants_src, &variants_dst);
        }
    }

    Ok(target.display().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            sync_bridge,
            read_bytes,
            write_bytes,
            file_exists,
            launch_fusion,
            get_workspace_dir,
            set_workspace_dir,
            scan_workspace,
            create_workspace_project_path,
            import_to_workspace,
            pick_open,
            pick_save,
            pick_dir,
            host_platform,
            initial_file,
            open_in_bambu,
            reveal_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
