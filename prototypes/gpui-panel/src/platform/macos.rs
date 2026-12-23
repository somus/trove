//! What GPUI has no call for: AppKit through objc2, with no Objective-C or Swift source. And where the daemon listens.

use std::io::{Read, Result, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

use gpui_kit::{App, PlatformDisplay, Window};
use objc2::MainThreadMarker;
use objc2::rc::Retained;
use objc2_app_kit::{NSScreen, NSView, NSWindow};
use objc2_foundation::NSPoint;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

use crate::theme::layout;

pub const REVEAL_KEYS: &str = "cmd-enter";
pub const ACTIONS_KEYS: &str = "cmd-k";

fn ns_window(window: &Window) -> Option<Retained<NSWindow>> {
    let RawWindowHandle::AppKit(handle) = HasWindowHandle::window_handle(window).ok()?.as_raw() else { return None };
    // SAFETY: GPUI's handle is its live NSView, and this runs on the main thread.
    unsafe { handle.ns_view.cast::<NSView>().as_ref() }.window()
}

pub fn hide(window: &Window) {
    if let Some(window) = ns_window(window) {
        window.orderOut(None);
    }
}

/// Moves the panel to the screen that has the keys: GPUI can resize a window but not move one.
pub fn place(window: &Window) {
    let Some(screen) = MainThreadMarker::new().and_then(NSScreen::mainScreen) else { return };
    let Some(window) = ns_window(window) else { return };
    let (at, size) = (screen.visibleFrame(), window.frame().size);
    let y = at.origin.y + at.size.height * f64::from(layout::PANEL_RISE) - size.height / 2.;
    window.setFrameOrigin(NSPoint::new((at.origin.x + (at.size.width - size.width) / 2.).round(), y.round()));
}

/// The screen that has the keys, which `App::active_display` knows for the app's own windows only.
pub fn active_display(cx: &App) -> Option<Rc<dyn PlatformDisplay>> {
    let frame = NSScreen::mainScreen(MainThreadMarker::new()?)?.frame();
    cx.displays().into_iter().find(|d| f64::from(d.bounds().origin.x) == frame.origin.x && f64::from(d.bounds().size.width) == frame.size.width)
}

/// A connection to the daemon's socket.
pub fn connect(timeout: Duration) -> Result<impl Read + Write> {
    let home = || PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Library/Application Support/Trove");
    let dir = std::env::var_os("TROVE_DATA_DIR").map_or_else(home, PathBuf::from);
    let stream = UnixStream::connect(dir.join("core.sock"))?;
    stream.set_read_timeout(Some(timeout))?;
    Ok(stream)
}
