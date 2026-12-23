//! What GPUI has no call for: hiding one window, moving it, and finding the screen the person is on.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::*;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use self::windows::*;

/// Elsewhere the panel is closed and opened again by GPUI alone, as before.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod other {
    use std::rc::Rc;

    use gpui_kit::{App, PlatformDisplay, Window};

    pub fn hide(_: &Window) {}
    pub fn place(_: &Window) {}
    pub fn active_display(_: &App) -> Option<Rc<dyn PlatformDisplay>> {
        None
    }
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub use other::*;
