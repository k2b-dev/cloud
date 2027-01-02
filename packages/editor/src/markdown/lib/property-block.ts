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
 *
 * A property can hold several people, tags or links. Each of them is a line of its own with the same key, so two people
 * who add one at once keep both, and an undo takes back only one's own:
 *
 *     owner: user:0b0c8b1e-3f0e-4a8e-9a55-3c1d2e4f5a6b
 *     topics: #garden
 *     topics: #harvest
 *     related: note://abc123
 *     related: https://example.com/plan
 */
import { DATA_MAX_STRING_LENGTH, type NamedDataScalar, parseDataScalar } from "./data-scalar";
import { isTagName, normalizeTag } from "./tags";

export const PROPERTY_BLOCK_NAME = "_properties";
/** A key as a data block writes it. */
export const PROPERTY_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

const HEAD = `@${PROPERTY_BLOCK_NAME}\n:::data\n`;
const FOOT = ":::\n";
const HEAD_RE = /^@_properties[ \t]*\r?\n:::data[ \t]*\r?\n/;
const LINE_RE = /^([A-Za-z][A-Za-z0-9_-]*)[ \t]*:[ \t]*(.*)$/;
const ITEM_RE = /^\s{2}-\s+(.+)$/;
const ACCOUNT_OR_ADDRESS_RE = /^(?:user:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|note:\/\/[^\s,]+|https?:\/\/\S+)$/i;
/** An account, a tag, a note or a web address: what a property can hold several of. None of them has a space in it. */
const isMember = (word: string) => (word.startsWith("#") ? isTagName(normalizeTag(word)) : ACCOUNT_OR_ADDRESS_RE.test(word));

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

/** The single members of a value with several of them, such as `#garden, #harvest`. */
export const membersOf = (value: string): string[] =>
  value
    .split(/,\s+/)
    .map((member) => member.trim())
    .filter(Boolean);

/** A tag and an account have no upper and lower case; an address does. */
const plainMember = (member: string) => (member.includes("://") ? member : normalizeTag(member));
/** Whether two spellings mean one member, such as `#Garden` and `#garden`. */
export const sameMember = (a: string, b: string): boolean => plainMember(a) === plainMember(b);

const isMembers = (value: NamedDataScalar): value is string => {
  if (typeof value !== "string") return false;
  const members = membersOf(value);
  return members.length > 0 && members.every(isMember);
};
const scalarOf = (raw: string): NamedDataScalar => parseDataScalar(raw) ?? raw;

/**
 * The properties with a value, in the order of the text. A value that a data block could not read counts as it is written.
 * Further lines with a person, a tag or a link belong to the value of their key: `#garden, #harvest`.
 */
export const readProperties = (text: string): PropertyValue[] => {
  const values = new Map<string, NamedDataScalar>();
  for (const { entries } of blocksOf(text))
    for (const { key, raw } of entries) {
      if (raw === "") continue;
      const value = scalarOf(raw);
      const before = values.get(key);
      if (before === undefined) values.set(key, value);
      else if (isMembers(value)) {
        const known = membersOf(String(before));
        const more = membersOf(value).filter((member) => !known.some((other) => sameMember(other, member)));
        if (more.length > 0) values.set(key, [...known, ...more].join(", "));
      }
    }
  return [...values].map(([key, value]) => ({ key, value }));
};

/** The value as it stands behind its key, so that it reads back as the same value; "" for none. */
export const writtenValue = (value: NamedDataScalar | null): string => {
  if (value === null || value === "") return "";
  if (typeof value !== "string") return String(value);
  // A line break ends the line of a value, and a data block takes no longer text.
  const line = value.replace(/\s+/g, " ").trim().slice(0, DATA_MAX_STRING_LENGTH);
  return parseDataScalar(line) === line ? line : JSON.stringify(line);
};

/** What stands behind the first line of a key now; "" without a value. */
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

const entriesOf = (blocks: readonly Block[], key: string) => blocks.flatMap(({ entries }) => entries).filter((entry) => entry.key === key);

/** Takes members out of one line, and the line with its last one. Only their own signs go, so two people can do it at once. */
const withoutMembers = (text: string, entry: Entry, gone: readonly string[]): { all: boolean; changes: TextChange[] } => {
  const isGone = (member: string) => gone.some((other) => sameMember(other, member));
  const members = membersOf(String(scalarOf(entry.raw)));
  const left = members.filter((member) => !isGone(member));
  if (left.length === members.length) return { all: false, changes: [] };
  if (left.length === 0) return { all: true, changes: [] };
  const line = text.slice(entry.from, entry.to);
  const at = line.lastIndexOf(entry.raw);
  // A list below its key, or a text in quotes: the line is written anew.
  if (at < 0 || scalarOf(entry.raw) !== entry.raw)
    return { all: false, changes: [{ from: entry.from, to: entry.to, insert: lineOf(entry.key, left.join(", ")) }] };
  const pieces = entry.raw.split(/(,\s+)/);
  const changes: TextChange[] = [];
  let from = entry.from + at;
  let kept = false;
  for (let index = 0; index < pieces.length; index += 2) {
    const [piece, comma] = [pieces[index]!, pieces[index + 1] ?? ""];
    const before = index > 0 ? pieces[index - 1]!.length : 0;
    // The comma behind a member goes with it; behind the last one there is none, so the one before it goes.
    if (isGone(piece.trim())) {
      const last = pieces.slice(index + 2).every((other, offset) => offset % 2 === 1 || isGone(other.trim()));
      changes.push(
        last && kept
          ? { from: from - before, to: from + piece.length, insert: "" }
          : { from, to: from + piece.length + comma.length, insert: "" },
      );
    } else kept = true;
    from += piece.length + comma.length;
  }
  return { all: false, changes };
};

/** The members that stand behind a key now, as they are written. */
export const writtenMembers = (text: string, key: string): string[] =>
  entriesOf(blocksOf(text), key).flatMap(({ raw }) => membersOf(String(scalarOf(raw))));

export type MemberChange = {
  add?: readonly string[];
  remove?: readonly string[];
  /** Where a member that is added goes: behind this one, or to the front with null. Without it, to the end. */
  after?: string | null;
};

/** The place behind a member inside its line, where the line goes on with another one. */
const insideLine = (text: string, entry: Entry, after: string): number | null => {
  const pieces = entry.raw.split(/(,\s+)/);
  const index = pieces.findIndex((piece, at) => at % 2 === 0 && sameMember(piece.trim(), after));
  const at = text.slice(entry.from, entry.to).lastIndexOf(entry.raw);
  if (index < 0 || index === pieces.length - 1 || at < 0 || scalarOf(entry.raw) !== entry.raw) return null;
  return entry.from + at + pieces.slice(0, index + 1).join("").length;
};

/**
 * The changes that add people, tags or links to a property and take others out of it. Everything else stays as it is
 * written, so nobody takes back what another person adds at the same moment.
 */
export const changeMembers = (text: string, key: string, { add = [], remove = [], after }: MemberChange): TextChange[] => {
  const blocks = blocksOf(text);
  const entries = entriesOf(blocks, key);
  const stays = (member: string) =>
    !remove.some((other) => sameMember(other, member)) &&
    entries.some(({ raw }) => membersOf(String(scalarOf(raw))).some((other) => sameMember(other, member)));
  const added = add.filter((member, index) => !stays(member) && add.findIndex((other) => sameMember(other, member)) === index);
  const written = added.map((member) => lineOf(key, writtenValue(member))).join("");
  const gone = new Set<Entry>();
  const changes = entries.flatMap((entry) => {
    const { all, changes } = withoutMembers(text, entry, remove);
    if (all || entry.raw === "") gone.add(entry);
    return changes;
  });
  const last = entries.at(-1);
  if (written) {
    const before = after
      ? entries.find(({ raw }) => membersOf(String(scalarOf(raw))).some((other) => sameMember(other, after)))
      : undefined;
    const inside = after && before && !gone.has(before) ? insideLine(text, before, after) : null;
    // Right behind the others of this property. The line stays a line also when the one before it goes.
    const at = inside ?? (after === null ? entries[0]?.from : before?.to) ?? last?.to ?? blocks[0]?.foot;
    for (const { from, to } of gone) changes.push({ from, to, insert: "" });
    const insert = inside === null ? written : added.map((member) => `, ${member}`).join("");
    changes.push(at === undefined ? { from: 0, to: 0, insert: `${HEAD}${written}${FOOT}` } : { from: at, to: at, insert });
  } else if (gone.size > 0 && blocks.every((block) => block.entries.every((entry) => gone.has(entry))))
    return [{ from: 0, to: blocks.at(-1)!.to, insert: "" }];
  else
    for (const block of blocks)
      changes.push(
        ...without(
          block,
          block.entries.filter((entry) => gone.has(entry)),
        ),
      );
  return changes.sort((a, b) => a.from - b.from || a.to - b.to);
};

/** The changes that make a stored value the whole value of a property: one line, or a line for each of its members. */
export const setProperty = (text: string, key: string, value: NamedDataScalar | null): TextChange[] => {
  if (value === null || !isMembers(value)) return changeProperty(text, key, writtenValue(value));
  const members = membersOf(value);
  return changeMembers(text, key, {
    add: members,
    remove: writtenMembers(text, key).filter((member) => !members.some((other) => sameMember(other, member))),
  });
};

const PERSON_RE = /^user:[0-9a-f-]{36}$/i;

/** The text without the people in its properties, for a reader who may not see who is named there. */
export const withoutPeople = (text: string): string => {
  const people = readProperties(text).flatMap(({ key, value }) => {
    const remove = typeof value === "string" ? membersOf(value).filter((member) => PERSON_RE.test(member)) : [];
    return remove.length > 0 ? [{ key, remove }] : [];
  });
  return people.reduce((left, { key, remove }) => applyTextChanges(left, changeMembers(left, key, { remove })), text);
};
/** As `withoutPeople`, with spaces in place of each account, where the places in the text have to stay what they are. */
export const maskPeople = (text: string): string => {
  const end = propertyBlockEnd(text);
  return end === 0 ? text : text.slice(0, end).replace(/user:[0-9a-f-]{36}/gi, (person) => " ".repeat(person.length)) + text.slice(end);
};

/** What this person wrote last in each property: its one value, or the members they added (`changeMembers`). */
export type OwnProperties = ReadonlyMap<string, string | ReadonlySet<string>>;

/**
 * What two people did at the same moment can leave a line outside the block (one took the last value away while the other
 * added one), a second block, or two lines for one property. Whoever wrote such a line puts it right: `own` holds what
 * this person wrote last, by key. The other person's line stays as it is, so the two never undo each other.
 */
export const settleProperties = (text: string, own: OwnProperties): TextChange[] => {
  const wrote = (key: string, raw: string) => {
    const mine = own.get(key);
    return typeof mine === "string" ? mine === raw : (mine?.has(raw) ?? false);
  };
  /** What there is once: a property, or a member of one that holds several. */
  const nameOf = ({ key, raw }: Entry) => (typeof own.get(key) === "object" ? `${key}: ${plainMember(raw)}` : key);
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
    if (!pair || !wrote(pair[1]!, pair[2]!.trim())) break;
    loose.push({ key: pair[1]!, raw: pair[2]!.trim(), from: at, to });
    at = to;
  }
  const isOwn = (entry: Entry) => wrote(entry.key, entry.raw);
  const home = blocks[0];
  // A later block moves only when every line in it is from this person; otherwise the others' lines would move too.
  const moving = [...loose, ...blocks.slice(1).flatMap((block) => (block.entries.every(isOwn) ? block.entries : []))];
  const settled = new Set(blocks.flatMap((block, index) => (index > 0 && block.entries.every(isOwn) ? [] : block.entries.map(nameOf))));
  const arriving = new Map(moving.filter((entry) => !settled.has(nameOf(entry))).map((entry) => [nameOf(entry), entry]));
  const insert = [...arriving.values()].map(({ key, raw }) => lineOf(key, raw)).join("");
  const seen = new Set<string>();
  const lost = blocks.flatMap((block, index) =>
    index > 0 && block.entries.every(isOwn)
      ? [{ from: block.from, to: block.to, insert: "" }]
      : without(
          block,
          block.entries.filter((entry) => {
            const double = seen.has(nameOf(entry));
            seen.add(nameOf(entry));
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
