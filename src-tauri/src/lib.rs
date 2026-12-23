mod legacy;
mod sidecar;
mod storage;

use std::path::PathBuf;
use std::sync::Arc;

use base64::Engine;
use serde_json::Value;
use tauri::{Emitter, Manager, RunEvent, State};

use sidecar::{local_error, Launch, Sidecar};

/// Forwards one operation to the Java sidecar. For "test" and "connect" the saved secrets are
/// filled in from the OS keyring here, so the UI never has to hold stored passwords.
#[tauri::command]
async fn kafka_call(sidecar: State<'_, Sidecar>, method: String, mut params: Value) -> Result<Value, Value> {
    if method == "test" || method == "connect" {
        fill_secrets(&mut params).map_err(|e| local_error("KEYRING_ERROR", &e))?;
    }
    sidecar.call(&method, params).await
}

fn fill_secrets(params: &mut Value) -> Result<(), String> {
    let Some(conn) = params.get_mut("conn") else { return Ok(()) };
    let id = conn.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    if id.is_empty() {
        return Ok(());
    }
    if conn.get("password").map_or(true, Value::is_null) {
        if let Some(pw) = storage::secret_get(&id)? {
            conn["password"] = Value::String(pw);
        }
    }
    if let Some(ssl) = conn.get_mut("ssl").filter(|t| t.is_object()) {
        for (field, suffix) in [("keystorePassword", "keystore"), ("truststorePassword", "truststore")] {
            if ssl.get(field).map_or(true, Value::is_null) {
                if let Some(pw) = storage::secret_get(&format!("{id}:{suffix}"))? {
                    ssl[field] = Value::String(pw);
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn doc_read(name: String) -> Result<Value, String> {
    storage::read_document(&name)
}

#[tauri::command]
fn doc_write(name: String, value: Value) -> Result<(), String> {
    storage::write_document(&name, &value)
}

/// Connections saved by the Electron app (v1), for the UI to import on first start.
#[tauri::command]
fn legacy_connections() -> Result<Option<Value>, String> {
    legacy::read()
}

#[tauri::command]
fn data_dir() -> String {
    storage::data_dir().display().to_string()
}

#[tauri::command]
fn secret_get(key: String) -> Result<Option<String>, String> {
    storage::secret_get(&key)
}

#[tauri::command]
fn secret_set(key: String, value: String) -> Result<(), String> {
    storage::secret_set(&key, &value)
}

#[tauri::command]
fn secret_delete(key: String) -> Result<(), String> {
    storage::secret_delete(&key)
}

/// Files picked by the user through the native open/save dialogs.
#[tauri::command]
fn file_read_text(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn file_read_base64(path: String) -> Result<String, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
fn file_write_text(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn file_write_base64(path: String, data: String) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| format!("{path}: {e}"))
}

const ALLOWED_URL_PREFIX: &str = "https://github.com/sametakbal/kafka-suite";

fn validate_external_url(url: &str) -> Result<&str, String> {
    if !url.starts_with(ALLOWED_URL_PREFIX)
        || url.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("Refused to open disallowed URL".to_string());
    }
    Ok(url)
}

/// Opens a verified project URL (e.g. a GitHub release page) in the user's default browser.
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let url = validate_external_url(&url)?;
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(url);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut c = std::process::Command::new("rundll32.exe");
        c.args(["url.dll,FileProtocolHandler", url]);
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(url);
        c
    };
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("failed to open browser: {e}"))?;
    Ok(())
}

/// Bundled runtime + jar when installed; in development falls back to the local build and the
/// JDK on JAVA_HOME / PATH.
fn resolve_launch(resource_dir: Option<PathBuf>) -> Launch {
    let java_exe = if cfg!(windows) { "java.exe" } else { "java" };
    let work_dir = storage::data_dir().join("logs");

    if let Some(dir) = resource_dir {
        let java = dir.join("runtime").join("bin").join(java_exe);
        let jar = dir.join("kafka-sidecar.jar");
        if java.exists() && jar.exists() {
            return Launch { java, jar, work_dir };
        }
        if jar.exists() {
            return Launch { java: system_java(java_exe), jar, work_dir };
        }
    }
    let jar = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("sidecar")
        .join("target")
        .join("kafka-sidecar.jar");
    Launch { java: system_java(java_exe), jar, work_dir }
}

fn system_java(java_exe: &str) -> PathBuf {
    std::env::var_os("JAVA_HOME")
        .map(|home| PathBuf::from(home).join("bin").join(java_exe))
        .filter(|p| p.exists())
        .unwrap_or_else(|| PathBuf::from(java_exe))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // Tauri canonicalizes the exe path, which on Windows yields a `\\?\` verbatim path;
            // keep the plain form the JVM and its class path handling expect.
            let resource_dir = app.path().resource_dir().ok().map(|d| dunce::simplified(&d).to_path_buf());
            let launch = resolve_launch(resource_dir);
            // Live tail records arrive as sidecar events and go straight to the webview.
            let handle = app.handle().clone();
            let events: sidecar::EventSink = Arc::new(move |name, data| {
                let _ = handle.emit(name, data);
            });
            app.manage(Sidecar::new(launch, events));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            kafka_call,
            doc_read,
            doc_write,
            legacy_connections,
            data_dir,
            secret_get,
            secret_set,
            secret_delete,
            file_read_text,
            file_read_base64,
            file_write_text,
            file_write_base64,
            open_external_url
        ])
        .build(tauri::generate_context!())
        .expect("error while building kafka-suite");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let sidecar = handle.state::<Sidecar>();
            tauri::async_runtime::block_on(sidecar.shutdown());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn explicit_password_is_not_overwritten() {
        let mut p = json!({ "conn": { "id": "", "password": "typed" } });
        fill_secrets(&mut p).unwrap();
        assert_eq!(p["conn"]["password"], "typed");
    }

    #[test]
    fn external_url_validation_allows_only_project_github_urls() {
        assert!(validate_external_url("https://github.com/sametakbal/kafka-suite/releases/tag/v2.1.0").is_ok());
        assert!(validate_external_url("https://example.com/evil").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("https://github.com/sametakbal/kafka-suite/releases\nrm -rf").is_err());
    }
}
