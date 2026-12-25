# Changelog

Notable changes for each release. Versions follow [semantic versioning](https://semver.org); until 1.0
the index format and settings can change in any release.

## Unreleased

- Trove has an icon, a cluster of dots with the found one lit, on the app, in setup and in the Mac's menu bar.
- Trove reads mail over IMAP: `trove account add imap` adds an account, and its messages and attachments
  are found among your files.
- A recording or a video attached to a message is found by what is said or shown in it, when recordings and
  videos are turned on.
- A mail account can have a webmail link, which adds Open in Browser to its messages. Presets fill it
  in for Gmail, Purelymail and Roundcube, and others set the server for Fastmail, iCloud, mailbox.org, Yahoo and
  Proton Mail Bridge, in Settings and with `trove account add imap --preset`.
- A web address in a message is a link: a click, or Tab and Enter, opens it in the browser.
- A reply shows the earlier messages it quotes with Show Quoted Text, under its text and in the actions.
- In a Gmail account each message is found once, whatever labels it has, and archived mail is found too.
- A Gmail message with several labels lists them when it is opened, and `path:` finds it by any of them.
- A message or an attached file that could not be read is tried again after a wait, as a file is, and a long
  one is found by its opening before the rest of it is read.
- A file deleted while indexing is paused leaves the results at once.
- On a Mac, Cmd+. shows and hides the weaker matches and no longer clears the search.
- The panes of Settings are in groups with icons, and the ones that had grown long are split: indexing into
  Schedule and Media, sharing into Devices and Shared from Here, and Privacy out of General.
- Settings have an Agents pane, where you let agents search, copy what connects one, and choose the folders, contexts,
  accounts and devices they reach.
- Icons tell more apart: PDFs, documents and plain text files where the system gives them none, who did what in
  the shared activity, copies that wait or run, warnings, the actions in menus, and results whose device is away.
- Settings have an Accounts pane, where mail accounts are added, signed in to again and removed, and their
  mailboxes selected.
- Opening a message shows it in the panel, with its text and the files that came with it, and from there it
  opens in your mail app or your browser.
- A search can name a sender, as in `invoice from Priya` or `from:acme.example`, and `email` asks for
  messages. A sender's name or address on its own finds what they sent.
- A search can name who a message was sent to, as in `to:priya` or `budget to Priya Nair`.
- A kind asked for with `type:` or `kind:` is kept when nothing of that kind matches. Files of other kinds were
  shown instead.
- A mail account can be shared with your other devices, where its messages are found and read while the
  device that holds it is on. It is not shared until you choose it, and nothing of it is copied to them.
- A shared mail account can also be found while its device is away, by subject and sender, once you turn that on
  in Settings > Shared from Here or with `trove peer share --while-away`. The text of a message is never copied.
- When you stop sharing a folder or an account, connected devices drop their copy of its index at once, and
  Settings > Shared from Here and `trove peer list` name the devices that are away and still have one.
- `trove peer list` and `trove peer share` name a device on an older Trove in a line of its own, as one that may
  still have a copy. It was listed with those that drop theirs when they next connect, and stayed there.
- On Linux, Trove no longer brings up the keyring's password prompt when it stores the device key or an
  account's password. With no unlocked keyring, they are kept in a file only you can read.
- What a device drops when you stop sharing is written over in its index file. The names and senders stayed
  readable in the file before, though Trove no longer showed them.
- A device on an older Trove is given the folders you share and none of the accounts, until it is updated.
- An agent reaches an account only once `trove mcp allow-account` names it, and `trove mcp status` says
  "all folders" where it said "all sources".
- In the search panel, results by meaning from this device, and files on your other devices found by name, show at
  once, before those devices answer.
- Words in quotes are in every result, in its text or its name, also in files found by meaning and files on your
  other devices. Taking a filter off a search takes its words out of the search too.
- When a filter matches nothing and its words are searched instead, the line above the results names the filter in
  full. Its first word was cut off.
- Tab in Settings scrolls to the control it reaches.
- The Devices pane says why this device could not connect to its group.
- Trove installs on a Mac with Homebrew: `brew install --cask somus/trove/trove`.
- A long folder path or name in Settings > Folders is cut with "…" where it ran under the folder's state.

## 0.4.3

- `trove peer list` says why device sharing could not start, where it used to show "starting" for good.
- The Mac app is signed and notarised by Apple: it comes as a disk image, `Trove-macos-arm64.dmg`, and opens
  without a Terminal command.
- On a Mac the device key is kept in the Keychain.
- A one-word search ("dog") shows a photo of the thing above a recording or a video in which the word is only
  said.
- On a Mac, the models the system keeps for reading text in pictures and scanned pages are removed only when the
  system itself fails to read text, and once. Any failed warm-up used to remove them, after every slow read, which
  made the next read slow as well.

## 0.4.2

- Linux has a Debian package and an apt repository. `trove_<version>_amd64.deb` and `_arm64.deb` are on the
  releases page; installing one with `sudo apt install ./trove_<version>_amd64.deb` puts Trove in place for
  every user of the machine and names the repository to the system, so the next release comes with the
  system's other updates. A Trove installed this way does not install releases itself: Settings and the row
  above the results still say when an update is out, with Copy Command in place of Install, and
  `trove update` says the command (`sudo apt update && sudo apt install trove`). Starting at sign-in is turned
  off and on as before, for each user. The archives and their `install.sh` stay, and update themselves as before.
- Install in Settings or the search panel works while an update waits to install by itself. The waiting
  update held on to the install and Install said "another update is being installed"; it now lets go while
  it waits, and stops when it finds the release installed. A failed install in Settings now says "Couldn't
  install the update", where it said "Couldn't save the change".
- An update that installs by itself goes ahead as soon as Settings and the search panel are closed. Closing
  Settings said nothing to Trove, which waited two and a half minutes to be sure the window was gone, and the
  panel hiding while Settings stayed open was taken for both being gone.

## 0.4.1

- An update is installed only from a release signed with Trove's key. Each release now carries
  `SHA256SUMS.sig`, the signature of its checksums and its version, and a Trove from this release on checks
  it against the key it was built with before it downloads anything: files changed on the releases page, or
  an older release offered under a newer number, are refused with "is not signed with Trove's key, so it is
  not installed". Until now the checksums were all that was checked, and they come from the same page as the
  archive.
- The text beside an HTML file in the results no longer starts with `--- title: ... ---`, the head of the
  page as the reader wrote it down. An HTML file indexed before this keeps it until the file changes or its
  folder is indexed again (`trove rescan <id>`).

## 0.4.0

- A device on a release up to 0.3.17 that pastes an invite from this one is told to update first, where it
  said the other device had not added it. The invite stays good until it expires. Update every device of a
  group to this release before adding another.
- Settings > Devices and `trove peer list` say when another device runs a newer Trove than this one, so the
  device that is behind is the one that says so.
- A search panel that finds a Trove from before an update still running in the background stops it and
  starts the new one. A window left open across an update says to quit Trove and open it again.
  `trove status` says when the daemon and the command are different versions, and a command the daemon does
  not know says that and how to restart it.
- Every sentence of the desktop app now comes from one file, `apps/desktop/src/i18n/en.ts`, so that Trove can
  be translated. Only English is there yet. Two things read differently: one file is "1 file" wherever a count
  is shown, and after changing a folder's own exclusions the notice says "Added Archive/**. Documents is being
  indexed again." where it said "scanned" and ran the two sentences together.
- On macOS the document parser and ffmpeg run in a sandbox that refuses whatever it does not name: they
  read files and write temporary folders, and can ask nothing of the system's services or signal another
  process. The system's readers keep the profile that refuses what it names, and can no longer signal
  other processes either.
- Removing a device with the devices it let in removes the ones you were shown and no others: a device
  let in between the question and your answer stays.
- A device told that its invite was used by another is told not to allow the one asking, and the terminal
  that asks whether to allow a device says what other digits, or none, mean.
- Files copied from other devices at the same time share the free disk space, where each was measured
  against all of it.
- On Linux the document parser and ffmpeg now run in a sandbox when bubblewrap is installed and may be
  used: no network, no new socket, no other process in sight, and no writing outside temporary folders.
  Where it is not, `trove status` and Settings > General say that files are read without a sandbox; on
  Windows, which has none yet, Settings says so.
- The privacy document no longer says that nothing leaves the Mac, which was not so once device sharing
  was on. It now has a table of what is protected and what is not, and SECURITY.md lists the known limits.
- A device no longer joins your group with the invite alone. It shows six digits and waits; the device
  that made the invite shows the same digits and asks whether to allow it, in Settings > Devices, in the
  terminal that ran `trove peer invite`, or with the new `trove peer approve` and `trove peer decline`.
  A device that got hold of the invite shows other digits, and a second device with the same invite is
  told it was used. Both devices need this release: one on an older release cannot join one on this.
- Every device now says when a device joins the group and which device allowed it, and when one leaves
  or is removed.
- Removing a device can take out the devices it let in as well: a switch in Settings > Devices, or
  `trove peer remove <id> --with-added`. `trove peer list` says which devices each one let in.
- A device's name is shown and logged without control characters or marks that reverse text.
- On macOS every program that reads a file it did not write now runs in the sandbox: the system's readers
  of pictures, PDF pages, sound and video as well as the document parser and ffmpeg. The sandbox is
  stricter: no network, and no writing anywhere but temporary folders and the reader's own cache, where
  it was the home folder only that was closed.
- ffmpeg reads files and pipes only, on every system, so a media file that names a network source inside
  cannot make it connect.
- One device can make another list at most 2,000,000 of its files, and nothing more is listed or kept
  from it once the disk is down to 1 GB free.
- The page opened by "What's New" is taken from GitHub's answer only when it is a page of Trove's
  repository.
- The device's key moves from its file into the system's store of secrets where that can be used without
  asking you anything: Credential Manager on Windows, the Secret Service on a Linux desktop, and the
  Keychain on a Mac once Trove's builds are signed with a Developer ID. On a server with no such store it
  stays in `p2p.key`, readable by your user only.
- Trove says when the disk its index is on is not encrypted: a row in Settings > General and a line in
  `trove status`. The index is not encrypted by Trove itself; FileVault, BitLocker or LUKS is what
  protects it on a machine that is off or lost.
- On macOS the index, the models, the thumbnails, partly copied files and the log are kept out of Time
  Machine backups. They can be made again, and a backup of them is a second copy of the names and text of
  your files. The settings, with your folders and your group, are still backed up.
- A file copied from another device is saved under the name this device listed it by, not the name the
  other device sends with it, and is marked as having come from elsewhere, so macOS and Windows check it
  before running it. A file of a kind that runs when opened (a script, a shortcut, an installer), or one
  that is not the kind the result said, is shown in its folder and not opened: "Copied to Downloads. Trove
  doesn't open this kind of file from another device." A device can no longer send more than the disk has
  room for, or much more than the size the file was listed with.

## 0.3.17

- On Windows, buttons, menu items and tabs are written as Windows writes them: "Add folder…", not
  "Add Folder…". macOS and Linux keep the capitals. On Linux the action that opens a file's folder reads
  "Show in File Manager".
- The search panel is reworded to one set of words: folders and files (they were also sources and items),
  indexing (also reading and scanning), "Show in Finder" in the footer (it was "Reveal"). A notice of
  something that failed says what Trove was doing, and a panel that has lost its background service says to
  quit and open Trove again if it stays.
- The settings window is reworded the same way. The Sources pane is Folders. "Rescan" is "Index Again",
  "Not Read" is "Show Files Not Indexed", "Left out" is "Excluded", "Never read" is "Found by name only",
  "Given out" is "Shared activity", a "dataset" is a "numbered set", and "Write down what is said" is
  "Transcribe what is said". The buttons that take what was copied say what they do: "Paste",
  "Paste Invite", "Paste Code and Remove". Updates are called updates, where they were also releases.
- Setup is reworded the same way, and each step's title says what you do in it. Setup now shows how far
  indexing has got while you finish the other steps, and says that a switch starts its download right away.
  Skipping on the last step keeps the "start at login" choice shown there.
- On Windows and Linux the Shortcut row says what the shortcut is and how to change it. On Linux, where
  Trove cannot set one, setup and Settings have a "Copy Command" button for the command a keyboard
  shortcut should run.
- Setup has a fourth step, "Try a search". It searches what is indexed so far, offers searches that find
  something, lists the keys the panel uses, and "Start Searching" opens the panel on the same search.
  Joining your other devices moved there from the first step, marked optional.
- After setup, the empty panel has a short "Get started" list: index your folders, search for a file, narrow
  a search with a filter, open the actions menu. Each is ticked once done, the filter and actions ones can be
  clicked to do them, and the list goes away when all four are done or when you hide it.
- Settings > General has "Show Setup", which goes through setup again. Folders that are searched already
  show as added.

## 0.3.16

- The first search after a while without one found nothing on the other devices of the group: their query
  model had stopped, and took longer to start than the search waited for them. Opening the panel now has
  them start it.
- `trove update` run while the daemon was installing the same release by itself could fail one of the two,
  as both unpacked into one folder. The second one now says that an update is being installed.
- A file that is written all day in a shared folder, such as a log, had every other device of the group
  write "what it shares has changed" to its own log twice a minute. That is said when the number of files
  changes.

## 0.3.15

- A message in the footer goes after a few seconds and the status comes back; it stayed until the next
  search. It carries a mark for what it is: done, a warning, or a failure.
- Buttons, switches, checkboxes and menu items show that they are pressed, a switch's knob slides, a menu's
  items and a footer message fade in, and a progress bar moves instead of jumping. The panel still appears
  at once.
- The "…" button of a row says what it opens when the pointer rests on it.
- The pane beside the results lists what the selected file is, a label and its value to a line: kind and
  size, when it was modified, where it is. Under the passage that found a file it shows the other places
  the words stand in it.
- A long place is shortened from the middle, so the drive and the folder the file is in both stay.
- The line by the kinds says how many were found, and in plain words when results by meaning are not in.
  How long the search took and how it was answered are no longer shown. A search still being answered
  shows on the line under the field.
- Cmd and a number picks a kind, Cmd+1 being All, and a kind says its keys when the pointer rests on it.
  The numbers used to open the nth result.
- The selected row is marked by its fill alone, matched words are washed more lightly, every tile has its
  name under it, and the actions menu is in groups.
- On Linux and Windows nothing dims while the field has the keys, as on a Mac.
- On a Mac a file with no picture of its own shows the system's icon for its type, in the list, among tiles
  and beside the results. On Linux and Windows it keeps the glyph of its kind.
- The menu bar's entry for Settings is named Settings; it said Sources.
- Every gap and margin in the panel, setup and Settings is one of six sizes. A pane's heading lines up with
  its rows, and setup's sentences with its rows; they were a few points apart.
- The settings window is worked by the keys alone: Tab and Shift+Tab go from one control to the next, Enter or
  Space presses the one that has the keys, and it wears a ring. In the field above the panes the up and down
  arrows go through the panes. Cmd and a number opens a pane from any control.
- The searches an empty panel offers are ones that find something: each is asked of the index first, and
  again as it grows, so the first search after setup has results. While folders are still being read the
  panel says so. Open and Reveal leave the footer while there is no result for them.
- Settings are a window of their own, one that can be resized, moved and left open beside other work, on
  every system. Cmd+, opens it from the panel, on the pane it was left on; asked for again, the open one
  comes forward. `trove-app --settings` opens it without the panel. Settings used to take the panel's place,
  and went when the panel was dismissed.
- Settings has a list of panes down its side in place of three tabs: Sources, Contexts, Indexing, Exclusions,
  Devices and General. Cmd+1 to Cmd+6 pick one, and it opens on the pane it was left on.
- The field above the panes finds a setting by its name or by a word for it ("fan" finds the three that keep
  the machine cool), and Enter goes to its pane.
- Contexts have a pane of their own: the ones there are, each with its sources and a Delete, and a new one made
  from a name and the sources ticked there. The list of sources no longer has a checkbox to a row.
- Groups of settings lie on the pane with a line between their rows and no box around them. A setting that
  belongs to the one above it is a checkbox; one that stands by itself is still a switch.
- With nothing typed the panel offers the searches a result was last opened from, above the files that were
  opened. A click searches again, and so does the up key at the top of the list, which goes back through them
  one at a time. Clear forgets both lists; they are the history that Settings turns off and clears.
- Tiles can be larger or smaller: Cmd and plus or minus, or the actions menu, sets three, four or five to a
  line, and the number is kept.
- A PDF shows its page: its first as a tile, and the page that was found beside the results, by the file's
  name. On a Mac the system draws it; on Linux `pdftoppm` does where Poppler is installed. On Windows, and
  for a PDF on a drive that is unplugged or on another device, the icon stays.

## 0.3.14

- A shared file whose extension was longer than 20 characters, or whose name or path was longer than a copy
  keeps, made the device holding a copy of the catalog fetch that part of it again every ten minutes and log
  that what was shared had changed. Fixed by updating the device that shares the file.
- The log says how a device is reached only when that changes between a direct path and a relay. It said
  every change of address, which for a device with several was hundreds of lines a day.

## 0.3.13

- The Devices tab shows the address a device is reached at, when the connection is direct.
- Making the recovery code says "copied" only when it was.
- Of two daemons started at the same moment, as could happen after an update, the second is turned
  away before it opens the index. It used to open it and begin a scan before it found the first.
- The log goes on saying how a device is reached for as long as it is connected. The first changes were
  said and later ones could be missed.

## 0.3.12

- The log says more of what happened: the version a daemon started on, a request that failed and why,
  devices of the group connecting, dropping, joining and leaving, with the way each is reached, this
  device's address on a tailnet, sources and settings that were changed, searches that fell back to
  words alone, and a search that was slow. A picture that could not be read in time is one line, not two.
- `trove peer list` shows the address a connection uses now, so a path over a tailnet can be told from
  one over the open internet.

## 0.3.11

- A near miss is shown under "weaker matches": a file whose name has most of the words of the search
  and that has nowhere the word that says which ("100 rust mistakes" beside a book named 100 Go
  Mistakes). A search with no right file more often shows nothing above the fold. A word that is in no
  file at all does not count as that word.
- Text kept for devices that are away is searched as a file on the device itself is: a file with most
  of the words is found, and its words are weighed by how rare they are, so it takes its place among
  the local results.
- The Devices tab can make the group's recovery code, on the device that created the group. It copies
  the code and shows it once, and says whether the group has one.
- Devices in a group tell each other their version. `trove peer list` and the Devices tab say which of
  the others runs an older Trove, with its version when it sent one; a device on 0.3.10 or older sends
  none and counts as older.

## 0.3.10

- `trove peer address` takes a name as well as an IP, such as a MagicDNS name: the group is told the
  name, and each device looks it up when it connects.
- An invite made with the relays off always carries the address the group reaches the device on, found
  on Tailscale or typed, so a device on the same tailnet joins with the invite alone.
- The Devices tab shows the address the group reaches this device on, with a switch that stops and
  starts finding it on Tailscale.
- A device that changed its address or name twice within a millisecond no longer leaves the group with
  the first of the two.

## 0.3.9

- A device on a tailnet finds its Tailscale address by itself, tells the group and follows it when it
  changes, so `trove peer address` no longer has to be typed on each device. It asks the Tailscale
  client on the machine once a minute. A typed address still wins; `trove peer address auto` goes back
  to the one found and `off` announces none. `trove peer list` says when the address was found.
- The Devices tab lists what this device gave out, under the devices and copies: the newest 20 entries of
  what `trove log` prints, each with when and from which source, and a Clear button that forgets the record.
- `trove mcp save-to <folder>` chooses where MCP's `get_file` puts the files it copies from other
  devices, in place of Downloads. The folder is yours to set; an agent cannot name one.
- `trove get` takes words as well as a reference: `trove get kiln notes --text` searches, takes the best
  match that is on another device and says which file it is before it prints or copies it.
- `trove log` no longer says "and 1 more" when a device read the text of the same file twice within a
  minute, which a device that keeps text does when a file is then read on it.

## 0.3.8

- `trove log` shows what this device gave out, newest first: the files the other devices of its group
  copied from it and read the text of, and what each agent searched for, read and copied through MCP.
  The record is kept on the device, the newest 10,000 entries of the last 90 days, and `trove log clear`
  forgets it.
- Answers kept from another device that it had no picture of a file are forgotten once, when the index is
  brought up to date, and asked for again when the file is next shown. A device with no ffmpeg yet gave that
  answer for every file until 0.3.7, and such files kept their icon.
- `update.log` holds only what the last update that installed by itself said. It was written over from
  its start, so the end of a longer line from an earlier update could be left in it, and be given as
  the reason an update failed.
- Ctrl-C during `trove get` stops the copy. It kept running in the daemon until `trove get <ref> --cancel`.

## 0.3.7

- A device that cannot make small pictures yet, because its ffmpeg has not been fetched, no longer answers
  another device that it has no picture of a file. The other device kept that answer and showed the file's
  icon until the file changed; now it asks again the next time the file is shown.
- An update says which open panel it closed, or that it found none and what it looked for. For an update
  that installed by itself this is in `update.log`.

## 0.3.6

- An update on macOS and Linux waits until the open panel is gone before it puts the new version in place,
  and ends one that does not close in 10 seconds. An update that cannot look for the panel or tell it to
  close stops and says so in `update.log`, where before the old panel could be left running beside the
  new daemon.

## 0.3.5

- Among tiles the arrow keys go four ways. Down hands the keys from the search field to the tiles, where
  Left and Right go to the tile beside and Up and Down to the one above and below. Up from the first
  line, Escape, or typing hands them back to the field, and what was typed goes on in it. The tile that
  is selected has the accent around it while the tiles have the keys. In the field, Down and Up no
  longer step through tiles one by one.
- Whether Trove starts when you sign in is yours to choose, on every system: a switch in Settings, and
  `trove config set startAtLogin on | off`. On a Mac the last step of setup offers it, turned on, and the
  menu bar's Start at Login shows the same thing. On Windows and Linux, where the installer turns it on,
  it can now be turned off, and an update leaves it as you have it.

## 0.3.4

- After an update installed by itself on a Mac with the panel open, neither the panel nor the daemon was
  running: the panel that the update opened took the daemon's setting for which native library to load,
  and stopped as it started. The panel names its own library now, whatever started it.

## 0.3.3

- A Mac reads the kinds of video and recording its own decoder does not: AVI, MKV, WebM, WMV, MPEG
  and 3GP videos, and Ogg, Opus and WMA recordings. Their tiles show a picture, and with `video`
  or `audio` on they are found by what they show and say. They are decoded by ffmpeg 6.1.1, a 19 MB
  download made once `pictures`, `audio` or `video` is on, which runs without access to the network.
- On Windows an install or update could stop without a word just after it had stopped the daemon,
  leaving the old version in place and nothing running: Windows PowerShell took a line the daemon
  wrote as it stopped for an error. It is let pass now, and an installer that does fail during an
  update says why in `install.log`, with the daemon started again.

## 0.3.2

- On Linux an update that installed by itself stopped its own daemon and never finished: the
  installer ran inside the systemd service and was stopped with it, which left the old version
  in place and the daemon down. The installer now moves out of the service first, so an install
  from 0.3.1 or earlier gets through as well. After such a stop, `trove update` puts it right.
- On macOS an update from the panel, or one that installed by itself, left the old panel running
  beside the new daemon.
- On Windows an update did not install, by itself or with `trove update`: the installer was
  started without a console, which PowerShell does not run in, and a Trove started from Git Bash
  could not unpack the release. An update that installs by itself now starts the daemon again
  after, brings the panel back hidden, and removes what it downloaded.

## 0.3.1

- Updating from the panel while Trove was installing the same release by itself failed with
  "checksum mismatch": both wrote the one download. One downloads at a time now, and the other
  waits and uses the archive once it is checked. The panel's installer writes what it says to
  `update-panel.log`, where it shared `update.log` with the daemon's and the two wrote over each
  other's lines.

## 0.3.0

- Pictures and videos are shown as tiles, four to a line. On the Pictures and Videos tabs, and when
  at least four in five of the results are pictures or videos, twelve or more are in view where the
  list showed six. A video's tile is its frame at the moment that was found, with the moment on it;
  Down and Up go through the tiles in the order they were found.
- A picture or a video on a drive that is unplugged, or on another device, shows its picture. One on
  an external or removable drive keeps a small picture in the index, about 20 KB each, made when it
  is indexed and for what is already indexed the next time the drive is connected. One on another
  device is sent by that device when first shown and kept from then on; a device on an older
  version sends none, and the file has its icon, its name and where it is.
- A kind chosen by its tab stays chosen when it finds nothing, and the panel says that nothing was
  found and offers to search without it. The kind was searched as a word, and the tab went back to
  All with "video" in the field. The same holds for a filter left standing as a token.
- The Documents tab narrows to documents. It put the word "document" into the field and stayed on
  All: that word is a kind only after `type:`.
- The picture beside the results is sharp: it was made 96 pixels across and stretched. Beside tiles
  it is shown whole and larger.

## 0.2.0

- Trove installs a new release by itself. The daemon downloads what its daily check finds and
  installs it the next time the panel is off the screen; Trove restarts, indexing carries on where
  it stopped, and the footer says "Updated to" with the version the next time the panel is shown.
  Turn it off with "Install new releases automatically" in Settings or `trove update auto off`.
- With that off, a release that is out is offered in a row above the results, with What's New,
  Later and Install. It was only a few words in the footer, which led to Settings.
- An update on macOS that fails after the old app was put back opens the panel again; it was left
  closed.
- The status says when indexing is slowed because the Mac is warm (the `slowWhenWarm` setting): "Indexing
  slowly while the Mac is warm" in the app's footer, and the same in `trove status`. Only the log
  said so.
- A read of text that runs out of time has the system's models made ready again before the next
  read. Trove waited for five in a row, and each stopped the system part way through making a
  model. What such stops left behind in `~/Library/Caches/ocr-helper` is now removed.

## 0.1.5

- A new setting, `slowWhenWarm` ("Slow down while the Mac is warm"), off by default: at moderate
  thermal pressure indexing rests between batches, longer the longer the pressure lasts, and
  returns to its full pace once the Mac has cooled. Over 20 minutes of pictures on an M1 Pro the
  Mac was at heavy pressure 4% of the time, against 24% without it, and 28% fewer pictures were
  indexed.
- A wait for the Mac to cool ends within 15 s of it cooling; it could take a minute.
- When macOS cannot make its text models ready ahead of the first file, Trove removes what the
  system had kept of them and has them made once more. On one Mac that had gone wrong, every
  read took a minute until the kept models were gone.
- When macOS cannot make its text models ready, the log says what the system gave as the reason;
  it said only that they were not made ready.
- At a daemon's start each source's scan was in the log twice: the second walk, for what the
  watcher missed while it started, is now only there when it found something.

## 0.1.4

- The daemon's log no longer grows for as long as a daemon runs. It was only looked at when a daemon
  started; now the daemon looks every minute, and past 10 MB moves what is in it to `trove.log.1`
  and starts the file over, so the two never hold more than about 20 MB.
- The daemon's log says when: every line carries its time, those of a daemon that could not start
  and of the text reader on Linux and Windows among them. It also says what it left out before:
  when indexing waits for the machine to cool, for the battery or for the hours set, and how long it
  waited; when it is paused and resumed; when a scan of a source starts and what it found; which
  file was not indexed and why; and, every ten minutes while it works, how many files it got
  through and how many are queued.

## 0.1.3

- Pictures are indexed about 1.7 times as fast: the next one is read while the one before it is
  embedded. 300 photos went at 3.7 a second where they went at 2.2, on an M1 Pro.
- Before it reads text for the first time, Trove has macOS make its text models ready, about two
  minutes on an M1 Pro. Left to the files, the first to need each model ran out of its five seconds
  and the work was lost: 28 pictures were put back and indexing waited twice in the first twenty
  minutes of one index.
- The footer says "Indexing · 14,657 of 73,536 files indexed", where "Indexing 14,657 of 73,536 files"
  read as if that many were being indexed now.
- macOS no longer spends minutes making its text models ready again after each update of Trove: the
  helper that reads text is now signed with the same name in every build. The first update to this
  version still does it once.

## 0.1.2

- The app opens a new install on a setup of three steps: the folders to search, with Documents, Desktop
  and Downloads offered; what is read, with pictures, recordings, videos and transcripts to switch on
  and how far the downloads have got; and the shortcut, which can be changed and tried there. A folder
  inside one of them can be excluded, a group joined with a copied invite, and a folder macOS would not
  let Trove read is named with a way to its privacy settings. It can be skipped.
- Indexing reads what is quickest first: text and documents, then pictures, then recordings and videos,
  the newest of each first. Pictures were read among the text files by date, so a folder of recent
  pictures held up everything older for hours.
- On macOS pictures and scanned PDFs no longer hold up an index for a minute each. To read text the
  system first makes its models ready, which can take a minute or two, some of them only when the first
  file that needs them comes; Trove stopped waiting after one minute, so the system never finished and
  the next file waited again. The first read is now given five minutes. After it a picture is given
  five seconds and a scanned page twenty, and one that runs out of time is put back in the queue and
  given five minutes when it is tried again; it is given up only if that is not enough either. When
  five in a row run out of time indexing waits a minute, then longer, and gives the next one five
  minutes. Each is named in the log.
- A recording, video or picture whose decoder gives nothing for two minutes no longer holds up
  indexing for good: the decoder is stopped and the file is tried again later.
- The footer's count of files to index includes pictures, recordings and videos that were listed by
  name and are now to be read, from the moment their kind is turned on. They were counted only once
  each had been read, so "13 of 13,773 files" could leave out tens of thousands.
- The model is downloaded when the first folder is added or a group is joined, not when the daemon first
  starts: an install with nothing to read fetches nothing.
- A folder the system does not allow to be read says so on its source, where it looked like an empty one.
- `trove status` says how far the model download has got.
- While a model is on its way the app's footer says so and how far it has got, where it said only that
  indexing was paused.

## 0.1.1

- `trove update` installs the latest release in place of the one it is run from, after checking it against
  the release's checksums, and `trove update --check` only says whether there is one.
- The daemon asks GitHub once a day for the latest release, and the app and `trove status` say when there
  is one. Settings has Install and What's New. `trove update off` stops the daily check.
- Xberg 1.5.5, which reads documents and scanned pages, with its newer ONNX Runtime. Bun 1.4.5.

## 0.1.0

The first public release.

- Folders as sources, watched for changes, with external drives tracked by volume and kept searchable
  while unplugged.
- Text extraction from plain text, Markdown, HTML, PDF, DOCX, DOC, RTF, ODT, EPUB, XLSX, XLS, PPTX and
  PPT, with OCR of scanned PDF pages (Apple Vision on macOS, PaddleOCR on Linux and Windows).
- Search by name, by keyword (SQLite FTS5) and by meaning (EmbeddingGemma through llama.cpp), ranked
  together, with dates, kinds, sources and paths as filters typed in the query.
- Pictures, recordings and videos found by what they show and how they sound, and by what is said in
  them with transcripts. Each is off until turned on.
- Keyword search in Indic, Arabic, Hebrew, Chinese, Japanese, Korean and Thai text.
- A group of your devices that search each other and copy files between them, with a catalogue of
  devices that are away and optional kept text on an always-on device.
- An MCP server with `search`, `fetch`, `list_sources` and `get_file`, off by default and limited by an
  allow-list.
- The search panel on macOS (Apple silicon), Linux x64 and Windows x64; the daemon and CLI also on
  Linux arm64 and Alpine.
- In the panel: the selected result shown at length beside the list, tabs for the kinds of file, the
  files opened most recently before anything is typed, and ways to widen a search that found nothing.
- Indexing that gives way to battery, heat and set hours, with exclusions for all sources or one.
