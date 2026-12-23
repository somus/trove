//! The panel's window: made hidden at start, shown and hidden by the shortcut.

use std::time::{Duration, Instant};

use gpui_kit::prelude::*;
use gpui_kit::{
    AnyWindowHandle, App, Bounds, Context, DisplayId, Entity, Subscription, Window, WindowBackgroundAppearance,
    WindowBounds, WindowKind, WindowOptions, div, point, size,
};

use crate::search::{SearchEvent, SearchView, Source};
use crate::theme::{FONT, color, layout};

/// How the panel goes away. GPUI hides an app, not a window, so there are three ways to try.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Hiding {
    /// `orderOut:` on the window, through objc2: the one call GPUI lacks.
    OrderOut,
    /// GPUI only: the window is closed, and a new one opened for the next show.
    Reopen,
    /// GPUI only: `App::hide`, which hides every window of the app.
    HideApp,
}

/// The surface and what is on it. The field needs Kit's `Root` above it, which `gpui_kit::open_window` puts there.
pub struct PanelView {
    pub search: Entity<SearchView>,
    glass: bool,
    _subscriptions: Vec<Subscription>,
}

impl PanelView {
    pub fn new(source: Source, query: &str, glass: bool, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let search = cx.new(|cx| SearchView::new(source, query, window, cx));
        Self { search, glass, _subscriptions: Vec::new() }
    }
}

impl Render for PanelView {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div().size_full().font_family(FONT).bg(if self.glass { color::GLASS } else { color::SURFACE }).child(self.search.clone())
    }
}

/// The one panel of the app.
pub struct Panel {
    source: Source,
    hiding: Hiding,
    window: Option<(AnyWindowHandle, Entity<PanelView>)>,
    query: String,
    pub visible: bool,
    /// When the shortcut that is being answered was pressed.
    asked: Option<Instant>,
    /// Milliseconds from the shortcut to the panel's render, and to the frame after the one that shows it.
    pub latencies: Vec<(f64, f64)>,
}

impl Panel {
    pub fn new(source: Source, hiding: Hiding, query: &str, cx: &mut Context<Self>) -> Self {
        let mut panel = Self { source, hiding, window: None, query: query.into(), visible: false, asked: None, latencies: Vec::new() };
        if hiding != Hiding::Reopen {
            panel.open(false, cx);
        }
        panel
    }

    pub fn search(&self, cx: &App) -> Option<Entity<SearchView>> {
        Some(self.window.as_ref()?.1.read(cx).search.clone())
    }

    pub fn toggle(&mut self, at: Instant, cx: &mut Context<Self>) {
        if self.visible { self.hide(cx) } else { self.show(at, cx) }
    }

    fn show(&mut self, at: Instant, cx: &mut Context<Self>) {
        self.asked = Some(at);
        self.visible = true;
        let Some((window, view)) = self.window.clone() else { return self.open(true, cx) };
        let search = view.read(cx).search.clone();
        let _ = window.update(cx, |_, window, cx| {
            #[cfg(target_os = "macos")]
            native::place(window);
            search.update(cx, |search, cx| search.summon(window, cx));
            // On a panel that does not activate its app this makes the window key and leaves the app before it active.
            window.activate_window();
        });
        self.measure(cx);
    }

    pub fn hide(&mut self, cx: &mut Context<Self>) {
        if !self.visible {
            return;
        }
        self.visible = false;
        match self.hiding {
            Hiding::HideApp => cx.hide(),
            Hiding::Reopen => {
                if let Some((window, view)) = self.window.take() {
                    self.query = view.read(cx).search.read(cx).input.read(cx).value().to_string();
                    let _ = window.update(cx, |_, window, _| window.remove_window());
                }
            }
            Hiding::OrderOut => {
                if let Some((window, _)) = &self.window {
                    let _ = window.update(cx, |_, window, _| {
                        #[cfg(target_os = "macos")]
                        native::order_out(window);
                    });
                }
            }
        }
    }

    fn open(&mut self, show: bool, cx: &mut Context<Self>) {
        let (source, query) = (self.source, self.query.clone());
        let options = panel_options(show, cx);
        let opening = gpui_kit::open_window(options, cx, move |window, cx| cx.new(|cx| PanelView::new(source, &query, true, window, cx)));
        cx.spawn(async move |panel, cx| {
            let Ok((window, view)) = opening.await else { return eprintln!("the panel's window did not open") };
            let _ = panel.update(cx, |panel, cx| {
                panel.watch(window, &view, cx);
                panel.window = Some((window, view));
                if show {
                    let search = panel.search(cx).unwrap();
                    let _ = window.update(cx, |_, window, cx| search.update(cx, |search, cx| search.summon(window, cx)));
                    panel.measure(cx);
                }
            });
        })
        .detach();
    }

    /// Hides on Escape with an empty field, and when the window stops being the one with the keys.
    fn watch(&self, window: AnyWindowHandle, view: &Entity<PanelView>, cx: &mut Context<Self>) {
        let search = view.read(cx).search.clone();
        let dismissed = cx.subscribe(&search, |panel, _, event, cx| match event {
            SearchEvent::Dismissed => panel.hide(cx),
            SearchEvent::Opened(title) => {
                eprintln!("open {title}");
                panel.hide(cx);
            }
        });
        let panel = cx.weak_entity();
        let _ = window.update(cx, |_, window, cx| {
            view.update(cx, |view, cx| {
                let blurred = cx.observe_window_activation(window, move |_, window, cx| {
                    if !window.is_window_active() {
                        let panel = panel.clone();
                        cx.defer(move |cx| drop(panel.update(cx, |panel, cx| panel.hide(cx))));
                    }
                });
                view._subscriptions = vec![dismissed, blurred];
            });
        });
    }

    /// The first frame after the show, and when its render began.
    fn measure(&mut self, cx: &mut Context<Self>) {
        let (Some(asked), Some((window, view))) = (self.asked.take(), self.window.clone()) else { return };
        let panel = cx.weak_entity();
        let search = view.read(cx).search.clone();
        let _ = window.update(cx, |_, window, _| {
            window.on_next_frame(move |window, _| {
                window.on_next_frame(move |_, cx| {
                    let ms = |at: Instant| at.saturating_duration_since(asked).as_secs_f64() * 1000.;
                    let rendered = search.read(cx).rendered_at.map_or(0., ms);
                    let _ = panel.update(cx, |panel, _| panel.latencies.push((rendered, ms(Instant::now()))));
                });
            });
        });
    }
}

fn panel_options(show: bool, cx: &App) -> WindowOptions {
    #[cfg(target_os = "macos")]
    let display = native::active_display(cx).or(cx.primary_display());
    #[cfg(not(target_os = "macos"))]
    let display = cx.primary_display();
    let id: Option<DisplayId> = display.as_ref().map(|d| d.id());
    let bounds = display.map(|d| d.visible_bounds()).unwrap_or_default();
    let panel = size(layout::PANEL_WIDTH, layout::PANEL_HEIGHT);
    let origin = point(
        (bounds.left() + (bounds.size.width - panel.width) / 2.).round(),
        (bounds.top() + bounds.size.height * (1. - layout::PANEL_RISE) - panel.height / 2.).round(),
    );
    WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds::new(origin, panel))),
        titlebar: None,
        // A panel that does not activate the app, above menus, on every Space and over full-screen apps.
        kind: WindowKind::PopUp,
        window_background: WindowBackgroundAppearance::Blurred,
        display_id: id,
        show,
        focus: show,
        is_movable: false,
        is_resizable: false,
        is_minimizable: false,
        ..Default::default()
    }
}

/// How long a bench waits after a show and after a hide.
pub const BENCH_PAUSE: Duration = Duration::from_millis(300);

/// What GPUI has no call for. AppKit through objc2: no Objective-C or Swift source.
#[cfg(target_os = "macos")]
mod native {
    use std::rc::Rc;

    use gpui_kit::{App, PlatformDisplay, Window};
    use objc2::MainThreadMarker;
    use objc2::rc::Retained;
    use objc2_app_kit::{NSScreen, NSView, NSWindow};
    use objc2_foundation::NSPoint;
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};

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
}
