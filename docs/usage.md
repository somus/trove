# Using trove

Install trove from a release (see the [README](../README.md#install)) or build it ([development](development.md)).
In a source checkout, `trove` below is `bun packages/cli/src/main.ts`; in the Mac app it is
`Trove.app/Contents/MacOS/trove`.

## The daemon and the CLI

The daemon owns the index and serves clients over a Unix socket. CLI commands start it when it is
not running.

```sh
trove daemon            # run in the foreground (Ctrl+C stops it)
trove add ~/Documents   # index a folder (--name N, --code)
trove status            # progress, counts, embedder state (--watch)
trove search "grant budget pdf last month"   # --json, --keyword, --limit N
trove account add imap  # read a mail account (see Mail below)
trove sources | remove <id> | rescan <id>
trove context save NGO 1 2   # name a group of sources; search "... in NGO"
trove pause | resume | stop
trove log               # what other devices and agents were given (--limit N, --json, clear)
```

Adding the first folder, or joining a group, starts the download of the embedding model and llama-server
(see [Privacy](privacy.md)); before that nothing is fetched. Keyword and name search work during the download; semantic results join once the model is ready.

## Mail

Trove reads a mail account over IMAP and indexes it on this device, as it does a folder. Add and
change accounts in the app, in [Settings > Accounts](settings.md#accounts), or from the command line:

```sh
trove account add imap --host imap.example.org --user you@example.org   # asks for the password
trove account show 3              # its settings, its mailboxes and which of them are read
trove account skip 3 Newsletters  # leave a mailbox out
trove account read 3 Junk         # read one that is left out
trove account signin 3            # after the password changed
trove sources | remove 3 | rescan 3
```

- **Signing in** takes a password or an app password. It is typed hidden, or piped in on standard
  input, and never given on the command line. A provider with two-step sign-in, such as Gmail or
  iCloud, needs an app password made on its site.
- **The password** is kept in the system keychain. Where trove cannot use it (a build from source, a
  server without one) it is in `account-secrets.json` in the data folder, readable by you alone.
- **The connection** is encrypted: TLS on port 993, and STARTTLS on any other port, or the sign-in is
  not sent. A server on this machine, such as a mail bridge, is exempt.
- **What is read:** every mailbox but junk, deleted mail, drafts, and the views that repeat other
  mailboxes (all mail, flagged). Any of them can be read: select it under Mailboxes in the account's menu
  in Settings, or use `trove account read`.
- **Gmail** is read from All Mail, so a message with several labels is one result and archived mail is found.
  The result shows one label, the opened message lists all of them, and `path:` finds it by any of them. A
  label counts only while its mailbox is selected. A message is read when any mailbox it is in is selected:
  clearing a label leaves out the mail that has no other selected label. Clearing All Mail leaves out
  archived mail without a label.
- **A sender** can be named in a search: `invoice from Priya` finds what Priya sent, messages and
  attachments. The name is matched by whole words. When nobody is called that, or nothing they sent matches,
  the words are searched as they are, so `flights from Pune` finds your files. `from:` always filters.
- **Who a message was sent to** is named with `to:`, as in `to:priya` or `to:priya@example.org`, and finds what
  went to them, in To or Cc, attachments included. It always filters. In plain words only an address or a whole
  name counts, as in `budget to Priya Nair`, because "to" is seldom about mail: `flights to Pune` stays words.
- **A sender's name on its own**, such as `Tanvi Kapoor` or `acme.example`, finds what they sent beside the files
  that have those words.
- **A message** is one result, found by its subject and its text. What it quotes from earlier messages
  and its signature are left out. Each attachment is a result of its own, read as a file is: a recording
  or a video is found by what is said or shown in it when [those are turned on](settings.md#indexing-settings).
- **Opening a message** shows it in the panel, in place of the results: who it is from and to, its date, its
  text and the files that came with it. Esc goes back to the results. The text is plain, and nothing is
  fetched from its sender for it, so its sender does not learn that it was read. A message of an account that
  another device shares is read from that device, which has to be on. While it is away, a message can still be found if the
  account was [chosen for that](devices.md#mail-and-other-accounts), and can be opened in your mail app.
- **A web address** in the text is a link. Click it, or go to it with Tab and press Enter, and it opens in your
  browser. The arrows go on scrolling the text while a link has the keys. Only addresses that start with
  `https://` or `http://` are links.
- **Show Quoted Text**, under the text and in the actions (Cmd+' or Ctrl+'), shows the earlier messages a reply
  quotes, and Hide Quoted Text hides them again. Trove asks the mail account for them as the message opens, so
  the button appears a moment after the text, and not at all while the account cannot be reached. They are never
  searched.
- **Attachments** are listed under the text. The arrows or Tab reach them and Enter opens one. An attachment
  among the results opens as a file, and Show Message in its actions shows the message it came with.
- **Open in Mail App**, in the actions of a message (Cmd+O, or Ctrl+O), hands it to your mail app, when that app
  answers `message:` links (Mail on a Mac) or `mid:` links (Thunderbird). A message without an ID does not have it.
- **Open in Browser** (Cmd+Shift+O, or Ctrl+Shift+O) is there once the account has a webmail link. The link
  is the address your webmail shows for a message, with `{mailbox}`, `{uid}` or `{messageId}` where it has
  them. It must start with `https://`. For webmail built on Roundcube:
  `trove account signin <id> --link "https://mail.example.org/?_task=mail&_mbox={mailbox}&_uid={uid}&_action=show"`.
  The link can be changed at any time, and nothing is read again for it. The page opens in
  whichever account your browser is signed in to.
- **Presets** fill in what a provider fixes: `trove account add imap --preset gmail --user you@gmail.com`
  sets Gmail's server and a link that finds the message in Gmail's search. Leave All Mail shown in IMAP in
  Gmail's label settings, or archived mail is not found. `--preset roundcube` sets the
  link for Roundcube webmail, which also needs `--host` and a `--link` with your webmail site's name in it.
  `--preset purelymail` sets Purelymail's server and the link to its webmail. `fastmail`, `icloud`,
  `mailbox` (mailbox.org) and `yahoo` set the server. Fastmail, iCloud and Yahoo take an app password
  made in the account's settings, not the account's own. Outlook.com and Microsoft 365 accept no password
  over IMAP, so they cannot be added.
- **Proton Mail** is read through Proton Mail Bridge, which must be running on this computer:
  `trove account add imap --preset proton --user you@proton.me`, with the password Bridge shows for the
  account, not your Proton password. Its messages have Open in Mail App and not Open in Browser.
- **Opening an attachment** in the panel downloads it first. It is kept in Trove's data folder under
  `opened`, up to 500 MB. A program or script is shown in its folder and not opened.
- **New mail** is found within seconds in the inbox, and within a quarter of an hour elsewhere. On Gmail it is
  found within seconds under any label.
- **Nothing is changed** in the account: trove only reads, and marks no message as read.
- **Agents and other devices:** an account is not open to MCP until `trove mcp allow-account` names it
  ([MCP](mcp.md)), and it is shared with your other devices only once `trove peer share` or Settings > Shared from Here names it
  ([Devices](devices.md)).

What does not work yet is in [limitations.md](limitations.md#mail).

## First run

The app opens a new install on a setup of four steps. Each can be passed over, and Skip Setup leaves
all of it for later: folders are added from the panel, and the rest is in Settings.

1. **Folders.** Documents, Desktop and Downloads are offered and ticked, those of them that exist, and
   any other folder or a drive can be chosen. A folder inside one of them can be excluded, and the step
   names the exclusions every folder has. Adding them starts the model download, and the button says so.
2. **What Trove looks for.** Documents are indexed with a search model of about 330 MB, downloaded once.
   Pictures, recordings, videos and transcribing what is said are off and can be switched on here, each
   with the size of its download ([settings.md](settings.md) has what each costs). A switch starts its
   download right away. The step shows how far the downloads have got, and after them how far indexing
   has; search by name and by words works meanwhile.
3. **The shortcut.** On macOS the shortcut that shows the panel can be changed and tried, and the step
   says when another app holds it. On Windows it names the shortcut the installer set. On Linux it has a
   Copy Command button for the command a keyboard shortcut should run. Skipping from here on keeps the
   start at login choice the step shows.
4. **A first search.** A field searches what is indexed so far and shows the first few results, with
   searches that find something offered under it, and the step lists the keys the panel uses. Start
   Searching opens the panel on the same search. A device that is to search your other devices joins
   their group here, with the invite copied on one of them. It shows six digits and waits until that
   device allows it.

On macOS the system asks before Trove may read Documents, Desktop and Downloads. A folder it was told
not to let Trove into is named on every step, with a button to the Files and Folders pane of System
Settings and one to try again.

Setup is shown only while there are no folders, and not again once it was finished or skipped. Show
Setup in Settings > General goes through it again; folders that are searched already show as added.

After setup the empty panel has a short Get started list: index your folders, search for a file, narrow a
search with a filter, open the actions menu. Each is ticked once done, and the list goes away when all
four are, or when it is hidden. After that the empty panel offers a few searches to try.

## Updates

Once a day the daemon asks GitHub whether there is a newer release. When there is, it downloads the release
and installs it by itself the next time the panel is off the screen, so a search is never cut short. Trove
restarts, indexing carries on where it stopped, and the next time the panel is shown its footer says
"Updated to" with the version, once. A release that could not be installed this way is tried again the next day.

With that turned off, in Settings > General or with `trove update auto off`, a row above the results says that the
release is available, with What's New, Later and Install. Later puts the row away for that release and leaves
"Update to" with its version in the footer. `trove status` says that a release is out either way, and Settings > General
has What's New and Install. In a group, each device is told which of the others runs an older release
([devices](devices.md)).

A Trove installed from the Debian package or the apt repository ([Linux](linux.md)) is updated by the system
with its other software, and installs nothing itself. It still says when a release is out; Copy Command, in
place of Install, copies the command that installs it now, and `trove update` prints it.

```sh
trove update            # download the latest release, check it and install it in place of this one
trove update --check    # only say whether there is one
trove update off | on   # never ask, or ask once a day again
trove update auto off | on   # leave installing to you, or install what is found again
```

The download is the archive from the releases page, kept only when it matches the release's `SHA256SUMS`, and
those only when they are signed with the key this Trove was built with: a release that is not says "is not
signed with Trove's key, so it is not installed". On
macOS it replaces the Trove.app the command is in. On Linux and Windows it runs the archive's own installer,
so it replaces an install made by `install.sh` or `install.ps1` and no other: a trove unpacked somewhere else
says where to download the release. The daemon is stopped and started again by the installer, or on macOS by
the next command or the panel, and indexing carries on where it stopped. A panel that was open is opened
again. An install that was not asked for starts the daemon again itself, and on macOS brings the panel back
hidden.

## Data locations

| What | Where |
|---|---|
| Index database | `~/Library/Application Support/Trove/index.db` (SQLite, WAL) |
| Daemon socket | `~/Library/Application Support/Trove/core.sock` (mode 0600) |
| Settings | `~/Library/Application Support/Trove/settings.json`, `desktop.json` |
| Daemon log | `~/Library/Application Support/Trove/trove.log`; past 10 MB its contents move to `trove.log.1` |
| Account passwords | The system keychain, or `account-secrets.json` (mode 0600) where it cannot be used |
| Model and llama-server | `~/Library/Application Support/Trove/models/` (about 330 MB) |

The directory is created with mode 0700. `TROVE_DATA_DIR` moves all of it; keep that path short,
because macOS limits a socket path to 103 bytes. Deleting the directory removes every trace of the
index.

The log is where to look when something did not happen. It says, with the time:

- when the daemon started, on which version, and why it stopped or crashed;
- each scan and its counts, each file that was not indexed and why, and what indexing waited for;
- a request from the panel, the CLI or an agent that failed, and why;
- a source added or removed, and a setting changed;
- for a group: a device that joined, connected, dropped or left, whether it is reached directly or by
  relay and at which address, this device's address on a tailnet, an invite made or refused, and what
  the other devices share when that changes;
- when searches fell back to words alone because the model did not answer, and a search that took over
  two seconds.

It names files, folders, sources and devices, and holds addresses. It never holds what was searched
for, except where an error repeats it.


## Filters in a query

Filters are typed in plain words and can be mixed with the rest of the query. Quoted text is never
treated as a filter, and every result has it, in its text or in its name and folders.

| Filter | Examples |
|---|---|
| Dates | `yesterday`, `last week`, `in March 2024`, `since monday`, `after:2026-01-01` |
| Kinds | `pdf`, `spreadsheet`, `slides`, `image`, `type:docx`, `ext:md` |
| Places | `in <source or context name>`, `in:"Work Docs"` |
| Path | `path:<text>` |
| Mail | `email`, `mail`, `type:mail`; a sender with `from Priya`, `from:priya@example.org`, `from:acme.example`; who it was sent to with `to:priya`, `to:acme.example`, `to Priya Nair` |

When a kind, a period, a sender or a recipient given in plain words leaves nothing, it is searched as words, and the
line above the results says so. `type:`, `kind:`, `from:` and `to:` always filter, also when nothing matches.

## More

- [Settings](settings.md): when indexing runs, what is left out, pictures, recordings, videos and transcripts.
- [Searching across your devices](devices.md)
- [MCP](mcp.md): letting an agent search the index.
- The search panel's keys are in [`apps/desktop/README.md`](../apps/desktop/README.md).
