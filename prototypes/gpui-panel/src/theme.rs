//! The tokens of `apps/desktop/src/theme.ts` the prototype uses, dark theme only, and what Kit's theme makes of them.

use gpui_kit::component::scroll::ScrollbarMode;
use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::{App, FontWeight, Hsla, Pixels, px, rgba};

pub const FONT: &str = ".SystemUIFont";

pub mod ty {
    use super::*;
    pub const CAPTION: Pixels = px(11.);
    pub const SMALL: Pixels = px(12.);
    pub const BODY: Pixels = px(13.);
    pub const TITLE: Pixels = px(15.);
    pub const QUERY: Pixels = px(19.);
    pub const REGULAR: FontWeight = FontWeight::NORMAL;
    pub const MEDIUM: FontWeight = FontWeight::MEDIUM;
    pub const SEMIBOLD: FontWeight = FontWeight::SEMIBOLD;
}

pub mod space {
    use super::*;
    pub const HAIR: Pixels = px(2.);
    pub const TIGHT: Pixels = px(4.);
    pub const SMALL: Pixels = px(8.);
    pub const MEDIUM: Pixels = px(12.);
    pub const LARGE: Pixels = px(16.);
}

pub mod radius {
    use super::*;
    /// Behind a matched word.
    pub const WASH: Pixels = px(3.);
    pub const BADGE: Pixels = px(4.);
    pub const CONTROL: Pixels = px(6.);
    /// The page beside a result: `RADIUS.row - 2`.
    pub const PAGE: Pixels = px(6.);
    pub const ROW: Pixels = px(8.);
    pub const CARD: Pixels = px(10.);
    pub const PILL: Pixels = px(999.);
}

/// Colours, each `0xRRGGBBAA`.
#[derive(Clone, Copy)]
pub struct Color(u32);

impl From<Color> for Hsla {
    fn from(c: Color) -> Self {
        rgba(c.0).into()
    }
}
impl From<Color> for gpui_kit::Background {
    fn from(c: Color) -> Self {
        Hsla::from(c).into()
    }
}
impl From<Color> for gpui_kit::Fill {
    fn from(c: Color) -> Self {
        Hsla::from(c).into()
    }
}

pub mod color {
    use super::Color;
    pub const SURFACE: Color = Color(0x1C1C1EFF);
    /// The surface over the blurred window.
    pub const GLASS: Color = Color(0x1C1C1EEB);
    pub const TEXT: Color = Color(0xF2F2F4FF);
    pub const SECONDARY: Color = Color(0xA8A8AEFF);
    pub const TERTIARY: Color = Color(0x7C7C84FF);
    pub const SEPARATOR: Color = Color(0xFFFFFF14);
    pub const ACCENT: Color = Color(0x0A84FFFF);
    pub const SELECTION: Color = Color(0x0A84FF59);
    pub const MATCH_WASH: Color = Color(0xFFD60A2B);
    pub const SELECTED_ROW: Color = Color(0xFFFFFF1C);
    pub const HOVER_ROW: Color = Color(0xFFFFFF0A);
    pub const CHIP: Color = Color(0xFFFFFF12);
    pub const BUTTON: Color = Color(0xFFFFFF14);
    pub const BUTTON_HOVER: Color = Color(0xFFFFFF1F);
    pub const BUTTON_ACTIVE: Color = Color(0xFFFFFF2E);
    pub const BORDER: Color = Color(0xFFFFFF1F);
    pub const TRACK: Color = Color(0xFFFFFF29);
    pub const KNOB: Color = Color(0xFFFFFFFF);
    pub const WARN: Color = Color(0xFFB340FF);
    pub const WARN_WASH: Color = Color(0xFF9F0A1F);
    pub const SCROLLBAR: Color = Color(0xFFFFFF33);
    pub const MENU: Color = Color(0x2C2C2FFF);
    pub const CLEAR: Color = Color(0);
}

/// Sizes the views of today write in place, gathered so that the view here holds none.
pub mod layout {
    use super::*;
    pub const PANEL_WIDTH: Pixels = px(760.);
    pub const PANEL_HEIGHT: Pixels = px(500.);
    /// Where the middle of the panel stands, as a share of the screen from its foot.
    pub const PANEL_RISE: f32 = 0.62;
    pub const SETTINGS_WIDTH: Pixels = px(420.);
    pub const SETTINGS_HEIGHT: Pixels = px(200.);
    pub const HAIRLINE: Pixels = px(1.);
    pub const FIELD_ROW: Pixels = px(54.);
    pub const FIELD: Pixels = px(28.);
    pub const GLYPH: Pixels = px(20.);
    pub const KINDS_ROW: Pixels = px(34.);
    pub const KIND: Pixels = px(24.);
    pub const LIST_WIDTH: Pixels = px(330.);
    pub const ROW: Pixels = px(54.);
    pub const ICON: Pixels = px(32.);
    pub const BADGE: Pixels = px(17.);
    pub const KEYCAP: Pixels = px(18.);
    pub const FOOTER: Pixels = px(36.);
    pub const DOT: Pixels = px(6.);
    pub const PAGE_HEIGHT: Pixels = px(84.);
    pub const TITLE_LINE: Pixels = px(20.);
    pub const PASSAGE_LINE: Pixels = px(19.);
    pub const FACT_LINE: Pixels = px(16.);
    pub const FACT_LABEL: Pixels = px(58.);
    pub const SCROLLBAR: Pixels = px(5.);
    pub const SCROLL_THUMB_MIN: Pixels = px(20.);
    pub const MENU_WIDTH: Pixels = px(170.);
    pub const MENU_ITEM: Pixels = px(28.);
    pub const TIP_DELAY: std::time::Duration = std::time::Duration::from_millis(600);
    pub const AWAY_OPACITY: f32 = 0.55;
}

/// Puts Trove's colours in Kit's theme, so its components and the views here read them from one place. What has no
/// token there stays a constant above: the third ink, the wash behind a match, the warning's wash and the sizes.
pub fn apply(cx: &mut App) {
    Theme::change(ThemeMode::Dark, None, cx);
    // `update` and not `global_mut`: it also carries the colours to the tokens Kit paints backgrounds with.
    Theme::update(cx, |theme| {
        theme.font_family = FONT.into();
        theme.radius = radius::CONTROL;
        theme.radius_lg = radius::CARD;
        theme.scrollbar_mode = ScrollbarMode::Always;
        let c = &mut theme.colors;
        c.background = color::GLASS.into();
        c.foreground = color::TEXT.into();
        c.muted_foreground = color::SECONDARY.into();
        c.muted = color::CHIP.into();
        c.border = color::SEPARATOR.into();
        c.input = color::BORDER.into();
        c.caret = color::ACCENT.into();
        c.ring = color::ACCENT.into();
        c.selection = color::SELECTION.into();
        c.primary = color::ACCENT.into();
        c.primary_foreground = color::KNOB.into();
        c.switch = color::TRACK.into();
        c.switch_thumb = color::KNOB.into();
        c.list_active = color::SELECTED_ROW.into();
        c.list_hover = color::HOVER_ROW.into();
        c.accent = color::SELECTED_ROW.into();
        c.accent_foreground = color::TEXT.into();
        c.popover = color::MENU.into();
        c.popover_foreground = color::TEXT.into();
        c.scrollbar = color::CLEAR.into();
        c.scrollbar_thumb = color::SCROLLBAR.into();
        c.scrollbar_thumb_hover = color::BUTTON_ACTIVE.into();
        c.status_bar = color::CLEAR.into();
        c.status_bar_border = color::SEPARATOR.into();
        c.description_list_label_foreground = color::TERTIARY.into();
        c.warning = color::WARN.into();
    });
}
