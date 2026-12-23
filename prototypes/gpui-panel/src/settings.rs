//! A second window in the same process: one switch and one field, each a stop for Tab.

use gpui_kit::component::input::{Input, InputState};
use gpui_kit::component::switch::Switch;
use gpui_kit::component::{ActiveTheme, h_flex, v_flex};
use gpui_kit::prelude::*;
use gpui_kit::{AnyWindowHandle, App, Context, Entity, Task, TitlebarOptions, Window, WindowBounds, WindowOptions, div, size};

use crate::theme::{color, layout, space, ty};

pub struct Settings {
    pub on: bool,
    pub name: Entity<InputState>,
}

impl Settings {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self { on: false, name: cx.new(|cx| InputState::new(window, cx).placeholder("A name, such as NGO")) }
    }
}

impl Render for Settings {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let row = |label: &'static str| h_flex().justify_between().gap(space::MEDIUM).text_size(ty::BODY).font_weight(ty::MEDIUM).child(label);
        let switch = Switch::new("switch").accessibility_label("Start at login").checked(self.on).on_click(cx.listener(|view, on: &bool, _, cx| {
            view.on = *on;
            cx.notify();
        }));
        v_flex()
            .size_full()
            .gap(space::LARGE)
            .p(space::LARGE)
            .bg(color::SURFACE)
            .text_color(cx.theme().foreground)
            .child(row("Start at login").child(switch))
            .child(row("Name").child(div().w(layout::LIST_WIDTH).child(Input::new(&self.name).id("name"))))
    }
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
