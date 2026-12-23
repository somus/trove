//! X11 through x11rb on the window GPUI made; Wayland through GPUI's layer shell, closed and reopened to hide.

use std::rc::Rc;

use gpui_kit::layer_shell::{Anchor, KeyboardInteractivity, Layer, LayerShellOptions};
use gpui_kit::{App, GraphicalEnvironment, Pixels, PlatformDisplay, Window, WindowKind, WindowingRequest, point, px};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use x11rb::connection::Connection;
use x11rb::protocol::randr::ConnectionExt as _;
use x11rb::protocol::xproto::{ConfigureWindowAux, ConnectionExt, InputFocus, StackMode};
use x11rb::rust_connection::RustConnection;

use crate::panel::Hiding;
use crate::theme::layout;

/// GPUI picks Wayland when `WAYLAND_DISPLAY` is set, X11 otherwise.
fn wayland() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some_and(|d| !d.is_empty())
}

pub fn windowing() -> WindowingRequest {
    WindowingRequest::Windowed(GraphicalEnvironment::detect())
}

/// A Wayland client cannot unmap a surface it keeps, so there the window is closed and opened again.
pub fn default_hiding() -> Hiding {
    if wayland() { Hiding::Reopen } else { Hiding::OrderOut }
}

/// X11: an override-redirect window, which no window manager decorates, lists or moves.
/// Wayland: a layer-shell surface on the overlay layer, held `top` from the top of the output the compositor picks.
pub fn panel_kind(top: Pixels) -> WindowKind {
    if !wayland() || std::env::var_os("PANEL_TOPLEVEL").is_some() {
        return WindowKind::PopUp;
    }
    WindowKind::LayerShell(LayerShellOptions {
        namespace: "trove".into(),
        layer: Layer::Overlay,
        // With no output size known, no anchor: the compositor centres the surface.
        anchor: if top > px(0.) { Anchor::TOP } else { Anchor::empty() },
        margin: (top > px(0.)).then_some((top, px(0.), px(0.), px(0.))),
        // Exclusive keeps the keys while it is up, so a click elsewhere cannot take them; on demand lets it.
        keyboard_interactivity: if std::env::var_os("PANEL_ON_DEMAND").is_some() { KeyboardInteractivity::OnDemand } else { KeyboardInteractivity::Exclusive },
        ..Default::default()
    })
}

thread_local! {
    static X: Option<RustConnection> = if wayland() { None } else { x11rb::connect(None).ok().map(|(c, _)| c) };
}

fn x_window(window: &Window) -> Option<u32> {
    match HasWindowHandle::window_handle(window).ok()?.as_raw() {
        RawWindowHandle::Xcb(handle) => Some(handle.window.get()),
        RawWindowHandle::Xlib(handle) => Some(handle.window as u32),
        _ => None,
    }
}

fn pointer() -> Option<(i16, i16)> {
    X.with(|x| {
        let x = x.as_ref()?;
        let root = x.setup().roots.first()?.root;
        let at = x.query_pointer(root).ok()?.reply().ok()?;
        Some((at.root_x, at.root_y))
    })
}

pub fn order_out(window: &Window) {
    let Some(id) = x_window(window) else { return };
    X.with(|x| {
        if let Some(x) = x {
            let _ = x.unmap_window(id);
            let _ = x.flush();
        }
    });
}

/// Maps the window, centred on the monitor with the pointer, above the others, and gives it the keys:
/// an override-redirect window gets no focus from the window manager. GPUI counts X screens, not
/// monitors, so the monitor comes from RandR.
pub fn place(window: &Window, _: &App) {
    let Some(id) = x_window(window) else { return };
    let scale = window.scale_factor();
    let (width, height) = (f32::from(window.bounds().size.width) * scale, f32::from(window.bounds().size.height) * scale);
    X.with(|x| {
        let Some(x) = x else { return };
        let Some(root) = x.setup().roots.first().map(|r| r.root) else { return };
        let at = x.query_pointer(root).ok().and_then(|c| c.reply().ok());
        let monitors = x.randr_get_monitors(root, true).ok().and_then(|c| c.reply().ok()).map(|r| r.monitors).unwrap_or_default();
        let on = |m: &&x11rb::protocol::randr::MonitorInfo| {
            at.as_ref().is_some_and(|at| (m.x..m.x + m.width as i16).contains(&at.root_x) && (m.y..m.y + m.height as i16).contains(&at.root_y))
        };
        let mut aux = ConfigureWindowAux::new().stack_mode(StackMode::ABOVE);
        if let Some(m) = monitors.iter().find(on).or(monitors.first()) {
            let left = f32::from(m.x) + (f32::from(m.width) - width) / 2.;
            let top = f32::from(m.y) + f32::from(m.height) * (1. - layout::PANEL_RISE) - height / 2.;
            aux = aux.x(left.round() as i32).y(top.round() as i32);
        }
        let _ = x.configure_window(id, &aux);
        let _ = x.map_window(id);
        let _ = x.set_input_focus(InputFocus::PARENT, id, x11rb::CURRENT_TIME);
        let _ = x.flush();
    });
}

/// The screen with the pointer. Wayland tells a client no pointer position outside its windows.
pub fn active_display(cx: &App) -> Option<Rc<dyn PlatformDisplay>> {
    if wayland() {
        return cx.displays().into_iter().next();
    }
    let (x, y) = pointer()?;
    let at = point(px(x.into()), px(y.into()));
    cx.displays().into_iter().find(|d| d.bounds().contains(&at))
}

/// GPUI reads every X FocusOut as the window losing the keys, also the one a key grab sends, such as
/// the global shortcut's own: the keys are only gone when X's input focus is elsewhere.
pub fn keeps_keys(window: &Window) -> bool {
    // A switch for the checks: keep the panel up when the keys leave it.
    if std::env::var_os("PANEL_KEEP_ON_BLUR").is_some() {
        return true;
    }
    let Some(id) = x_window(window) else { return false };
    X.with(|x| x.as_ref().and_then(|x| x.get_input_focus().ok()?.reply().ok()).is_some_and(|f| f.focus == id))
}
