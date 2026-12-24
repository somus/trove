# Trove desktop

The search panel: a floating window summoned by a global hotkey (Option+Space by default), built
with GPUIX 0.11.0 (React on Zed's GPUI, no web view).

The window is created once at launch and shown or hidden through Objective-C runtime calls
(`src/macos-window.ts`). A small Swift helper (`native/hotkey-helper`) owns the hotkey, the menu
bar item, the folder picker and workspace events. GPUIX workarounds are listed in
`docs/ARCHITECTURE.md`.

## Commands

Run from `apps/desktop` (after `bun install` at the repo root):

| Command | What it does |
|---|---|
| `bun run dev` | Builds the helper if missing, runs with the fake engine and shows the panel |
| `bun run start` | Runs against the real engine (`src/engine-client.ts`) |
| `bun run test` | The tests beside the sources (`src/**/*.test.ts*`), most on the offscreen test renderer: keyboard, actions, two-phase search, chips, sources, edge states |
| `bun scripts/window-check.ts [trove-app]` | Drives the real windows of this system against the fake engine, from source or a compiled app: the panel searches and opens Settings, and Settings are one window at a time. On Linux under `xvfb-run -a`, where the tests above cannot run: the offscreen renderer is for macOS and Windows |
| `bun scripts/pr-screenshots.ts <pr>` | Publishes the screenshots a pull request changes as its Screenshots artifact, before and after, one for each distinct change, and links it in the description |
| `bun run typecheck` | `tsc --noEmit -p .` |
| `bun run shot` | Writes `screenshots/*.png` from the offscreen test renderer |
| `bun run live-check` | Drives the real app (helper and window) with GPUIX automation |
| `bun run package` | Builds `dist/Trove.app` |

Environment:

- `TROVE_FAKE=1` (fake engine) or `TROVE_FAKE=empty` (fake, first run)
- `TROVE_THEME=dark|light`
- `TROVE_BENCH=20` (summon latency and memory, then exit)
- `TROVE_HOTKEY_HELPER` (helper path override)

`kill -USR1 <pid>` toggles the panel through the same path as the hotkey.

## Source map

| File | Role |
|---|---|
| `src/main.tsx` | Process entry: window, helper events, show/hide, hide on focus loss |
| `src/entry.ts` | `bun build --compile` entry that embeds the GPUIX addon |
| `src/engine-client.ts` | **The seam**: `getEngine()`. Fake under `TROVE_FAKE`, otherwise `ensureDaemon()` over the core socket |
| `src/ui/search-session.ts` | Query state, two-phase search, stale dropping, stable merge |
| `src/ui/App.tsx`, `SearchView.tsx` | The panel: search, footer and notices |
| `src/main-settings.tsx`, `src/ui/SettingsApp.tsx`, `SourcesView.tsx` | Settings, an ordinary window of their own. The toolkit gives a process one window, so they are a second run of the program (`--settings`), one at a time (`src/single.ts`) |
| `src/ui/use-engine.ts` | Connect with backoff, follow `subscribe` events |
| `src/actions.ts` | `open`, `open -R`, `pbcopy`, `qlmanage -p`; injected so tests never open files |
| `src/dev/fake-engine.ts`, `fake-corpus.ts`, `fake-parser.ts` | In-memory Engine with 3,200 items, 5 sources, 3 volumes (one offline) |
| `src/testing/harness.tsx` | Mounts the app on the test renderer for the tests and the screenshots |
| `src/helper.ts` | Spawns the Swift helper, NDJSON over stdio |

## Keys

| Key | Action |
|---|---|
| Enter | Open with the default app (offline items: "Connect <volume> to open"). A message is shown in the panel |
| Cmd+Enter | Reveal in Finder |
| Cmd+Shift+C | Copy the path. Cmd+C stays with the text field: GPUIX's input consumes it |
| Cmd+O, Cmd+Shift+O | A message: open it in the mail app, or in the browser |
| Cmd+Shift+M | A file that came with a message: show the message |
| Cmd+Y | Quick Look (`qlmanage -p`) |
| Up, Down, Page Up, Page Down | Move the selection. Among tiles, Down is the next one and Up the one before, and a page is three lines |
| Up, at the top of the list | With nothing typed, the last search a result was opened from; again, the one before it |
| Cmd+Plus, Cmd+Minus | Among tiles: larger tiles, three to a line at the fewest, or smaller, five at the most. The number is kept |
| Cmd+1 to Cmd+6 | Pick a kind: All, PDFs, Documents, Pictures, Recordings, Videos; with nothing found, Cmd+1 to Cmd+9 run the nth way to widen the search |
| Tab, Shift+Tab | Go through the kinds under the field: All, PDFs, Documents, Pictures, Recordings, Videos |
| Cmd+K | The actions menu for the selected result; arrows move in it, Enter runs, Escape closes |
| Cmd+. | Show or hide the weaker matches |
| In a message | Up, Down, Page Up, Page Down, Home and End scroll its text, and Down at the end goes on to its files. Tab goes through the links in the text, Show Quoted Text, the files, Back and Actions; Enter opens a link or a file; Cmd+. shows or hides the quoted text; Escape goes back to the results |
| Backspace in an empty field | Remove the last chip |
| Escape | Clear the query, then hide |
| Cmd+, | Settings, in a window of their own (also from the menu bar); there Cmd+1 to Cmd+9 open the first nine panes, the arrows go through all of them, typing finds a setting by its name, and Tab goes through the controls of a pane |

## Layout

The results are a list on the left, and the selected one is shown at length on the right. The right
side shows what the result is, where it is, and the passage that found it with more of the file
after it. That text is `getItemText`, asked for 120 ms after the selection settles.

With nothing typed the list is the files opened most recently (`recentOpens`), or searches to try
while there are none.

The look is set in `src/theme.ts`: the colours of both appearances, five text sizes and four radii.
On macOS the surface is slightly see-through over the blurred window.

## Query model

Filters the parser recognises become chips once followed by a space and leave the text field. The
engine receives `chip raws + text`. A kind of file is shown by its tab instead of a chip, and a tab
puts the same filter in the query.

Clicking a chip (or Backspace in an empty field) removes the filter and its words. The words are not
put back in quotes: quoted text is required of every result, so removing a filter would find less.
Because GPUIX's `<input>` swallows Backspace, an empty field with chips holds an
invisible U+200B; deleting it is the signal.

If the committed raws stop parsing as the same filters once more text follows (`code` then
`of conduct`), the chips return to the text. `src/ui/real-parser.test.ts` checks this against the
real parser.

## Bundle layout

`scripts/package.sh` produces:

```
dist/Trove.app/Contents/
  Info.plist                     LSUIElement, dev.trove.desktop, CFBundleExecutable trove-app
  MacOS/
    trove-app                    compiled UI binary
    trove                        compiled CLI and daemon (packages/cli/src/compiled.ts); the UI
                                 starts `trove daemon` from here through ensureDaemon
    native/                      nativeDir() of @trove/core: `native/` next to both executables
      libsqlite3-trove.dylib     SQLite with FTS5
      libtrove-kernel.dylib      Hamming scan
      ocr-helper, volume-helper, trove-hotkey-helper
      watcher.node               @parcel/watcher addon
      xberg-node.darwin-arm64.node and its dylibs (onnxruntime, heif, de265, aom)
      iroh.node                  @number0/iroh addon, for the devices of a group
      gpuix-native.node          the toolkit's addon, loaded by trove-app
  Resources/Trove.icns           the icon, from assets/ (drawn by scripts/icon.ts)
  Resources/licenses/            trove, Xberg and Xberg third-party licence texts
```

The two binaries cannot both be called `trove`: the default APFS volume is case-insensitive, so the
UI is `trove-app`. The model and llama-server are not bundled; the daemon downloads them into the
data directory on first run.

Signing: sign inside out (`native/*`, then the binaries, then the bundle). What notarisation needs
is in `docs/development.md`.
