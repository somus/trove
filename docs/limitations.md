# Known limitations

- The Mac app is for Apple silicon only, and is not notarised, so Gatekeeper blocks a downloaded
  copy until its quarantine flag is removed (see the README).
- Indexing speed is bound by the embedding model: about 11 to 15 chunks per second on an M1 Pro, so
  a large folder takes a while. Name search is available within seconds; content search fills in as
  files are embedded.
- One daemon per data directory. The UI does not stop the daemon when it quits.
- Network volumes and volumes without a UUID cannot be added.
- iWork files (`.pages`, `.numbers`, `.key`) and OpenDocument spreadsheets and presentations are
  catalogued by name only.
- iCloud files that are only in the cloud are catalogued by name and date, not by content, because
  reading them would download them. They are indexed once they are downloaded (opened, or "Download
  Now" in Finder) and the folder is rescanned or the download is seen by the watcher.
- Only the first 20 million characters of text in one file are indexed; the rest is skipped and the
  daemon log notes the file.
- Before the first OCR, macOS makes its text models ready, which takes about two minutes; Trove has it do that before it reads the first file, and waits up to ten minutes. It is done once, and again after an update of macOS.
- Pictures (`pictures` on): on a Mac every format the system reads, HEIC and camera raw files among them, turned
  upright first. On Linux and Windows JPEG, PNG, GIF, BMP, WebP, TIFF, HEIC and AVIF, decoded by ffmpeg 9.1 and
  turned upright by it. That ffmpeg needs glibc; on Alpine an older static one is fetched, which reads no HEIC. Unpacking ffmpeg on Linux needs `xz` installed. Files under 8 KB (icons) and over 100 MB stay listed by name, as do SVG files. A picture
  shows in the results when it is close enough to the query, a bar set on 600 photos with a caption each for a
  query: the right photo came first for 77% of the captions and in the first five for 95%, among 120 documents
  whose own 306 queries ranked as before. That is one set of everyday photos; screenshots, drawings and
  diagrams were not measured. A device that keeps the text of the others (`keepText`) gets the text read in
  their pictures and what the pictures show, and finds them while their device is away.
- A recording or a video opens at the moment that was found when the app that opens it by default can be told
  where to start: QuickTime Player and IINA on a Mac, VLC and mpv on Linux (installed as programs, not as
  Flatpaks), VLC, mpv and MPC on Windows. For QuickTime Player macOS asks once whether Trove may control it;
  refused, the file opens at its start, as it does in any other app. The footer says "Open at 1:15" when the
  moment will be used. Quick Look on a Mac goes to the moment, and to the page of a PDF.
- A file whose whole text is one or two words ("draft", "check later") is found by those words and by its name,
  not by meaning: the model puts such a file close to every query.
- Among tiles, Down and Up go to the next result and the one before; Left and Right move the caret in the search
  field, not the selection. A tile crops its picture to a square, and the picture beside the tiles shows it whole.
- The small picture of a result is made when the result is first shown and kept in the data directory until
  Trove next starts. On Linux and Windows it is made by ffmpeg, which is there once `pictures`, `audio` or `video` has
  been on; without it only pictures under 2 MB show themselves, and videos keep their icon. On a Mac the system makes
  it, and ffmpeg for the kinds of video the system does not read, which keep their icon until it is there. A picture or a video
  on an external or removable drive also keeps a small picture in the index (some 20 KB, a video's first frame), shown
  while the drive is unplugged; files on the internal disk keep none. One on another device shows the picture that
  device sent the last time a search in the app found it while it was connected, and its icon until then: the pictures of all that a search found there, up to 200 results, are fetched once the results have stood for half a second, and kept in the index, some 20 KB each. When a photo was taken is read from the photo on a Mac in every format, elsewhere from
  JPEG files, and only while `pictures` is on. It makes a photo preferred for a search that names its period; a
  date given as a filter counts it too, beside when the file was made, changed or named.
- Recordings (`audio` on): MP3, M4A, AAC, WAV, FLAC and AIFF, and Ogg, Opus and WMA. A Mac decodes the last three
  with ffmpeg, as its own decoder does not read them. A recording is found by speech only: music and other sounds are
  listened to at the same cost and found by little, so leave a music library out with `exclude.patterns` or
  keep `audio` off for it. Without `transcripts` the model compares the query with ten seconds of sound at a
  time, so the words you search for should be words that were said, and a result shows where they were said,
  not what. Measured on 76 recordings of a minute each, read aloud from books, with six words of one sentence
  for a query: the right recording came first for 55% and in the first five for 75%, among 120 documents whose
  own queries ranked as before. A long recording has its first five minutes indexed at once and the rest after
  the files that wait behind it, and one that was stopped part way goes on from where it was. Like pictures,
  what is said in a recording reaches a device that keeps the text of the others, up to the first 5,000 windows of a file (about seven hours).
- Transcripts (`transcripts` on, with `audio` or `video`): what is said is written down thirty seconds at a time
  and indexed as text, each passage with the moment it starts at, so a recording is found by its words and by
  their meaning, and the result shows the words. Measured on read
  English (LibriSpeech): 3.6% of the words wrong, and 2.8 to 4.4% in thirty-second pieces of a long recording.
  The model writes 30 languages, among them English, Chinese, Spanish, French, German, Portuguese, Russian,
  Arabic, Japanese, Korean and Hindi; one Hindi sentence was tried and came out right. Speech in a language it
  does not have comes out as words that mean nothing (Tamil, tried, was written as Hindi). Music, noise and
  silence give no text.
- Videos (`video` on): MP4, MOV and M4V, and MKV, WebM, AVI, WMV, MPEG and 3GP. A Mac decodes the last six with
  ffmpeg, as its own decoder does not read them. A frame is taken for every five seconds, from the key frames of the video
  only, which is what keeps a long film quick to go through; a frame that shows what the one before it shows is
  passed over, so a talk with slides costs a picture for each slide. What happens between two frames, and text
  on screen, is not read. The sound is read as a recording is, with the same limits. A result shows the moment
  of its best frame, its best ten seconds of sound or, with `transcripts` on, the passage whose words it was found by. How well frames are found was not measured apart from
  pictures: a frame is a picture to the model, and the same bar applies.
- On Linux and Windows OCR reads Latin, Chinese, Japanese, Korean, Devanagari and Tamil text, and no other
  script. A document with a page the first model is unsure of is read again whole with the Devanagari model, and
  with the Tamil one if a page is still in doubt, so such a document takes two or three times as long; each page
  keeps the reading that got the most out of it. It runs in a process of its own for each document,
  which held up to 0.9 GB on Linux and 0.6 GB on Windows for a scan of 210 pages, at about a second a page.
  A whole document is read in one go, so a pause takes effect between documents, not between pages.
  Measured against checked text, as the share of words read exactly: 91% on 40 scanned English forms (Apple Vision:
  91%), 73% on the same pages made to look like phone photos (81%), 75% on 20 scanned pages of Hindi books (86%)
  and 41% on 16 of Tamil books, most of them in old type (11%).
- A scan indexed while OCR was off (`trove config set ocr off`) is marked, and is read again when OCR is turned on.
- Ranking constants are not tuned on real user data; see [ARCHITECTURE.md](ARCHITECTURE.md) for known weak spots.
- The global hotkey needs no permission, but the UI has only
  been verified with GPUIX automation, not by a person at the keyboard.

