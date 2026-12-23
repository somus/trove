//! The search screen: today's `SearchView.tsx` without its tiles, menus and empty states.

use std::time::Instant;

use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::prelude::*;
use gpui_kit::{
    AnyElement, App, Context, Div, Entity, EventEmitter, Image, ImageFormat, KeyBinding, MouseButton, ObjectFit,
    ScrollStrategy, SharedString, Subscription, Task, TestSupportExt, UniformListScrollHandle, Window, actions, div,
    img, svg, uniform_list,
};
use std::sync::{Arc, LazyLock};

use crate::daemon;
use crate::hit::{self, Hit};
use crate::marked::marked;
use crate::theme::{color, layout, radius, space, ty};

actions!(search, [SelectNext, SelectPrevious, PageDown, PageUp, NextKind, PreviousKind, Dismiss]);

/// The field has the keys, so these stand in its own context: bound later than the field's, they come first.
const FIELD: &str = "Search > Input";

pub fn key_bindings() -> Vec<KeyBinding> {
    vec![
        KeyBinding::new("down", SelectNext, Some(FIELD)),
        KeyBinding::new("up", SelectPrevious, Some(FIELD)),
        KeyBinding::new("pagedown", PageDown, Some(FIELD)),
        KeyBinding::new("pageup", PageUp, Some(FIELD)),
        KeyBinding::new("tab", NextKind, Some(FIELD)),
        KeyBinding::new("shift-tab", PreviousKind, Some(FIELD)),
        KeyBinding::new("escape", Dismiss, Some(FIELD)),
    ]
}

const KINDS: [&str; 6] = ["All", "PDFs", "Documents", "Pictures", "Recordings", "Videos"];
/// The word the daemon parses as each kind.
const KIND_WORDS: [&str; 6] = ["", "pdf", "doc", "image", "recording", "video"];
const PAGE: isize = 6;

/// Where results come from.
#[derive(Clone, Copy, PartialEq)]
pub enum Source {
    /// The scene's, repeated up to a count.
    Sample(usize),
    Daemon,
}

pub enum SearchEvent {
    /// Escape with nothing in the field.
    Dismissed,
    Opened(SharedString),
}

pub struct SearchView {
    pub input: Entity<InputState>,
    pub hits: Vec<Hit>,
    pub selected: usize,
    kind: usize,
    source: Source,
    status: SharedString,
    busy: bool,
    list: UniformListScrollHandle,
    /// The search on its way; a new one drops it.
    asking: Option<Task<()>>,
    /// When the view was last rendered, for the measure of the show.
    pub rendered_at: Option<Instant>,
    _input: Subscription,
}

impl EventEmitter<SearchEvent> for SearchView {}

impl SearchView {
    pub fn new(source: Source, query: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let query = query.to_string();
        let input = cx.new(|cx| InputState::new(window, cx).placeholder("Search your files").default_value(query));
        let subscription = cx.subscribe_in(&input, window, |view, _, event: &InputEvent, _, cx| match event {
            InputEvent::Change => view.search(cx),
            InputEvent::PressEnter { .. } => {
                if let Some(hit) = view.hits.get(view.selected) {
                    cx.emit(SearchEvent::Opened(hit.title.text.clone()));
                }
            }
            _ => {}
        });
        input.update(cx, |input, cx| input.focus(window, cx));
        let mut view = Self {
            input,
            hits: Vec::new(),
            selected: 0,
            kind: 1,
            source,
            status: hit::SAMPLE_STATUS.into(),
            busy: true,
            list: UniformListScrollHandle::new(),
            asking: None,
            rendered_at: None,
            _input: subscription,
        };
        if source == Source::Daemon {
            view.kind = 0;
            view.busy = false;
            view.status = "".into();
            cx.spawn(async move |view, cx| {
                let line = cx.background_spawn(async { daemon::status_line() }).await;
                let _ = view.update(cx, |view, cx| {
                    view.status = line.unwrap_or_else(|e| format!("Couldn't reach the daemon: {e}")).into();
                    cx.notify();
                });
            })
            .detach();
        }
        view.search(cx);
        view
    }

    /// The panel is shown again: the field has the keys and its text is selected, so typing replaces it.
    pub fn summon(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.input.update(cx, |input, cx| {
            input.focus(window, cx);
            input.select_all(window, cx);
        });
        cx.notify();
    }

    fn search(&mut self, cx: &mut Context<Self>) {
        let query = self.input.read(cx).value().to_string();
        match self.source {
            Source::Sample(count) => self.show(hit::sample(&query, count), cx),
            Source::Daemon if query.trim().is_empty() => self.show(Vec::new(), cx),
            Source::Daemon => {
                let asked = format!("{query} {}", KIND_WORDS[self.kind]);
                self.asking = Some(cx.spawn(async move |view, cx| {
                    let found = cx.background_spawn(async move { daemon::search(asked.trim(), 200) }).await;
                    let _ = view.update(cx, |view, cx| match found {
                        Ok(hits) => view.show(hits, cx),
                        Err(e) => {
                            view.status = format!("Couldn't search: {e}").into();
                            cx.notify();
                        }
                    });
                }));
            }
        }
    }

    fn show(&mut self, hits: Vec<Hit>, cx: &mut Context<Self>) {
        self.hits = hits;
        self.selected = 0;
        self.list.scroll_to_item(0, ScrollStrategy::Top);
        cx.notify();
    }

    pub fn select(&mut self, index: usize, cx: &mut Context<Self>) {
        self.selected = index;
        self.list.scroll_to_item(index, ScrollStrategy::Nearest);
        cx.notify();
    }

    fn step(&mut self, by: isize, cx: &mut Context<Self>) {
        if !self.hits.is_empty() {
            self.select(self.selected.saturating_add_signed(by).min(self.hits.len() - 1), cx);
        }
    }

    fn pick_kind(&mut self, kind: usize, cx: &mut Context<Self>) {
        self.kind = kind;
        if self.source == Source::Daemon {
            self.search(cx);
        }
        cx.notify();
    }

    fn dismiss(&mut self, _: &Dismiss, window: &mut Window, cx: &mut Context<Self>) {
        if self.input.read(cx).value().is_empty() {
            return cx.emit(SearchEvent::Dismissed);
        }
        self.input.update(cx, |input, cx| input.clean(window, cx));
    }

    fn field(&self) -> Div {
        div()
            .flex()
            .items_center()
            .gap(space::MEDIUM)
            .h(layout::FIELD_ROW)
            .pt(space::SMALL)
            .px(space::LARGE)
            .flex_shrink_0()
            .child(svg().data(SEARCH_SVG).size(layout::GLYPH).flex_shrink_0().text_color(color::TERTIARY))
            .child(
                Input::new(&self.input)
                    .id("query")
                    .appearance(false)
                    .aria_label("Search your files")
                    .p_0()
                    .h(layout::FIELD)
                    .flex_grow_1()
                    .text_size(ty::QUERY)
                    .line_height(layout::FIELD),
            )
    }

    fn kinds(&self, cx: &mut Context<Self>) -> Div {
        let tabs = KINDS.iter().enumerate().map(|(i, label)| {
            let active = i == self.kind;
            div()
                .id(("kind", i))
                .flex()
                .items_center()
                .h(layout::KIND)
                .px(space::SMALL)
                .rounded(radius::CONTROL)
                .flex_shrink_0()
                .cursor_pointer()
                .text_size(ty::SMALL)
                .font_weight(ty::MEDIUM)
                .text_color(if active { color::TEXT } else { color::SECONDARY })
                .when(active, |tab| tab.bg(color::BUTTON))
                .when(!active, |tab| tab.hover(|tab| tab.bg(color::HOVER_ROW)))
                .active(|tab| tab.bg(color::BUTTON_ACTIVE))
                // A click on a tab must not take the keys from the field.
                .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
                .on_click(cx.listener(move |view, _, _, cx| view.pick_kind(i, cx)))
                .child(*label)
        });
        let count = match self.hits.len() {
            0 => "".to_string(),
            1 => "1 result".into(),
            n => format!("{} results", grouped(n)),
        };
        div()
            .flex()
            .items_center()
            .gap(space::MEDIUM)
            .h(layout::KINDS_ROW)
            .pl(space::MEDIUM)
            .pr(space::LARGE)
            .pb(space::SMALL)
            .flex_shrink_0()
            .child(div().flex().items_center().gap(space::HAIR).flex_shrink_0().children(tabs))
            .child(div().flex_grow_1().min_w_0().truncate().text_right().text_size(ty::CAPTION).text_color(color::TERTIARY).child(count))
    }

    fn results(&self, cx: &mut Context<Self>) -> Div {
        let list = uniform_list(
            "results",
            self.hits.len(),
            cx.processor(|view, range: std::ops::Range<usize>, _, cx| {
                range.map(|i| view.row(i, cx)).collect::<Vec<_>>()
            }),
        )
        .track_scroll(&self.list)
        .size_full()
        .py(space::SMALL);
        div()
            .relative()
            .w(layout::LIST_WIDTH)
            .flex_shrink_0()
            .h_full()
            .child(list)
            .children(self.scroll_thumb())
    }

    /// Where the list has got to. It only shows: today's can be dragged.
    fn scroll_thumb(&self) -> Option<Div> {
        let state = self.list.0.borrow();
        let view = state.base_handle.bounds().size.height;
        let total = layout::ROW * self.hits.len() as f32 + space::SMALL * 2.;
        if view <= gpui_kit::px(0.) || total <= view {
            return None;
        }
        let height = (view * (view / total)).max(layout::SCROLL_THUMB_MIN);
        let done = (-state.base_handle.offset().y / (total - view)).clamp(0., 1.);
        Some(
            div()
                .absolute()
                .right_0()
                .top((view - height) * done)
                .w(layout::SCROLLBAR)
                .h(height)
                .rounded_full()
                .bg(color::SCROLLBAR),
        )
    }

    fn row(&self, index: usize, cx: &mut Context<Self>) -> AnyElement {
        let hit = &self.hits[index];
        let selected = index == self.selected;
        let row = div()
            .id(("row", index))
            .test_support()
            .role(gpui_kit::Role::ListBoxOption)
            .aria_label(hit.title.text.clone())
            .aria_selected(selected)
            .flex()
            .items_center()
            .gap(space::MEDIUM)
            .size_full()
            .overflow_hidden()
            .pl(space::SMALL)
            .pr(space::MEDIUM)
            .rounded(radius::ROW)
            .when(selected, |row| row.bg(color::SELECTED_ROW))
            .when(!selected, |row| row.hover(|row| row.bg(color::HOVER_ROW)))
            .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
            .on_click(cx.listener(move |view, event: &gpui_kit::ClickEvent, _, cx| {
                view.select(index, cx);
                if event.click_count() == 2 {
                    cx.emit(SearchEvent::Opened(view.hits[index].title.text.clone()));
                }
            }))
            .child(img(PDF_ICON.clone()).size(layout::ICON).flex_shrink_0().when(hit.offline, |icon| icon.opacity(layout::AWAY_OPACITY)))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .justify_center()
                    .flex_grow_1()
                    .min_w_0()
                    .gap(space::TIGHT)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(space::SMALL)
                            .min_w_0()
                            .child(
                                div()
                                    .min_w_0()
                                    .truncate()
                                    .text_size(ty::BODY)
                                    .font_weight(ty::MEDIUM)
                                    .text_color(if hit.offline { color::SECONDARY } else { color::TEXT })
                                    .child(marked(&hit.title)),
                            )
                            .children(hit.badge.clone().map(|label| badge(label, false)))
                            .when(hit.offline, |line| line.child(badge("Offline".into(), true))),
                    )
                    .child(div().min_w_0().truncate().text_size(ty::SMALL).text_color(color::SECONDARY).child(marked(&hit.words))),
            );
        div().h(layout::ROW).w_full().py(layout::HAIRLINE).px(space::SMALL).child(row).into_any_element()
    }

    fn preview(&self, hit: &Hit) -> Div {
        let facts = hit.facts.iter().map(|(label, value)| {
            div()
                .flex()
                .items_start()
                .gap(space::MEDIUM)
                .text_size(ty::CAPTION)
                .line_height(layout::FACT_LINE)
                .child(div().w(layout::FACT_LABEL).flex_shrink_0().text_color(color::TERTIARY).child(*label))
                .child(div().flex_grow_1().min_w_0().text_color(color::SECONDARY).line_clamp(2).child(value.clone()))
        });
        div()
            .flex()
            .flex_col()
            .flex_grow_1()
            .min_w_0()
            .min_h_0()
            .gap(space::MEDIUM)
            .pt(space::LARGE)
            .pb(space::MEDIUM)
            .px(space::LARGE + space::TIGHT)
            .overflow_hidden()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(space::MEDIUM)
                    .flex_shrink_0()
                    .when(hit.page, |line| {
                        line.child(
                            img(PAGE_PICTURE.clone())
                                .h(layout::PAGE_HEIGHT)
                                .object_fit(ObjectFit::Contain)
                                .rounded(radius::PAGE)
                                .border_1()
                                .border_color(color::BORDER)
                                .flex_shrink_0(),
                        )
                    })
                    .child(
                        div()
                            .flex_grow_1()
                            .min_w_0()
                            .text_size(ty::TITLE)
                            .font_weight(ty::SEMIBOLD)
                            .line_height(layout::TITLE_LINE)
                            .line_clamp(2)
                            .child(hit.title.text.clone()),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(space::SMALL)
                    .flex_grow_1()
                    .min_h_0()
                    .overflow_hidden()
                    .child(div().flex_shrink_0().text_size(ty::CAPTION).font_weight(ty::MEDIUM).text_color(color::TERTIARY).child(hit.found.clone()))
                    .child(
                        div()
                            .flex_shrink_0()
                            .min_w_0()
                            .text_size(ty::SMALL)
                            .line_height(layout::PASSAGE_LINE)
                            .line_clamp(9)
                            .text_color(color::SECONDARY)
                            .child(marked(&hit.passage)),
                    ),
            )
            .child(div().flex().flex_col().gap(space::TIGHT).flex_shrink_0().border_t_1().border_color(color::SEPARATOR).pt(space::MEDIUM).children(facts))
    }

    fn footer(&self) -> Div {
        let hints = [("Open", "↵"), ("Show in Finder", "⌘↵"), ("Actions", "⌘K")];
        div()
            .flex()
            .items_center()
            .gap(space::LARGE)
            .h(layout::FOOTER)
            .pl(space::LARGE)
            .pr(space::MEDIUM)
            .flex_shrink_0()
            .border_t_1()
            .border_color(color::SEPARATOR)
            .text_size(ty::CAPTION)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(space::SMALL)
                    .flex_grow_1()
                    .min_w_0()
                    .when(self.busy, |line| line.child(div().size(layout::DOT).rounded_full().bg(color::ACCENT).flex_shrink_0()))
                    .child(div().min_w_0().truncate().text_color(color::TERTIARY).child(self.status.clone())),
            )
            .child(div().flex().items_center().gap(space::MEDIUM).flex_shrink_0().children(hints.map(|(label, keys)| hint(label, keys))))
    }
}

impl Render for SearchView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.rendered_at = Some(Instant::now());
        div()
            .key_context("Search")
            .size_full()
            .flex()
            .flex_col()
            .text_color(color::TEXT)
            .on_action(cx.listener(|view, _: &SelectNext, _, cx| view.step(1, cx)))
            .on_action(cx.listener(|view, _: &SelectPrevious, _, cx| view.step(-1, cx)))
            .on_action(cx.listener(|view, _: &PageDown, _, cx| view.step(PAGE, cx)))
            .on_action(cx.listener(|view, _: &PageUp, _, cx| view.step(-PAGE, cx)))
            .on_action(cx.listener(|view, _: &NextKind, _, cx| view.pick_kind((view.kind + 1) % KINDS.len(), cx)))
            .on_action(cx.listener(|view, _: &PreviousKind, _, cx| view.pick_kind((view.kind + KINDS.len() - 1) % KINDS.len(), cx)))
            .on_action(cx.listener(Self::dismiss))
            .child(self.field())
            .child(self.kinds(cx))
            .child(div().h(layout::HAIRLINE).flex_shrink_0().bg(color::SEPARATOR))
            .child(
                div()
                    .flex()
                    .flex_grow_1()
                    .min_h_0()
                    .child(self.results(cx))
                    .child(div().w(layout::HAIRLINE).flex_shrink_0().bg(color::SEPARATOR))
                    .children(self.hits.get(self.selected).map(|hit| self.preview(hit))),
            )
            .child(self.footer())
    }
}

fn badge(label: SharedString, warn: bool) -> Div {
    div()
        .flex()
        .items_center()
        .h(layout::BADGE)
        .px(space::TIGHT)
        .rounded(radius::BADGE)
        .flex_shrink_0()
        .bg(if warn { color::WARN_WASH } else { color::CHIP })
        .text_size(ty::CAPTION)
        .font_weight(ty::MEDIUM)
        .text_color(if warn { color::WARN } else { color::SECONDARY })
        .child(label)
}

fn hint(label: &'static str, keys: &'static str) -> Div {
    div().flex().items_center().gap(space::SMALL).flex_shrink_0().text_color(color::SECONDARY).child(label).child(
        div()
            .flex()
            .items_center()
            .justify_center()
            .h(layout::KEYCAP)
            .min_w(layout::KEYCAP)
            .px(space::TIGHT)
            .rounded(radius::BADGE)
            .bg(color::CHIP)
            .font_weight(ty::MEDIUM)
            .child(keys),
    )
}

/// "10,000".
pub fn grouped(n: usize) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

const SEARCH_SVG: &[u8] = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.3-4.3"/></svg>"##;
/// The system's icon of a PDF, as today's helper wrote it. The app would ask `NSWorkspace` for each type.
static PDF_ICON: LazyLock<Arc<Image>> = LazyLock::new(|| Arc::new(Image::from_bytes(ImageFormat::Png, include_bytes!("../assets/pdf.png").to_vec())));
static PAGE_PICTURE: LazyLock<Arc<Image>> = LazyLock::new(|| Arc::new(Image::from_bytes(ImageFormat::Jpeg, include_bytes!("../assets/page.jpg").to_vec())));

/// Kit's components read their colours from its own theme: the ones the field uses are Trove's.
pub fn apply_theme(cx: &mut App) {
    use gpui_kit::component::{Theme, ThemeMode};
    Theme::change(ThemeMode::Dark, None, cx);
    // `update` and not `global_mut`: it also carries the colours to the tokens Kit's `Root` paints the window with.
    Theme::update(cx, |theme| {
        theme.font_family = crate::theme::FONT.into();
        let colors = &mut theme.colors;
        colors.foreground = color::TEXT.into();
        colors.muted_foreground = color::TERTIARY.into();
        colors.caret = color::ACCENT.into();
        colors.selection = color::SELECTION.into();
        colors.background = gpui_kit::transparent_black();
    });
}
