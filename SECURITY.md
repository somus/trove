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
  escape from it counts. On Linux the parser and ffmpeg run in bubblewrap with a seccomp filter where
  that is installed and may be used; an escape from it counts too. On Windows, and on Linux without
  bubblewrap, there is no sandbox yet, which is a known gap.
- A device outside the group, or a relay, reading or changing anything; a device joining without the
  inviting device's user allowing it; a device in the group reaching files outside the sources shared
  with it, or making another device run, overwrite or fill up anything; a removed device getting back in.
- An MCP client reading outside the sources and devices it was allowed.
- Another local user reading the index, the socket or the device key.
- File contents, names or queries leaving the device by any path not listed in
  [docs/privacy.md](docs/privacy.md).
- A download that is not checked against its pinned checksum, or an update installed from a release that
  the pinned key did not sign.

## Known limits

These are known, and listed in [docs/privacy.md](docs/privacy.md#what-is-and-is-not-protected) with
what covers them. A report that only restates one is not a vulnerability; a way around what does cover
them is.

- The key that signs a release's checksums is a secret of the GitHub repository, and the builds
  themselves are not signed. The first install is not checked against the key.
- The index, and the text kept for other devices, are not encrypted by trove: the disk's encryption is
  what protects them.
- A device allowed into the group is trusted for everything in the folders shared with the group.
- The relay and discovery servers trove uses by default see which devices talk, from where and how much.
- The iroh binding trove ships (`@number0/iroh` 1.2.0, on iroh 1.4.1) predates fixes in iroh 1.4.2 and
  1.6.0 for faults by which a relay, or someone who knows a device's id, can stop its relay traffic or
  use up its memory. None exposes content. trove moves to a fixed binding when one is published.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes the processes and the device group.
