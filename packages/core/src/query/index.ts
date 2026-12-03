/**
 * Search box query parser. Pure and deterministic: the clock and time zone
 * come from ParserVocabulary.
 *
 * Grammar (case-insensitive; anything else stays free text):
 * - Dates on modified time, weeks start Monday, boundaries are local midnight
 *   in vocab.timeZone: today, yesterday, this|last week|month|year;
 *   in|during <month> [year]; <month> <year>; [in] <year> (1970 to this year);
 *   last|past|previous N days|weeks|months|years; past week|month|year;
 *   before|after|since <anchor>; between|from <anchor> and|to <anchor>.
 *   Operators: after:<date> before:<date> (start of that day, month or year),
 *   newer_than:<N><d|w|m|y> older_than:<N><d|w|m|y> (rolling from now).
 * - Kinds: pdf, spreadsheet, excel, doc(s), presentation, slides, powerpoint,
 *   image, photo, picture, screenshot, video, audio, code (plurals and a
 *   trailing "files" accepted); type:<kind|ext> kind:<kind|ext> ext:<a,b> path:<text>.
 * - Sources and contexts by vocabulary name after in|from|on|within
 *   (optionally "the", optionally a trailing folder|drive|disk|source|context),
 *   or in:<name> source:<name> context:<name> with "quotes" for spaces.
 * - Quoted phrases are never parsed and stay in the text as exact phrases.
 *
 * removeChip(input, chip) wraps the chip's raw text in quotes, which turns it
 * back into plain text on the next parse.
 */
export { parseQuery, removeChip } from './parse.ts'
export { formatChipDate } from './calendar.ts'
