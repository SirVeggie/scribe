//! Scribe desktop: a native window over the same daemon and UI the browser uses.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod audio_sessions;
mod board;
mod docking;
mod downloads;
#[cfg(windows)]
mod drops;
#[cfg(windows)]
mod embeds;
#[cfg(windows)]
mod keys;
mod layout;
#[cfg(target_os = "linux")]
mod idle_spin;
#[cfg(target_os = "linux")]
mod monitor_zoom;
mod startup;
mod tray;

use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::CapabilityBuilder;
use tauri::webview::{NewWindowResponse, PageLoadPayload};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub(crate) const MAIN: &str = "main";
/// Labels of the windows that show one page on their own (public/popout.js).
pub(crate) const CHILD_PREFIX: &str = "child-";
const CHILD_SIZE: (f64, f64) = (960.0, 720.0);
/// WebView2 arguments for every window. They share one data folder, so the arguments must match.
/// Setting them replaces wry's defaults, which are kept here; autoplay lets notification sounds
/// and page sounds play without a click first (#564).
pub(crate) const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";
/// Run in every window's board. Only WebView2 lets embeds.rs drop framing headers from embedded sites; elsewhere
/// the board checks sites first, as in a browser (public/views.js). WebKitGTK and WKWebView also can't say
/// which frame a navigation comes from, so embeds.rs's hold on component frames is Windows-only too.
const INIT_SCRIPT: &str = if cfg!(windows) { "" } else { "window.__SCRIBE_NO_FRAMING__ = true;" };

/// Why the daemon last failed to start, for the offline page.
#[derive(Default)]
struct DaemonError(Mutex<Option<String>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DaemonStatus {
    board: String,
    running: bool,
    error: Option<String>,
}

#[tauri::command]
async fn desktop_state(window: WebviewWindow) -> layout::DesktopState {
    layout::desktop_state(&window)
}

#[tauri::command]
async fn window_action(window: WebviewWindow, action: String) -> Result<(), String> {
    let result = match action.as_str() {
        "minimize" => window.minimize(),
        "toggle-maximize" => {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }
        "close" => window.close(),
        "drag-child" => {
            docking::watch(&window);
            window.start_dragging()
        }
        "toggle-compact" => {
            layout::toggle_compact(&window);
            Ok(())
        }
        // The board page lost the daemon. Swap it for the offline page, which comes back when it can.
        "daemon-offline" => {
            if board::is_running() {
                return Ok(());
            }
            let mut url = offline_url();
            url.set_fragment(window.url().ok().as_ref().and_then(Url::fragment));
            window.navigate(url)
        }
        _ => return Err(format!("Unknown window action: {action}")),
    };
    result.map_err(|err| err.to_string())
}

/// The board's shortcut table with the user's remapping (#1022), for the keys caught natively.
#[derive(serde::Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct KeyBinding {
    pub action: String,
    /// Windows virtual key.
    pub key: u32,
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

#[tauri::command]
fn key_map(bindings: Vec<KeyBinding>) {
    #[cfg(windows)]
    keys::set_key_map(bindings);
    #[cfg(not(windows))]
    let _ = bindings;
}

/// The shell reports whether focus is in an embedded site, which gets the board's shortcuts natively.
#[tauri::command]
fn key_focus(window: WebviewWindow, embed: bool) {
    #[cfg(windows)]
    keys::set_embed_focus(window.label(), embed);
    #[cfg(not(windows))]
    let _ = (window, embed);
}

#[tauri::command]
async fn set_desktop_setting(
    window: WebviewWindow,
    name: String,
    value: bool,
) -> Result<layout::DesktopState, String> {
    match name.as_str() {
        "compactOnTop" => layout::set_compact_on_top(&window, value),
        "openFromAgents" => board::write_registration(value),
        "closeToTray" => {
            layout::set_close_to_tray(&window, value);
            tray::set_enabled(window.app_handle(), value);
        }
        "launchAtStartup" => startup::set_enabled(value)?,
        "reducedMotion" => layout::set_reduced_motion(&window, value),
        "dockChildWindows" => layout::set_dock_child_windows(&window, value),
        _ => return Err(format!("Unknown desktop setting: {name}")),
    }
    Ok(layout::desktop_state(&window))
}

/// A page in a window of its own: `open` it (or bring it forward when it is open), `focus` it, or
/// `focus-main` to bring the main window forward from one.
#[tauri::command]
async fn child_window(
    app: AppHandle,
    action: String,
    id: String,
    title: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
    origin: Option<String>,
) -> Result<(), String> {
    match action.as_str() {
        "open" => open_child(&app, &id, title.as_deref().unwrap_or("Scribe"), x.zip(y), origin.as_deref()).map_err(|err| err.to_string()),
        "focus" => {
            if let Some(window) = app.get_webview_window(&child_label(&id)) {
                raise(&window);
            }
            Ok(())
        }
        "focus-main" => {
            show_main(&app, None);
            Ok(())
        }
        _ => Err(format!("Unknown child window action: {action}")),
    }
}

/// Keep in sync with labelOf in public/popout.js.
fn child_label(id: &str) -> String {
    let safe: String = id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' { ch } else { '_' })
        .collect();
    format!("{CHILD_PREFIX}{safe}")
}

fn raise(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// The board again, told to show one page: its own title bar, no tab strip, at `at` on screen.
/// `origin` is the board it came from: this device's, or another device's through the gateway (#905).
fn open_child(app: &AppHandle, id: &str, title: &str, at: Option<(f64, f64)>, origin: Option<&str>) -> Result<(), Box<dyn std::error::Error>> {
    let label = child_label(id);
    if let Some(window) = app.get_webview_window(&label) {
        raise(&window);
        return Ok(());
    }
    let base = match origin.map(|origin| format!("{origin}/").parse::<Url>()) {
        Some(Ok(url)) if board::is_board_origin(&url) => url.origin().ascii_serialization(),
        Some(_) => return Err("Not a board origin".into()),
        None => board::base_url(),
    };
    let mut url: Url = format!("{base}/").parse()?;
    url.query_pairs_mut().append_pair("popout", id);
    let board_origin = url.origin();
    let allowed = move |url: &Url| url.origin() == board_origin || board::is_board_origin(url);
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title(title)
        .additional_browser_args(BROWSER_ARGS)
        .initialization_script(INIT_SCRIPT)
        .zoom_hotkeys_enabled(true)
        .on_page_load(page_loaded)
        .disable_drag_drop_handler()
        .on_download(downloads::handle)
        .inner_size(CHILD_SIZE.0, CHILD_SIZE.1)
        .min_inner_size(320.0, 240.0)
        .decorations(true)
        .on_new_window(|url, _| {
            board::open_external(url.as_str());
            NewWindowResponse::Deny
        })
        .on_navigation({
            let allowed = allowed.clone();
            move |url| {
                // WebKitGTK asks about every frame here; top_nav guards the window's own document.
                if cfg!(target_os = "linux") || allowed(url) {
                    return true;
                }
                board::open_external(url.as_str());
                false
            }
        });
    if let Some((x, y)) = at {
        builder = builder.position(x, y);
    }
    let window = builder.build()?;
    #[cfg(target_os = "linux")]
    let _ = allowed;
    // Stripped after the build for the same reason as the main window's.
    window.set_decorations(false)?;
    #[cfg(windows)]
    {
        keys::install(&window);
        embeds::install(&window, board::port());
        drops::install(&window);
    }
    Ok(())
}

/// For the offline page: whether the daemon answers, optionally after trying to start it.
#[tauri::command]
async fn daemon_status(app: AppHandle, start: bool) -> DaemonStatus {
    let last_error = app.state::<DaemonError>();
    if start {
        let result = tauri::async_runtime::spawn_blocking(board::ensure_daemon)
            .await
            .unwrap_or_else(|err| Err(err.to_string()));
        *last_error.0.lock().unwrap() = result.err();
    }
    let error = last_error.0.lock().unwrap().clone();
    DaemonStatus {
        board: format!("{}/", board::base_url()),
        running: board::is_running(),
        error,
    }
}

/// A loaded page is zoomed again to its monitor's scale (monitor_zoom.rs).
fn page_loaded(window: WebviewWindow, payload: PageLoadPayload<'_>) {
    #[cfg(target_os = "linux")]
    if payload.event() == tauri::webview::PageLoadEvent::Finished {
        monitor_zoom::follow(&window, true);
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (window, payload);
}

/// The bundled page (splash/index.html) shown while the daemon is down, where Tauri serves it.
fn offline_url() -> Url {
    let origin = if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" };
    format!("{origin}/index.html").parse().expect("valid offline page URL")
}

/// The board's own window.
fn build_main(app: &AppHandle, tab: Option<&str>) -> tauri::Result<WebviewWindow> {
    let base = board::base_url();
    let board_url: Url = format!("{base}/").parse().expect("valid board URL");
    let board_origin = board_url.origin();
    let offline_origin = offline_url().origin();
    let allowed = move |url: &Url| url.origin() == board_origin || url.origin() == offline_origin || board::is_board_origin(url);
    let mut url = if board::is_running() { board_url } else { offline_url() };
    if let Some(tab) = tab {
        url.set_fragment(Some(tab));
    }
    let window = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(url))
        .title("Scribe")
        .additional_browser_args(BROWSER_ARGS)
        .initialization_script(INIT_SCRIPT)
        .zoom_hotkeys_enabled(true)
        .on_page_load(page_loaded)
        // Let the board's HTML drop handlers receive files on Windows.
        .disable_drag_drop_handler()
        .on_download(downloads::handle)
        .inner_size(1280.0, 800.0)
        .min_inner_size(320.0, 240.0)
        .decorations(true)
        .visible(false)
        .on_new_window(|url, _| {
            board::open_external(url.as_str());
            NewWindowResponse::Deny
        })
        .on_navigation({
            let allowed = allowed.clone();
            move |url| {
                // WebKitGTK asks about every frame here; top_nav guards the window's own document.
                if cfg!(target_os = "linux") || allowed(url) {
                    return true;
                }
                board::open_external(url.as_str());
                false
            }
        })
        .build()?;
    #[cfg(target_os = "linux")]
    let _ = allowed;
    // Created with decorations and stripped here: a window built undecorated comes out a
    // caption-height taller than asked, and that extra height leaks into the saved layout.
    window.set_decorations(false)?;
    layout::apply_initial(&window);
    #[cfg(windows)]
    {
        keys::install(&window);
        embeds::install(&window, board::port());
        drops::install(&window);
    }
    Ok(window)
}

/// Bring the main window forward, building it again if it was let go in the tray.
pub(crate) fn show_main(app: &AppHandle, tab: Option<&str>) {
    let window = match app.get_webview_window(MAIN) {
        Some(window) => window,
        None => match build_main(app, tab) {
            Ok(window) => window,
            Err(err) => {
                eprintln!("Could not open the Scribe window: {err}");
                return;
            }
        },
    };
    focus(&window);
}

/// Show the window, from the taskbar, the tray, or nowhere yet.
fn focus(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    tray::shown(window.app_handle());
    let _ = window.set_focus();
    layout::push_state(window);
}

fn select_tab(window: &WebviewWindow, tab: &str) {
    let _ = window.eval(format!("location.hash = {tab:?}"));
}

fn quit(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        layout::remember(&window);
    }
    app.exit(0);
}

/// Quit as the tray's Quit does when the session ends (SIGTERM from systemd on logout), or on Ctrl+C
/// or a closed terminal. Killed outright, the layout went unsaved and the webview lost its storage
/// writes that hadn't reached disk yet, like the agent sidebar's width.
#[cfg(target_os = "linux")]
fn quit_on_signals(app: &AppHandle) {
    const SIGHUP: i32 = 1;
    const SIGINT: i32 = 2;
    const SIGTERM: i32 = 15;
    for signal in [SIGHUP, SIGINT, SIGTERM] {
        let app = app.clone();
        glib_unix::unix_signal_add_local(signal, move || {
            // On a worker: this runs on the main thread outside the event loop's callback, where
            // the CEF runtime's blocking window getters (layout::remember) would wait forever.
            let app = app.clone();
            std::thread::spawn(move || quit(&app));
            glib::ControlFlow::Break
        });
    }
}

/// Chromium (CEF) on Linux, WebView2 through wry on Windows.
#[cfg(target_os = "linux")]
fn runtime() -> tauri_runtime_cef::Cef {
    use tauri_runtime_cef::{AutoplayPolicy, Cef, RemoteDebugging};
    let mut cef = Cef::default().autoplay(AutoplayPolicy::NoUserGestureRequired);
    // Spike: extra Chromium switches to try, as SCRIBE_CEF_ARGS="name=value,flag".
    for arg in std::env::var("SCRIBE_CEF_ARGS").unwrap_or_default().split(',').filter(|arg| !arg.is_empty()) {
        let (name, value) = arg.split_once('=').unwrap_or((arg, ""));
        cef = cef.command_line_arg(name, (!value.is_empty()).then(|| value.to_string()));
    }
    // For measuring and debugging the board: SCRIBE_CEF_DEBUG_PORT=9222 opens Chrome's DevTools protocol on localhost.
    match std::env::var("SCRIBE_CEF_DEBUG_PORT").ok().and_then(|port| port.parse().ok()) {
        Some(port) => cef.remote_debugging(RemoteDebugging::Port { port, allowed_origins: Vec::new() }),
        None => cef,
    }
}

#[cfg(windows)]
fn runtime() -> tauri_runtime_wry::Wry {
    tauri_runtime_wry::Wry::default()
}

#[cfg_attr(target_os = "linux", tauri_runtime_cef::cef_entry_point)]
fn main() {
    let args: Vec<String> = std::env::args().collect();

    tauri::Builder::default()
        .runtime(runtime())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let tab = board::tab_from_args(&argv);
            match app.get_webview_window(MAIN) {
                Some(window) => {
                    focus(&window);
                    if let Some(tab) = tab {
                        select_tab(&window, &tab);
                    }
                }
                None => show_main(app, tab.as_deref()),
            }
        }))
        .invoke_handler(tauri::generate_handler![
            desktop_state,
            window_action,
            set_desktop_setting,
            daemon_status,
            child_window,
            key_focus,
            key_map
        ])
        .on_window_event(layout::on_window_event)
        .setup(move |app| {
            #[cfg(windows)]
            audio_sessions::start();
            #[cfg(target_os = "linux")]
            {
                quit_on_signals(app.handle());
                if idle_spin::stop() == 0 {
                    eprintln!("Found no CEF work source to remove; the main thread may spin while idle (idle_spin.rs)");
                }
            }
            let daemon_error = board::ensure_daemon().err();
            app.manage(DaemonError(Mutex::new(daemon_error)));
            let open_from_agents = board::read_registration().is_none_or(|registration| registration.open_from_agents);
            board::write_registration(open_from_agents);

            let base = board::base_url();
            // Only the board's own origin gets IPC. Tab pages (each on its own *.localhost origin) and embedded sites do not.
            app.add_capability(
                CapabilityBuilder::new("scribe")
                    .remote(format!("{base}/*"))
                    // Another device's board through the daemon's peer gateway (#905); its pages are on
                    // <label>.d-<id>.localhost and get no IPC.
                    .remote(format!("http://d-*.localhost:{}/*", board::port()))
                    .window(MAIN)
                    .window(format!("{CHILD_PREFIX}*"))
                    .permission("core:window:allow-start-dragging")
                    .permission("core:window:allow-internal-toggle-maximize")
                    .permission("allow-desktop-state")
                    .permission("allow-window-action")
                    .permission("allow-set-desktop-setting")
                    .permission("allow-daemon-status")
                    .permission("allow-child-window")
                    .permission("allow-key-focus"),
            )?;
            let layout = layout::load(app.handle());
            let close_to_tray = layout.close_to_tray();
            app.manage(layout);
            #[cfg(windows)]
            app.manage(embeds::FrameTargets::default());
            tray::set_enabled(app.handle(), close_to_tray);
            startup::refresh();

            // Started with the OS and kept in the tray: no board window until it is opened.
            let autostart = args.iter().any(|arg| arg == startup::ARG);
            if autostart && close_to_tray {
                tray::start_sounds(app.handle());
            } else {
                let window = build_main(app.handle(), board::tab_from_args(&args).as_deref())?;
                focus(&window);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running Scribe")
        .run(|app, event| {
            // The main window was let go in the tray (tray::hidden): the app lives on there.
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = &event {
                if tray::holds_app(app) {
                    api.prevent_exit();
                }
            }
        });
}
