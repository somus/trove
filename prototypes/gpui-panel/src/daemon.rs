//! Reads from the running daemon: `search` and `status`, over its Unix socket. Newline-delimited JSON-RPC 2.0, one
//! connection a call. The shapes are written by hand from `packages/core/src/types.ts`.
#![cfg_attr(windows, allow(unused_imports, dead_code))]

use std::io::{BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::hit::{Hit, Marked, parse_snippet};
use crate::search::grouped;

#[derive(Deserialize)]
struct Reply<T> {
    result: Option<T>,
    error: Option<Refusal>,
}

#[derive(Deserialize)]
struct Refusal {
    message: String,
}

#[derive(Deserialize)]
struct Found {
    hits: Vec<WireHit>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireHit {
    kind: String,
    title: String,
    ext: String,
    size: u64,
    mtime: f64,
    snippet: String,
    loc: Option<Loc>,
    provenance: Provenance,
}

#[derive(Deserialize)]
struct Loc {
    page: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Provenance {
    source_name: String,
    volume_name: String,
    online: bool,
    folder: String,
    device: Option<Device>,
}

#[derive(Deserialize)]
struct Device {
    name: String,
}

#[derive(Deserialize)]
struct Status {
    stats: Stats,
    indexing: Indexing,
}

#[derive(Deserialize)]
struct Stats {
    items: usize,
    indexed: usize,
}

#[derive(Deserialize)]
struct Indexing {
    active: bool,
    paused: bool,
}

fn socket() -> PathBuf {
    let dir = std::env::var_os("TROVE_DATA_DIR").map(PathBuf::from);
    let home = || PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Library/Application Support/Trove");
    dir.unwrap_or_else(home).join("core.sock")
}

fn call<T: DeserializeOwned>(method: &str, params: Option<Value>) -> Result<T, String> {
    let mut request = json!({ "jsonrpc": "2.0", "id": 1, "method": method });
    if let Some(params) = params {
        request["params"] = params;
    }
    // The daemon's socket is AF_UNIX on Windows too, which Rust's std does not open there; not wired in this prototype.
    #[cfg(windows)]
    let ask = || -> std::io::Result<String> { Err(std::io::Error::other("no Unix socket on Windows in this prototype")) };
    #[cfg(unix)]
    let ask = || -> std::io::Result<String> {
        let mut stream = UnixStream::connect(socket())?;
        stream.set_read_timeout(Some(Duration::from_secs(30)))?;
        stream.write_all(format!("{request}\n").as_bytes())?;
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line)?;
        Ok(line)
    };
    let line = ask().map_err(|e| e.to_string())?;
    let reply: Reply<T> = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    match reply {
        Reply { error: Some(e), .. } => Err(e.message),
        Reply { result: Some(result), .. } => Ok(result),
        _ => Err("an answer with neither a result nor an error".into()),
    }
}

/// `local` keeps the search on this machine: the other devices write down what they give out.
pub fn search(query: &str, limit: usize) -> Result<Vec<Hit>, String> {
    let found: Found = call("search", Some(json!({ "query": query, "limit": limit, "local": true })))?;
    Ok(found.hits.into_iter().map(hit).collect())
}

pub fn status_line() -> Result<String, String> {
    let s: Status = call("status", None)?;
    let of = format!("{} of {} files indexed", grouped(s.stats.indexed), grouped(s.stats.items));
    Ok(match s.indexing {
        Indexing { paused: true, .. } => format!("Paused · {of}"),
        Indexing { active: true, .. } => format!("Indexing · {of}"),
        _ => format!("Up to date · {} files", grouped(s.stats.items)),
    })
}

fn hit(h: WireHit) -> Hit {
    let (text, terms) = parse_snippet(&h.snippet);
    let p = h.provenance;
    let place = [p.device.map(|d| d.name), Some(p.volume_name), Some(p.source_name)]
        .into_iter()
        .flatten()
        .chain(p.folder.split('/').filter(|f| !f.is_empty()).map(String::from))
        .collect::<Vec<_>>()
        .join(" › ");
    let page = h.loc.and_then(|l| l.page);
    let words = Marked::of(if text.is_empty() { place.clone() } else { text }, &terms);
    Hit {
        title: Marked::of(h.title, &terms),
        passage: words.clone(),
        words,
        badge: page.map(|p| format!("p. {p}").into()),
        offline: !p.online,
        found: page.map_or("Matching text".into(), |p| format!("On page {p}").into()),
        facts: [("Kind", format!("{} · {} · {}", h.ext.to_uppercase(), h.kind, size(h.size)).into()), ("Modified", date(h.mtime as i64).into()), ("Where", place.into())],
        page: false,
    }
}

fn size(bytes: u64) -> String {
    let (mut n, mut unit) = (bytes as f64, 0);
    while n >= 1000. && unit < 4 {
        n /= 1000.;
        unit += 1;
    }
    let digits = if unit == 0 || n >= 100. { 0 } else { 1 };
    format!("{n:.digits$} {}", ["B", "KB", "MB", "GB", "TB"][unit])
}

/// "8 Sep 2026", in UTC: the standard library has no calendar and no time zones.
fn date(unix: i64) -> String {
    let z = unix.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    format!("{} {} {year}", doy - (153 * mp + 2) / 5 + 1, names[month as usize - 1])
}

#[cfg(test)]
mod tests {
    #[test]
    fn dates_are_calendar_dates() {
        assert_eq!(super::date(1_788_809_032), "7 Sep 2026");
        assert_eq!(super::date(951_782_400), "29 Feb 2000");
    }
}
