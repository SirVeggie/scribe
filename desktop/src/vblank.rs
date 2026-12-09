//! Linux (WebKitGTK): vblank timing on drivers without the legacy vblank ioctl.
//!
//! WebKitGTK paces each monitor's frames with drmWaitVBlank on the monitor's DRM card and, when
//! that call fails, with a timer fixed at 60 fps. NVIDIA's driver answers drmWaitVBlank with
//! EOPNOTSUPP, so there every monitor ran at 60 fps, 120 Hz ones too. This binary exports its own
//! drmWaitVBlank (build.rs adds it to the dynamic symbol table, where it wins over libdrm's): it
//! calls libdrm's, and when that is unsupported it waits for the CRTC's next frame by the clock,
//! at the refresh rate of the mode the CRTC is showing.

use std::ffi::{c_char, c_int, c_long, c_uint, c_void};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const RELATIVE: c_uint = 0x1;
const SECONDARY: c_uint = 0x2000_0000;
const HIGH_CRTC_MASK: c_uint = 0x0000_003e;
const HIGH_CRTC_SHIFT: c_uint = 1;
const EOPNOTSUPP: c_int = 95;
const MAX_CRTCS: usize = 32;
/// How long a CRTC's refresh rate is trusted before it is read again (the user may change modes).
const RATE_TTL: Duration = Duration::from_secs(2);

/// drmVBlank: request and reply share the layout up to the sequence.
#[allow(dead_code)]
#[repr(C)]
pub struct VBlank {
    kind: c_uint,
    sequence: c_uint,
    tval_sec: c_long,
    tval_usec: c_long,
}

// Laid out as libdrm's; only some fields are read.
#[allow(dead_code)]
#[repr(C)]
struct ModeRes {
    count_fbs: c_int,
    fbs: *mut u32,
    count_crtcs: c_int,
    crtcs: *mut u32,
    count_connectors: c_int,
    connectors: *mut u32,
    count_encoders: c_int,
    encoders: *mut u32,
    min_width: u32,
    max_width: u32,
    min_height: u32,
    max_height: u32,
}

// Laid out as libdrm's; only some fields are read.
#[allow(dead_code)]
#[repr(C)]
struct ModeInfo {
    clock: u32,
    hdisplay: u16,
    hsync_start: u16,
    hsync_end: u16,
    htotal: u16,
    hskew: u16,
    vdisplay: u16,
    vsync_start: u16,
    vsync_end: u16,
    vtotal: u16,
    vscan: u16,
    vrefresh: u32,
    flags: u32,
    kind: u32,
    name: [c_char; 32],
}

// Laid out as libdrm's; only some fields are read.
#[allow(dead_code)]
#[repr(C)]
struct ModeCrtc {
    crtc_id: u32,
    buffer_id: u32,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    mode_valid: c_int,
    mode: ModeInfo,
    gamma_size: c_int,
}

extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    fn __errno_location() -> *mut c_int;
}

type WaitVBlank = unsafe extern "C" fn(c_int, *mut VBlank) -> c_int;
type GetResources = unsafe extern "C" fn(c_int) -> *mut ModeRes;
type FreeResources = unsafe extern "C" fn(*mut ModeRes);
type GetCrtc = unsafe extern "C" fn(c_int, u32) -> *mut ModeCrtc;
type FreeCrtc = unsafe extern "C" fn(*mut ModeCrtc);

/// The next definition of a symbol after this binary's: libdrm's, which WebKit has loaded.
unsafe fn next<T>(name: &std::ffi::CStr) -> Option<T> {
    const RTLD_NEXT: *mut c_void = -1isize as *mut c_void;
    let found = dlsym(RTLD_NEXT, name.as_ptr());
    (!found.is_null()).then(|| std::mem::transmute_copy(&found))
}

#[derive(Clone, Copy)]
struct Crtc {
    period: Option<Duration>,
    read_at: Option<Instant>,
    last: Option<Instant>,
}

static CRTCS: Mutex<[Crtc; MAX_CRTCS]> = Mutex::new([Crtc { period: None, read_at: None, last: None }; MAX_CRTCS]);

fn crtc_index(kind: c_uint) -> usize {
    if kind & HIGH_CRTC_MASK != 0 {
        ((kind & HIGH_CRTC_MASK) >> HIGH_CRTC_SHIFT) as usize
    } else if kind & SECONDARY != 0 {
        1
    } else {
        0
    }
}

/// The frame time of the mode CRTC `index` is showing, from its pixel clock.
unsafe fn frame_period(fd: c_int, index: usize) -> Option<Duration> {
    let get_resources: GetResources = next(c"drmModeGetResources")?;
    let free_resources: FreeResources = next(c"drmModeFreeResources")?;
    let get_crtc: GetCrtc = next(c"drmModeGetCrtc")?;
    let free_crtc: FreeCrtc = next(c"drmModeFreeCrtc")?;
    let resources = get_resources(fd);
    if resources.is_null() {
        return None;
    }
    let mut period = None;
    let count = (*resources).count_crtcs.max(0) as usize;
    if index < count {
        let crtc = get_crtc(fd, *(*resources).crtcs.add(index));
        if !crtc.is_null() {
            let mode = &(*crtc).mode;
            let pixels = u64::from(mode.htotal) * u64::from(mode.vtotal);
            if (*crtc).mode_valid != 0 && mode.clock > 0 && pixels > 0 {
                // clock is in kHz.
                period = Some(Duration::from_nanos(pixels * 1_000_000 / u64::from(mode.clock)));
            }
            free_crtc(crtc);
        }
    }
    free_resources(resources);
    period
}

#[no_mangle]
pub unsafe extern "C" fn drmWaitVBlank(fd: c_int, vbl: *mut VBlank) -> c_int {
    let Some(real) = next::<WaitVBlank>(c"drmWaitVBlank") else { return -1 };
    // libdrm's call clears RELATIVE in the request, so read it first.
    let kind = (*vbl).kind;
    let frames = (*vbl).sequence;
    let ret = real(fd, vbl);
    if ret == 0 || *__errno_location() != EOPNOTSUPP || kind & RELATIVE == 0 {
        return ret;
    }
    let index = crtc_index(kind);
    if index >= MAX_CRTCS {
        return ret;
    }
    let now = Instant::now();
    let deadline = {
        let mut crtcs = CRTCS.lock().unwrap();
        let crtc = &mut crtcs[index];
        if crtc.read_at.is_none_or(|at| now.duration_since(at) > RATE_TTL) {
            crtc.period = frame_period(fd, index);
            crtc.read_at = Some(now);
        }
        let Some(period) = crtc.period else { return ret };
        // Keep a steady phase from frame to frame; start over after a pause.
        let mut deadline = match crtc.last {
            Some(last) if now.duration_since(last) < period * 2 => last + period * frames,
            _ => now + period * frames,
        };
        if deadline < now {
            deadline = now;
        }
        if frames > 0 {
            crtc.last = Some(deadline);
        }
        deadline
    };
    std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
    let since_epoch = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    (*vbl).kind = kind;
    (*vbl).sequence = 0;
    (*vbl).tval_sec = since_epoch.as_secs() as c_long;
    (*vbl).tval_usec = since_epoch.subsec_micros() as c_long;
    *__errno_location() = 0;
    0
}
