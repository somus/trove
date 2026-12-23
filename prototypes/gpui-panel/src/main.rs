//! `cargo run --release -- [--daemon] [--rows N] [--hiding order-out|reopen|hide-app] [--bench N]`
//!
//! Control+Option+Shift+Space shows and hides the panel. A line on standard input drives it for the checks that have no
//! shortcut to press: `toggle`, `settings`, `state`, `quit`.

use std::io::BufRead;
use std::time::Instant;

use futures::StreamExt;
use futures::channel::mpsc::unbounded;
use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use gpui_kit::prelude::*;
use gpui_kit::{App, AsyncApp, Entity, QuitMode};
use gpui_panel::panel::{BENCH_PAUSE, Hiding, Panel};
use gpui_panel::search::{self, Source};
use gpui_panel::settings;

enum Asked {
    Toggle(Instant),
    Line(String),
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1));
    let source = if args.iter().any(|a| a == "--daemon") { Source::Daemon } else { Source::Sample(value("--rows").and_then(|n| n.parse().ok()).unwrap_or(10_000)) };
    let hiding = match value("--hiding").map(String::as_str) {
        Some("reopen") => Hiding::Reopen,
        Some("hide-app") => Hiding::HideApp,
        _ => gpui_panel::platform::default_hiding(),
    };
    let bench: usize = value("--bench").and_then(|n| n.parse().ok()).unwrap_or(0);

    gpui_kit::application()
        .with_windowing(gpui_panel::platform::windowing())
        .with_quit_mode(QuitMode::Explicit)
        .run(move |cx: &mut App| {
            gpui_kit::init(cx);
            cx.bind_keys(search::key_bindings());
            search::apply_theme(cx);

            let (asks, mut asked) = unbounded();
            let hotkeys = GlobalHotKeyManager::new().expect("the shortcut manager");
            let hotkey = HotKey::new(Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT), Code::Space);
            if let Err(e) = hotkeys.register(hotkey) {
                eprintln!("Couldn't register the shortcut: {e}");
            }
            let pressed = asks.clone();
            GlobalHotKeyEvent::set_event_handler(Some(move |event: GlobalHotKeyEvent| {
                if event.state == HotKeyState::Pressed {
                    let _ = pressed.unbounded_send(Asked::Toggle(Instant::now()));
                }
            }));
            std::thread::spawn(move || {
                for line in std::io::stdin().lock().lines().map_while(Result::ok) {
                    let _ = asks.unbounded_send(if line == "toggle" { Asked::Toggle(Instant::now()) } else { Asked::Line(line) });
                }
            });

            let query = if source == Source::Daemon { "" } else { "budget" };
            let panel = cx.new(|cx| Panel::new(source, hiding, query, cx));
            cx.spawn(async move |cx| {
                let _hotkeys = hotkeys;
                if bench > 0 {
                    return run_bench(&panel, bench, cx).await;
                }
                while let Some(ask) = asked.next().await {
                    cx.update(|cx| match ask {
                        Asked::Toggle(at) => panel.update(cx, |panel, cx| panel.toggle(at, cx)),
                        Asked::Line(line) => match line.as_str() {
                            "settings" => {
                                // `App::activate` does nothing on Linux: the new window asks for the keys itself.
                                let opening = settings::open(cx);
                                cx.spawn(async move |cx| {
                                    if let Ok((window, _)) = opening.await {
                                        let _ = window.update(cx, |_, window, _| window.activate_window());
                                    }
                                })
                                .detach();
                            }
                            "state" => state(&panel, cx),
                            "quit" => cx.quit(),
                            _ => eprintln!("unknown: {line}"),
                        },
                    });
                }
            })
            .detach();
        });
}

fn state(panel: &Entity<Panel>, cx: &App) {
    let panel = panel.read(cx);
    let Some(search) = panel.search(cx) else { return println!("no window, visible {}", panel.visible) };
    let search = search.read(cx);
    let input = search.input.read(cx);
    println!(
        "visible {} text {:?} selection {:?} row {} of {} latencies {:?}",
        panel.visible, input.value(), input.selected_range(), search.selected, search.hits.len(), panel.latencies
    );
}

async fn run_bench(panel: &Entity<Panel>, runs: usize, cx: &mut AsyncApp) {
    cx.background_executor().timer(BENCH_PAUSE * 5).await;
    for _ in 0..runs * 2 {
        cx.update(|cx| panel.update(cx, |panel, cx| panel.toggle(Instant::now(), cx)));
        cx.background_executor().timer(BENCH_PAUSE).await;
    }
    cx.update(|cx| {
        let latencies = &panel.read(cx).latencies;
        for (name, mut ms) in [("render", latencies.iter().map(|l| l.0).collect::<Vec<_>>()), ("frame", latencies.iter().map(|l| l.1).collect())] {
            ms.sort_by(f64::total_cmp);
            if let (Some(first), Some(last)) = (ms.first(), ms.last()) {
                println!("{name}: n {} min {first:.1} p50 {:.1} max {last:.1} ms", ms.len(), ms[ms.len() / 2]);
            }
        }
        cx.quit();
    });
}
