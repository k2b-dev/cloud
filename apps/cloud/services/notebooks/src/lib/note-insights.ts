/**
 * Pure markdown-derived note insights shared by SSR, API route-state loading,
 * and editor/detail islands.
 */
import { frontMatterLength } from "@k2b/editor/markdown/lib/ligatures";
import { literalMarkdownLines } from "@k2b/editor/markdown/lib/markdown-context";
import { hideProperties, noteBody, propertyBlockEnd } from "@k2b/editor/markdown/lib/property-block";
import { readHeading } from "./heading-text";
import { parseNotebookTocBlocks } from "./query-blocks";

export type TocItem = {
  level: number;
  text: string;
  id: string;
};

const slugify = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 64);

const HEADING_LINE = /^ {0,3}#{1,6}[ \t]/;
/** The line under a heading that has no "#". */
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const ANY_HEADING = new RegExp(`${HEADING_LINE.source}|${UNDERLINE.source}`, "m");
const DEFINITION = /^ {0,3}\[[^\]]+\]:/;

export type HeadingLine = TocItem & { line: number };

/** One-based source lines; literal blocks and duplicate ids follow the TOC rules. The text is that of the drawn heading. */
export const extractHeadingLines = (source: string | null, options: { minDepth?: number; maxDepth?: number } = {}): HeadingLine[] => {
  if (!source || !ANY_HEADING.test(source)) return [];
  const md = hideProperties(source);
  const items: HeadingLine[] = [];
  const seen = new Map<string, number>();
  const minDepth = options.minDepth ?? 1;
  const maxDepth = options.maxDepth ?? 6;
  const literalLines = literalMarkdownLines(md);
  const lines = md.split("\n").map((line) => line.replace(/\r$/, ""));
  const definitions = lines.filter((line, index) => DEFINITION.test(line) && !literalLines.has(index)).join("\n");
  /** The fence that ends a front matter underlines no heading. */
  const body = md.slice(0, frontMatterLength(md)).split("\n").length - 1;
  /** The first line that can belong to the paragraph above an underline. */
  let from = body;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const marked = HEADING_LINE.test(line);
    if (literalLines.has(index) || !line.trim()) from = Math.max(body, index + 1);
    else if (marked || (index > from && UNDERLINE.test(line))) {
      const heading = readHeading(lines.slice(marked ? index : from, index + 1).join("\n"), definitions);
      from = Math.max(body, index + 1);
      if (!heading?.text || heading.level < minDepth || heading.level > maxDepth) continue;
      const baseSlug = slugify(heading.text) || "section";
      const n = seen.get(baseSlug) ?? 0;
      seen.set(baseSlug, n + 1);
      const id = n === 0 ? baseSlug : `${baseSlug}-${n}`;
      items.push({ level: heading.level, text: heading.text, id, line: index + 2 - heading.lines });
    }
  }
  return namedApart(items);
};

/**
 * Two headings may get the same name: "Day", "Day" and "Day 1" are day, day-1 and day-1. The first one keeps it, as every
 * search for the name finds that one, and the other counts on to a name that no heading has.
 */
const namedApart = (items: HeadingLine[]): HeadingLine[] => {
  const names = new Set(items.map(({ id }) => id));
  if (names.size === items.length) return items;
  const given = new Set<string>();
  return items.map((item) => {
    let { id } = item;
    if (given.has(id)) {
      for (let count = 1; names.has(id); count++) id = `${item.id}-${count}`;
      names.add(id);
    }
    given.add(id);
    return { ...item, id };
  });
};

/**
 * How many lines the note's title takes, 0 without one. The title is the first line, if it is a heading of the highest
 * level: "# Title", or "Title" with "===" under it. The editor, its preview, the contents and Book all follow this.
 */
export const titleLines = (first: string, second = ""): 0 | 1 | 2 => {
  if (/^ {0,3}#[ \t]/.test(first)) return 1;
  return /^ {0,3}=+[ \t]*\r?$/.test(second) && extractHeadingLines(`${first}\n${second}`)[0]?.line === 1 ? 2 : 0;
};

/** The one-based line on which the note's own text begins: 1, or the one below its properties. */
export const firstTextLine = (md: string | null): number => (md ?? "").slice(0, propertyBlockEnd(md ?? "")).split("\n").length;

export const isTitled = (md: string | null): boolean => {
  const [first, second] = noteBody(md ?? "").split("\n", 2);
  return titleLines(first!, second) > 0;
};

export const extractTocFromMarkdown = (md: string | null, options: { minDepth?: number; maxDepth?: number } = {}): TocItem[] =>
  extractHeadingLines(md, options).map(({ line: _line, ...item }) => item);

/** The last heading at or above a one-based source line; null before the first heading. */
export const headingAtLine = (headings: readonly HeadingLine[], line: number): HeadingLine | null => {
  let active: HeadingLine | null = null;
  for (const heading of headings) {
    if (heading.line > line) break;
    active = heading;
  }
  return active;
};

export const injectHeadingIds = (html: string, items: TocItem[]): string => {
  if (items.length === 0) return html;
  let i = 0;
  return html.replace(/<h([1-6])(\s[^>]*)?>/g, (full, level, attrs) => {
    if (i >= items.length) return full;
    const item = items[i++]!;
    if (item.level !== Number(level)) return full;
    return `<h${level} id="${item.id}"${attrs ?? ""}>`;
  });
};

export type TaskProgress = {
  done: number;
  total: number;
};

/** A task of a note: its one-based source line, its words without markup, and whether it is done. */
export type NoteTask = { line: number; text: string; done: boolean };

/** What a text shows: notes and files by their short ids, each once and in the order of the text, and every task. */
export type NoteParts = { links: string[]; files: string[]; tasks: NoteTask[] };

/** The most linked notes the line under the title looks up, from the start of the text. */
export const LINKED_NOTES_MAX = 500;

/** The text draws its own contents (`:::toc`). The parser that draws them decides: an example in a code block draws none. */
export const hasOwnContents = (md: string | null): boolean => parseNotebookTocBlocks(md).blocks.length > 0;

/** Words of the text: Markdown marks such as "#", "-" or "|" between spaces are no words. */
export const countWords = (md: string | null): number =>
  noteBody(md ?? "")
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;

/**
 * An outline entry with what stands directly under its heading, up to the next heading of any level: its tasks, and a
 * short fingerprint of its text, so two versions of a note can say which sections changed without sending the text.
 */
export type OutlineItem = TocItem & {
  tasks: TaskProgress;
  digest: string;
  /** This heading is the note's title. */
  title?: boolean;
};

/** FNV-1a over the text, in base 36: equal sections have equal digests; a change almost always changes it. */
const digestOf = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
};

/** The headings of `md` (from `extractHeadingLines`) with the tasks and the digest of the text directly under each. */
export const outlineSections = (md: string | null, headings: readonly HeadingLine[], tasks: readonly NoteTask[]): OutlineItem[] => {
  const lines = (md ?? "").split("\n");
  const titleLine = isTitled(md) ? firstTextLine(md) : 0;
  return headings.map(({ line, ...item }, index) => {
    const end = headings[index + 1]?.line ?? lines.length + 1;
    const own = tasks.filter((task) => task.line > line && task.line < end);
    const section = {
      ...item,
      tasks: { done: own.filter((task) => task.done).length, total: own.length },
      digest: digestOf(
        lines
          .slice(line, end - 1)
          .join("\n")
          .trim(),
      ),
    };
    return line === titleLine ? { ...section, title: true } : section;
  });
};
