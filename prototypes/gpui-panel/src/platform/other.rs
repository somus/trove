//! Stand-ins until a system has its own file.

use std::io::{Error, ErrorKind, Read, Result, Write};
use std::rc::Rc;
use std::time::Duration;

use gpui_kit::{App, PlatformDisplay, Window};

pub const REVEAL_KEYS: &str = "ctrl-enter";
pub const ACTIONS_KEYS: &str = "ctrl-k";

pub fn hide(_: &Window) {}

pub fn place(_: &Window) {}

pub fn active_display(_: &App) -> Option<Rc<dyn PlatformDisplay>> {
    None
}

pub fn connect(_: Duration) -> Result<impl Read + Write> {
    Err::<std::net::TcpStream, _>(Error::from(ErrorKind::Unsupported))
}
