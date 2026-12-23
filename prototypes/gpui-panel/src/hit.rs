//! A result as the list shows it, and the hard-coded results of the `search-dark` scene in `shot.tsx`.

use std::ops::Range;
use std::sync::Arc;

use gpui_kit::SharedString;

#[derive(Clone, Debug)]
pub struct Hit {
    pub title: Marked,
    pub words: Marked,
    /// The passage beside the results.
    pub passage: Marked,
    pub badge: Option<SharedString>,
    pub offline: bool,
    pub found: SharedString,
    /// Kind, modified, where.
    pub facts: [(&'static str, SharedString); 3],
    /// Whether the sample's page picture stands for this file.
    pub page: bool,
}

/// Text with the byte ranges a query matched.
#[derive(Clone, Debug, Default)]
pub struct Marked {
    pub text: SharedString,
    pub marks: Arc<[Range<usize>]>,
}

impl Marked {
    /// Every place one of `terms` (lower case) stands in `text`, as today's highlight does.
    pub fn of(text: impl Into<SharedString>, terms: &[String]) -> Self {
        let text = text.into();
        let low = text.to_lowercase();
        let mut marks = Vec::new();
        // Lower case can change the length of a text; then its offsets say nothing about the original.
        if low.len() == text.len() {
            for term in terms.iter().filter(|t| !t.is_empty()) {
                marks.extend(low.match_indices(term.as_str()).map(|(i, m)| i..i + m.len()));
            }
            marks.retain(|r| text.is_char_boundary(r.start) && text.is_char_boundary(r.end));
            marks.sort_by_key(|r| r.start);
            marks.dedup_by(|b, a| b.start < a.end);
        }
        Self { text, marks: marks.into() }
    }
}

/// The text of a snippet without the engine's match markers, and the matched words in lower case.
pub fn parse_snippet(snippet: &str) -> (String, Vec<String>) {
    let (mut text, mut terms, mut term) = (String::new(), Vec::new(), None::<String>);
    for c in snippet.chars() {
        match c {
            '\u{1}' => term = Some(String::new()),
            '\u{2}' => terms.extend(term.take().map(|t| t.to_lowercase()).filter(|t| !t.trim().is_empty())),
            _ => {
                text.push(if c.is_whitespace() { ' ' } else { c });
                if let Some(term) = &mut term {
                    term.push(c)
                }
            }
        }
    }
    terms.sort();
    terms.dedup();
    (text.trim().into(), terms)
}

/// What the scene's status line says.
pub const SAMPLE_STATUS: &str = "Indexing · 2,582 of 3,206 files indexed · about 12 min left";
/// How many results the scene finds.
pub const SAMPLE_COUNT: usize = 191;

#[rustfmt::skip]
const SAMPLE: [(&str, u32, bool, &str); 12] = [
    ("Quarterly budget proposal", 17, false, "Open questions about the quarterly budget are tracked in the shared checklist. The quarterly budget numbers look healthier than last month.…"),
    ("Quarterly budget summary", 1, true, "The quarterly budget numbers look healthier than last month. Receipts for the pricing were filed with the accountant in March. Open…"),
    ("Quarterly budget draft v1", 24, false, "Open questions about the quarterly budget are tracked in the shared checklist. Budget for the quarterly budget was approved with a ten percent contingency. The team agreed to ship the quarterly budget changes before the end of the quarter."),
    ("Quarterly budget plan", 10, false, "Budget for the quarterly budget was approved with a ten percent contingency. The landlord confirmed the quarterly budget terms by email.…"),
    ("Quarterly budget notes", 19, false, "The team agreed to ship the quarterly budget changes before the end of the quarter. Open questions about the quarterly budget are tracked…"),
    ("Quarterly budget summary", 4, true, "…a final copy of the quarterly budget before signing. The landlord confirmed the quarterly budget terms by email."),
    ("Quarterly budget minutes", 14, true, "…a final copy of the quarterly budget before signing. Receipts for the quarterly budget were filed with the accountant in March."),
    ("Quarterly budget proposal", 1, false, "…email. Receipts for the quarterly budget were filed with the accountant in March. The lease numbers look healthier than last month."),
    ("Quarterly budget draft v4", 23, false, "Open questions about the quarterly budget are tracked in the shared checklist. Legal asked for a final copy of the quarterly budget before…"),
    ("Quarterly budget summary v3", 15, false, "…a final copy of the quarterly budget before signing. Receipts for the quarterly budget were filed with the accountant in March. Budget for…"),
    ("Quarterly budget minutes v2", 21, false, "Action items from the quarterly budget sync are listed below. Receipts for the Atlas were filed with the accountant in March. Receipts for…"),
    ("Quarterly budget summary", 18, false, "The landlord confirmed the quarterly budget terms by email. Please review the attached quarterly budget and leave comments by Friday. We…"),
];

/// The scene's first results over and over, `count` of them, kept to those whose title or words have every word of `query`.
pub fn sample(query: &str, count: usize) -> Vec<Hit> {
    let terms: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if terms.is_empty() {
        return Vec::new();
    }
    (0..count)
        .filter_map(|i| {
            let (title, page, offline, words) = SAMPLE[i % SAMPLE.len()];
            let title = if i < SAMPLE.len() { title.to_string() } else { format!("{title} {i}") };
            let all = format!("{title} {words}").to_lowercase();
            terms.iter().all(|t| all.contains(t)).then(|| Hit {
                title: Marked::of(title, &terms),
                words: Marked::of(words, &terms),
                passage: Marked::of(words, &terms),
                badge: Some(format!("p. {page}").into()),
                offline,
                found: format!("On page {page}").into(),
                facts: [("Kind", "PDF · 2.4 MB".into()), ("Modified", "8 Sep 2026".into()), ("Where", "Macintosh HD › Desktop › Inbox".into())],
                page: !offline,
            })
        })
        .collect()
}
