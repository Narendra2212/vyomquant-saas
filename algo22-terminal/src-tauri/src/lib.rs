// The desktop shell is a thin Tauri wrapper around the same SPA the web app serves. All
// application logic lives in the frontend and talks to the API over HTTPS, so this crate
// registers NO IPC commands.
//
// WHY `invoke_handler` AND THE `greet` COMMAND ARE GONE
// ----------------------------------------------------
// This file used to carry `tauri create`'s scaffolding verbatim: a `greet(name) -> String`
// command wired up through `.invoke_handler(tauri::generate_handler![greet])`. Nothing
// under `algo22-terminal/src/` ever called it -- there is no `invoke(` anywhere in the
// frontend or its tests -- so it was dead code that was nonetheless reachable from the
// webview.
//
// That matters here more than it would in most apps. Desktop 0.1.2 exists ONLY because
// 0.1.0 and 0.1.1 embedded a Tauri runtime affected by GHSA-7gmj-67g7-phm9 /
// CVE-2026-42184, an ORIGIN-CONFUSION flaw whose whole effect is letting a remote page
// invoke IPC commands the app means to keep for its own local content. The fix for that
// CVE is the runtime bump; keeping a command registered that no one calls is simply
// leaving a door in the wall for no reason. An empty command surface is the one state
// that cannot be reached by that class of bug.
//
// If a genuine native capability is needed later, add the command and its permission
// deliberately -- `capabilities/` is where the grant is declared -- rather than inheriting
// a handler from a template.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
