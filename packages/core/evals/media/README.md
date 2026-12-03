# Media search eval

Scores how pictures, recordings and videos are found, and what they do to the search for documents, on a corpus of 5,221 media files beside the 120 documents of `../corpus`. The numbers behind the floors and margins in `src/search/searcher.ts` were measured on an earlier, smaller form of it (600 photos, 76 recordings), which is now its `dev` split.

    bun packages/core/evals/media/build.ts                 # once: fetches and makes the corpus (about 1 GB, and 650 MB of downloads)
    bun run eval:media [--transcripts] [--split dev|test|all] [--out results.json]

Without `--transcripts` recordings and videos are found by how they sound and what they show, which is how Trove starts out; with it, by what is said in them as well. Each has its own index in `.vendor/eval-media/`, kept between runs: the first run reads the corpus, about half an hour on a Mac with its graphics chip (and a quarter more for the transcripts), and later ones only search (`--fresh` reads it again). `--only <set>` runs one set, `--verbose` prints every query whose right answer is not first.

`dev` queries may be tuned on. `test` queries are about other photos, other pictures of text and other recordings (other readers, other books), and are looked at only to check that a change holds. The videos, the films and the memos are too few to split, and both splits ask all of them.

To choose a number of the relevance score, `sweep.ts <name> <value> <value>...` runs both splits at each value and prints the rows that move: choose on `dev`, keep it when `test` moves the same way.

To judge a change, write per-query results before and after with `--out`, then run `../compare.ts before.json after.json`. Keep the result files out of the repository (`.vendor/eval-results/`): the queries in them are COCO's captions.

## The corpus

It is not in the repository: the photos are not ours to pass on, and it is large. `build.ts` makes it in `.vendor/eval-media/corpus` from the files here, on a Mac (the system's voice speaks the memos and the videos' sound) with ffmpeg and ImageMagick installed. Wikimedia Commons asks whoever fetches its files to say who they are, so the first build needs `TROVE_EVAL_CONTACT` set to a web page or an address of yours.

| Folder | Holds | Made from |
|---|---|---|
| `pics/coco` | 4,970 photos, each dated a day from 2022 to 2025 by its number | COCO val2017. `photos.json` names the 600 each split asks about; the rest are there to be told apart from them |
| `pics/text` | 23 screenshots of text (a window, a dark terminal, a printed page, small type) and 19 photos of such, skewed and noisy, 13 of them with no screenshot of the same text beside them | `made.json` |
| `rec/libri` | 152 recordings of twelve sentences each by different readers: 76 of a minute (dev), 76 of about three (test); and 6 long ones (`long-`) of 5 to 40 minutes, two hours together, three to a split | clips of mini LibriSpeech (dev-clean-2 and train-clean-5), listed per recording in `recordings.json` with each sentence's words and seconds |
| `rec/memos` | 8 voice memos, four on a subject one of the documents covers | `made.json` |
| `rec/sounds` | 4 sounds with no speech: noise, a chord, a sweep | `made.json` |
| `vid` | 5 videos of a minute: six other COCO photos for ten seconds each, a sentence said at the start of each | `videos.json` |
| `vid/real` | 30 clips of footage of ten seconds to two minutes, half to a split, and 4 short films of up to twelve minutes, all made 480 lines high | Wikimedia Commons, as `clips.json` lists |

Photos, recordings, memos and videos come out the same byte for byte on each build; the pictures of text and the noise differ in their noise. The captions and the things marked in each photo are read from COCO's own annotation files into `.vendor/eval-media/dl/coco.json`.

## What is scored

| Tag | Query | Right answer |
|---|---|---|
| `pics-caption1`, `pics-caption2` | the first and the second caption of a photo | that photo |
| `things-one`, `things-two` | a thing or two COCO marks in photos (`things.json`: "giraffe", "dog frisbee") | any photo with them marked |
| `kind-photo-of`, `kind-photos` | "photo of" and a caption; a thing and "photos" | the photo; any photo with the thing |
| `kind-picture-video`, `kind-video-of` | "picture of" or "video of" and the caption of one of a video's photos | the video |
| `dated-from`, `dated-prefer` | a thing, "photos" and "from 2024", which keeps that year only, or a bare "2024", which prefers it | a photo with the thing dated that year |
| `season-from`, `season-prefer` | a thing, "photos" and "from last summer" or a bare "last summer" (or monsoon, or winter), read as on 15 January 2026 in India, which the run sets | a photo with the thing dated in those months |
| `text-words` | words written in a screenshot | the screenshot |
| `text-described` | what the screenshot is ("boarding pass for a flight from Pune") | the screenshot |
| `text-photo` | the same words | the photo taken of it |
| `text-photo-words`, `text-photo-described` | words written in a photo with no screenshot beside it; what it is | the photo |
| `audio-words` | six words from the middle of a sentence (`queries-audio.json`) | the recording, at that sentence |
| `audio-para` | a sentence in other words | the recording, at that sentence |
| `audio-long-words`, `audio-long-para` | the same of a long recording | the recording, at that sentence |
| `video-scene` | the caption of one of a video's photos | the video, at that scene |
| `video-speech` | a sentence said in a video | the video, at that sentence |
| `footage-described`, `footage-short` | what a clip shows, in a sentence; "video of" and a word or two ("video of elephant") | the clip; any video showing it |
| `footage-scene` | what a scene of a film shows | the film, within five seconds of the scene |
| `footage-speech` | a line said in a film, from its subtitles | the film, at that line |
| `memo-beside-doc`, `memo-alone` | a few words on a memo's subject | the memo |
| `docs` | the queries of `../queries*.json` | the document, as in the text eval |

`moment` is, of the recordings and videos found at a moment, the share where the moment is the right one. `fits` counts a caption's first result as right when it is the photo the caption was written for or shows every thing the caption names: among 5,000 photos several answer "a cat on a bed" equally well. `of 5` is, of the first five photos, the share that are right. Below the table: how often media is shown for things no photo shows and no recording says (`queries-none.json`), how often it stands above the right document or is shown for a document query nothing answers, and how often sound with no speech is shown at all.

A move of one or two queries on the small sets (`text-*`, `audio-long-*`, `video-*`, `footage-*`, `kind-*-video`, `memo-*`) is noise.

## Where it stands

First result right, `dev` then `test`:

| | Sound and sight | With transcripts |
|---|---|---|
| photo by caption (fits) | 55% (83%), 54% (80%) | 55% (82%), 54% (79%) |
| a thing: first right, of 5 | 63% 93%, 85% 93% | 48% 94%, 55% 93% |
| two things: of 5 | 70%, 54% | 69%, 54% |
| a thing from a year, a thing and a bare year | 90% 95%, 95% 93% | the same |
| a thing from last summer, a thing and a bare "last summer" | 90% 93%, 76% 71% | the same |
| words in a screenshot, in a photo alone | 80% 100%, 100% 100% | the same |
| recording by six words | 63%, 63% | 98%, 96% |
| recording by a paraphrase | 63%, 77% | 66%, 80% |
| long recording by six words (right moment) | 60% (91%), 60% (85%) | 97% (100%), 100% (100%) |
| video by a scene, by "picture of" one | 47%, 47% | 43%, 43% |
| clip of footage by a sentence, by "video of" a word | 100% 100%, 87% 73% | the same |
| film by a scene (right moment), by a line said | 94% (81%), 80% | 94% (81%), 100% |
| things no photo shows, no recording says: media shown | 5 and 7 of 20 | 7 and 9 of 20 |

A long recording has more windows of sound for a query to be near by chance, and is asked for more by its length (`LONG_SOUND`): without transcripts one is still shown for a query about something else twice as often as a recording of a minute, from five times. That costs right answers inside long recordings (on `test`, first for 60% of 30 queries, from 70%) and gains no first place elsewhere; it was kept for the wrong long recordings it takes out of the lists (shown for 105 of 228 `test` queries, from 161). Look at it again when the corpus has recordings of an hour or more.

A season is three or four months of one year, so a photo of the thing from it is one in sixteen of those that show the thing, and often shows it small at the edge of something else; the misses are those, not the season misread.

The videos made of photos say little about how a video is found: each of their scenes is a still that 5,000 photos much like it stand beside. A clip of footage is first for 28 of the 30 sentences on what it shows, and a film is found at the right scene four times in five. The moments missed are of things that pass between two frames taken five seconds apart (a car speeding past) or that the film shows more than once in other ways.

## Sources

- Photos and captions: [COCO](https://cocodataset.org) 2017 validation set. Its [terms of use](https://cocodataset.org/#termsofuse) put the annotations (the captions, and the things marked in each photo) under CC BY 4.0; the photos are not COCO's, but their Flickr owners', under licences that for many forbid commercial use or changes. So the photos are fetched from COCO and kept out of the repository; the file names and the names of the things marked are here, and the captions are read from COCO's files where they are fetched to.
- Speech: [mini LibriSpeech](https://www.openslr.org/31/), CC BY 4.0, read from public-domain books for LibriVox. The sentences in `recordings.json` and `queries-audio.json` are from its transcripts.
- Footage: Wikimedia Commons, under CC BY or CC BY-SA. `clips.json` names each file, its author and its licence; the films are Big Buck Bunny, Caminandes (Llama Drama and Gran Dillama) and Tears of Steel, of the Blender Foundation. The files are fetched from Commons and kept out of the repository; what each shows was written for this eval, and the lines said in Tears of Steel are from its subtitles.
- Everything in `made.json`, and the sentences said in the videos, were written for this eval. All people, organisations, numbers and identifiers in them are fictional.
