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

/** The line of a property that begins here, with the items of a list below it. */
const entryAt = (text: string, from: number): Entry | null => {
  const line = (at: number) => text.slice(at, lineEnd(text, at)).replace(/\r?\n$/, "");
  const pair = LINE_RE.exec(line(from));
  if (!pair) return null;
  const entry = { key: pair[1]!, raw: pair[2]!.trim(), from, to: lineEnd(text, from) };
  for (let item = ITEM_RE.exec(line(entry.to)); item; item = ITEM_RE.exec(line(entry.to))) {
    entry.raw = entry.raw ? `${entry.raw}, ${item[1]!.trim()}` : item[1]!.trim();
    entry.to = lineEnd(text, entry.to);
  }
  return entry;
};

const blockAt = (text: string, from: number): Block | null => {
  if (!text.startsWith("@_", from)) return null;
  const headEnd = lineEnd(text, lineEnd(text, from));
  const head = HEAD_RE.exec(text.slice(from, headEnd));
  if (!head) return null;
  const entries: Entry[] = [];
  for (let at = headEnd; at < text.length; ) {
    const to = lineEnd(text, at);
    if (text.slice(at, to).trim() === ":::") return { from, foot: at, to, entries };
    const entry = entryAt(text, at);
    if (entry) entries.push(entry);
    at = entry?.to ?? to;
  }
  // Without its end it is no block, and the text stays readable as it is.
  return null;
};

const blocksOf = (text: string, from = 0): Block[] => {
  const blocks: Block[] = [];
  for (let block = blockAt(text, from); block; block = blockAt(text, block.to)) blocks.push(block);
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
/** The lines of a property exactly as they are written. */
const linesOf = (text: string, { from, to }: Entry) => {
  const lines = text.slice(from, to);
  return lines.endsWith("\n") ? lines : `${lines}\n`;
};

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

/** As `changeProperty`, with the lines that the property had in `before` and at the place where they stood. */
const restoreProperty = (text: string, key: string, before: string): TextChange[] => {
  const was = blocksOf(before).flatMap(({ entries }) => entries);
  const index = was.findIndex((entry) => entry.key === key);
  if (index < 0) return changeProperty(text, key, "");
  const insert = linesOf(before, was[index]!);
  const blocks = blocksOf(text);
  if (!blocks[0]) return [{ from: 0, to: 0, insert: `${HEAD}${insert}${FOOT}` }];
  const now = firstEntries(blocks);
  const entry = now.get(key);
  if (entry) return [{ from: entry.from, to: entry.to, insert }];
  const above = was.slice(0, index).findLast((other) => now.has(other.key));
  const below = was.slice(index).find((other) => now.has(other.key));
  const at = above ? now.get(above.key)!.to : below ? now.get(below.key)!.from : blocks[0].foot;
  return [{ from: at, to: at, insert }];
};

/** What takes changes back from the text that they left behind. */
const inverse = (text: string, changes: readonly TextChange[]): TextChange[] => {
  let moved = 0;
  return changes.map(({ from, to, insert }) => {
    const back = { from: from + moved, to: from + moved + insert.length, insert: text.slice(from, to) };
    moved += insert.length - (to - from);
    return back;
  });
};

/**
 * The way back and forth over a change of one property (`changeProperty`). Both give null once somebody else has given
 * the property another value. The text comes out letter for letter as it was; where another property has changed since,
 * the lines of this one go back to their place among the others.
 */
export const propertyStep = (text: string, key: string, changes: readonly TextChange[]) => {
  const top = (given: string) => given.slice(0, propertyBlockEnd(given));
  const [before, after] = [top(text), top(applyTextChanges(text, changes))];
  const back = inverse(text, changes);
  const turn = (from: string, to: string, exact: readonly TextChange[]) => (now: string) => {
    if (writtenProperty(now, key) !== writtenProperty(from, key)) return null;
    return top(now) === from ? exact : restoreProperty(now, key, to);
  };
  return { undo: turn(after, before, back), redo: turn(before, after, changes) };
};

/** The end of the block that begins here below other text, and of those that follow it at once; 0 where none begins. */
export const strayPropertiesEnd = (text: string, at: number): number =>
  at > 0 && at >= propertyBlockEnd(text) ? (blocksOf(text, at).at(-1)?.to ?? 0) : 0;

/**
 * Brings the block that begins at `at` back to the top, above the letters that came before it, which stay as they are.
 * What the top holds already counts.
 */
export const raiseProperties = (text: string, at: number): TextChange[] => {
  const to = strayPropertiesEnd(text, at);
  const home = blocksOf(text);
  if (to === 0) return [];
  const known = firstEntries(home);
  const arriving = [...firstEntries(blocksOf(text, at)).values()].filter(({ key }) => !known.has(key));
  const insert = home[0] ? arriving.map((entry) => linesOf(text, entry)).join("") : text.slice(at, to);
  const place = home[0]?.foot ?? 0;
  return [...(insert ? [{ from: place, to: place, insert }] : []), { from: at, to, insert: "" }];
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
    const entry = entryAt(text, at);
    if (!entry || own.get(entry.key) !== entry.raw) break;
    loose.push(entry);
    at = entry.to;
  }
  const isOwn = (entry: Entry) => own.get(entry.key) === entry.raw;
  const home = blocks[0];
  // A later block moves only when every line in it is from this person; otherwise the others' lines would move too.
  const moving = [...loose, ...blocks.slice(1).flatMap((block) => (block.entries.every(isOwn) ? block.entries : []))];
  const settled = new Set(
    blocks.flatMap((block, index) => (index > 0 && block.entries.every(isOwn) ? [] : block.entries.map(({ key }) => key))),
  );
  const arriving = new Map(moving.filter(({ key }) => !settled.has(key)).map((entry) => [entry.key, linesOf(text, entry)]));
  const insert = [...arriving.values()].join("");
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
