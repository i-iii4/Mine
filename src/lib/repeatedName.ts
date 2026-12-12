// Text that does not repeat the element's name (SPEC_SEARCH_OVERLAY.md,
// «Повтор имени в тексте»; SPEC_ELEMENT_UNIFIED.md, Е17).
//
// A file name is often made from the note's own text: an X post gets its
// first 100 characters, an article its heading. Wherever the name stands
// before the note's text, the search result's row and the feed element alike,
// the text's start that repeats the name is cut off and the text goes on at
// the first word the name does not already say. One rule for both places
// (user's decisions of 06.10.2026 and 05.12.2026). The cut never touches the
// user's data, only what is shown.

import type { SearchMatch } from "@/types";

export interface Word {
  /** UTF-16 offsets into the source string. */
  start: number;
  end: number;
  /** Comparison key: NFC, lower case. */
  key: string;
}

/** A word is a letter or a digit and the letters, digits and combining marks
 *  after it. Everything else (spaces, punctuation, `/` that a file name turns
 *  into a space, the trailing period a file name drops, emoji with the
 *  variation selector after them, `❄️`) separates words and is not compared. */
const WORD_PATTERN = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
const HAS_LETTER = /\p{L}/u;
/** Content worth showing after the cut: letters, digits and symbols (emoji). */
const MEANINGFUL = /[\p{L}\p{N}\p{S}]/u;
/** Skipped between the repeated fragment and the first new word: spaces and
 *  punctuation that closes or separates. Opening brackets and quotes, `#` and
 *  `@` begin the next word and stay. */
const LEADING_SEPARATOR = /[\s\p{Pd}\p{Pe}\p{Pf}\p{Po}]/u;

export function splitWords(text: string): Word[] {
  const words: Word[] = [];
  const pattern = new RegExp(WORD_PATTERN.source, WORD_PATTERN.flags);
  let found = pattern.exec(text);
  while (found !== null) {
    words.push({
      start: found.index,
      end: found.index + found[0].length,
      key: found[0].normalize("NFC").toLowerCase(),
    });
    found = pattern.exec(text);
  }
  return words;
}

/** The repeated fragment: the pairs of words that say the same, name word
 *  first, and where the fragment ends in the text. */
interface Repeat {
  pairs: Array<[Word, Word]>;
  end: number;
}

/**
 * How the text's start repeats the name, word by word. `null` when the text
 * does not repeat the name.
 *
 * The text repeats the name when its words begin with all the name's words
 * (`wordForWord`), and also when the name was made from the text by the
 * clipper or the app with something added (user's report of 05.12.2026):
 * - the app's own suffix after the words of the text: ` (2)` of a name taken
 *   (`resolve_slug_conflict`), ` — merged` of a merge made before 12.12.2026
 *   (SPEC_ELEMENT_MERGE.md, «Filename / Slug»), `-2` of an old
 *   hyphenated name (`appSuffixOf`);
 * - a few words of the text the name leaves out: a quoted post's author line
 *   (`Edo @edo_lunardi`) between the post's text and the quoted text, a word
 *   in another script (`withSkips`).
 */
function repeatedStart(name: string, text: string): Repeat | null {
  const nameWords = splitWords(name);
  const textWords = splitWords(text);
  if (nameWords.length === 0 || textWords.length === 0) return null;
  const whole = wordForWord(nameWords, textWords);
  if (whole !== null) return whole;
  const suffix = appSuffixOf(name);
  const base = suffix === null ? nameWords : splitWords(name.slice(0, suffix));
  // A suffix after a single word is no sign: `Report 2` is not `Report` (2).
  if (suffix !== null && base.length >= 2) {
    const named = wordForWord(base, textWords);
    if (named !== null && named.pairs.length === base.length) return named;
  }
  return withSkips(base, textWords);
}

/** Where the app's own suffix begins at the end of a name, or null: ` (2)`
 *  of a name already taken, ` — merged` of a merge made before 12.12.2026,
 *  and `-2` of an old
 *  hyphenated name, one with no space in it. */
function appSuffixOf(name: string): number | null {
  const taken = / \(\d+\)$| — merged$/u.exec(name);
  if (taken !== null) return taken.index;
  const hyphenated = /\s/u.test(name) ? null : /-\d+$/u.exec(name);
  return hyphenated === null ? null : hyphenated.index;
}

/** The text's words a name made from them may leave out, in all: a quoted
 *  post's author line is a name and a handle, two to four words. */
const MAX_SKIPPED_WORDS = 4;
/** The words the name and the text must share from the very start before a
 *  skip is believed: fewer is a name that happens to begin the same way
 *  (`Cat food brands` and `Cat videos of food and brands`). */
const MIN_LEADING_RUN = 3;

/**
 * The name's words in the text's start in order, a few of the text's words
 * left out between them (`MAX_SKIPPED_WORDS`) after a common start of
 * `MIN_LEADING_RUN` words. Every word of the name is found; the last one may
 * be cut, as in `wordForWord`. `null` otherwise.
 */
function withSkips(nameWords: Word[], textWords: Word[]): Repeat | null {
  if (nameWords.length <= MIN_LEADING_RUN) return null;
  for (let index = 0; index < MIN_LEADING_RUN; index += 1) {
    if (nameWords[index]!.key !== textWords[index]?.key) return null;
  }
  const pairs: Array<[Word, Word]> = [];
  for (let index = 0; index < MIN_LEADING_RUN; index += 1) pairs.push([nameWords[index]!, textWords[index]!]);
  let at = MIN_LEADING_RUN;
  let skipped = 0;
  for (let index = MIN_LEADING_RUN; index < nameWords.length; index += 1) {
    const nameWord = nameWords[index]!;
    const last = index === nameWords.length - 1;
    let found = -1;
    for (let probe = at; probe < textWords.length && probe - at + skipped <= MAX_SKIPPED_WORDS; probe += 1) {
      const key = textWords[probe]!.key;
      if (key === nameWord.key || (last && HAS_LETTER.test(nameWord.key) && key.startsWith(nameWord.key))) {
        found = probe;
        break;
      }
    }
    if (found < 0) return null;
    skipped += found - at;
    pairs.push([nameWord, textWords[found]!]);
    at = found + 1;
  }
  return { pairs, end: pairs[pairs.length - 1]![1].end };
}

/** The text begins with the name word for word: with all its words, the last
 *  one perhaps cut, or the name with the whole text. */
function wordForWord(nameWords: Word[], textWords: Word[]): Repeat | null {
  const pairs: Array<[Word, Word]> = [];
  const count = Math.min(nameWords.length, textWords.length);
  for (let index = 0; index < count; index += 1) {
    const nameWord = nameWords[index]!;
    const textWord = textWords[index]!;
    if (nameWord.key === textWord.key) {
      pairs.push([nameWord, textWord]);
      continue;
    }
    // A name made from the note's text is cut at its length limit, often in
    // the middle of a word: `… for glor` repeats `… for glory`. Only the
    // name's last word may be cut, and only a word with a letter in a name of
    // two words or more, so a short name (`Cat`, `Report 2`) never swallows
    // the start of a longer word (`Category`, `2025`).
    const nameCutHere =
      index === nameWords.length - 1
      && nameWords.length >= 2
      && HAS_LETTER.test(nameWord.key)
      && textWord.key.startsWith(nameWord.key);
    // The same, the other way: a text shorter than the name, cut inside the
    // name's word.
    const textCutHere =
      index === textWords.length - 1
      && textWords.length >= 2
      && HAS_LETTER.test(textWord.key)
      && nameWord.key.startsWith(textWord.key);
    if (nameCutHere || textCutHere) {
      pairs.push([nameWord, textWord]);
      break;
    }
    return null;
  }

  const wholeName = pairs.length === nameWords.length;
  const wholeText = pairs.length === textWords.length;
  if (!wholeName && !wholeText) return null;
  return { pairs, end: pairs[pairs.length - 1]![1].end };
}

/**
 * The text begins with the note's heading, and the heading lies whole in the
 * name's start (user's decision of 05.12.2026: «вот только заголовок можно
 * исправить»). A search excerpt of the body is cut from the body flattened to
 * plain text, so it begins with the heading's words, and the text goes on
 * past them with words the name does not have: name `Свободная футболка (2)`,
 * heading `Свободная футболка`. The whole heading is the repeat then. A
 * heading that begins with the name and goes on is the text beginning with
 * the name, `repeatedStart`'s own case.
 */
function repeatedHeading(name: string, heading: string, text: string): Repeat | null {
  const headingWords = splitWords(heading);
  const inName = repeatedStart(name, heading);
  if (inName === null || inName.pairs.length !== headingWords.length) return null;
  const textWords = splitWords(text);
  if (textWords.length < headingWords.length) return null;
  for (let index = 0; index < headingWords.length; index += 1) {
    if (textWords[index]!.key !== headingWords[index]!.key) return null;
  }
  const pairs = inName.pairs.map(([nameWord], index): [Word, Word] => [nameWord, textWords[index]!]);
  return { pairs, end: textWords[headingWords.length - 1]!.end };
}

/** Code point index → UTF-16 offset, and back, for one string. */
export function codePointOffsets(text: string): number[] {
  const offsets: number[] = [0];
  let offset = 0;
  for (const char of text) {
    offset += char.length;
    offsets.push(offset);
  }
  return offsets;
}

export function codePointAt(offsets: number[], utf16: number): number {
  // Offsets ascend; word bounds always fall on a code point boundary.
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (offsets[middle]! < utf16) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Carries the ranges that fell inside the cut fragment onto the same words
 * of the name, so a match the cut removed from the text stays marked where
 * those words are still shown.
 */
function carryRangesToName(
  name: string,
  text: string,
  ranges: SearchMatch["ranges"],
  pairs: Array<[Word, Word]>,
): SearchMatch["ranges"] {
  const textOffsets = codePointOffsets(text);
  const nameOffsets = codePointOffsets(name);
  const carried: SearchMatch["ranges"] = [];
  for (const range of ranges) {
    const start = textOffsets[range.start];
    const end = textOffsets[range.end];
    if (start === undefined || end === undefined || end <= start) continue;
    let nameStart: number | null = null;
    let nameEnd: number | null = null;
    for (const [nameWord, textWord] of pairs) {
      const overlapStart = Math.max(start, textWord.start);
      const overlapEnd = Math.min(end, textWord.end);
      if (overlapEnd <= overlapStart) continue;
      const mappedStart = nameWord.start + (overlapStart - textWord.start);
      const mappedEnd = Math.min(nameWord.end, nameWord.start + (overlapEnd - textWord.start));
      if (mappedEnd <= mappedStart) continue;
      nameStart ??= mappedStart;
      nameEnd = mappedEnd;
    }
    if (nameStart === null || nameEnd === null) continue;
    carried.push({
      start: codePointAt(nameOffsets, nameStart),
      end: codePointAt(nameOffsets, nameEnd),
    });
  }
  return carried;
}

/** The text shown after the name, and its match. */
export interface TextAfterName {
  /** Highlight the cut carried onto the name: the ranges of a text match
   *  that fell inside the cut fragment, over the name. */
  nameMatch: SearchMatch | null;
  /** The text without the start that repeats the name; `null` when nothing
   *  worth showing is left. */
  text: string | null;
  /** `match` over `text`: the same match, ranges shifted by the cut. */
  textMatch: SearchMatch | null;
}

export interface TextAfterNameOptions {
  /** The text's search match, ranges over `text` in code points. */
  match?: SearchMatch | null;
  /** The note's heading, when the text may begin with it: a search excerpt
   *  of the body. A text the heading was taken out of (`preview_text`) and a
   *  heading shown on its own line pass none. */
  heading?: string | null;
}

/**
 * `text` as shown after `name`: its start that repeats the name cut off, the
 * text going on at the first word the name does not already say
 * (SPEC_SEARCH_OVERLAY.md, «Повтор имени в тексте»). A text that lies whole
 * in the name's start is not shown.
 */
export function withoutRepeatedName(
  name: string,
  text: string | null,
  { match = null, heading = null }: TextAfterNameOptions = {},
): TextAfterName {
  if (text === null) return { nameMatch: null, text: null, textMatch: null };

  const repeated = repeatedStart(name, text)
    ?? (heading ? repeatedHeading(name, heading, text) : null);
  if (repeated === null) return { nameMatch: null, text, textMatch: match };

  let cut = repeated.end;
  while (cut < text.length) {
    const char = String.fromCodePoint(text.codePointAt(cut)!);
    if (!LEADING_SEPARATOR.test(char) || char === "#" || char === "@") break;
    cut += char.length;
  }
  const rest = text.slice(cut);
  const shown = MEANINGFUL.test(rest) ? rest : null;

  const ranges = match?.ranges ?? [];
  const shift = Array.from(text.slice(0, cut)).length;
  const carried = carryRangesToName(
    name,
    text,
    ranges.filter((range) => range.start < shift),
    repeated.pairs,
  );
  const nameMatch = match && carried.length > 0
    ? { ...match, excerpt: name, ranges: carried }
    : null;

  if (shown === null) return { nameMatch, text: null, textMatch: null };

  const textMatch = match
    ? {
        ...match,
        excerpt: shown,
        ranges: ranges
          .filter((range) => range.end > shift)
          .map((range) => ({
            start: Math.max(0, range.start - shift),
            end: range.end - shift,
          })),
      }
    : null;
  return { nameMatch, text: shown, textMatch };
}

/** `withoutRepeatedName` for plain text: the text shown after `name`, empty
 *  when nothing is left. */
export function plainTextAfterName(name: string, text: string, heading: string | null = null): string {
  if (!text) return "";
  return withoutRepeatedName(name, text, { heading }).text ?? "";
}
