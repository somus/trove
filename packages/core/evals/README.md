# Search quality evals

`corpus/` holds 120 plain-text files (.md and .txt) imitating one person's files in Pune: volunteering at a small education NGO, hobby electronics and software, travel, recipes and household paperwork. Documents are in English, Hindi (Devanagari) and Hinglish. The corpus includes clusters of near-duplicate topics, uninformative file names, unique identifiers, four long documents with a fact near the end, tiny stubs, number-only files and distractors.

`queries.json` is an array of `{ q, expect, tag }`. `expect` lists every correct file, relative to `corpus/`; it is empty for queries with no answer.

Tags: `keyword`, `paraphrase` (no distinctive target words), `name` (file name), `id`, `cluster` (pick one of several similar docs), `hindi`, `hinglish`, `cross` (query and answer in different languages), `long`, `variant` (the file's words typed loosely: a plural, a typo, words run together), `dated` (a period decides among similar files), `none`.

`script` queries are in other scripts than Latin and Devanagari (`corpus/languages/`: Kannada, Tamil, Bengali, Arabic with its short vowels, Chinese, Japanese, Korean, Thai, pointed Hebrew, and English broken by soft hyphens and ligatures as a PDF gives it). They test that words are found as words: run them with `--keyword` too, where the model cannot cover for the index.

`--keyword` scores the search without the model, which is what the app shows first while the full answer is on its way, and all there is for a file with no text indexed.

`queries-gen.json` holds 160 more queries written by a model from the corpus alone, with no view of the ranking code, including `nearmiss` queries (the right topic with a wrong year, person or place: nothing should be shown). Each has a `split`: `dev` queries may be tuned on, `test` queries are looked at only to check a change (`--split test`). Hand-written queries count as `dev`.

`queries-short.json` holds 24 `short` queries of one to three words that name the file's subject in other words than the file's ("toothache" for notes on a dental treatment, "luggage checklist" for a packing list). A rule that asks for the query's words in the file is paid for here: one that put a file with few of the words and none of the rarest under the fold took 12 of the 22 right files found with it.

`queries-dated.json` holds 36 `dated` queries, written the same way: a kind of document and a period ("electricity bill july 2026", "volunteer meeting q1 2026"), where the period picks one file among similar ones, mostly by a date written in its text. With no date preference 81% of them put the right file first; with it, 92%.

To judge a change, write per-query results before and after with `--out`, then run `compare.ts before.json after.json`: it reports the change per tag with a 95% interval and a permutation p-value. On sets this size a move of one or two queries is noise. `tune.ts` fits the scoring numbers on `dev`.

All people, organisations, numbers and identifiers are fictional.

## A private set from your own files

The fictional corpus is small and tidy. Real folders have long policies, books, scans, data dumps and many copies of the same thing, and they behave differently, so the same runner can score a private set:

    bun packages/core/evals/run.ts --data <dir> --queries <file.json> --folder <path> [--folder <path> ...]

`--data` is where that index is kept (it is separate from the index the app uses), and `expect` holds absolute paths. Keep the data folder and the query file out of the repository: they name your files. `.vendor/` is ignored by git and is a good place.

Indexing a large folder again takes hours. To score the index the app already has, copy it and score the copy as it is:

    sqlite3 "<the app's data folder>/index.db" ".backup '<dir>/index.db'"
    bun packages/core/evals/run.ts --frozen --data <dir> --queries <file.json> --split all

With `--frozen` indexing is paused before the engine starts, so no file is read and the copy stays as it was made. The model is downloaded to `<dir>` on the first run.

## Pictures, recordings and videos

`media/` holds the eval for them, with a corpus that is fetched and made rather than kept here: see `media/README.md`.
