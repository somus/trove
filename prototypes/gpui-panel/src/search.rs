//! The search screen: today's `SearchView.tsx` without its tiles and empty states.

use std::sync::{Arc, LazyLock};
use std::time::Instant;

use gpui_kit::base::actions::SelectDown;
use gpui_kit::component::button::{Button, ButtonCustomVariant, ButtonVariants};
use gpui_kit::component::description_list::{DescriptionItem, DescriptionList};
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::component::kbd::Kbd;
use gpui_kit::component::list::{ListEvent, ListState};
use gpui_kit::component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit::component::popover::Popover;
use gpui_kit::component::separator::Separator;
use gpui_kit::component::status_bar::StatusBar;
use gpui_kit::component::{ActiveTheme, Icon, IndexPath, Selectable, Sizable, h_flex, v_flex};
use gpui_kit::prelude::*;
use gpui_kit::{
    Action, Anchor, App, Context, DismissEvent, Div, Entity, EventEmitter, Focusable, Image, ImageFormat, KeyBinding,
    ObjectFit, Role, ScrollStrategy, SharedString, Subscription, Task, Window, actions, div, img, phi,
};

use crate::daemon;
use crate::hit::{self, Hit};
use crate::marked::marked;
use crate::platform;
use crate::results::{Results, results};
use crate::theme::{color, layout, radius, space, ty};

actions!(search, [SelectNext, SelectPrevious, PageDown, PageUp, NextKind, PreviousKind, Dismiss, Open, Reveal, Actions]);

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
        KeyBinding::new("enter", Open, Some(FIELD)),
        KeyBinding::new(platform::REVEAL_KEYS, Reveal, Some(FIELD)),
        // Not the field's alone: the menu has the keys when they close it again.
        KeyBinding::new(platform::ACTIONS_KEYS, Actions, Some("Search")),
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
    Revealed(SharedString),
}

pub struct SearchView {
    pub input: Entity<InputState>,
    pub list: Entity<ListState<Results>>,
    /// The actions menu, while it is open.
    pub menu: Option<Entity<PopupMenu>>,
    kind: usize,
    source: Source,
    status: SharedString,
    busy: bool,
    /// The search on its way; a new one drops it.
    asking: Option<Task<()>>,
    /// When the view was last rendered, for the measure of the show.
    pub rendered_at: Option<Instant>,
    _subscriptions: [Subscription; 2],
}

impl EventEmitter<SearchEvent> for SearchView {}

impl SearchView {
    pub fn new(source: Source, query: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let query = query.to_string();
        let input = cx.new(|cx| InputState::new(window, cx).placeholder("Search your files").default_value(query));
        let list = cx.new(|cx| ListState::new(Results::default(), window, cx));
        let typed = cx.subscribe_in(&input, window, |view, _, event: &InputEvent, window, cx| {
            if let InputEvent::Change = event {
                view.search(window, cx);
            }
        });
        // A click on a row, which Kit's list calls a confirm.
        let clicked = cx.subscribe(&list, |_, _, _: &ListEvent, cx| cx.notify());
        input.update(cx, |input, cx| input.focus(window, cx));
        let mut view = Self {
            input,
            list,
            menu: None,
            kind: 1,
            source,
            status: hit::SAMPLE_STATUS.into(),
            busy: true,
            asking: None,
            rendered_at: None,
            _subscriptions: [typed, clicked],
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
        view.search(window, cx);
        view
    }

    pub fn hits<'a>(&self, cx: &'a App) -> &'a [Hit] {
        &self.list.read(cx).delegate().hits
    }

    pub fn selected(&self, cx: &App) -> usize {
        self.list.read(cx).selected_index().map_or(0, |at| at.row)
    }

    fn chosen<'a>(&self, cx: &'a App) -> Option<&'a Hit> {
        self.hits(cx).get(self.selected(cx))
    }

    /// The panel is shown again: the field has the keys and its text is selected, so typing replaces it.
    pub fn summon(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.menu = None;
        self.input.update(cx, |input, cx| {
            input.focus(window, cx);
            input.select_all(window, cx);
        });
        cx.notify();
    }

    fn search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let query = self.input.read(cx).value().to_string();
        match self.source {
            Source::Sample(count) => self.show(hit::sample(&query, count), window, cx),
            Source::Daemon if query.trim().is_empty() => self.show(Vec::new(), window, cx),
            Source::Daemon => {
                let asked = format!("{query} {}", KIND_WORDS[self.kind]);
                self.asking = Some(cx.spawn_in(window, async move |view, cx| {
                    let found = cx.background_spawn(async move { daemon::search(asked.trim(), 200) }).await;
                    let _ = view.update_in(cx, |view, window, cx| match found {
                        Ok(hits) => view.show(hits, window, cx),
                        Err(e) => {
                            view.status = format!("Couldn't search: {e}").into();
                            cx.notify();
                        }
                    });
                }));
            }
        }
    }

    fn show(&mut self, hits: Vec<Hit>, window: &mut Window, cx: &mut Context<Self>) {
        self.list.update(cx, |list, _| list.delegate_mut().hits = hits);
        self.select(0, window, cx);
    }

    pub fn select(&mut self, row: usize, window: &mut Window, cx: &mut Context<Self>) {
        let at = IndexPath::new(row);
        self.list.update(cx, |list, cx| {
            list.set_selected_index(Some(at), window, cx);
            list.scroll_to_item(at, ScrollStrategy::Nearest, window, cx);
        });
        cx.notify();
    }

    fn step(&mut self, by: isize, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(last) = self.hits(cx).len().checked_sub(1) {
            self.select(self.selected(cx).saturating_add_signed(by).min(last), window, cx);
        }
    }

    fn pick_kind(&mut self, kind: usize, window: &mut Window, cx: &mut Context<Self>) {
        self.kind = kind;
        if self.source == Source::Daemon {
            self.search(window, cx);
        }
        cx.notify();
    }

    fn dismiss(&mut self, _: &Dismiss, window: &mut Window, cx: &mut Context<Self>) {
        if self.input.read(cx).value().is_empty() {
            return cx.emit(SearchEvent::Dismissed);
        }
        self.input.update(cx, |input, cx| input.clean(window, cx));
    }

    fn act(&mut self, event: fn(SharedString) -> SearchEvent, cx: &mut Context<Self>) {
        if let Some(title) = self.chosen(cx).map(|hit| hit.title.text.clone()) {
            cx.emit(event(title));
        }
    }

    fn toggle_menu(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let field = self.input.focus_handle(cx);
        cx.notify();
        if self.menu.take().is_some() {
            return field.focus(window, cx);
        }
        if self.chosen(cx).is_none() {
            return;
        }
        // The items are the field's own actions: Kit sends them there and shows the keys bound there.
        let menu = PopupMenu::build(window, cx, |menu, _, _| {
            menu.action_context(field).accessibility_label("Actions").min_w(layout::MENU_WIDTH).item(menu_item("Open", Open)).item(menu_item("Show in Finder", Reveal))
        });
        cx.subscribe(&menu, |view, _, _: &DismissEvent, cx| {
            view.menu = None;
            cx.notify();
        })
        .detach();
        let handle = menu.focus_handle(cx);
        // The first item starts selected, as today: Kit starts with none, and has no call for it but the key's action.
        // The frame after the one that draws it, when the menu can be sent an action.
        window.on_next_frame(move |window, _| window.on_next_frame(move |window, cx| handle.dispatch_action(&SelectDown, window, cx)));
        self.menu = Some(menu);
    }

    fn field(&self) -> Div {
        h_flex()
            .gap(space::MEDIUM)
            .h(layout::FIELD_ROW)
            .pt(space::SMALL)
            .px(space::LARGE)
            .flex_shrink_0()
            .child(Icon::empty().data(SEARCH_SVG).size(layout::GLYPH).text_color(color::TERTIARY))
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
        let look = ButtonCustomVariant::new(cx).foreground(cx.theme().muted_foreground).hover(color::HOVER_ROW.into()).active(color::BUTTON_ACTIVE.into());
        let tabs = KINDS.iter().enumerate().map(|(i, label)| {
            let active = i == self.kind;
            Button::new(("kind", i))
                .custom(look)
                .xsmall()
                .role(Role::Tab)
                .aria_selected(active)
                .selected(active)
                .label(*label)
                .h(layout::KIND)
                .px(space::SMALL)
                .rounded(radius::CONTROL)
                .font_weight(ty::MEDIUM)
                .when(active, |tab| tab.bg(color::BUTTON).text_color(cx.theme().foreground))
                .on_click(cx.listener(move |view, _, window, cx| view.pick_kind(i, window, cx)))
        });
        let count = match self.hits(cx).len() {
            0 => "".to_string(),
            1 => "1 result".into(),
            n => format!("{} results", grouped(n)),
        };
        h_flex()
            .gap(space::MEDIUM)
            .h(layout::KINDS_ROW)
            .pl(space::MEDIUM)
            .pr(space::LARGE)
            .pb(space::SMALL)
            .flex_shrink_0()
            .child(h_flex().gap(space::HAIR).flex_shrink_0().children(tabs))
            .child(div().flex_grow_1().min_w_0().truncate().text_right().text_size(ty::CAPTION).text_color(color::TERTIARY).child(count))
    }

    fn preview(&self, hit: &Hit, cx: &App) -> Div {
        let muted = cx.theme().muted_foreground;
        let facts = hit.facts.iter().map(|(label, value)| {
            DescriptionItem::new(div().text_size(ty::CAPTION).child(*label).into_any_element()).value(div().line_clamp(2).child(value.clone()).into_any_element())
        });
        let page = || {
            img(PAGE_PICTURE.clone())
                .h(layout::PAGE_HEIGHT)
                .object_fit(ObjectFit::Contain)
                .rounded(radius::PAGE)
                .border_1()
                .border_color(cx.theme().input)
                .flex_shrink_0()
        };
        v_flex()
            .flex_grow_1()
            .min_w_0()
            .min_h_0()
            .gap(space::MEDIUM)
            .pt(space::LARGE)
            .pb(space::MEDIUM)
            .px(space::LARGE + space::TIGHT)
            .overflow_hidden()
            .child(
                h_flex().gap(space::MEDIUM).flex_shrink_0().when(hit.page, |line| line.child(page())).child(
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
                v_flex()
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
                            .text_color(muted)
                            .child(marked(&hit.passage)),
                    ),
            )
            .child(
                div()
                    .flex_shrink_0()
                    .border_t_1()
                    .border_color(cx.theme().border)
                    .pt(space::MEDIUM)
                    .text_size(ty::CAPTION)
                    .line_height(layout::FACT_LINE)
                    .text_color(muted)
                    .child(DescriptionList::horizontal().bordered(false).columns(1).label_width(layout::FACT_LABEL + space::MEDIUM).children(facts)),
            )
    }

    fn footer(&self, cx: &mut Context<Self>) -> StatusBar {
        let look = ButtonCustomVariant::new(cx).foreground(cx.theme().muted_foreground);
        let actions = Button::new("actions")
            .custom(look)
            .accessibility_label("Actions")
            .tooltip("What you can do with this file")
            .tooltip_show_delay(layout::TIP_DELAY)
            .h_auto()
            .px_0()
            .child(hint("Actions", "⌘K"));
        let menu = self.menu.clone();
        let actions = Popover::new("actions-menu")
            .anchor(Anchor::BottomRight)
            .appearance(false)
            // The menu closes itself on a click outside it.
            .overlay_closable(false)
            .trigger(actions)
            .open(menu.is_some())
            // The popover takes the focus as it opens: with the menu's own handle, the menu has it.
            .when_some(menu.as_ref().map(|menu| menu.focus_handle(cx)), |popover, handle| popover.track_focus(&handle))
            .on_open_change(cx.listener(|view, open: &bool, window, cx| {
                if *open != view.menu.is_some() {
                    view.toggle_menu(window, cx);
                }
            }))
            .content(move |_, _, _| div().children(menu.clone()));
        StatusBar::new()
            .h(layout::FOOTER)
            .py_0()
            .pl(space::LARGE)
            .pr(space::MEDIUM)
            .gap(space::LARGE)
            .flex_shrink_0()
            .text_size(ty::CAPTION)
            .when(self.busy, |bar| bar.child(div().size(layout::DOT).rounded_full().bg(cx.theme().primary).flex_shrink_0()))
            .child(div().min_w_0().truncate().text_color(color::TERTIARY).child(self.status.clone()))
            .right(h_flex().gap(space::MEDIUM).child(hint("Open", "↵")).child(hint("Show in Finder", "⌘↵")).child(actions))
    }
}

impl Render for SearchView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.rendered_at = Some(Instant::now());
        v_flex()
            .key_context("Search")
            .size_full()
            .text_color(cx.theme().foreground)
            .on_action(cx.listener(|view, _: &SelectNext, window, cx| view.step(1, window, cx)))
            .on_action(cx.listener(|view, _: &SelectPrevious, window, cx| view.step(-1, window, cx)))
            .on_action(cx.listener(|view, _: &PageDown, window, cx| view.step(PAGE, window, cx)))
            .on_action(cx.listener(|view, _: &PageUp, window, cx| view.step(-PAGE, window, cx)))
            .on_action(cx.listener(|view, _: &NextKind, window, cx| view.pick_kind((view.kind + 1) % KINDS.len(), window, cx)))
            .on_action(cx.listener(|view, _: &PreviousKind, window, cx| view.pick_kind((view.kind + KINDS.len() - 1) % KINDS.len(), window, cx)))
            .on_action(cx.listener(Self::dismiss))
            .on_action(cx.listener(|view, _: &Open, _, cx| view.act(SearchEvent::Opened, cx)))
            .on_action(cx.listener(|view, _: &Reveal, _, cx| view.act(SearchEvent::Revealed, cx)))
            .on_action(cx.listener(|view, _: &Actions, window, cx| view.toggle_menu(window, cx)))
            .child(self.field())
            .child(self.kinds(cx))
            // Kit's line takes no room of its own until it is given a thickness.
            .child(Separator::horizontal().h(layout::HAIRLINE))
            .child(
                div()
                    .flex()
                    .flex_grow_1()
                    .min_h_0()
                    .child(results(&self.list, cx))
                    .child(Separator::vertical().w(layout::HAIRLINE))
                    .children(self.chosen(cx).map(|hit| self.preview(hit, cx))),
            )
            .child(self.footer(cx))
    }
}

/// Kit's plain item has its own text size and height; one with an element takes the element's.
fn menu_item(label: &'static str, action: impl Action) -> PopupMenuItem {
    PopupMenuItem::element(move |_, _| h_flex().flex_grow_1().h(layout::MENU_ITEM).text_size(ty::SMALL).child(label)).accessibility_label(label).action(Box::new(action))
}

fn hint(label: &'static str, keys: &'static str) -> Div {
    h_flex().gap(space::SMALL).flex_shrink_0().text_size(ty::CAPTION).child(label).child(
        Kbd::label(keys)
            .h(layout::KEYCAP)
            .min_w(layout::KEYCAP)
            .py_0()
            .flex()
            .items_center()
            .justify_center()
            .text_left()
            .rounded(radius::BADGE)
            .line_height(phi())
            .text_size(ty::CAPTION)
            .font_weight(ty::MEDIUM),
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
static PAGE_PICTURE: LazyLock<Arc<Image>> = LazyLock::new(|| Arc::new(Image::from_bytes(ImageFormat::Jpeg, include_bytes!("../assets/page.jpg").to_vec())));
