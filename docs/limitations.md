# Known limitations

## The app and the daemon

- The Mac app is for Apple silicon only.
- One daemon per data directory. The UI does not stop the daemon when it quits.
- The global hotkey needs no permission, but the UI has only been verified with GPUIX automation, not
  by a person at the keyboard.

## Indexing

- Indexing speed is bound by the embedding model: about 11 to 15 chunks per second on an M1 Pro, so
  a large folder takes a while. Name search is available within seconds; content search fills in as
  files are embedded.
- Network volumes and volumes without a UUID cannot be added.
- iWork files (`.pages`, `.numbers`, `.key`) and OpenDocument spreadsheets and presentations are
  catalogued by name only.
- iCloud files that are only in the cloud are catalogued by name and date, not by content, because
  reading them would download them. They are indexed once they are downloaded (opened, or "Download
  Now" in Finder) and the folder is rescanned or the download is seen by the watcher.
- Only the first 20 million characters of text in one file are indexed; the rest is skipped and the
  daemon log notes the file.

## Mail

- The password field in Settings takes typed characters and paste. It does not take text composed with an
  input method, as for Chinese or Japanese, and password managers cannot fill it in. Copy the password from
  the manager and paste it.
- A message is shown as plain text, without its layout or its pictures. Open it in the mail app or the browser
  for those. A link is one only where the text spells out its address, which must start with `https://` or
  `http://`.
- Quoted text is read from the mail account when the message is opened, so it is not offered while the account
  cannot be reached, or by a device on Trove 0.4.3 or older. A message that has no plain text part shows what it
  quotes as part of its text, and that part is searched too.
- Sign-in is by password or app password. Signing in through a browser (OAuth) is not supported, so an
  account that allows nothing else, such as a Microsoft 365 account with basic sign-in turned off,
  cannot be added.
- A Gmail message with several labels is one result under one of them. `path:` finds it by any of its labels
  that is selected under Mailboxes. A label's name typed as plain words finds it by the label of its result
  alone.
- A message on another device is found by any of its labels while that device is connected, and opened here
  it shows the mailbox of its result alone. While the device is away, `path:` does not narrow its messages.
- Gmail can limit how many messages a folder shows over IMAP. Mail past the limit in All Mail is not
  found. The limit is in Gmail's settings, under Forwarding and POP/IMAP.
- A picture, a recording or a video attached to a message is read with the settings as they are when the
  message is indexed. Turning its kind or transcripts on later does not read the attachments already listed.
- A recording or a video attached to a message is read from start to end in one go, and other files wait
  until it is done. One in a folder gives way to them after its first five minutes.
- A sender or a recipient is matched by name or address as the message gives them. Bcc is not read.
- A device's copy of another device's messages holds no recipients. A search that names one, as with `to:`,
  finds those messages only while their device is connected.
- Dovecot, Purelymail and Gmail have been run. The other presets (Fastmail, iCloud, mailbox.org, Yahoo
  and Proton Mail Bridge) follow each service's documentation and have not been run, and neither has a
  Roundcube webmail link.
- Gmail's documentation does not say how a changed label is reported. Trove relies on what a real account
  did when it was checked.

## OCR

A scan indexed while OCR was off (`trove config set ocr off`) is marked, and is read again when OCR is
turned on.

### On a Mac

Before the first OCR, macOS makes its text models ready, which takes about two minutes. Trove has it
do that before it reads the first file, and waits up to ten minutes. It is done once, and again after
an update of macOS.

### On Linux and Windows

OCR reads Latin, Chinese, Japanese, Korean, Devanagari and Tamil text, and no other script.

A document with a page the first model is unsure of is read again whole with the Devanagari model. If
a page is still in doubt, it is read again whole with the Tamil one. Such a document takes two or three
times as long. Each page keeps the reading that got the most out of it.

OCR runs in a process of its own for each document. That process held up to 0.9 GB on Linux and
0.6 GB on Windows for a scan of 210 pages, at about a second a page. A whole document is read in one
go, so a pause takes effect between documents, not between pages.

Measured against checked text, as the share of words read exactly:

| Pages | Linux and Windows | Apple Vision |
|---|---|---|
| 40 scanned English forms | 91% | 91% |
| The same pages made to look like phone photos | 73% | 81% |
| 20 scanned pages of Hindi books | 75% | 86% |
| 16 scanned pages of Tamil books, most of them in old type | 41% | 11% |

## Pictures

With `pictures` on, the formats read depend on the system:

- On a Mac: every format the system reads, HEIC and camera raw files among them, turned upright first.
- On Linux and Windows: JPEG, PNG, GIF, BMP, WebP, TIFF, HEIC and AVIF, decoded by ffmpeg 9.1 and
  turned upright by it.

That ffmpeg needs glibc; on Alpine an older static one is fetched, which reads no HEIC. Unpacking
ffmpeg on Linux needs `xz` installed.

Files under 8 KB (icons) and over 100 MB stay listed by name, as do SVG files.

A picture shows in the results when it is close enough to the query. That bar was set on 600 photos,
with a caption each for a query. The right photo came first for 77% of the captions and in the first
five for 95%, among 120 documents whose own 306 queries ranked as before. That is one set of everyday
photos; screenshots, drawings and diagrams were not measured.

A device that keeps the text of the others (`keepText`) gets the text read in their pictures and what
the pictures show. It finds them while their device is away.

When a photo was taken is read from the photo on a Mac in every format, elsewhere from JPEG files, and
only while `pictures` is on. It makes a photo preferred for a search that names its period. A date
given as a filter counts it too, beside when the file was made, changed or named.

## Recordings

With `audio` on, the formats read are MP3, M4A, AAC, WAV, FLAC and AIFF, and Ogg, Opus and WMA. A Mac
decodes the last three with ffmpeg, as its own decoder does not read them.

A recording is found by speech only. Music and other sounds are listened to at the same cost and found
by little, so leave a music library out with `exclude.patterns` or keep `audio` off for it.

Without `transcripts` the model compares the query with ten seconds of sound at a time. So the words
you search for should be words that were said, and a result shows where they were said, not what.

This was measured on 76 recordings of a minute each, read aloud from books, with six words of one
sentence for a query. The right recording came first for 55% and in the first five for 75%, among 120
documents whose own queries ranked as before.

A long recording has its first five minutes indexed at once and the rest after the files that wait
behind it. One that was stopped part way goes on from where it was.

Like pictures, what is said in a recording reaches a device that keeps the text of the others. The
limit is the first 5,000 windows of a file (about seven hours).

## Transcripts

With `transcripts` on, and `audio` or `video`, what is said is written down thirty seconds at a time
and indexed as text. Each passage has the moment it starts at. A recording is then found by its words
and by their meaning, and the result shows the words.

Measured on read English (LibriSpeech), 3.6% of the words were wrong, and 2.8 to 4.4% in thirty-second
pieces of a long recording.

The model writes 30 languages, among them English, Chinese, Spanish, French, German, Portuguese,
Russian, Arabic, Japanese, Korean and Hindi. One Hindi sentence was tried and came out right. Speech
in a language it does not have comes out as words that mean nothing (Tamil, tried, was written as
Hindi). Music, noise and silence give no text.

## Videos

With `video` on, the formats read are MP4, MOV and M4V, and MKV, WebM, AVI, WMV, MPEG and 3GP. A Mac
decodes the last six with ffmpeg, as its own decoder does not read them.

A frame is taken for every five seconds, from the key frames of the video only, which is what keeps a
long film quick to go through. A frame that shows what the one before it shows is passed over, so a
talk with slides costs a picture for each slide. What happens between two frames, and text on screen,
is not read.

The sound is read as a recording is, with the same limits.

A result shows the moment of its best frame, its best ten seconds of sound or, with `transcripts` on,
the passage whose words it was found by.

How well frames are found was not measured apart from pictures: a frame is a picture to the model, and
the same bar applies.

## Results in the panel

Among tiles, Down and Up go to the next result and the one before; Left and Right move the caret in
the search field, not the selection. A tile crops its picture to a square, and the picture beside the
tiles shows it whole.

### Opening at the moment that was found

A recording or a video opens at the moment that was found when the app that opens it by default can be
told where to start. These apps can:

- On a Mac: QuickTime Player and IINA.
- On Linux: VLC and mpv, installed as programs, not as Flatpaks.
- On Windows: VLC, mpv and MPC.

For QuickTime Player macOS asks once whether Trove may control it. Refused, the file opens at its
start, as it does in any other app.

The footer says "Open at 1:15" when the moment will be used. Quick Look on a Mac goes to the moment,
and to the page of a PDF.

### The small picture of a result

The small picture of a result is made when the result is first shown and kept in the data directory
until Trove next starts. What makes it depends on the system:

- On Linux and Windows it is made by ffmpeg, which is there once `pictures`, `audio` or `video` has
  been on. Without it only pictures under 2 MB show themselves, and videos keep their icon.
- On a Mac the system makes it, and ffmpeg for the kinds of video the system does not read. Those keep
  their icon until ffmpeg is there.

A picture or a video on an external or removable drive also keeps a small picture in the index (some
20 KB, a video's first frame). It is shown while the drive is unplugged. Files on the internal disk
keep none.

A picture or a video on another device shows the picture that device sent the last time the result was
shown while it was connected. It shows its icon until then.

## Ranking

- A file whose whole text is one or two words ("draft", "check later") is found by those words and by
  its name, not by meaning. The model puts such a file close to every query.
- Ranking constants are not tuned on real user data; see [ARCHITECTURE.md](ARCHITECTURE.md) for known
  weak spots.
