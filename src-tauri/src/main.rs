#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{ipc::Response, Manager, State};
use tauri_plugin_dialog::DialogExt;

const REPOSITORY: &str = "https://github.com/sey-choi/-";

#[derive(Default, Clone, Serialize, Deserialize)]
struct Config {
    key: String,
    domain: String,
}
struct Runtime {
    config: Mutex<Config>,
    destination: Mutex<Option<PathBuf>>,
    last_saved: Mutex<Option<PathBuf>>,
    http: reqwest::Client,
}
fn config_path(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .expect("app config directory")
        .join("vworld.json")
}
fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("저장 경로를 확인해 주세요.")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    file.write_all(data)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    file.persist(path).map_err(|e| e.error.to_string())?;
    Ok(())
}
#[tauri::command]
fn settings(state: State<Runtime>) -> bool {
    !state.config.lock().unwrap().key.is_empty()
}
#[tauri::command]
fn open_repository() -> Result<(), String> {
    open::that(REPOSITORY).map_err(|err| err.to_string())
}
#[tauri::command]
fn open_vworld_application() -> Result<(), String> {
    open::that("https://www.vworld.kr/mypo/mypo_apiKey_i001.do").map_err(|err| err.to_string())
}
#[tauri::command]
fn configure(app: tauri::AppHandle, state: State<Runtime>, key: String) -> Result<(), String> {
    let mut current = state.config.lock().unwrap();
    let key = key.trim();
    if key.is_empty() && !current.key.is_empty() {
        return Ok(());
    }
    let next = Config {
        key: key.into(),
        domain: if key == current.key && !current.domain.is_empty() {
            current.domain.clone()
        } else {
            REPOSITORY.into()
        },
    };
    if next.key.is_empty()
        || !next
            .key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("인증키를 확인해 주세요.".into());
    }
    atomic_write(&config_path(&app), &serde_json::to_vec(&next).unwrap())?;
    *current = next;
    Ok(())
}
#[tauri::command]
async fn vworld(
    state: State<'_, Runtime>,
    service: String,
    params: HashMap<String, String>,
) -> Result<Response, String> {
    let cfg = state.config.lock().unwrap().clone();
    if cfg.key.is_empty() {
        return Err("API 설정에서 브이월드 인증키를 입력해 주세요.".into());
    }
    let mut query = params;
    let url = match service.as_str() {
        "search" | "address" | "wfs" | "wms" | "data" => {
            query.insert("key".into(), cfg.key);
            format!("https://api.vworld.kr/req/{service}")
        }
        "satellite" => {
            let numeric = |k: &str| {
                query
                    .get(k)
                    .and_then(|s| s.parse::<u32>().ok())
                    .ok_or("잘못된 타일 좌표")
            };
            let (x, y, z) = (numeric("x")?, numeric("y")?, numeric("z")?);
            query.clear();
            format!(
                "https://api.vworld.kr/req/wmts/1.0.0/{}/Satellite/{z}/{y}/{x}.jpeg",
                cfg.key
            )
        }
        _ => return Err("지원하지 않는 서비스입니다.".into()),
    };
    query.insert("domain".into(), cfg.domain.clone());
    let r = state
        .http
        .get(url)
        .query(&query)
        .header("Referer", cfg.domain)
        .send()
        .await
        .map_err(|_| "브이월드에 연결할 수 없습니다.")?;
    if !r.status().is_success() {
        return Err(format!("브이월드 요청 실패 (HTTP {})", r.status().as_u16()));
    }
    let bytes = r.bytes().await.map_err(|_| "응답 수신 실패")?;
    Ok(Response::new(bytes.to_vec()))
}
#[tauri::command]
async fn choose_destination(app: tauri::AppHandle, name: String) -> Result<bool, String> {
    let handle = app.clone();
    let file = tauri::async_runtime::spawn_blocking(move || {
        handle
            .dialog()
            .file()
            .set_file_name(name)
            .add_filter("ZIP 자료", &["zip"])
            .blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let path = file
        .map(|p| p.into_path())
        .transpose()
        .map_err(|e| e.to_string())?;
    if let Some(p) = &path {
        if !p
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("zip"))
        {
            return Err("파일 이름의 확장자를 .zip으로 지정해 주세요.".into());
        }
    }
    let selected = path.is_some();
    *app.state::<Runtime>().destination.lock().unwrap() = path;
    Ok(selected)
}
#[tauri::command]
fn save_zip(state: State<Runtime>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("ZIP 자료 오류".into());
    };
    let path = state
        .destination
        .lock()
        .unwrap()
        .take()
        .ok_or("저장 경로를 선택해 주세요.")?;
    atomic_write(&path, data)?;
    *state.last_saved.lock().unwrap() = Some(path);
    Ok(())
}
#[tauri::command]
fn open_saved(state: State<Runtime>, folder: bool) -> Result<(), String> {
    let path = state
        .last_saved
        .lock()
        .unwrap()
        .clone()
        .ok_or("저장된 ZIP 파일이 없습니다.")?;
    let target = if folder {
        path.parent().ok_or("저장 폴더를 찾을 수 없습니다.")?
    } else {
        path.as_path()
    };
    open::that(target).map_err(|e| format!("열 수 없습니다. {e}"))
}
#[tauri::command]
async fn apply_portable_update(
    webview: tauri::Webview,
    rid: tauri::ResourceId,
) -> Result<(), String> {
    let update = webview
        .resources_table()
        .get::<tauri_plugin_updater::Update>(rid)
        .map_err(|e| e.to_string())?;
    let mut update = (*update).clone();
    update.timeout = Some(Duration::from_secs(120));
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    replace_and_restart(&exe, &bytes).map_err(|e| e.to_string())?;
    webview.app_handle().exit(0);
    Ok(())
}

fn replace_and_restart(exe: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::ErrorKind;
    let folder = exe.parent().ok_or(ErrorKind::InvalidInput)?;
    // Stage on the same volume before touching the running executable.
    let mut staged = tempfile::NamedTempFile::new_in(folder)?;
    staged.write_all(bytes)?;
    staged.as_file().sync_all()?;
    let staged = staged.into_temp_path();
    let previous = exe.with_extension("exe.previous");
    // A running previous copy keeps this file locked and blocks a competing update.
    match fs::remove_file(&previous) {
        Ok(()) => (),
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        Err(e) => return Err(e),
    }
    fs::rename(exe, &previous)?;
    if let Err(e) = staged.persist_noclobber(exe) {
        fs::rename(&previous, exe)?;
        return Err(e.error);
    }
    if let Err(e) = std::process::Command::new(exe).current_dir(folder).spawn() {
        fs::remove_file(exe)?;
        fs::rename(&previous, exe)?;
        return Err(e);
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let cfg = fs::read(config_path(app.handle()))
                .ok()
                .and_then(|v| serde_json::from_slice(&v).ok())
                .unwrap_or_default();
            app.manage(Runtime {
                config: Mutex::new(cfg),
                destination: Mutex::new(None),
                last_saved: Mutex::new(None),
                http: reqwest::Client::builder()
                    .timeout(Duration::from_secs(20))
                    .build()?,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            apply_portable_update,
            settings,
            configure,
            open_repository,
            open_vworld_application,
            vworld,
            choose_destination,
            save_zip,
            open_saved
        ])
        .run(tauri::generate_context!())
        .expect("Tauri startup failed");
}
