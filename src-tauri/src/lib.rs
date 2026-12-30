//! The desktop shell.
//!
//! Thin on purpose: it owns the window, the loopback HTTP client the webview cannot make itself, and
//! the extension host process (`runtime.rs`). Everything the user sees is the same Svelte build the
//! browser and the phone run.

mod runtime;
mod save;

use tauri::Manager;

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let url = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none() || !url.username().is_empty() || url.password().is_some()
    {
        return Err("Invalid chapter address".into());
    }
    #[cfg(target_os = "linux")]
    {
        let mut child = std::process::Command::new("xdg-open")
            .arg(url.as_str()).spawn().map_err(|e| e.to_string())?;
        std::thread::spawn(move || { let _ = child.wait(); });
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    Err("Copy the address into your browser".into())
}

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(feature = "hardlyui")]
    let builder = builder.plugin(tauri_plugin_visual_editor::init());

    builder
        // The extension host is not ours to add CORS headers to, so loopback calls go through Rust.
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .manage(runtime::RuntimeState::default())
        .invoke_handler(tauri::generate_handler![
            open_external,
            runtime::mihon_runtime_start,
            runtime::mihon_runtime_status,
            runtime::mihon_runtime_stop,
            // Saving a file the page asked for: a webview has no downloads of its own.
            save::save_file,
        ])
        .build(tauri::generate_context!())
        .expect("the app configuration is invalid")
        .run(|app, event| {
            // A child that outlives the window holds the port, and the next launch fails with
            // "address already in use" for no visible reason.
            if let tauri::RunEvent::Exit = event {
                runtime::stop(&app.state::<runtime::RuntimeState>());
            }
        });
}
