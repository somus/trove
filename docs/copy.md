# Writing for the interface

How the words in the panel, the settings window and the menu are written. New text follows it, and text that
does not is a bug. It covers the desktop app; the command line keeps its own words (`trove sources`, `trove peer`).

## Where the words are

Every sentence is an entry in `apps/desktop/src/i18n/en.ts`, and a view asks for it by key: `msg('folders.empty.title')`.
Nothing a person reads is written in a view. The file is what another language translates, so it is written for a
translator as much as for the screen:

- **One entry is one whole sentence or label.** The code chooses between entries; it does not join halves of a
  sentence. Separate facts on one line ("Documents · 1,204 files") are separate entries, joined with the dot in code.
- **A name in braces** is filled in by the view: `'Removed {name}'`, `msg('folders.notice.removed', { name })`.
  A missing or misspelled name does not compile. A number is written with its thousands comma by `msg`.
- **A count** has a form for one and a form for the rest, chosen by `count`:
  `{ one: '{count} file', other: '{count} files' }`.
- **The system's own words** are `{machine}`, `{atLogin}`, `{fileManager}` and `{diskEncryption}`, filled in without
  being passed. A sentence that is different on each system is an entry with `mac`, `windows` and `linux`.
- **A list of names** ("Documents, Desktop and Downloads") is `formatList()`.
- **A key** says what the text is for, not what it says: `devices.notice.joined`, not `devices.joinedGroup`.

Only English is there today. What is not in the file yet: what Trove says back when something fails (the part after
"Couldn't add the folder:"), how long indexing has left, and the words a search understands ("pdfs", "last week").
The menu in the Mac's menu bar is drawn by a helper, which is given its words from the same file.

## Voice

Plain, calm and short. Write what you would say to someone sitting beside you.

- **Active and present.** "Trove tries the download again", not "the download is tried again".
- **Trove is the subject of what Trove does.** Not "we", and not the passive.
- **"You" where it helps, not everywhere.** "Your other devices" and "Files you open" are fine. "Your folders
  have been added by you" is not.
- **Contractions are fine**: can't, isn't, doesn't.
- **One idea to a sentence.** Two short sentences beat one with a colon in the middle.
- **Say what something does for the person, then how.** "Find pictures by what they show" before any download
  size.
- **No jokes, no exclamation marks, no "oops", no "please".**

## One word for each thing

| Say | Not | Meaning |
| --- | --- | --- |
| folder | source | A place Trove searches. A drive counts as a folder. |
| index, indexing, indexed | read, scan, rescan | What Trove does to the files in a folder. "Index Again" for doing it over. |
| schedule | timing, performance | When Trove indexes and how fast. The pane for it. |
| media | multimedia, content types | The pane for scanned pages, pictures, recordings, videos and transcripts. A sentence names the ones it means. |
| not indexed | not read, could not be read | A file Trove could not take in. |
| found by name only | name-only, listed by name | A file Trove knows the name of and not the contents. |
| exclude, exclusion, excluded | skip, leave out, left out | Keeping files or folders out of the index. |
| file | item | One thing found. |
| account | mailbox, source, connector | A place Trove searches that is signed in to, such as a mail account. |
| message | email, mail (for one of them) | One piece of mail in an account. A file that came with it is a file. |
| quoted text | earlier messages, trimmed content, thread | What a reply repeats of the messages before it. "Show Quoted Text" and "Hide Quoted Text" for showing and hiding it. |
| mail app | mail client, mail application | The program on the computer that a message is handed to. "Open in Mail App" for doing it. |
| mailbox | folder, label | A part of a mail account, such as the inbox. Never the account itself. |
| provider | preset | Who a mail account is with, such as Gmail. Choosing one fills in what it fixes. |
| device | peer, machine | Another computer with Trove on it. |
| group | | The devices that search each other. |
| Shared from here | shared out, published | The folders and accounts of this device that the group can search, and the pane where they are chosen. |
| shared activity | log, record | What the other devices and agents searched, read and copied here. |
| allow, don't allow | approve, accept, let in, decline | Answering a device that asks to join the group, as the system's own dialogs do. |
| agent | assistant, bot, AI, MCP client | A program that searches with Trove for the person, such as a coding assistant. |
| connect an agent | install, integrate | Giving an agent the command or the configuration that starts Trove for it. They are copied, not shown. |
| sandbox | jail, container | What keeps the programs that read your files from the network and from changing files. |
| shortcut | hotkey, key | The keys that show the panel. |
| show, hide | summon | What the shortcut does to the panel. |
| Show in Finder | Reveal | Opening the file's folder. `{fileManager}` names it on each system. |
| remove | delete | Taking a folder, context, device or exclusion away. Nothing on disk is deleted. |
| download | fetch, get | Bringing a search model onto the computer. |
| search model | model, embedder | What lets Trove find files by meaning. Say it once where it is introduced; after that "the download". |
| Trove | daemon, indexer, engine, core | The program, including the part that runs in the background. |
| update | release, version (as a noun for the thing installed) | A newer Trove. |
| package | deb, apt install | A Trove that the system's package manager installed and updates. |
| this Mac / this computer | this machine | Write `this {machine}`. |

Words a person should not need to know: daemon, indexer, embedder, OCR, MCP, relay, tailnet, glob, dataset,
decode, batch. Say what the thing does instead ("the text in pictures", "through a relay server" becomes
"indirectly"). A command to type is not shown in the interface; say where the setting is.

## Capitals

- **Buttons, menu items and tabs** are written in title case in the code: `Add Folder…`, `Copy Path`. macOS and
  Linux show them so. Windows shows them in sentence case (`Add folder…`), which `caps()` in
  `apps/desktop/src/platform.ts` does; `Button`, `MenuItems`, `Hint` and `Segmented` call it. A proper noun in a
  label has to be in the list `caps()` keeps.
- **A pane of Settings** is a tab in the sidebar, so its name there is in title case (`Shared from Here`). The heading
  of the pane and the names of the groups are headings.
- **Everything else** is sentence case on every system: headings, the title of a row, its detail, states, badges,
  notices and tooltips.
- In title case, short words in the middle stay small: a, an, the, and, or, of, to, in, on, for, with, at, by.

## Punctuation

- **The ellipsis** (the one character `…`) ends a button or menu item that needs something more from the person
  before it acts: it opens a folder chooser or asks to confirm. `Add Folder…`, `Remove…`. One that acts at once
  has none: `Copy Invite`, `Check Now`.
- **A full sentence ends in a period.** The detail under a row is one or two sentences.
- **No period** on a button, a title, a state ("Ready", "Indexing") or a badge.
- **A notice** in the footer is one short sentence without a period ("Copied the path"). When it needs a second
  sentence, both get one ("Added Documents. Indexing starts now.").
- No colon in the middle of a sentence to join two thoughts. No semicolons. No "e.g." or "i.e.".
- Numbers take a thousands comma (`12,480`); dates read `14 Mar 2026`; sizes `330 MB`, `1.2 GB`.

## Buttons

- A verb, or a verb and its object: `Add Folder…`, `Try Again`, `Leave Group`. Not `OK`, `Yes` or `Submit`.
- The button that confirms repeats the verb of the question: "Remove Documents?" has `Remove` and `Cancel`.
- `Done` closes something that is finished. `Cancel` backs out with nothing changed.

## When something goes wrong

Say what happened, then what to do, in that order and without blame.

- "Trove couldn't open Documents. Allow it in Privacy Settings, then try again."
- Not "Error", not "Failed", and not the text of an exception on its own. When all there is to show is what the
  system said, put what Trove was doing in front of it: "Couldn't add the folder: …".
- Something Trove will sort out by itself says so, and says how long: "Can't download the search model. Trove
  tries again in a minute."

## Empty states

A title that says what goes here, a sentence that says how to put something in it, and one button. Nothing a
person needs later lives only in an empty state: it is gone once there is something to show.

## Time and waiting

- Say how long something takes when it takes more than a few seconds, even roughly: "about a minute",
  "a few minutes for 10,000 files".
- Say what already works while the rest is on its way: "You can search by name now."

## The three systems

The same words on macOS, Windows and Linux, except for what the system itself calls a thing:

| | macOS | Windows | Linux |
| --- | --- | --- | --- |
| The computer | this Mac | this computer | this computer |
| Starting with the system | at login | when you sign in | when you sign in |
| The file manager | Finder | File Explorer | File Manager |
| The shortcut's main key | ⌘ | Ctrl | Ctrl |

Keys are written as the system writes them: `⌥ Space` and `⌘K` on a Mac, `Ctrl+Shift+Space` and `Ctrl+K`
elsewhere.
