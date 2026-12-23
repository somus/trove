//! A second window in the same process: one switch and one field, each a stop for Tab.

use gpui_kit::component::input::{Input, InputState};
use gpui_kit::prelude::*;
use gpui_kit::{
    AnyWindowHandle, App, Context, Entity, FocusHandle, Task, TestSupportExt, Window, WindowBounds, WindowOptions,
    TitlebarOptions, div, size,
};

use crate::theme::{FONT, color, layout, radius, space, ty};

pub struct Settings {
    pub on: bool,
    pub switch: FocusHandle,
    pub name: Entity<InputState>,
}

impl Settings {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let name = cx.new(|cx| InputState::new(window, cx).placeholder("A name, such as NGO"));
        let switch = cx.focus_handle().tab_stop(true);
        switch.focus(window, cx);
        Self { on: false, switch, name }
    }
}

impl Render for Settings {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let row = || div().flex().items_center().justify_between().gap(space::MEDIUM).text_size(ty::BODY).font_weight(ty::MEDIUM);
        let knob = div().size(layout::SWITCH_KNOB).rounded_full().bg(color::KNOB);
        let switch = div()
            .id("switch")
            .test_support()
            .role(gpui_kit::Role::Switch)
            .aria_label("Start at login")
            .track_focus(&self.switch)
            .flex()
            .items_center()
            .when(self.on, |s| s.justify_end())
            .p(space::HAIR)
            .w(layout::SWITCH_WIDTH)
            .h(layout::SWITCH_HEIGHT)
            .rounded_full()
            .bg(if self.on { color::ACCENT } else { color::TRACK })
            .focus_visible(|s| s.shadow(vec![ring()]))
            // Enter and Space press it too: GPUI makes a click of them where the element has the keys.
            .on_click(cx.listener(|view, _, _, cx| {
                view.on = !view.on;
                cx.notify();
            }))
            .child(knob);
        div()
            .size_full()
            .flex()
            .flex_col()
            .gap(space::LARGE)
            .p(space::LARGE)
            .font_family(FONT)
            .bg(color::SURFACE)
            .text_color(color::TEXT)
            .child(row().child("Start at login").child(switch))
            .child(row().child("Name").child(div().w(layout::LIST_WIDTH).bg(color::CHIP).rounded(radius::CONTROL).child(Input::new(&self.name).id("name").appearance(false))))
    }
}

fn ring() -> gpui_kit::BoxShadow {
    gpui_kit::BoxShadow { color: color::ACCENT.into(), offset: Default::default(), blur_radius: gpui_kit::px(0.), spread_radius: space::HAIR, inset: false }
}

pub fn open(cx: &mut App) -> Task<gpui_kit::Result<(AnyWindowHandle, Entity<Settings>)>> {
    let options = WindowOptions {
        window_bounds: Some(WindowBounds::centered(None, size(layout::SETTINGS_WIDTH, layout::SETTINGS_HEIGHT), cx)),
        titlebar: Some(TitlebarOptions { title: Some("Settings".into()), ..Default::default() }),
        is_resizable: false,
        ..Default::default()
    };
    let opening = gpui_kit::open_window(options, cx, |window, cx| cx.new(|cx| Settings::new(window, cx)));
    cx.activate(true);
    opening
}
