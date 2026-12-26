/**
 * Pure markdown-derived note insights shared by SSR, API route-state loading,
 * and editor/detail islands.
 */
import { literalMarkdownLines } from "@k2b/editor/markdown/lib/markdown-context";
import { normalizeNoteTitle } from "./note-title";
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

const HEADING_LINE_REGEX = /^(#{1,6})\s+(.+?)\s*$/;
const INLINE_MARKUP_REGEX = /[*_`~]/g;

export type HeadingLine = TocItem & { line: number };

/** One-based source lines; literal blocks and duplicate ids follow the TOC rules. */
export const extractHeadingLines = (md: string | null, options: { minDepth?: number; maxDepth?: number } = {}): HeadingLine[] => {
  if (!md || !/^#{1,6}\s/m.test(md)) return [];
  const items: HeadingLine[] = [];
  const seen = new Map<string, number>();
  const minDepth = options.minDepth ?? 1;
  const maxDepth = options.maxDepth ?? 6;
  const literalLines = literalMarkdownLines(md);
  for (const [index, line] of md.split("\n").entries()) {
    if (literalLines.has(index)) continue;
    const match = line.match(HEADING_LINE_REGEX);
    if (!match) continue;
    const level = match[1]!.length;
    if (level < minDepth || level > maxDepth) continue;
    const text = match[2]!.replace(INLINE_MARKUP_REGEX, "");
    const baseSlug = slugify(text) || "section";
    const n = seen.get(baseSlug) ?? 0;
    seen.set(baseSlug, n + 1);
    const id = n === 0 ? baseSlug : `${baseSlug}-${n}`;
    items.push({ level, text, id, line: index + 1 });
  }
  return items;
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

const TASK_REGEX = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\](?:[ \t]+(.*))?$/;
const FENCE_REGEX = /^[ \t]*(?:[-*+][ \t]+)?(`{3,}|~{3,})/;

/** The lines of a note, empty where they belong to a fenced code block: what stands there is an example, no task, link or file. */
const linesWithoutCode = (md: string): string[] => {
  let fence: string | null = null;
  return md
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const mark = line.match(FENCE_REGEX)?.[1];
      if (!mark) return fence === null ? line : "";
      if (fence === null) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      return "";
    });
};
export const withoutCode = (md: string | null): string => linesWithoutCode(md ?? "").join("\n");

/** Every task of the note in its order. A line inside a code block is no task: the text draws no box there. */
export const extractTasks = (md: string | null): NoteTask[] => {
  if (!md || !/\[[ xX]\]/.test(md)) return [];
  return linesWithoutCode(md).flatMap((line, index) => {
    const task = line.match(TASK_REGEX);
    return task ? { line: index + 1, text: normalizeNoteTitle(task[2] ?? "", ""), done: task[1] !== " " } : [];
  });
};

/** The text draws its own contents (`:::toc`). The parser that draws them decides: an example in a code block draws none. */
export const hasOwnContents = (md: string | null): boolean => parseNotebookTocBlocks(md).blocks.length > 0;

/** Words of the text: Markdown marks such as "#", "-" or "|" between spaces are no words. */
export const countWords = (md: string | null): number => (md ?? "").split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;

/**
 * An outline entry with what stands directly under its heading, up to the next heading of any level: its tasks, and a
 * short fingerprint of its text, so two versions of a note can say which sections changed without sending the text.
 */
export type OutlineItem = TocItem & { tasks: TaskProgress; digest: string };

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
export const outlineSections = (
  md: string | null,
  headings: readonly HeadingLine[],
  tasks: readonly NoteTask[] = extractTasks(md),
): OutlineItem[] => {
  const lines = (md ?? "").split("\n");
  return headings.map(({ line, ...item }, index) => {
    const end = headings[index + 1]?.line ?? lines.length + 1;
    const own = tasks.filter((task) => task.line > line && task.line < end);
    return {
      ...item,
      tasks: { done: own.filter((task) => task.done).length, total: own.length },
      digest: digestOf(
        lines
          .slice(line, end - 1)
          .join("\n")
          .trim(),
      ),
    };
  });
};

/** The outline of a note with each section's tasks and digest; the contents under the title show it. */
export const extractOutline = (md: string | null): OutlineItem[] => outlineSections(md, extractHeadingLines(md));
