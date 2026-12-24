# Settings

Everything has a default and works without being set. What you change is kept in `settings.json` in the data
directory, in one section per subject. Nothing in it is a fixed list: every default list can be added to, cut
down or replaced.

## Sections of `settings.json`

| Section | What it holds | Changed with |
|---|---|---|
| `indexing` | When indexing runs, and what every source leaves out | `trove config` |
| `mcp` | Whether agents may search, and which sources and devices | the app's Agents pane, `trove mcp` |
| `p2p` | The device group, what this device shares, its address | `trove peer`, the app's Devices and Shared from Here panes |
| `hotkey`, `history` | The search shortcut; the record of opened results | the app, `trove history` |
| `checkUpdates` | Whether GitHub is asked once a day for a new release (on at first) | the app, `trove update on \| off` |
| none: the system holds it | Whether Trove starts when you sign in | the app, `trove config set startAtLogin on \| off` |
| `autoUpdate` | Whether a release that is found is installed by itself while the panel is off the screen (on at first) | the app, `trove update auto on \| off` |

## In the app

Settings are a window of their own, opened with Cmd+comma on macOS and Ctrl+comma elsewhere. Its panes are in
four groups:

| Group | Pane | What is there |
|---|---|---|
| Search in | Folders | The folders Trove searches, each with its state and its own exclusions; pausing indexing |
| | Accounts | The mail accounts Trove searches |
| | Contexts | Names for a few folders and accounts, to search only those |
| Indexing | Schedule | When Trove indexes, and how fast |
| | Media | Scanned pages and the text in pictures; pictures, recordings, videos and transcripts |
| | Exclusions | What is excluded from every folder, and what is found by name only |
| Sharing | Devices | The group and joining it, this device's address, the recovery code, the other devices and copies |
| | Shared from Here | Which folders and accounts the group can search, and the shared activity |
| | Agents | Whether agents may search, how to connect one, and which folders, contexts, accounts and devices they reach ([MCP](mcp.md)) |
| Trove | General | Starting with the system, the shortcut, updates and setup |
| | Privacy | The history of what you open, and whether the disk is encrypted and files are read in a sandbox |

The field above the panes finds a setting by its name or by a word for it, and leads to its pane. Cmd+1 to
Cmd+9 (Ctrl elsewhere) go to the first nine panes. The up and down arrows go through all of them while the
field is empty, and Tab goes on to the controls of the pane.

## Indexing settings

`trove config` shows the indexing settings in force, with a `*` beside the ones you changed:

| Setting | Default | What it does |
|---|---|---|
| `onBattery` | `recent` | On battery, index only files changed in the last day and leave a backlog for mains power. `all` goes on as usual, `nothing` waits. Under 20% everything waits |
| `pauseWhenHot` | on | Wait while macOS reports heavy thermal pressure |
| `hours` | any time | Index only between two times of day: `trove config set hours 22:00-07:00` |
| `gentle` | off | Rest between batches: half the speed, a cooler and quieter machine |
| `slowWhenWarm` | off | Rest between batches while macOS reports moderate thermal pressure, longer the longer it lasts: the Mac is rarely hot, and indexing about a quarter slower |
| `ocr` | on | Read scanned PDF pages, and the text in pictures when `pictures` is on. Off by default on Linux and Windows with less than 4 GB of memory |
| `pictures` | off | Find pictures by what they show and the text in them. Downloads the model's picture encoder once (555 MB), and ffmpeg: on Linux and Windows to decode pictures, recordings and videos (59 MB on Linux, 178 MB on Windows), on a Mac for the kinds of recording and video the system does not read (19 MB); indexing holds about 1.2 GB of memory while it reads pictures. Turned off, pictures go back to being found by name |
| `audio` | off | Find recordings by how they sound: the query is compared with ten seconds of sound at a time, which finds speech loosely. With `transcripts` they are found by the words as well. Uses the same encoder file as `pictures`, and on Linux and Windows the same ffmpeg to decode them. Every recording is listened to in full: about two minutes for an hour of sound on a recent Mac, about twenty minutes on four processor cores without a graphics chip the model can use, and forty or more on two (38 minutes measured on a two-core Linux machine, 49 to 62 on a Windows one). Turned off, recordings go back to being found by name |
| `video` | off | Find videos by what they show and how they sound, and by the words with `transcripts`. A frame for every five seconds is read as a picture is, and the sound as a recording is, with the same downloads. An hour of video takes about as long as an hour of sound and up to 720 pictures: some five minutes on a recent Mac, about forty minutes on four processor cores without a graphics chip the model can use, and about two hours on two. Turned off, videos go back to being found by name |
| `transcripts` | off | Write down what is said in the recordings and videos that are read (`audio`, `video`); with both off it does nothing. Downloads a model for speech once (Qwen3-ASR 0.6B, 1.0 GB), which holds about 2 GB of memory while it listens. Each is listened to once more: about three minutes for an hour of sound on a recent Mac, about a quarter of an hour on four processor cores without a graphics chip the model can use, and about forty minutes on two (41 to 43 measured on two-core Linux and Windows machines). Turned on later, files already read are listened to for their words only. Turned off, what was written stays |
| `exclude.hidden` | on | Leave out names starting with a dot |
| `exclude.folders` | `node_modules`, `.git`, caches ... | Folder names excluded wherever they are |
| `exclude.projectFolders` | `build`, `dist`, `vendor` ... | Folder names excluded only inside a code project |
| `exclude.packages` | `app`, `framework`, `photoslibrary` ... | Folders that are one thing to you and are not opened |
| `exclude.projectMarkers` | `.git`, `package.json`, `Cargo.toml` ... | What makes a folder a code project |
| `exclude.patterns` | none | Your own exclusions: glob patterns such as `Archive/**` or `*.log` |
| `unread.extensions`, `unread.nameStarts`, `unread.nameHas` | keys, certificates, password exports | Files listed by name whose contents are never opened |

```bash
trove config set onBattery all
trove config remove exclude.projectFolders build dist   # index build folders after all
trove config add exclude.patterns 'Archive/**'
trove config reset exclude.projectFolders               # back to the default list
trove excluded 2                                        # what source 2 leaves out, and why
```

`trove sources` says for each source how much its last scan excluded and for which reasons. It also says how
many files could not be read, such as a damaged video; `trove failed 2` lists them with the reason, and
`trove rescan 2` tries them again.

A change to what is ignored scans every source again: files the rules now leave out go from the index, and
files they now let in are read.

## Exclusions of one source

The indexing settings apply to every source. A source can also have exclusions of its own, for a folder that
should be excluded from that source only. They are glob patterns matched against the path inside it:

```bash
trove exclude 3                       # the exclusions of source 3
trove exclude 3 add 'Scratch/**'      # leave out its Scratch folder, and scan it again
trove exclude 3 remove 'Scratch/**'
```

In the app they are under Show Exclusions in a folder's menu, in the Folders pane. The exclusions for every
source are in the Exclusions pane.

## Accounts

The Accounts pane of the app's Settings lists the mail accounts Trove searches, apart from the folders.
[Mail](usage.md#mail) says what is read of one, and has the commands that do the same.

- **Add Account** asks for the server, port, user name and password, and signs in before anything is stored.
  Choosing a provider under Provider fills in what is the same for everyone there: the server, and for Gmail
  and Purelymail the webmail link. For Roundcube you put your webmail site's name in the link. Add a webmail link to be able to open messages in your browser. When the
  server refuses, the card stays open with what it said.
- **Mailboxes**, in an account's menu, lists its mailboxes. Selecting or clearing one takes effect at once, and a
  cleared one leaves the index.
- **Sign In Again** is in the menu, for a new password. It is in the row itself while the account is signed out.
- **Remove** takes the account out of the index. Nothing in the account is changed.

An account can be part of a context. The Shared from Here pane lists it below the folders, to share it with your
[other devices](devices.md#mail-and-other-accounts). Once it is shared, a second switch under it lets them find
its messages by subject and sender while this device is off or asleep.

## Folders of numbered files

A folder with hundreds of numbered pictures, recordings or videos is most likely training data or an export, not
your own. Its pictures, recordings and videos are found by name and date and are not read, which would take
seconds to minutes each. Its documents are read as usual.

What makes a folder one:

- It has 300 or more of one kind, of which at least 70% have names a program makes ("000000486112.jpg",
  "frame-0042.png", "3f9a1c0e-7b2d.wav").
- Names that cameras, phones, scanners and voice recorders write ("IMG_1234", "PXL_20261021_143022",
  "Scan 042", "ZOOM0001") never count.
- The folder you added never counts, only the folders inside it.
- Such a folder stays one until it has fewer than 200 of them, or under half of them so named.
- It is judged only for the kinds that are read: with `pictures` off, a folder of pictures is not reported.

`trove sources` says how many folders look like this, and `trove excluded` names them. You can have one read
anyway, or listed by name again:

```bash
trove read 3 add Downloads/coco/val2017     # read its pictures after all, and scan source 3 again
trove read 3                                # the folders of source 3 read anyway
trove read 3 remove Downloads/coco/val2017  # back to their names
```

In the app the folder shows under the source's Exclusions button, with Read Anyway, and Undo once it is read.

## Starting when you sign in

Trove can start by itself when you sign in, so indexing carries on and a search answers at once. Setup offers
it, and it is in Settings > General and in `trove config set startAtLogin on | off`. `trove config` shows what
is so. It is not kept in `settings.json`: the system holds it.

| System | What starts | Where it is kept | At first |
|---|---|---|---|
| macOS | The app, in the menu bar without its panel, and with it the daemon | A LaunchAgent, `~/Library/LaunchAgents/dev.trove.desktop.plist` | Off until setup is finished with it on, or it is turned on. The menu bar item has it as Start at Login |
| Windows | The daemon | A value named `trove` under the user's `Run` key | On: the installer turns it on |
| Linux | The daemon, as the systemd user service `trove` | Whether that service is enabled. The Debian package's service is on for every user, so there it is whether this user has masked it | On: the installer enables it. Without a systemd user session there is nothing to turn on |

Turned off, the daemon starts with the first `trove` command or when the app is opened, and one that runs is
left running. An update leaves it as you have it. A copy of Trove run from source cannot be started this way.

## Behind a firewall

The model and llama-server are downloaded once, from huggingface.co and github.com, and checked against pinned
SHA-256 sums. If that fails the daemon tries again every minute, `trove status` says why, and search works by
words and names meanwhile. There are two ways round it: a proxy, or fetching the files by hand.

### Through a proxy

The daemon honours `HTTPS_PROXY` (and `https_proxy`), not the proxy set in System Settings. A daemon started by
the app does not see your shell's variables, so start it from a terminal first:
`HTTPS_PROXY=http://proxy:3128 trove daemon`.

### By hand

Fetch the two files on another machine; their URLs and checksums are in `packages/core/src/embed/model.ts`.
Put these into the `models` folder of the data directory:

- `embeddinggemma-2-Q8_0.gguf` and the unpacked `llama-b12681/` folder.
- With `pictures` on, `mmproj-embeddinggemma-2-Q8_0.gguf` as well.
- With `transcripts` on, `Qwen3-ASR-0.6B-Q8_0.gguf` and `mmproj-Qwen3-ASR-0.6B-Q8_0.gguf`.
- With `pictures`, `audio` or `video` on, Linux and Windows also need ffmpeg there, as one file named
  `ffmpeg-n9.1-7-gb19b76de55` (with `.exe` on Windows): the `bin/ffmpeg` of the pinned archive. On Alpine and on
  a Mac it is `ffmpeg-b6.1.1`, unpacked from its pinned `.gz`.

Files found there are used as they are, without the checksum, so check it yourself (`shasum -a 256`).

