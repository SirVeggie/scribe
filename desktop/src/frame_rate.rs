//! Linux (WebKitGTK): draw at the monitor's refresh rate.
//!
//! WebKitGTK paces rendering updates and requestAnimationFrame near 60 fps by default
//! (PreferPageRenderingUpdatesNear60FPS), so on a 120 Hz monitor scrolling and animations
//! run at half rate. The webkit2gtk crate has no binding for WebKit's feature list (WebKitGTK
//! 2.42+), so the switch is turned off through the C API.

use std::ffi::{c_char, c_int, c_void, CStr};

use tauri::WebviewWindow;
use webkit2gtk::glib::object::ObjectType;
use webkit2gtk::WebViewExt;

const NEAR_60_FPS: &CStr = c"PreferPageRenderingUpdatesNear60FPS";

#[link(name = "webkit2gtk-4.1")]
extern "C" {
    fn webkit_settings_get_all_features() -> *mut c_void;
    fn webkit_feature_list_get_length(list: *mut c_void) -> usize;
    fn webkit_feature_list_get(list: *mut c_void, index: usize) -> *mut c_void;
    fn webkit_feature_list_unref(list: *mut c_void);
    fn webkit_feature_get_identifier(feature: *mut c_void) -> *const c_char;
    fn webkit_settings_set_feature_enabled(settings: *mut c_void, feature: *mut c_void, enabled: c_int);
}

pub fn install(window: &WebviewWindow) {
    let _ = window.with_webview(|webview| {
        let Some(settings) = WebViewExt::settings(&webview.inner()) else { return };
        unsafe {
            let list = webkit_settings_get_all_features();
            if list.is_null() {
                return;
            }
            for index in 0..webkit_feature_list_get_length(list) {
                let feature = webkit_feature_list_get(list, index);
                let id = webkit_feature_get_identifier(feature);
                if !id.is_null() && CStr::from_ptr(id) == NEAR_60_FPS {
                    webkit_settings_set_feature_enabled(settings.as_ptr() as *mut c_void, feature, 0);
                    break;
                }
            }
            webkit_feature_list_unref(list);
        }
    });
}
