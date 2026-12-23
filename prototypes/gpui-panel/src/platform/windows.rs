//! Win32 on the window's HWND: GPUI's `App::hide` does nothing on Windows and it has no per-window hide or move.

use std::rc::Rc;

use ::windows::Win32::Foundation::{HWND, POINT, RECT};
use ::windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromPoint};
use ::windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowRect, HWND_TOPMOST, SW_HIDE, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowPos,
    ShowWindow,
};
use gpui_kit::{App, PlatformDisplay, Window};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

use crate::theme::layout;

fn hwnd(window: &Window) -> Option<HWND> {
    let RawWindowHandle::Win32(handle) = HasWindowHandle::window_handle(window).ok()?.as_raw() else { return None };
    Some(HWND(handle.hwnd.get() as *mut _))
}

pub fn hide(window: &Window) {
    if let Some(hwnd) = hwnd(window) {
        unsafe { _ = ShowWindow(hwnd, SW_HIDE) };
    }
}

/// Centres the panel on the monitor under the pointer and shows it, topmost; `activate_window` then gives it the keys.
pub fn place(window: &Window) {
    let Some(hwnd) = hwnd(window) else { return };
    let Some(work) = pointer_monitor().map(|m| m.rcWork) else { return };
    let mut frame = RECT::default();
    unsafe { _ = GetWindowRect(hwnd, &mut frame) };
    let (w, h) = (frame.right - frame.left, frame.bottom - frame.top);
    let x = work.left + (work.right - work.left - w) / 2;
    let y = work.top + ((work.bottom - work.top) as f32 * (1. - layout::PANEL_RISE)) as i32 - h / 2;
    unsafe { _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), x, y, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW) };
}

fn pointer_monitor() -> Option<MONITORINFO> {
    let mut at = POINT::default();
    unsafe { GetCursorPos(&mut at).ok()? };
    let monitor = unsafe { MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST) };
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    unsafe { GetMonitorInfoW(monitor, &mut info).ok().ok()? };
    Some(info)
}

/// The monitor under the pointer. GPUI's display id on Windows is the HMONITOR.
pub fn active_display(cx: &App) -> Option<Rc<dyn PlatformDisplay>> {
    let mut at = POINT::default();
    unsafe { GetCursorPos(&mut at).ok()? };
    let monitor = unsafe { MonitorFromPoint(at, MONITOR_DEFAULTTONEAREST) };
    cx.displays().into_iter().find(|d| u64::from(d.id()) == monitor.0 as u64)
}
