# Security

## Reporting a vulnerability

Report it privately through GitHub: on the repository's Security tab, choose "Report a vulnerability"
(https://github.com/somus/trove/security/advisories/new). Please do not open a public issue.

Say what the problem is, how to reproduce it and which version and platform you saw it on. You will get
an answer within a week. Once a fix is released, the advisory is published with credit to you unless you
would rather not be named.

Only the latest release is supported with fixes.

## What matters most here

trove reads private files and can share them between devices, so these are the reports of most interest:

- A crafted file that makes the parser, OCR or a media decoder run code, write to disk or reach the
  network. On macOS the parser, the system's readers of pictures, PDF pages, sound and video, and ffmpeg
  run in a sandbox with no network and no writing outside temporary folders and their own cache; an
  escape from it counts. On Linux and Windows there is no sandbox yet, which is a known gap.
- A device outside the group, or a relay, reading or changing anything; a device in the group reaching
  files outside the sources shared with it; a removed device getting back in.
- An MCP client reading outside the sources and devices it was allowed.
- Another local user reading the index, the socket or the device key.
- File contents, names or queries leaving the device by any path not listed in
  [docs/privacy.md](docs/privacy.md).
- A download that is not checked against its pinned checksum.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes the processes and the device group.
