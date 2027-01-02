import { extractHeadingLines, headingAtLine, isTitled } from "./note-insights";

/** Headings a row names; further ones are counted. */
const NAMED = 3;

/** Where a version differs from the one before it. */
export type VersionChanges = {
  /** The note's title has other words. */
  title: boolean;
  /** The text before the first heading below the title. */
  start: boolean;
  /** The first headings under which something changed, as the note shows them. */
  headings: string[];
  /** All of them. */
  total: number;
};

type Section = { key: string; name: string; text: string };

/** The note cut at its headings: its title, the text before the first other heading, and what stands under each. */
const sectionsOf = (md: string) => {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const all = extractHeadingLines(md);
  const title = isTitled(md) && all[0]?.line === 1 ? all[0] : undefined;
  const headings = title ? all.slice(1) : all;
  const until = (index: number) => (headings[index]?.line ?? lines.length + 1) - 1;
  const text = (from: number, to: number) => lines.slice(from, to).join("\n").trim();
  const seen = new Map<string, number>();
  const sections = headings.map((heading, index): Section => {
    // Two headings of the same name are two places.
    const nth = seen.get(heading.text) ?? 0;
    seen.set(heading.text, nth + 1);
    return { key: `${nth} ${heading.text}`, name: heading.text, text: text(heading.line, until(index + 1)) };
  });
  return { title: title?.text ?? "", start: text(title ? 1 : 0, until(0)), sections };
};

/** What changed from one text of the note to the next, by the headings it changed under. Null for the same text. */
export const versionChanges = (before: string, after: string): VersionChanges | null => {
  if (before === after) return null;
  const old = sectionsOf(before);
  const now = sectionsOf(after);
  const known = new Map(old.sections.map((section) => [section.key, section]));
  const gone = new Map(known);
  for (const { key } of now.sections) gone.delete(key);
  const names: string[] = [];
  for (const section of now.sections) {
    const was = known.get(section.key);
    if (was?.text === section.text) continue;
    names.push(section.name);
    // A heading with new words above the same text is one change, not a new place and a lost one.
    if (!was) {
      const renamed = [...gone.values()].find(({ text }) => text === section.text);
      if (renamed) gone.delete(renamed.key);
    }
  }
  for (const { name } of gone.values()) names.push(name);
  const title = old.title !== now.title;
  const start = old.start !== now.start;
  if (!title && !start && names.length === 0) {
    // Only the order or the empty space changed: the place of the first line that differs says where.
    const [a, b] = [before.split("\n"), after.split("\n")];
    const line = b.findIndex((text, index) => text !== a[index]);
    const heading = headingAtLine(extractHeadingLines(after), line < 0 ? b.length : line + 1);
    if (heading && !(isTitled(after) && heading.line === 1)) names.push(heading.text);
    else return { title, start: true, headings: [], total: 0 };
  }
  const places = [...new Set(names)];
  return { title, start, headings: places.slice(0, NAMED), total: places.length };
};
