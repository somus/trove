//! Writes `screenshots/search-dark.png`, the scene of `shot.tsx`, with no window: the system's text, drawn by Metal.

use std::sync::Arc;

use gpui_kit::prelude::*;
use gpui_kit::{HeadlessAppContext, size};
use gpui_panel::panel::PanelView;
use gpui_panel::search::{self, Source};
use gpui_panel::theme::layout;

// Not under Rust's test harness: GPUI makes its Mac platform on the main thread only.
fn main() {
    let platform = gpui_kit::platform::current_platform(true);
    let mut cx = HeadlessAppContext::with_platform(platform.text_system(), Arc::new(()), gpui_kit::platform::current_headless_renderer);
    cx.update(|cx| {
        gpui_kit::init(cx);
        cx.bind_keys(search::key_bindings());
        search::apply_theme(cx);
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
    cx.update(|cx| shown.unwrap().update(cx, |search, cx| search.select(2, cx)));
    cx.run_until_parked();
    let picture = cx.capture_screenshot(window.into()).unwrap();
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/screenshots/search-dark.png");
    std::fs::create_dir_all(concat!(env!("CARGO_MANIFEST_DIR"), "/screenshots")).unwrap();
    picture.save(file).unwrap();
    println!("wrote {file} {:?}", picture.dimensions());
}
