// The constants of search: how many candidates each arm takes, the bars a match must pass and the weights of the score.

/**
 * Items taken from each chunk arm (keyword, semantic), each with its best chunk. For the semantic arm, measured on
 * 24,000 passages and 295 queries: the one-bit scan keeps the exactly-best file among 200 candidates 98.3% of the
 * time, and taking 400 changed no eval result.
 */
export const K_CHUNKS = 200
export const MAX_QUERY_TOKENS = 32
/** Semantic candidates rescored per item: a few chunks, so one long document cannot fill the candidate list. */
export const SEMANTIC_PER_ITEM = 2
export const K_NAMES = 100
/** An AND query with fewer hits than this also runs an OR query over the selective terms. */
export const MIN_AND_HITS = 5
/** Terms in more chunks than this make BM25 top-K slow (it scores every match): see `keywordArm`. */
export const COMMON_TERM_DOCS = 10_000
/** For queries made only of common terms: rank only the newest matching chunks until this many items are covered */
export const CAPPED_ITEMS = 300
/** ... or this many chunks were ranked, whichever comes first. */
export const CAPPED_ROWS = 500
/** Filtered semantic queries cache this many item allow-sets, keyed by filter and database write generation. */
export const ALLOW_CACHE_SIZE = 8
/** Bonuses for an exact identifier or an exact phrase match, in units the scoring multiplies by 4. */
export const BOOST_IDENTIFIER = 1
export const BOOST_PHRASE = 0.5
/** An "identifier" in more chunks than this is not discriminative and gets no boost. */
export const BOOST_MAX_CHUNKS = 200
export const SNIPPET_TOKENS = 32
/** Vectors sampled to learn how a query scores against the corpus in general (mean and spread). */
export const STATS_SAMPLE = 2000
/** Below this many sampled vectors there is too little to judge "stands out" by, so semantic hits are not gated. */
export const STATS_MIN = 20
export const STD_FLOOR = 0.02
/** A semantic hit counts when it is this many standard deviations above the corpus mean for the query. */
const Z_GATE = 2
/**
 * ... and its cosine reaches this floor. Standing out from the corpus is not enough: the best of a set of unrelated
 * passages stands out too. On the eval corpus, queries with no answer peak at 0.65 and real paraphrase matches
 * start at 0.67 (EmbeddingGemma 2 with its query and document prompts); other models need their own value.
 */
export const MIN_SEMANTIC_SIMILARITY = 0.66
/**
 * A picture counts when its cosine with the query reaches this floor, and by how far it clears it. Standing out
 * from the other pictures says nothing here: the best of them stands out for any query. Measured on 600 photos
 * with a caption each for a query, beside 120 documents with 306 queries of their own: the right photo reaches
 * 0.68 for 97% of captions (the median is 0.75), the best photo for a query about a document for 3%. Subtracting
 * the query's mean over the pictures first separated the two worse.
 */
const MIN_PICTURE_SIMILARITY = 0.68
/**
 * Standard deviations taken off what a recording or a video says when fewer than half of the query's words are in
 * it: hours of talk written down hold a passage near almost any query in meaning. Measured on 306 document queries
 * beside 89 recordings and 5 videos written down: such passages took the first place from the right document for 3
 * queries at 0 (at 2.3 to 3.2 deviations), for none from 0.5 to 1.5; the right recording stayed first for 80% of 35
 * paraphrase queries up to 1 and for 77% at 1.5. One word of the query ("call", "week") used to spare a passage
 * this: beside 152 recordings, with it counted only from half the words, recordings and videos were shown for 7 of
 * 20 queries about things none says, from 10, and for 29 of 231 document queries, from 36; the right recording
 * stayed first for the same 52 of 70 paraphrase queries.
 */
const SAID_MARGIN = 1
/** Cosine above the floor that counts as one standard deviation does for text, which puts the two on one scale. */
const PICTURE_STEP = 0.03
/**
 * The same two numbers for a window of a recording. Measured on 76 recordings of a minute of read speech with six
 * words of one sentence for a query, beside the same documents: the right recording reaches 0.68 for 91% of the
 * queries (the median is 0.73), the best recording for a query about a document for 3%.
 */
const MIN_AUDIO_SIMILARITY = 0.68
const AUDIO_STEP = 0.03
/**
 * Steps over its floor at which a picture or a window of sound matches the query well: it is then not folded under
 * a file that only has the query's word in its name, and a query word no text has is not read as the start of a
 * longer word or a slip. Measured on the 600 photos and 76 recordings beside the 120 documents: the best picture
 * for a caption reaches it for 87% of 1,191 captions (the right one's median is 2.6 steps); the best picture or
 * recording for a document query for 1 of 306, and for 1 of 50 queries with no answer. Of 40 one-word queries
 * ("kitchen", "cat"), every right photo stayed folded for none at 1 step, one at 1.5 and two at 2; documents
 * queries showing a picture or recording above the fold went from 22 to 28 at 1 step, 23 at 1.5 and 20 at 2.
 */
const STRONG_LIKENESS = 1.5
/**
 * Steps taken off the best window of a recording for its length: the best of many windows is nearer to any query
 * than the best of few, by about the square root of twice the logarithm of their number, and this is the share of
 * that growth over a minute's windows that is taken off. Measured on 228 six-word queries beside 152 recordings of
 * one to three minutes and 6 of 5 to 40: a long one was shown for a query about another recording 0.27 times a
 * query at 0, five times as often as a short one, 0.11 times at 0.5 and 0.08 at 0.65; the right long recording came
 * first for 63%, 60% and 53% of 30 queries. Recordings shown for queries about a document went from 21 to 15.
 * On the held-out queries, at 0.5: a wrong long recording was shown for 105 of 228 queries, from 161, and came first
 * for 11, from 27; the right long one came first for 60% of 30, from 70%. It is a trade, kept for the lists it
 * clears: no first place was gained by it, a short wrong recording mostly taking the long one's. Nothing longer
 * than 40 minutes was measured, and with what is said written down next to nothing moves.
 */
export const LONG_SOUND = 0.5
/** The windows of a minute of sound, one every five seconds, which the floor above was measured on. */
export const MINUTE_WINDOWS = 12
/**
 * A passage of fewer words than this is not found by its meaning, only by its words and its file's name. The model
 * puts "draft", "ok" or "check later" close to every query: on the eval corpus the five such files were the closest
 * passages overall, and were shown for 178 of 228 sentences from unrelated books; without them, for 79, and no query
 * lost its answer.
 */
export const MIN_MEANING_WORDS = 3
/**
 * The text read in a picture needs this many words of three letters or more to be found by its meaning. Text read in
 * an ordinary photo is mostly a few broken words ("B CFF FFS", "S.L.T.B."), which the model puts near unrelated and
 * id-like queries: on the eval corpus three such photos were shown for "fn26118734" and "asfl7012", and this rule takes
 * such photos off seven of the 306 document queries. The 18 pictures of text there (screenshots, photos of notes and receipts) have 10 to 22
 * such words; of the 600 photos, 117 have some text read in them and 12 have six such words or more.
 */
export const MIN_PICTURE_TEXT_WORDS = 6
/** No passage of this many characters has that few words; the others are counted. */
export const SHORT_TEXT_CHARS = 200
/** A keyword hit counts when it has at least this share of the query's words. */
const COVERAGE_GATE = 0.5
/**
 * ... or this share, when the words are in the text of a file whose meaning the model has judged and found
 * unrelated. Half the words of "cat vaccination schedule" are in any insurance policy.
 */
const COVERAGE_GATE_UNRELATED = 0.7
/** Weight of word coverage against the semantic z-score. */
const WORD_WEIGHT = 2
/** Extra for query words found in the file name. */
const NAME_WEIGHT = 2
/**
 * Extra when the file name itself has every word of the query: such a file ranks with the best matches by meaning,
 * text or no text. A name with most of the words gets a part of it, falling off steeply.
 */
const NAME_ALL = 9
/** An open counts half as much after this many days. */
export const OPEN_HALF_LIFE_DAYS = 60
/** Share of the dates a file's text mentions that must fall in a period for the file to count as dated in it. */
export const WRITTEN_DATE_SHARE = 0.2
/** Shortest word that is corrected, and the most corrections tried for one word. */
export const TYPO_MIN_LENGTH = 4
export const TYPO_MAX = 3
/** Words of one query that are corrected: each correction scans the name words sharing its first letter. */
export const TYPO_WORDS = 4
/** A word in at most this many places may itself be a slip (someone else's typo is in the index too) ... */
export const TYPO_RARE = 3
/** ... and is corrected to name words in this many times more places. */
export const TYPO_COMMONER = 10
/** Longer tokens than this are not words, and get no other spellings. */
export const MAX_WORD_LENGTH = 40
/** Results scoring below this share of the best one are marked weak. */
export const WEAK_RATIO = 0.6
/**
 * The numbers the relevance score is built from. They are fitted on the eval sets (evals/tune.ts), which passes
 * candidates through `SearcherOptions.scoring`; the constants above are the defaults.
 */
export const SCORING = {
  zGate: Z_GATE,
  semanticFloor: MIN_SEMANTIC_SIMILARITY,
  pictureFloor: MIN_PICTURE_SIMILARITY,
  pictureStep: PICTURE_STEP,
  audioFloor: MIN_AUDIO_SIMILARITY,
  audioStep: AUDIO_STEP,
  coverageGate: COVERAGE_GATE,
  coverageGateUnrelated: COVERAGE_GATE_UNRELATED,
  wordWeight: WORD_WEIGHT,
  wordPower: 3,
  nameWeight: NAME_WEIGHT,
  nameAll: NAME_ALL,
  namePower: 3,
  boostWeight: 4,
  rankWeight: 0.5,
  /** Added for a file of the period the query prefers. */
  dateBoost: 1.5,
  /**
   * Added per earlier open of the file from this same search, fading with age, up to openedMax. Opens from other
   * searches add nothing: in a replay of 208 opens on real files, a general boost for opened files took other
   * searches from 82% right-first to 77%.
   */
  openedForQuery: 3,
  /**
   * A file with every query word together ranks above files with less than this share of them. Measured on 48
   * searches for a table row or a sentence inside a PDF: right file in the top five 88% without it, 96% with.
   */
  wholeMatchOver: 0.5,
  openedMax: 4,
  weakRatio: WEAK_RATIO,
  /**
   * A near miss is a weaker match: a file whose name has this share of the query's words by weight, and that has
   * nowhere, in its name or its text, a word worth nearMissGap of them ("100 rust mistakes" beside a book named
   * 100 Go Mistakes). The name, not the text: the right file for a query in other words has few of them in its
   * name and lacks some in its text too. Measured on a private set of 57 queries with an answer and 20 with none
   * over 143,000 files, and on the eval sets: results shown for a query with no answer went from 1.4 to 0.8 a
   * near miss there, and from 2.2 to 1.4 on the 10 near misses of the test split; the right file kept its place
   * for every query, and went under the fold for 2 of 306. A word no file has is not such a word: counting it put
   * the right file under the fold for 2 of 24 short queries in other words ("water shortage"), and not counting it
   * left the near misses as they were on the private set and at 1.5 and 1.4 on the eval sets.
   */
  nearMissName: 0.45,
  nearMissGap: 0.2,
  strongLikeness: STRONG_LIKENESS,
  saidMargin: SAID_MARGIN,
  /**
   * A query of at most this many words puts a picture that matches well above a recording or a video found by what
   * is said in it: one said word scores its coverage in full, which a picture has no words to answer with. 0 turns
   * it off. Measured on 80 one-word queries beside 5,000 photos and 152 recordings written down: a right photo came
   * first for 45% and 55% of them (dev, test) at 0, and for 63% and 78% at 1; no document query and no other set
   * moved. At 2, a query of two things gained a first place in each split and a six-word quote lost its recording
   * to a video: the count is of the words left without the common ones. At 3, three such quotes did.
   */
  sightOverSaid: 1,
  longSound: LONG_SOUND,
}
export type Scoring = typeof SCORING
