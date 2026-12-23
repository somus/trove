//! What GPUI has no call for. AppKit through objc2: no Objective-C or Swift source.

use std::rc::Rc;

use gpui_kit::{App, PlatformDisplay, Pixels, Window, WindowKind, WindowingRequest};
use objc2::MainThreadMarker;
use objc2::rc::Retained;
use objc2_app_kit::{NSScreen, NSView, NSWindow};
use objc2_foundation::NSPoint;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

use crate::panel::Hiding;
use crate::theme::layout;

fn ns_window(window: &Window) -> Option<Retained<NSWindow>> {
    let RawWindowHandle::AppKit(handle) = HasWindowHandle::window_handle(window).ok()?.as_raw() else { return None };
    // SAFETY: GPUI's handle is its live NSView, and this runs on the main thread.
    unsafe { handle.ns_view.cast::<NSView>().as_ref() }.window()
}

pub fn order_out(window: &Window) {
    if let Some(window) = ns_window(window) {
        window.orderOut(None);
    }
}

/// Moves the panel to the screen that has the keys: GPUI can resize a window but not move one.
pub fn place(window: &Window, _: &App) {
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

/// The accessory policy, set before launch: no Dock icon, not even for a moment.
pub fn windowing() -> WindowingRequest {
    WindowingRequest::Headless
}

pub fn default_hiding() -> Hiding {
    Hiding::OrderOut
}

/// A panel that does not activate the app, above menus, on every Space and over full-screen apps.
pub fn panel_kind(_top: Pixels) -> WindowKind {
    WindowKind::PopUp
}
