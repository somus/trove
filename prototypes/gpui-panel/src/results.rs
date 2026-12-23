//! The rows of the list, for Kit's `List`: it draws the ones in view, selects, and scrolls.

use gpui_kit::component::list::{List, ListDelegate, ListItem, ListState};
use gpui_kit::component::scroll::Scrollbar;
use gpui_kit::component::tag::Tag;
use gpui_kit::component::{ActiveTheme, IndexPath, h_flex, v_flex};
use gpui_kit::prelude::*;
use gpui_kit::{App, ClickEvent, Context, Div, Entity, Image, ImageFormat, SharedString, Window, div, img, phi};
use std::sync::{Arc, LazyLock};

use crate::hit::Hit;
use crate::marked::marked;
use crate::search::Open;
use crate::theme::{color, layout, radius, space, ty};

#[derive(Default)]
pub struct Results {
    pub hits: Vec<Hit>,
}

impl ListDelegate for Results {
    type Item = ListItem;

    fn items_count(&self, _: usize, _: &App) -> usize {
        self.hits.len()
    }

    // `ListState` keeps the selection; nothing here depends on it.
    fn set_selected_index(&mut self, _: Option<IndexPath>, _: &mut Window, _: &mut Context<ListState<Self>>) {}

    fn item_accessibility_label(&self, at: IndexPath, _: &App) -> Option<SharedString> {
        Some(self.hits.get(at.row)?.title.text.clone())
    }

    fn render_empty(&mut self, _: &mut Window, _: &mut Context<ListState<Self>>) -> impl IntoElement {
        div()
    }

    fn render_item(&mut self, at: IndexPath, _: &mut Window, cx: &mut Context<ListState<Self>>) -> Option<ListItem> {
        let hit = self.hits.get(at.row)?;
        let muted = cx.theme().muted_foreground;
        let title = div()
            .min_w_0()
            .truncate()
            .text_size(ty::BODY)
            .font_weight(ty::MEDIUM)
            .when(hit.offline, |title| title.text_color(muted))
            .child(marked(&hit.title));
        let words = div().min_w_0().truncate().text_size(ty::SMALL).text_color(muted).child(marked(&hit.words));
        let row = h_flex()
            .gap(space::MEDIUM)
            .child(img(PDF_ICON.clone()).size(layout::ICON).flex_shrink_0().when(hit.offline, |icon| icon.opacity(layout::AWAY_OPACITY)))
            .child(
                v_flex()
                    .flex_grow_1()
                    .min_w_0()
                    .gap(space::TIGHT)
                    .child(
                        h_flex()
                            .gap(space::SMALL)
                            .min_w_0()
                            .child(title)
                            .children(hit.badge.clone().map(|label| badge(Tag::custom(color::CHIP.into(), muted, color::CLEAR.into()), label)))
                            .when(hit.offline, |line| {
                                line.child(badge(Tag::custom(color::WARN_WASH.into(), cx.theme().warning, color::CLEAR.into()), "Offline".into()))
                            }),
                    )
                    .child(words),
            );
        Some(
            ListItem::new(("row", at.row))
                .h(layout::ROW - layout::HAIRLINE * 2.)
                .my(layout::HAIRLINE)
                .mx(space::SMALL)
                .py_0()
                .pl(space::SMALL)
                .pr(space::MEDIUM)
                .rounded(radius::ROW)
                // The field keeps the keys.
                .on_mouse_down(gpui_kit::MouseButton::Left, |_, window, _| window.prevent_default())
                .on_click(|event: &ClickEvent, window, cx| {
                    if event.click_count() == 2 {
                        window.dispatch_action(Box::new(Open), cx);
                    }
                })
                .child(row),
        )
    }
}

/// The list and its scrollbar, which Kit draws and drags.
pub fn results(list: &Entity<ListState<Results>>, cx: &App) -> Div {
    let bar = Scrollbar::vertical(list.read(cx).scroll_handle()).viewport_from_layout().styles(|styles| {
        styles
            .thumb(|thumb| thumb.width(layout::SCROLLBAR).inset(gpui_kit::px(0.)).radius(radius::PILL).min_length(layout::SCROLL_THUMB_MIN))
    });
    div()
        .relative()
        .w(layout::LIST_WIDTH)
        .flex_shrink_0()
        .h_full()
        .child(List::new(list).scrollbar_visible(false).py(space::SMALL))
        .child(div().absolute().inset_0().child(bar))
}

fn badge(tag: Tag, label: SharedString) -> Tag {
    tag.h(layout::BADGE).px(space::TIGHT).py_0().border_0().rounded(radius::BADGE).flex_shrink_0().text_size(ty::CAPTION).line_height(phi()).font_weight(ty::MEDIUM).child(label)
}

/// The system's icon of a PDF, as today's helper wrote it. The app would ask `NSWorkspace` for each type.
static PDF_ICON: LazyLock<Arc<Image>> = LazyLock::new(|| Arc::new(Image::from_bytes(ImageFormat::Png, include_bytes!("../assets/pdf.png").to_vec())));
