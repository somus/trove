//! Writes `screenshots/search-dark.png`, the scene of `shot.tsx`, and that scene with the tooltip and the menu, with no window: the system's text, drawn by Metal.

use std::sync::Arc;
use std::time::Duration;

use gpui_kit::prelude::*;
use gpui_kit::test::TestWindowExt;
use gpui_kit::{AnyWindowHandle, HeadlessAppContext, size};
use gpui_panel::panel::PanelView;
use gpui_panel::platform::ACTIONS_KEYS;
use gpui_panel::search::{self, Source};
use gpui_panel::theme::{self, layout};

// Not under Rust's test harness: GPUI makes its Mac platform on the main thread only.
fn main() {
    let platform = gpui_kit::platform::current_platform(true);
    let mut cx = HeadlessAppContext::with_platform(platform.text_system(), Arc::new(()), gpui_kit::platform::current_headless_renderer);
    cx.update(|cx| {
        gpui_kit::init(cx);
        cx.bind_keys(search::key_bindings());
        theme::apply(cx);
    });
    let mut shown = None;
    let window = cx
        .open_window(size(layout::PANEL_WIDTH, layout::PANEL_HEIGHT), |window, cx| {
            let view = cx.new(|cx| PanelView::new(Source::Sample(gpui_panel::hit::SAMPLE_COUNT), "budget", false, window, cx));
            shown = Some(view.read(cx).search.clone());
            cx.new(|cx| gpui_kit::base::Root::new(view, window, cx))
        })
        .unwrap();
    cx.run_until_parked();
    cx.update_window(window.into(), |_, window, cx| shown.unwrap().update(cx, |search, cx| search.select(2, window, cx))).unwrap();
    cx.run_until_parked();
    save("search-dark", window.into(), &mut cx);

    // The tooltip, then the menu: no picture of today's has either.
    cx.update_window(window.into(), |_, window, cx| window.hover("actions", cx)).unwrap();
    cx.advance_clock(layout::TIP_DELAY * 2);
    cx.run_until_parked();
    cx.advance_clock(FADE);
    save("tooltip", window.into(), &mut cx);
    cx.update_window(window.into(), |_, window, cx| {
        window.press(ACTIONS_KEYS, cx);
        window.render_frame(cx);
        window.simulate_next_frame(cx);
        window.simulate_next_frame(cx);
    })
    .unwrap();
    cx.advance_clock(FADE);
    save("actions", window.into(), &mut cx);
}

/// Longer than Kit's fades.
const FADE: Duration = Duration::from_secs(1);

fn save(name: &str, window: AnyWindowHandle, cx: &mut HeadlessAppContext) {
    cx.run_until_parked();
    let picture = cx.capture_screenshot(window).unwrap();
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/screenshots");
    std::fs::create_dir_all(dir).unwrap();
    picture.save(format!("{dir}/{name}.png")).unwrap();
    println!("wrote {name}.png {:?}", picture.dimensions());
}
