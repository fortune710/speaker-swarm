/// Smoke command: proves the Rust core is linked into the shell.
#[tauri::command]
fn core_version() -> &'static str {
    swarm_core::VERSION
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![core_version])
        .run(tauri::generate_context!())
        .expect("error while running Swarm Speaker desktop");
}
