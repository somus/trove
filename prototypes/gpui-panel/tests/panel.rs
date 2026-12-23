//! Headless: `TestAppContext` for behaviour, `HeadlessAppContext` with the system's text and Metal for the picture.

use gpui_kit::prelude::*;
use gpui_kit::test::{TestEventExt, TestInput, TestWindowExt};
use gpui_kit::{AnyWindowHandle, Bounds, Entity, MouseButton, TestAppContext, WindowBounds, WindowOptions, point, px, size};
use gpui_panel::panel::PanelView;
use gpui_panel::search::{self, SearchView, Source};
use gpui_panel::settings::{self, Settings};
use gpui_panel::theme::layout;

fn mount(cx: &mut TestAppContext, rows: usize, query: &'static str) -> (AnyWindowHandle, Entity<SearchView>) {
    cx.update(|cx| {
        gpui_kit::init(cx);
        cx.bind_keys(search::key_bindings());
        search::apply_theme(cx);
    });
    let opening = cx.update(|cx| {
        let bounds = Bounds::new(Default::default(), size(layout::PANEL_WIDTH, layout::PANEL_HEIGHT));
        let options = WindowOptions { window_bounds: Some(WindowBounds::Windowed(bounds)), ..Default::default() };
        gpui_kit::open_window(options, cx, move |window, cx| {
            cx.new(|cx| PanelView::new(Source::Sample(rows), query, false, window, cx))
        })
    });
    let (window, view) = cx.foreground_executor().block_test(opening).unwrap();
    let search = view.read_with(cx, |view, _| view.search.clone());
    (window, search)
}

fn press(window: AnyWindowHandle, keys: &[&str], cx: &mut TestAppContext) {
    for key in keys {
        cx.update_window(window, |_, window, cx| window.press(key, cx)).unwrap();
        cx.run_until_parked();
    }
}

fn type_text(window: AnyWindowHandle, text: &str, cx: &mut TestAppContext) {
    cx.update_window(window, |_, window, cx| window.input(text, cx)).unwrap();
    cx.run_until_parked();
}

fn field(search: &Entity<SearchView>, cx: &TestAppContext) -> (String, std::ops::Range<usize>) {
    search.read_with(cx, |view, cx| (view.input.read(cx).value().to_string(), view.input.read(cx).selected_range()))
}

#[gpui_kit::test]
fn typing_then_down_selects_the_second_row(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 191, "");
    type_text(window, "budget", cx);
    press(window, &["down"], cx);
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        assert_eq!(window.find(("row", 0usize)).selected(), Some(false));
        let row = window.find(("row", 1usize));
        assert_eq!(row.selected(), Some(true));
        assert_eq!(row.label(), Some("Quarterly budget summary"));
    })
    .unwrap();
    assert_eq!(search.read_with(cx, |view, _| (view.selected, view.hits.len())), (1, 191));
}

#[gpui_kit::test]
fn a_long_list_draws_few_rows_and_keeps_the_selected_one_in_view(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 10_000, "budget");
    assert_eq!(search.read_with(cx, |view, _| view.hits.len()), 10_000);
    press(window, &["down"; 40], cx);
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        assert!(window.find(("row", 40usize)).visible());
        assert!(window.try_find(("row", 0usize)).is_none());
        let drawn: Vec<_> = (0..10_000usize).filter(|i| window.try_find(("row", *i)).is_some()).collect();
        assert!(drawn.len() < 10, "{drawn:?} in {:?}", window.viewport_size());
    })
    .unwrap();
    search.update(cx, |view, cx| view.select(9_999, cx));
    press(window, &["up"], cx);
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        assert!(window.find(("row", 9_998usize)).visible());
    })
    .unwrap();
}

#[gpui_kit::test]
fn the_field_edits(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 10, "");
    type_text(window, "budget", cx);
    press(window, &["backspace"], cx);
    assert_eq!(field(&search, cx), ("budge".into(), 5..5));
    press(window, &["left", "left"], cx);
    type_text(window, "X", cx);
    assert_eq!(field(&search, cx), ("budXge".into(), 4..4));
    press(window, &["shift-left", "shift-left"], cx);
    assert_eq!(field(&search, cx).1, 2..4);
    press(window, &["secondary-x"], cx);
    assert_eq!(field(&search, cx), ("buge".into(), 2..2));
    press(window, &["secondary-v"], cx);
    assert_eq!(field(&search, cx).0, "budXge");
    press(window, &["secondary-a"], cx);
    assert_eq!(field(&search, cx).1, 0..6);
    press(window, &["secondary-c", "right", "secondary-v"], cx);
    assert_eq!(field(&search, cx).0, "budXgebudXge");
    press(window, &["secondary-z"], cx);
    assert_eq!(field(&search, cx).0, "budXge");
    // Kit binds redo to Ctrl+Y off the Mac.
    press(window, &[if cfg!(target_os = "macos") { "cmd-shift-z" } else { "ctrl-y" }], cx);
    assert_eq!(field(&search, cx).0, "budXgebudXge");
    press(window, &["secondary-a", "backspace"], cx);
    assert_eq!(field(&search, cx).0, "");
}

#[gpui_kit::test]
fn the_mouse_selects_in_the_field(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 10, "budget");
    cx.update_window(window, |_, window, cx| {
        let field = window.find("query").bounds();
        let y = field.center().y;
        window.pointer_down(point(field.left() + px(1.), y), MouseButton::Left, cx);
        window.pointer_move(point(field.left() + px(30.), y), Some(MouseButton::Left), cx);
        window.pointer_up(point(field.left() + px(30.), y), MouseButton::Left, cx);
    })
    .unwrap();
    let selected = field(&search, cx).1;
    assert!(selected.start == 0 && (1..6).contains(&selected.end), "{selected:?}");
    cx.update_window(window, |_, window, cx| window.double_click("query", cx)).unwrap();
    // Past the end of the text the double click finds the last word.
    assert_eq!(field(&search, cx).1, 0..6);
}

#[gpui_kit::test]
fn composing_marks_text_and_commits_it(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 10, "");
    let input = search.read_with(cx, |view, _| view.input.clone());
    cx.update_window(window, |_, window, cx| {
        let bounds = window.find("query").bounds();
        let mut ime = TestInput::new(gpui_kit::ElementInputHandler::new(bounds, input.clone()), window);
        ime.compose_text(None, "にほん", Some(3..3), cx);
        assert_eq!(ime.marked_text_range(cx), Some(0..3));
        ime.commit_text("日本", cx);
        assert_eq!(ime.marked_text_range(cx), None);
    })
    .unwrap();
    assert_eq!(field(&search, cx).0, "日本");
}

#[gpui_kit::test]
fn tab_goes_from_the_switch_to_the_field_and_back(cx: &mut TestAppContext) {
    let (panel, _) = mount(cx, 10, "budget");
    let opening = cx.update(settings::open);
    let (window, view): (_, Entity<Settings>) = cx.foreground_executor().block_test(opening).unwrap();
    assert_eq!(cx.update(|cx| cx.windows().len()), 2);
    press(window, &["space"], cx);
    assert!(view.read_with(cx, |view, _| view.on));
    press(window, &["tab"], cx);
    type_text(window, "NGO", cx);
    assert_eq!(view.read_with(cx, |view, cx| view.name.read(cx).value().to_string()), "NGO");
    press(window, &["shift-tab", "enter"], cx);
    assert!(!view.read_with(cx, |view, _| view.on));
    // The panel's own Tab goes through the kinds and leaves the field with the keys.
    press(panel, &["tab"], cx);
    type_text(panel, "s", cx);
}
