//! Board shortcuts for every frame, including embedded sites.
//!
//! A cross-origin embed keeps its key events to itself, so neither the board page nor its
//! injected key script ever sees them. WebView2 raises AcceleratorKeyPressed for the whole
//! webview before any frame does, so the shortcuts are caught here instead, but only while focus
//! is in such an embed (the shell reports it through `key_focus`). The board and Scribe's page
//! frames get first refusal, as in a browser: pages that use a shortcut keep it, and the key script
//! forwards the rest. Keys a browser keeps for itself are caught here everywhere.
//!
//! On Linux, CEF's (patched, see vendor/tauri-runtime-cef) pre-key hook does the same, and also
//! takes the keys Chrome style CEF would run itself before the page sees them (#1105): its Ctrl+W
//! closed the browser and left the window black.

use tauri::WebviewWindow;
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2Controller, ICoreWebView2Profile2, ICoreWebView2_13,
    COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE, COREWEBVIEW2_KEY_EVENT_KIND,
    COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_PHYSICAL_KEY_STATUS,
};
#[cfg(windows)]
use webview2_com::{
    AcceleratorKeyPressedEventHandler, CallDevToolsProtocolMethodCompletedHandler,
    ClearBrowsingDataCompletedHandler, ZoomFactorChangedEventHandler,
};
use std::sync::Mutex;
#[cfg(windows)]
use windows::core::{w, Interface};
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};

use crate::{layout, KeyBinding};

enum Shortcut {
    /// Ctrl+Shift+M
    Compact,
    /// Board actions the page runs through `window.scribeShortcut`. Ctrl+Shift+T reopens the
    /// last closed tab; Ctrl+Z stays with the page for text undo.
    Board(String),
    /// F5 / Ctrl+R: drop the webview's HTTP cache, then reload, so embedded sites are not stale.
    /// In an embed only that frame reloads.
    Reload,
}

/// Windows whose focus is in a frame that is neither the board nor one of its pages.
static EMBED_FOCUS: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn set_embed_focus(label: &str, embed: bool) {
    let mut focused = EMBED_FOCUS.lock().unwrap();
    focused.retain(|other| other != label);
    if embed {
        focused.push(label.to_owned());
    }
}

fn embed_focused(label: &str) -> bool {
    EMBED_FOCUS.lock().unwrap().iter().any(|other| other == label)
}

/// Keys a browser keeps from pages (tabs, windows, reload), and the app's own window key.
/// Everything else reaches the focused frame first unless that frame is an embed.
#[cfg(any(windows, test))]
fn reserved(shortcut: &Shortcut) -> bool {
    match shortcut {
        Shortcut::Compact | Shortcut::Reload => true,
        Shortcut::Board(action) => matches!(
            action.as_str(),
            "next-tab" | "prev-tab" | "close-tab" | "new-page" | "reopen" | "prev-space" | "next-space"
        ),
    }
}

/// Board actions the shell may run natively. Anything else in a key map is ignored.
const NATIVE_ACTIONS: &[&str] = &[
    "new-page", "close-tab", "reopen", "next-tab", "prev-tab", "download", "palette", "library", "spaces",
    "prev-space", "next-space", "help", "settings", "agent-settings", "agent-dock", "agent-side", "agent-full",
];

/// The user's shortcut table from the board (#1022); None until it is sent, which keeps the built-in keys.
static KEY_MAP: Mutex<Option<Vec<KeyBinding>>> = Mutex::new(None);

pub fn set_key_map(bindings: Vec<KeyBinding>) {
    *KEY_MAP.lock().unwrap() = Some(known_bindings(bindings));
}

fn known_bindings(bindings: Vec<KeyBinding>) -> Vec<KeyBinding> {
    bindings.into_iter().filter(|b| NATIVE_ACTIONS.contains(&b.action.as_str())).collect()
}

// Windows virtual keys, which public/keymap.js sends on every platform.
const VK_TAB: u32 = 0x09;
const VK_PRIOR: u32 = 0x21;
const VK_NEXT: u32 = 0x22;
const VK_F5: u32 = 0x74;
const VK_OEM_COMMA: u32 = 0xBC;

fn shortcut_for(key: u32, ctrl: bool, shift: bool, alt: bool) -> Option<Shortcut> {
    shortcut_in(KEY_MAP.lock().unwrap().as_deref(), key, ctrl, shift, alt)
}

fn shortcut_in(map: Option<&[KeyBinding]>, key: u32, ctrl: bool, shift: bool, alt: bool) -> Option<Shortcut> {
    // Reload and Compact are the shell's own and can't be remapped (public/keymap.js keeps them free).
    if !alt && (key == VK_F5 || (ctrl && key == u32::from(b'R'))) {
        return Some(Shortcut::Reload);
    }
    if ctrl && shift && !alt && key == u32::from(b'M') {
        return Some(Shortcut::Compact);
    }
    if let Some(map) = map {
        return map
            .iter()
            .find(|b| b.key == key && b.ctrl == ctrl && b.shift == shift && b.alt == alt)
            .map(|b| Shortcut::Board(b.action.clone()));
    }
    builtin_shortcut(key, ctrl, shift, alt).map(|action| Shortcut::Board(action.to_owned()))
}

/// The default keys, for a board that hasn't sent its table (older UI, or before it loads).
fn builtin_shortcut(key: u32, ctrl: bool, shift: bool, alt: bool) -> Option<&'static str> {
    if ctrl && ((alt && key == u32::from(b'S')) || (!alt && key == VK_OEM_COMMA)) {
        return Some(if shift { "agent-settings" } else { "settings" });
    }
    // Thread settings and actions are handled in chat, where focus can be checked.
    if alt {
        return None;
    }
    if !ctrl {
        return None;
    }
    if key == VK_TAB {
        return Some(if shift { "prev-tab" } else { "next-tab" });
    }
    if shift && (key == VK_PRIOR || key == VK_NEXT) {
        return Some(if key == VK_PRIOR { "prev-space" } else { "next-space" });
    }
    match (u8::try_from(key).ok()?, shift) {
        (b'T', true) => Some("reopen"),
        (b'T' | b'N', false) => Some("new-page"),
        (b'D', false) => Some("palette"),
        (b'S', false) => Some("download"),
        (b'H', false) => Some("help"),
        (b'E', false) => Some("spaces"),
        (b'B', false) => Some("library"),
        (b'W', false) => Some("close-tab"),
        (b'K', false) => Some("agent-dock"),
        (b'L', false) => Some("agent-side"),
        (b'L', true) => Some("agent-full"),
        _ => None,
    }
}

/// Holding Ctrl+Tab keeps cycling, like a browser. Everything else fires once per press.
fn repeats(shortcut: &Shortcut) -> bool {
    matches!(shortcut, Shortcut::Board(action) if action == "next-tab" || action == "prev-tab")
}

#[cfg(windows)]
fn pressed(key: u16) -> bool {
    unsafe { GetKeyState(key as i32) < 0 }
}

#[cfg(windows)]
/// Drop the HTTP cache (disk + memory), then reload. A plain Reload reuses cached embed HTML.
/// `reload` runs once the cache is gone (or could not be dropped).
unsafe fn reload_dropping_http_cache(controller: &ICoreWebView2Controller, reload: impl Fn(&ICoreWebView2) + Clone + 'static) {
    let Ok(core) = controller.CoreWebView2() else {
        return;
    };
    if drop_http_cache_then(core.clone(), reload.clone()).is_err() {
        reload(&core);
    }
}

#[cfg(windows)]
unsafe fn drop_http_cache_then(core: ICoreWebView2, reload: impl Fn(&ICoreWebView2) + Clone + 'static) -> windows::core::Result<()> {
    let after_disk = core.clone();
    let handler = ClearBrowsingDataCompletedHandler::create(Box::new(move |_| {
        unsafe {
            if clear_memory_cache_then(after_disk.clone(), reload.clone()).is_err() {
                reload(&after_disk);
            }
        }
        Ok(())
    }));
    core.cast::<ICoreWebView2_13>()?
        .Profile()?
        .cast::<ICoreWebView2Profile2>()?
        .ClearBrowsingData(COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE, &handler)
}

#[cfg(windows)]
unsafe fn clear_memory_cache_then(core: ICoreWebView2, reload: impl Fn(&ICoreWebView2) + 'static) -> windows::core::Result<()> {
    let to_reload = core.clone();
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, _| {
        reload(&to_reload);
        Ok(())
    }));
    core.CallDevToolsProtocolMethod(w!("Network.clearBrowserCache"), w!("{}"), &handler)
}

/// Run a board action in the shell, outside the webview's key callback.
fn run_board_action(window: &WebviewWindow, action: &str) {
    let window = window.clone();
    let script = format!("window.scribeShortcut && window.scribeShortcut({action:?})");
    std::thread::spawn(move || {
        let _ = window.eval(script);
    });
}

#[cfg(windows)]
pub fn install(window: &WebviewWindow) {
    let target = window.clone();
    let _ = window.with_webview(move |webview| unsafe {
        let controller = webview.controller();
        // Read the native factor so wheel, pinch, reset, and keyboard zoom report the same value.
        let for_zoom = target.clone();
        let zoom_handler = ZoomFactorChangedEventHandler::create(Box::new(move |sender, _| {
            let Some(controller) = sender else { return Ok(()) };
            let mut factor = 1.0;
            controller.ZoomFactor(&mut factor)?;
            if factor.is_finite() && factor > 0.0 {
                let window = for_zoom.clone();
                // Leave the WebView2 callback before evaluating script, as with board shortcuts.
                std::thread::spawn(move || {
                    let _ = window.eval(format!(
                        "window.scribeDesktop?.showZoom({factor})"
                    ));
                });
            }
            Ok(())
        }));
        let mut zoom_token = 0i64;
        let _ = controller.add_ZoomFactorChanged(&zoom_handler, &mut zoom_token);
        let for_keys = controller.clone();
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
            args.KeyEventKind(&mut kind)?;
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN {
                return Ok(());
            }
            let mut key = 0u32;
            args.VirtualKey(&mut key)?;
            let Some(shortcut) = shortcut_for(key, pressed(VK_CONTROL.0), pressed(VK_SHIFT.0), pressed(VK_MENU.0))
            else {
                return Ok(());
            };
            let in_embed = embed_focused(target.label());
            if !in_embed && !reserved(&shortcut) {
                return Ok(());
            }
            args.SetHandled(true)?;
            let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
            args.PhysicalKeyStatus(&mut status)?;
            if status.WasKeyDown.as_bool() && !repeats(&shortcut) {
                return Ok(());
            }
            match shortcut {
                Shortcut::Reload if in_embed => {
                    let window = target.clone();
                    reload_dropping_http_cache(&for_keys, move |_| run_board_action(&window, "reload-frame"));
                }
                Shortcut::Reload => reload_dropping_http_cache(&for_keys, |core| {
                    let _ = core.Reload();
                }),
                Shortcut::Compact => {
                    let window = target.clone();
                    // Leave the WebView2 callback before touching the window.
                    std::thread::spawn(move || layout::toggle_compact(&window));
                }
                Shortcut::Board(action) => run_board_action(&target, &action),
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = controller.add_AcceleratorKeyPressed(&handler, &mut token);
    });
}

/// Chords Chrome style CEF runs from its own accelerator table before the page sees them: close the
/// tab (which destroys the browser and leaves the window black) or window, quit, new tab or window,
/// reopen, and switch tabs. They never reach the board's key listener, so the shell takes them here
/// whatever they are bound to, and runs the board action bound to them, if any.
#[cfg(any(target_os = "linux", test))]
fn chrome_reserved(key: u32, ctrl: bool, shift: bool, alt: bool) -> bool {
    if !ctrl || alt {
        return false;
    }
    if key == VK_TAB || key == VK_PRIOR || key == VK_NEXT {
        return !shift || key == VK_TAB;
    }
    match u8::try_from(key) {
        Ok(b'W' | b'T' | b'N') => true,
        Ok(b'Q') => shift,
        _ => false,
    }
}

/// What the shell does with a key before CEF hands it to the page; true swallows it.
#[cfg(any(target_os = "linux", test))]
enum Linux {
    /// Let the page (and Chrome, for keys it doesn't reserve) have it.
    Pass,
    /// Swallow it and do nothing (a repeat, or a Chrome key with no board action).
    Swallow,
    Run(Shortcut),
}

#[cfg(any(target_os = "linux", test))]
fn linux_key(map: Option<&[KeyBinding]>, in_embed: bool, key: u32, ctrl: bool, shift: bool, alt: bool, repeat: bool) -> Linux {
    let shortcut = shortcut_in(map, key, ctrl, shift, alt);
    let take = match &shortcut {
        // Chrome reloads the page itself; an embed reloads only its frame, through the board.
        Some(Shortcut::Reload) => in_embed,
        // The board's own listener never sees keys in a cross-origin embed.
        Some(_) if in_embed => true,
        Some(Shortcut::Compact) => true,
        _ => chrome_reserved(key, ctrl, shift, alt),
    };
    match shortcut {
        _ if !take => Linux::Pass,
        Some(shortcut) if !repeat || repeats(&shortcut) => Linux::Run(shortcut),
        _ => Linux::Swallow,
    }
}

#[cfg(target_os = "linux")]
static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

/// Catch the shell's keys in every window's webview, ahead of the page and of Chrome's accelerators.
#[cfg(target_os = "linux")]
pub fn install(app: &tauri::AppHandle) {
    use tauri::Manager;
    let _ = APP.set(app.clone());
    tauri_runtime_cef::set_pre_key_hook(|event| {
        let Ok(key) = u32::try_from(event.key) else { return false };
        let in_embed = embed_focused(event.label);
        let map = KEY_MAP.lock().unwrap().clone();
        let shortcut = match linux_key(map.as_deref(), in_embed, key, event.ctrl, event.shift, event.alt, event.repeat) {
            Linux::Pass => return false,
            Linux::Swallow => return true,
            Linux::Run(shortcut) => shortcut,
        };
        let label = event.label.to_owned();
        // Off the CEF UI thread: window getters called there outside the event loop deadlock.
        std::thread::spawn(move || {
            let Some(window) = APP.get().and_then(|app| app.get_webview_window(&label)) else { return };
            match shortcut {
                Shortcut::Reload => run_board_action(&window, "reload-frame"),
                Shortcut::Compact => layout::toggle_compact(&window),
                Shortcut::Board(action) => run_board_action(&window, &action),
            }
        });
        true
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reserved_key(key: u8, shift: bool) -> bool {
        reserved(&shortcut_for(u32::from(key), true, shift, false).unwrap())
    }

    #[test]
    fn pages_get_first_refusal_except_on_browser_keys() {
        for key in [b'K', b'L', b'E', b'B', b'D', b'S', b'H'] {
            assert!(!reserved_key(key, false), "Ctrl+{}", key as char);
        }
        for key in [b'T', b'N', b'W', b'R'] {
            assert!(reserved_key(key, false), "Ctrl+{}", key as char);
        }
        assert!(reserved_key(b'T', true));
        assert!(reserved(&shortcut_for(VK_TAB, true, false, false).unwrap()));
        assert!(reserved(&shortcut_for(VK_F5, false, false, false).unwrap()));
    }

    #[test]
    fn thread_shortcuts_stay_with_the_focused_frame() {
        for (key, shift) in [(0xBE, false), (0xBE, true), (0xDE, false), (u32::from(b'J'), false), (u32::from(b'K'), true)] {
            assert!(shortcut_for(key, true, shift, false).is_none());
        }
    }

    #[test]
    fn a_key_map_replaces_the_built_in_keys() {
        let bind = |action: &str, key: u8, shift: bool| KeyBinding { action: action.into(), key: u32::from(key), ctrl: true, shift, alt: false };
        let map = known_bindings(vec![bind("close-tab", b'Q', false), bind("not-an-action", b'P', false)]);
        let at = |key: u8, shift: bool| shortcut_in(Some(&map), u32::from(key), true, shift, false);
        assert!(matches!(at(b'Q', false), Some(Shortcut::Board(a)) if a == "close-tab"));
        assert!(at(b'W', false).is_none());
        assert!(at(b'P', false).is_none());
        // Reload and Compact stay.
        assert!(matches!(at(b'R', false), Some(Shortcut::Reload)));
        assert!(matches!(at(b'M', true), Some(Shortcut::Compact)));
    }

    #[test]
    fn embed_focus_is_per_window() {
        set_embed_focus("a", true);
        set_embed_focus("b", false);
        assert!(embed_focused("a") && !embed_focused("b"));
        set_embed_focus("a", false);
        assert!(!embed_focused("a"));
    }

    #[test]
    fn chrome_keys_never_reach_chrome_on_linux() {
        let run = |key: u32, shift: bool, repeat: bool| linux_key(None, false, key, true, shift, false, repeat);
        assert!(matches!(run(u32::from(b'W'), false, false), Linux::Run(Shortcut::Board(a)) if a == "close-tab"));
        assert!(matches!(run(u32::from(b'T'), true, false), Linux::Run(Shortcut::Board(a)) if a == "reopen"));
        assert!(matches!(run(VK_TAB, true, false), Linux::Run(Shortcut::Board(a)) if a == "prev-tab"));
        // Close window and quit have no board action, but must not reach Chrome either.
        assert!(matches!(run(u32::from(b'W'), true, false), Linux::Swallow));
        assert!(matches!(run(u32::from(b'Q'), true, false), Linux::Swallow));
        // Held keys run once, except tab cycling.
        assert!(matches!(run(u32::from(b'W'), false, true), Linux::Swallow));
        assert!(matches!(run(VK_TAB, false, true), Linux::Run(_)));
        // The page keeps keys Chrome doesn't reserve; Chrome reloads by itself.
        assert!(matches!(run(u32::from(b'K'), false, false), Linux::Pass));
        assert!(matches!(run(u32::from(b'A'), false, false), Linux::Pass));
        assert!(matches!(run(u32::from(b'R'), false, false), Linux::Pass));
        assert!(matches!(run(u32::from(b'M'), true, false), Linux::Run(Shortcut::Compact)));
    }

    #[test]
    fn embeds_get_every_shortcut_natively_on_linux() {
        let run = |key: u8, shift: bool| linux_key(None, true, u32::from(key), true, shift, false, false);
        assert!(matches!(run(b'K', false), Linux::Run(Shortcut::Board(a)) if a == "agent-dock"));
        assert!(matches!(run(b'R', false), Linux::Run(Shortcut::Reload)));
        assert!(matches!(run(b'A', false), Linux::Pass));
    }

    #[test]
    fn a_remapped_chrome_key_still_stays_away_from_chrome() {
        let map = known_bindings(vec![KeyBinding { action: "palette".into(), key: u32::from(b'W'), ctrl: true, shift: false, alt: false }]);
        assert!(matches!(linux_key(Some(&map), false, u32::from(b'W'), true, false, false, false), Linux::Run(Shortcut::Board(a)) if a == "palette"));
        // Ctrl+T unbound: swallowed, so Chrome opens no tab.
        assert!(matches!(linux_key(Some(&map), false, u32::from(b'T'), true, false, false, false), Linux::Swallow));
    }
}
