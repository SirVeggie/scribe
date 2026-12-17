//! Linux (CEF): follow the Wayland monitor's scale with the webview's zoom (#1100).
//!
//! CEF runs as an X11 app under XWayland. With Hyprland's `xwayland.force_zero_scaling` (and
//! the like elsewhere) XWayland shows X11 apps the monitors at their full pixel size and gives
//! them no scale, so Chromium draws at 1x on a 1.5x monitor. Each window's webview is zoomed
//! instead, by the scale of the monitor it is on, read from the compositor (xdg-output's
//! logical size against the size X11 sees). Zoom is drawn sharp, like a device scale, and
//! changes as the window moves between monitors with different scales. When the compositor
//! scales XWayland itself, X11 sees the logical size and the zoom stays 1.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{Monitor, Runtime, WebviewWindow};
use wayland_client::protocol::{wl_output, wl_registry};
use wayland_client::{Connection, Dispatch, Proxy, QueueHandle};
use wayland_protocols::xdg::xdg_output::zv1::client::{zxdg_output_manager_v1, zxdg_output_v1};

/// Per window label: the monitor its zoom was set for, and that zoom.
static APPLIED: Mutex<Option<HashMap<String, (String, f64)>>> = Mutex::new(None);

/// After a move or a page load: zoom the window for the monitor it is on now. `reload` applies
/// the zoom again on the same monitor (a page load), where a move only acts on a monitor change.
///
/// Runs on a worker thread. CEF calls the page-load handler on the main thread but outside the
/// event loop's callback, where the CEF runtime queues a blocking getter like `current_monitor`
/// for the loop instead of answering it, so waiting for it there hangs the app (a blank window).
pub fn follow<R: Runtime>(window: &WebviewWindow<R>, reload: bool) {
    let window = window.clone();
    std::thread::spawn(move || follow_now(&window, reload));
}

fn follow_now<R: Runtime>(window: &WebviewWindow<R>, reload: bool) {
    let Ok(Some(monitor)) = window.current_monitor() else { return };
    let Some(name) = monitor.name().cloned() else { return };
    let mut applied = APPLIED.lock().unwrap();
    let applied = applied.get_or_insert_with(HashMap::new);
    let last = applied.get(window.label()).cloned();
    if !reload && last.as_ref().is_some_and(|(seen, _)| *seen == name) {
        return;
    }
    let zoom = zoom(&monitor);
    let previous = last.map_or(1.0, |(_, zoom)| zoom);
    // Leave a zoom of 1 alone unless it undoes ours, so Ctrl+plus/minus zoom isn't reset for nothing.
    if zoom != 1.0 || previous != 1.0 {
        let _ = window.set_zoom(zoom);
    }
    applied.insert(window.label().to_string(), (name, zoom));
}

pub fn forget(label: &str) {
    if let Some(applied) = APPLIED.lock().unwrap().as_mut() {
        applied.remove(label);
    }
}

/// The zoom that draws the board at `monitor`'s scale: 1 where Chromium already gets it.
pub fn zoom(monitor: &Monitor) -> f64 {
    let Some(name) = monitor.name() else { return 1.0 };
    let Some(logical_width) = logical_widths().and_then(|widths| widths.get(name).copied()) else {
        return 1.0;
    };
    if logical_width <= 0 {
        return 1.0;
    }
    // Over the scale Chromium already draws at (Xft.dpi), so the two never stack.
    let zoom = monitor.size().width as f64 / (logical_width as f64 * monitor.scale_factor());
    let zoom = (zoom * 100.0).round() / 100.0;
    if (zoom - 1.0).abs() < 0.02 {
        1.0
    } else {
        zoom.clamp(0.5, 4.0)
    }
}

/// Each Wayland output's logical width, by output name (the names XWayland gives X11 too).
/// None outside a Wayland session.
fn logical_widths() -> Option<HashMap<String, i32>> {
    let connection = Connection::connect_to_env().ok()?;
    let mut queue = connection.new_event_queue();
    let handle = queue.handle();
    connection.display().get_registry(&handle, ());
    let mut state = Outputs::default();
    queue.roundtrip(&mut state).ok()?;
    let manager = state.manager.take()?;
    for (index, output) in state.outputs.iter().enumerate() {
        manager.get_xdg_output(output, &handle, index);
    }
    state.found = vec![(None, 0); state.outputs.len()];
    queue.roundtrip(&mut state).ok()?;
    Some(state.found.into_iter().filter_map(|(name, width)| Some((name?, width))).collect())
}

#[derive(Default)]
struct Outputs {
    manager: Option<zxdg_output_manager_v1::ZxdgOutputManagerV1>,
    outputs: Vec<wl_output::WlOutput>,
    /// Per output, in `outputs` order: its name and logical width.
    found: Vec<(Option<String>, i32)>,
}

impl Dispatch<wl_registry::WlRegistry, ()> for Outputs {
    fn event(state: &mut Self, registry: &wl_registry::WlRegistry, event: wl_registry::Event, _: &(), _: &Connection, handle: &QueueHandle<Self>) {
        let wl_registry::Event::Global { name, interface, version } = event else { return };
        if interface == wl_output::WlOutput::interface().name {
            state.outputs.push(registry.bind(name, 1, handle, ()));
        } else if interface == zxdg_output_manager_v1::ZxdgOutputManagerV1::interface().name && version >= 2 {
            // Version 2 added the output's name.
            state.manager = Some(registry.bind(name, version.min(3), handle, ()));
        }
    }
}

impl Dispatch<zxdg_output_v1::ZxdgOutputV1, usize> for Outputs {
    fn event(state: &mut Self, _: &zxdg_output_v1::ZxdgOutputV1, event: zxdg_output_v1::Event, index: &usize, _: &Connection, _: &QueueHandle<Self>) {
        let Some(found) = state.found.get_mut(*index) else { return };
        match event {
            zxdg_output_v1::Event::Name { name } => found.0 = Some(name),
            zxdg_output_v1::Event::LogicalSize { width, .. } => found.1 = width,
            _ => {}
        }
    }
}

wayland_client::delegate_noop!(Outputs: ignore wl_output::WlOutput);
wayland_client::delegate_noop!(Outputs: zxdg_output_manager_v1::ZxdgOutputManagerV1);
