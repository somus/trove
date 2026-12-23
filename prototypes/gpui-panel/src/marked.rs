//! One text whose matched words have a rounded wash behind them.
//!
//! GPUI's own way is `StyledText::with_highlights`, whose background colour is part of a run of the text; it has square
//! corners. This paints the wash itself, from where the laid out text says the words are, so the corners can be round.

use gpui_kit::{
    App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, LayoutId, Pixels, StyledText,
    Window, fill, point,
};

use crate::hit::Marked;
use crate::theme::{color, radius};

pub struct MarkedText {
    text: StyledText,
    marked: Marked,
}

pub fn marked(marked: &Marked) -> MarkedText {
    MarkedText { text: StyledText::new(marked.text.clone()), marked: marked.clone() }
}

impl Element for MarkedText {
    type RequestLayoutState = ();
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }
    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }
    fn request_layout(&mut self, id: Option<&GlobalElementId>, inspector: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, ()) {
        self.text.request_layout(id, inspector, window, cx)
    }
    fn prepaint(&mut self, id: Option<&GlobalElementId>, inspector: Option<&InspectorElementId>, bounds: Bounds<Pixels>, _: &mut (), window: &mut Window, cx: &mut App) {
        self.text.prepaint(id, inspector, bounds, &mut (), window, cx)
    }
    fn paint(&mut self, id: Option<&GlobalElementId>, inspector: Option<&InspectorElementId>, bounds: Bounds<Pixels>, _: &mut (), _: &mut (), window: &mut Window, cx: &mut App) {
        let layout = self.text.layout().clone();
        let shown = layout.text();
        // What was cut off ends in an ellipsis, which belongs to the word it cut.
        let kept = if shown.len() == self.marked.text.len() { shown.len() } else { shown.len().saturating_sub('…'.len_utf8()) };
        for mark in self.marked.marks.iter().filter(|m| m.start < kept) {
            let end = if mark.end > kept { shown.len() } else { mark.end };
            let (Some(from), Some(to)) = (layout.position_for_index(mark.start), layout.position_for_index(end)) else { continue };
            let line = layout.line_height();
            // A word is not broken over lines, so one that ends on the next starts there too.
            let from = if to.y > from.y { point(bounds.left(), to.y) } else { from };
            window.paint_quad(fill(Bounds::from_corners(from, point(to.x, to.y + line)), color::MATCH_WASH).corner_radii(radius::WASH));
        }
        self.text.paint(id, inspector, bounds, &mut (), &mut (), window, cx)
    }
}
