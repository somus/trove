//! Asks the running daemon, reading only. Prints counts and times, never what was found.
//! `cargo test --test live -- --ignored --nocapture`

use std::time::Instant;

#[test]
#[ignore = "needs a running Trove"]
fn the_daemon_answers() {
    let at = Instant::now();
    let status = gpui_panel::daemon::status_line().unwrap();
    println!("status {status:?} in {:?}", at.elapsed());
    for query in ["budget", "invoice pdf", "photo"] {
        let at = Instant::now();
        let hits = gpui_panel::daemon::search(query, 200).unwrap();
        let marked = hits.iter().filter(|h| !h.words.marks.is_empty()).count();
        println!("{query:?}: {} hits, {marked} with marked words, in {:?}", hits.len(), at.elapsed());
    }
}
