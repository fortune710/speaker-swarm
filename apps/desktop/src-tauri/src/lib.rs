mod capture;

/// Smoke command: proves the Rust core is linked into the shell.
#[tauri::command]
fn core_version() -> &'static str {
    swarm_core::VERSION
}

pub fn run() {
    tauri::Builder::default()
        .manage(capture::CaptureState::default())
        .invoke_handler(tauri::generate_handler![
            core_version,
            capture::capture_clock,
            capture::capture_supported,
            capture::capture_list_sources,
            capture::capture_start,
            capture::capture_select_source,
            capture::capture_retry,
            capture::capture_stop,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Swarm Speaker desktop");
}
