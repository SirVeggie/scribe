// Copyright 2019-2024 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

use cef::*;

#[cfg(target_os = "linux")]
type CefOsEvent<'a> = Option<&'a mut cef::sys::XEvent>;
#[cfg(target_os = "macos")]
type CefOsEvent<'a> = *mut u8;
#[cfg(windows)]
type CefOsEvent<'a> = Option<&'a mut cef::sys::MSG>;

/// A key press on its way to a webview, before the page or Chrome's accelerator table sees it.
///
/// Scribe patch (#1105): a Chrome style browser runs reserved accelerators (Ctrl+W closes the
/// browser, Ctrl+T, Ctrl+Tab, ...) before the page can see them, so the app gets them here.
#[derive(Debug, Clone, Copy)]
pub struct PreKeyEvent<'a> {
  /// The label of the window whose webview has the key.
  pub label: &'a str,
  /// Windows virtual key code.
  pub key: i32,
  pub ctrl: bool,
  pub shift: bool,
  pub alt: bool,
  /// Auto-repeat while the key is held.
  pub repeat: bool,
}

type PreKeyHook = Box<dyn Fn(&PreKeyEvent<'_>) -> bool + Send + Sync>;

static PRE_KEY_HOOK: std::sync::OnceLock<PreKeyHook> = std::sync::OnceLock::new();

/// Sets the process-wide hook for key presses in app webviews (not popups). It runs on the CEF UI
/// thread and returns true to swallow the key: neither the page nor Chrome sees it. Set once.
pub fn set_pre_key_hook(hook: impl Fn(&PreKeyEvent<'_>) -> bool + Send + Sync + 'static) {
  let _ = PRE_KEY_HOOK.set(Box::new(hook));
}

fn run_pre_key_hook(label: &str, browser: Option<&Browser>, event: &KeyEvent) -> bool {
  use cef::sys::{cef_event_flags_t, cef_key_event_type_t};
  let Some(hook) = PRE_KEY_HOOK.get() else {
    return false;
  };
  let keydown: cef::KeyEventType = cef_key_event_type_t::KEYEVENT_RAWKEYDOWN.into();
  if event.type_ != keydown || browser.is_none_or(|browser| browser.is_popup() != 0) {
    return false;
  }
  #[cfg(windows)]
  let modifiers = event.modifiers as i32;
  #[cfg(not(windows))]
  let modifiers = event.modifiers;
  let flag = |f: cef_event_flags_t| modifiers & f.0 != 0;
  hook(&PreKeyEvent {
    label,
    key: event.windows_key_code,
    ctrl: flag(cef_event_flags_t::EVENTFLAG_CONTROL_DOWN),
    shift: flag(cef_event_flags_t::EVENTFLAG_SHIFT_DOWN),
    alt: flag(cef_event_flags_t::EVENTFLAG_ALT_DOWN),
    repeat: flag(cef_event_flags_t::EVENTFLAG_IS_REPEAT),
  })
}

wrap_keyboard_handler! {
  pub struct TauriCefKeyboardHandler {
    devtools_enabled: bool,
    label: String,
  }

  impl KeyboardHandler {
    fn on_pre_key_event(
      &self,
      _browser: Option<&mut Browser>,
      event: Option<&KeyEvent>,
      _os_event: CefOsEvent<'_>,
      _is_keyboard_shortcut: Option<&mut ::std::os::raw::c_int>,
    ) -> ::std::os::raw::c_int {
      if let Some(event) = event {
        if run_pre_key_hook(&self.label, _browser.as_deref(), event) {
          return 1;
        }
      }
      // If devtools is disabled, block devtools keyboard shortcuts.
      if !self.devtools_enabled {
        let Some(event) = event else {
          return 0;
        };

        // Check if this is a keydown event.
        use cef::sys::cef_key_event_type_t;
        let keydown_type: cef::KeyEventType = cef_key_event_type_t::KEYEVENT_RAWKEYDOWN.into();
        if event.type_ != keydown_type {
          return 0;
        }

        // Get modifier keys.
        use cef::sys::cef_event_flags_t;
        #[cfg(windows)]
        let modifiers = event.modifiers as i32;
        #[cfg(not(windows))]
        let modifiers = event.modifiers;

        #[cfg(not(target_os = "macos"))]
        let ctrl = (modifiers & (cef_event_flags_t::EVENTFLAG_CONTROL_DOWN.0)) != 0;
        #[cfg(not(target_os = "macos"))]
        let shift = (modifiers & (cef_event_flags_t::EVENTFLAG_SHIFT_DOWN.0)) != 0;

        let key_code = event.windows_key_code;

        // Block F12 (key code 123).
        if key_code == 123 {
          if let Some(is_keyboard_shortcut) = _is_keyboard_shortcut {
            *is_keyboard_shortcut = 1;
          }
          return 1;
        }

        // Block Ctrl+Shift+I (key code 73 = 'I') on Linux/Windows.
        #[cfg(not(target_os = "macos"))]
        if key_code == 73 && ctrl && shift {
          if let Some(is_keyboard_shortcut) = _is_keyboard_shortcut {
            *is_keyboard_shortcut = 1;
          }
          return 1;
        }

        // Block Cmd+Opt+I on macOS.
        #[cfg(target_os = "macos")]
        {
          let meta = (modifiers & cef_event_flags_t::EVENTFLAG_COMMAND_DOWN.0) != 0;
          let alt = (modifiers & cef_event_flags_t::EVENTFLAG_ALT_DOWN.0) != 0;
          if key_code == 73 && meta && alt {
            if let Some(is_keyboard_shortcut) = _is_keyboard_shortcut {
              *is_keyboard_shortcut = 1;
            }
            return 1;
          }
        }
      }

      0
    }
  }
}
