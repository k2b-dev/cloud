/**
 * The values of a note's properties. They stand in the text, in one data block at its very top:
 *
 *     @_properties
 *     :::data
 *     status: open
 *     due: 2027-01-15
 *     :::
 *
 * No data block of a person can have this name: a name begins with a letter (`HANDLE_RE` in `named-blocks.ts`). Anywhere
 * but at the top the lines are ordinary text. The block holds keys and values only; what a key is called and which kind
 * it has belongs to the notebook.
 *
 * Every value is a whole line, so two people who change two properties at once keep both. Where both create the block,
 * the text has two of them, one after the other; they read as one, and of two lines with the same key the first counts.
 */
import { DATA_MAX_STRING_LENGTH, type NamedDataScalar, parseDataScalar } from "./data-scalar";

export const PROPERTY_BLOCK_NAME = "_properties";
/** A key as a data block writes it. */
export const PROPERTY_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

const HEAD = `@${PROPERTY_BLOCK_NAME}\n:::data\n`;
const FOOT = ":::\n";
const HEAD_RE = /^@_properties[ \t]*\r?\n:::data[ \t]*\r?\n/;
const LINE_RE = /^([A-Za-z][A-Za-z0-9_-]*)[ \t]*:[ \t]*(.*)$/;
const ITEM_RE = /^\s{2}-\s+(.+)$/;

export type PropertyValue = { key: string; value: NamedDataScalar };
/** What to put in place of a part of the text. */
export type TextChange = { from: number; to: number; insert: string };

/** A property's line with the items of a list below it; `from` to `to` are whole lines. */
type Entry = { key: string; raw: string; from: number; to: number };
type Block = { from: number /** Where the next value goes. */; foot: number; to: number; entries: Entry[] };

const lineEnd = (text: string, from: number): number => {
  const end = text.indexOf("\n", from);
  return end < 0 ? text.length : end + 1;
};

const blockAt = (text: string, from: number): Block | null => {
  if (!text.startsWith("@_", from)) return null;
  const headEnd = lineEnd(text, lineEnd(text, from));
  const head = HEAD_RE.exec(text.slice(from, headEnd));
  if (!head) return null;
  const entries: Entry[] = [];
  for (let at = headEnd; at < text.length; ) {
    const to = lineEnd(text, at);
    const line = text.slice(at, to).replace(/\r?\n$/, "");
    if (line.trim() === ":::") return { from, foot: at, to, entries };
    const pair = LINE_RE.exec(line);
    const item = ITEM_RE.exec(line);
    const last = entries.at(-1);
    if (pair) entries.push({ key: pair[1]!, raw: pair[2]!.trim(), from: at, to });
    else if (item && last && last.to === at) {
      last.raw = last.raw ? `${last.raw}, ${item[1]!.trim()}` : item[1]!.trim();
      last.to = to;
    }
    at = to;
  }
  // Without its end it is no block, and the text stays readable as it is.
  return null;
};

const blocksOf = (text: string): Block[] => {
  const blocks: Block[] = [];
  for (let block = blockAt(text, 0); block; block = blockAt(text, block.to)) blocks.push(block);
  return blocks;
};

/** Where the note's own text begins: behind its properties, or 0 in a note without any. */
export const propertyBlockEnd = (text: string): number => blocksOf(text).at(-1)?.to ?? 0;

/** The note's text without the block. */
export const noteBody = (text: string): string => text.slice(propertyBlockEnd(text));

/** The note's text with spaces in place of the block: every line and every offset stays what it is. */
export const hideProperties = (text: string): string => {
  const end = propertyBlockEnd(text);
  return end === 0 ? text : text.slice(0, end).replace(/[^\r\n]/g, " ") + text.slice(end);
};

const firstEntries = (blocks: readonly Block[]): Map<string, Entry> => {
  const first = new Map<string, Entry>();
  for (const { entries } of blocks) for (const entry of entries) if (!first.has(entry.key)) first.set(entry.key, entry);
  return first;
};

/** The properties with a value, in the order of the text. A value that a data block could not read counts as it is written. */
export const readProperties = (text: string): PropertyValue[] =>
  [...firstEntries(blocksOf(text)).values()].flatMap(({ key, raw }) => (raw === "" ? [] : [{ key, value: parseDataScalar(raw) ?? raw }]));

/** The value as it stands behind its key, so that it reads back as the same value; "" for none. */
export const writtenValue = (value: NamedDataScalar | null): string => {
  if (value === null || value === "") return "";
  if (typeof value !== "string") return String(value);
  // A line break ends the line of a value, and a data block takes no longer text.
  const line = value.replace(/\s+/g, " ").trim().slice(0, DATA_MAX_STRING_LENGTH);
  return parseDataScalar(line) === line ? line : JSON.stringify(line);
};

/** What stands behind a key now; "" without a value. */
export const writtenProperty = (text: string, key: string): string => firstEntries(blocksOf(text)).get(key)?.raw ?? "";

const lineOf = (key: string, written: string) => `${key}: ${written}\n`;

/** Takes lines out of a block, and the block itself with its last one. */
const without = (block: Block, gone: readonly Entry[]): TextChange[] => {
  if (gone.length === 0) return [];
  if (gone.length === block.entries.length) return [{ from: block.from, to: block.to, insert: "" }];
  return gone.map(({ from, to }) => ({ from, to, insert: "" }));
};

/**
 * The changes that give a property this value (`writtenValue`), or none. A line is replaced as a whole, so two people
 * never mix their letters. The block comes with the first value and goes with the last one.
 */
export const changeProperty = (text: string, key: string, written: string): TextChange[] => {
  const blocks = blocksOf(text);
  const entry = firstEntries(blocks).get(key);
  const doubles = (block: Block) => block.entries.filter((other) => other.key === key && other !== entry);
  if (written === "") {
    const left = blocks.flatMap(({ entries }) => entries).some((other) => other.key !== key);
    const end = blocks.at(-1)?.to ?? 0;
    if (!left) return end > 0 ? [{ from: 0, to: end, insert: "" }] : [];
    return blocks.flatMap((block) =>
      without(
        block,
        block.entries.filter((other) => other.key === key),
      ),
    );
  }
  if (!blocks[0]) return [{ from: 0, to: 0, insert: `${HEAD}${lineOf(key, written)}${FOOT}` }];
  const removed = blocks.flatMap((block) => without(block, doubles(block)));
  if (entry?.raw === written) return removed;
  const change = entry
    ? { from: entry.from, to: entry.to, insert: lineOf(key, written) }
    : { from: blocks[0].foot, to: blocks[0].foot, insert: lineOf(key, written) };
  return [...removed, change].sort((a, b) => a.from - b.from);
};

/**
 * What two people did at the same moment can leave a line outside the block (one took the last value away while the other
 * added one), a second block, or two lines for one property. Whoever wrote such a line puts it right: `own` holds what
 * this person wrote last, by key. The other person's line stays as it is, so the two never undo each other.
 */
export const settleProperties = (text: string, own: ReadonlyMap<string, string>): TextChange[] => {
  const blocks: Block[] = [];
  const loose: Entry[] = [];
  for (let at = 0; at < text.length; ) {
    const block = blockAt(text, at);
    if (block) {
      blocks.push(block);
      at = block.to;
      continue;
    }
    const to = lineEnd(text, at);
    const pair = LINE_RE.exec(text.slice(at, to).replace(/\r?\n$/, ""));
    if (!pair || own.get(pair[1]!) !== pair[2]!.trim()) break;
    loose.push({ key: pair[1]!, raw: pair[2]!.trim(), from: at, to });
    at = to;
  }
  const isOwn = (entry: Entry) => own.get(entry.key) === entry.raw;
  const home = blocks[0];
  // A later block moves only when every line in it is from this person; otherwise the others' lines would move too.
  const moving = [...loose, ...blocks.slice(1).flatMap((block) => (block.entries.every(isOwn) ? block.entries : []))];
  const settled = new Set(
    blocks.flatMap((block, index) => (index > 0 && block.entries.every(isOwn) ? [] : block.entries.map(({ key }) => key))),
  );
  const arriving = new Map(moving.filter(({ key }) => !settled.has(key)).map((entry) => [entry.key, entry.raw]));
  const insert = [...arriving].map(([key, raw]) => lineOf(key, raw)).join("");
  const seen = new Set<string>();
  const lost = blocks.flatMap((block, index) =>
    index > 0 && block.entries.every(isOwn)
      ? [{ from: block.from, to: block.to, insert: "" }]
      : without(
          block,
          block.entries.filter((entry) => {
            const double = seen.has(entry.key);
            seen.add(entry.key);
            return double && isOwn(entry);
          }),
        ),
  );
  const changes = [...loose.map(({ from, to }) => ({ from, to, insert: "" })), ...lost];
  if (insert) changes.push(home ? { from: home.foot, to: home.foot, insert } : { from: 0, to: 0, insert: `${HEAD}${insert}${FOOT}` });
  return changes.sort((a, b) => a.from - b.from || a.to - b.to);
};

/** The text after changes that do not overlap. */
export const applyTextChanges = (text: string, changes: readonly TextChange[]): string => {
  let out = "";
  let at = 0;
  for (const { from, to, insert } of changes) {
    out += text.slice(at, from) + insert;
    at = to;
  }
  return out + text.slice(at);
};
