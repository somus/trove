//! Headless: `TestAppContext` for behaviour, `HeadlessAppContext` with the system's text and Metal for the picture.

use std::cell::RefCell;
use std::rc::Rc;

use gpui_kit::component::IndexPath;
use gpui_kit::prelude::*;
use gpui_kit::test::{TestEventExt, TestInput, TestWindowExt};
use gpui_kit::{AnyWindowHandle, Bounds, Entity, MouseButton, SharedString, TestAppContext, WindowBounds, WindowOptions, point, px, size};
use gpui_panel::panel::PanelView;
use gpui_panel::platform::ACTIONS_KEYS;
use gpui_panel::search::{self, SearchEvent, SearchView, Source};
use gpui_panel::settings::{self, Settings};
use gpui_panel::theme::{self, layout};

fn mount(cx: &mut TestAppContext, rows: usize, query: &'static str) -> (AnyWindowHandle, Entity<SearchView>) {
    cx.update(|cx| {
        gpui_kit::init(cx);
        cx.bind_keys(search::key_bindings());
        theme::apply(cx);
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

/// The element Kit's list puts around a row, which carries its selection and its name.
fn list_item(row: usize) -> SharedString {
    format!("list-item-{}", IndexPath::new(row)).into()
}

#[gpui_kit::test]
fn typing_then_down_selects_the_second_row(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 191, "");
    type_text(window, "budget", cx);
    press(window, &["down"], cx);
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        assert_eq!(window.find(list_item(0)).selected(), Some(false));
        let row = window.find(list_item(1));
        assert_eq!(row.selected(), Some(true));
        assert_eq!(row.label(), Some("Quarterly budget summary"));
    })
    .unwrap();
    assert_eq!(search.read_with(cx, |view, cx| (view.selected(cx), view.hits(cx).len())), (1, 191));
}

#[gpui_kit::test]
fn a_long_list_draws_few_rows_and_keeps_the_selected_one_in_view(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 10_000, "budget");
    assert_eq!(search.read_with(cx, |view, cx| view.hits(cx).len()), 10_000);
    press(window, &["down"; 40], cx);
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        assert!(window.find(("row", 40usize)).visible());
        assert!(window.try_find(("row", 0usize)).is_none());
        let drawn: Vec<_> = (0..10_000usize).filter(|i| window.try_find(("row", *i)).is_some()).collect();
        assert!(drawn.len() < 10, "{drawn:?} in {:?}", window.viewport_size());
    })
    .unwrap();
    cx.update_window(window, |_, window, cx| search.update(cx, |view, cx| view.select(9_999, window, cx))).unwrap();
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
    press(window, &["cmd-x"], cx);
    assert_eq!(field(&search, cx), ("buge".into(), 2..2));
    press(window, &["cmd-v"], cx);
    assert_eq!(field(&search, cx).0, "budXge");
    press(window, &["cmd-a"], cx);
    assert_eq!(field(&search, cx).1, 0..6);
    press(window, &["cmd-c", "right", "cmd-v"], cx);
    assert_eq!(field(&search, cx).0, "budXgebudXge");
    press(window, &["cmd-z"], cx);
    assert_eq!(field(&search, cx).0, "budXge");
    press(window, &["cmd-shift-z"], cx);
    assert_eq!(field(&search, cx).0, "budXgebudXge");
    press(window, &["cmd-a", "backspace"], cx);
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
    press(window, &["tab", "space"], cx);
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

/// What the view asked of the panel, in order.
fn asked(search: &Entity<SearchView>, cx: &mut TestAppContext) -> Rc<RefCell<Vec<String>>> {
    let asked = Rc::new(RefCell::new(Vec::new()));
    let heard = asked.clone();
    cx.update(|cx| {
        cx.subscribe(search, move |_, event, _| {
            heard.borrow_mut().push(match event {
                SearchEvent::Dismissed => "dismiss".to_string(),
                SearchEvent::Opened(title) => format!("open {title}"),
                SearchEvent::Revealed(title) => format!("show {title}"),
            })
        })
        .detach()
    });
    asked
}

fn menu_is_open(window: AnyWindowHandle, cx: &mut TestAppContext) -> bool {
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        window.try_find("popup-menu").is_some()
    })
    .unwrap()
}

#[gpui_kit::test]
fn the_actions_menu_works_from_the_keys(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 10, "budget");
    let asked = asked(&search, cx);
    let title = search.read_with(cx, |view, cx| view.hits(cx)[0].title.text.to_string());
    press(window, &[ACTIONS_KEYS], cx);
    assert!(menu_is_open(window, cx));
    cx.update_window(window, |_, window, cx| {
        window.simulate_next_frame(cx);
        window.simulate_next_frame(cx);
        window.render_frame(cx);
        let menu = window.within("popup-menu");
        let (open, show) = (menu.find_by_label("Open"), menu.find_by_label("Show in Finder"));
        assert_eq!((open.selected(), show.selected()), (Some(true), Some(false)));
    })
    .unwrap();
    press(window, &["down", "enter"], cx);
    assert_eq!(*asked.borrow(), [format!("show {title}")]);
    assert!(!menu_is_open(window, cx));

    // Escape closes the menu alone, and the field has the keys again.
    press(window, &[ACTIONS_KEYS], cx);
    assert!(menu_is_open(window, cx));
    press(window, &["escape"], cx);
    assert!(!menu_is_open(window, cx));
    type_text(window, "s", cx);
    assert_eq!(field(&search, cx).0, "sbudget");
    // So do the keys that opened it.
    press(window, &[ACTIONS_KEYS, ACTIONS_KEYS], cx);
    assert!(!menu_is_open(window, cx));
    type_text(window, "!", cx);
    assert_eq!(field(&search, cx).0, "s!budget");
    assert_eq!(asked.borrow().len(), 1);
}

#[gpui_kit::test]
fn the_actions_menu_works_from_the_mouse(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 10, "budget");
    let asked = asked(&search, cx);
    let click = |id: &'static str, cx: &mut TestAppContext| {
        cx.update_window(window, |_, window, cx| window.click(id, cx)).unwrap();
        cx.run_until_parked();
    };
    click("actions", cx);
    assert!(menu_is_open(window, cx));
    click("actions", cx);
    assert!(!menu_is_open(window, cx));
    click("actions", cx);
    assert!(menu_is_open(window, cx));
    cx.update_window(window, |_, window, cx| {
        let at = window.within("popup-menu").find_by_label("Open").bounds().center();
        window.pointer_move(at, None, cx);
        window.pointer_down(at, MouseButton::Left, cx);
        window.pointer_up(at, MouseButton::Left, cx);
    })
    .unwrap();
    cx.run_until_parked();
    assert_eq!(asked.borrow().len(), 1);
    assert!(asked.borrow()[0].starts_with("open "));
    assert!(!menu_is_open(window, cx));
}

#[gpui_kit::test]
fn the_scrollbar_drags_and_the_field_keeps_the_keys(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 10_000, "budget");
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        let top = window.find(("row", 0usize)).bounds().top();
        let x = layout::LIST_WIDTH - layout::SCROLLBAR / 2.;
        window.drag(point(x, top), point(x, top + (layout::PANEL_HEIGHT - layout::FOOTER - top) / 2.), cx);
        window.render_frame(cx);
        let drawn: Vec<_> = (0..10_000usize).filter(|i| window.try_find(("row", *i)).is_some()).collect();
        assert!(drawn.len() < 10 && (4_000..6_000).contains(&drawn[0]), "{drawn:?}");
    })
    .unwrap();
    type_text(window, "s", cx);
    assert_eq!(field(&search, cx).0, "sbudget");
}

#[gpui_kit::test]
fn a_click_selects_a_row_and_a_second_opens_it(cx: &mut TestAppContext) {
    let (window, search) = mount(cx, 10, "budget");
    let asked = asked(&search, cx);
    cx.update_window(window, |_, window, cx| window.click(("row", 2usize), cx)).unwrap();
    assert_eq!(search.read_with(cx, |view, cx| view.selected(cx)), 2);
    assert!(asked.borrow().is_empty());
    cx.update_window(window, |_, window, cx| window.double_click(("row", 1usize), cx)).unwrap();
    cx.run_until_parked();
    assert_eq!(search.read_with(cx, |view, cx| view.selected(cx)), 1);
    assert_eq!(asked.borrow().len(), 1);
    type_text(window, "s", cx);
    assert_eq!(field(&search, cx).0, "sbudget");
}
