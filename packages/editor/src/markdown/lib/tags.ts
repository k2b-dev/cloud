/**
 * What a tag is. Every reader of tags asks here: the editor, the page before it, Book, the index, queries, search, the
 * CLI and the assistant. `./note-tags` reads the tags of a whole note and leaves out code, links and drawn blocks.
 *
 * A tag is "#" and a name. The name starts with a letter of any script and goes on with letters, digits, "-" and "_";
 * "/" stands between the parts of a nested name. The "#" stands at the start of the text, behind a space, or behind a
 * "(" that itself does.
 */
const PART = "[\\p{L}\\p{M}\\p{N}_-]";
const NAME = `\\p{L}${PART}*(?:/${PART}+)*`;
const HASH_WORD = new RegExp(`#(${NAME})`, "gu");
const HASH_WORD_HERE = new RegExp(`#(${NAME})`, "uy");
const WHOLE_NAME = new RegExp(`^${NAME}$`, "u");
const UNFINISHED_NAME = new RegExp(`^(?:${NAME}/?)?$`, "u");
const SPACE = /\s/;

/** A longer name is no tag: the addresses of the lists of notes and the index take no more. */
export const TAG_MAX_LENGTH = 200;

/**
 * The same rule as one pattern: what stands before the "#", and the name as it is written. It stays for users of this
 * package until the next breaking release; new code calls `findTags`.
 */
export const TAG_REGEX = new RegExp(`((?:^|\\s)\\(?)#(?!(?:${PART}|/(?=${PART})){${TAG_MAX_LENGTH + 1}})(${NAME})`, "gu");

/** `name` is what two spellings of one tag share, `written` what stands behind the "#". The range starts at the "#". */
export type Tag = { name: string; written: string; from: number; to: number };

/** The one spelling of a tag for every comparison: no "#", small letters, and each letter as one sign where there is one. */
export const normalizeTag = (value: string): string => value.trim().replace(/^#/, "").toLowerCase().normalize("NFC");

/** Whether `value`, without a "#", is the whole name of a tag. */
export const isTagName = (value: string): boolean => value.length <= TAG_MAX_LENGTH && WHOLE_NAME.test(value);

/** Whether `value` is the name of a tag or can still become one, such as "house/". */
export const isTagStart = (value: string): boolean => value.length <= TAG_MAX_LENGTH && UNFINISHED_NAME.test(value);

/** Whether a "#" at `at` may start a tag, by the signs before it. */
export const tagMayStart = (text: string, at: number): boolean => {
  const before = text[at - 1];
  if (before === undefined || SPACE.test(before)) return true;
  return before === "(" && (at === 1 || SPACE.test(text[at - 2]!));
};

const tagOf = (match: RegExpExecArray): Tag => {
  const written = match[1]!;
  return { name: normalizeTag(written), written, from: match.index, to: match.index + match[0].length };
};

/** The name behind a "#" at `at`, whatever stands before it. */
export const hashWordAt = (text: string, at: number): Tag | null => {
  HASH_WORD_HERE.lastIndex = at;
  const match = HASH_WORD_HERE.exec(text);
  return match && match[1]!.length <= TAG_MAX_LENGTH ? tagOf(match) : null;
};

/** Every "#" with a name behind it, also where it starts no tag, such as in "a#b" and "**#b**". */
export const hashWords = (text: string): (Tag & { starts: boolean })[] =>
  Array.from(text.matchAll(HASH_WORD), (match) => ({
    ...tagOf(match),
    starts: match[1]!.length <= TAG_MAX_LENGTH && tagMayStart(text, match.index),
  }));

/** The tags of a run of plain text. */
export const findTags = (text: string): Tag[] => (text.includes("#") ? hashWords(text).filter(({ starts }) => starts) : []);
