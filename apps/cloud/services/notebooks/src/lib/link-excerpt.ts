import { headingAnchor } from "@k2b/editor/markdown/lib/heading-anchors";
import { literalMarkdownLines } from "@k2b/editor/markdown/lib/markdown-context";
import { extractHeadingLines } from "./note-insights";
import { NOTE_TITLE_MAX_LENGTH, normalizeNoteTitle } from "./note-title";

/** The first two prose lines in a saved note or section. Never render HTML or execute blocks. */
export function linkExcerpt(title: string, markdown: string | null, anchor?: string) {
  const md = (markdown ?? "").replace(/\r\n?/g, "\n");
  const headings = extractHeadingLines(md);
  const ids = new Set<string>();
  const next = new Map<string, number>();
  const target = anchor
    ? headings.find((h) => {
        const base = headingAnchor(h.text);
        let id = base;
        let suffix = next.get(base) ?? 2;
        while (ids.has(id)) id = base + "-" + suffix++;
        next.set(base, suffix);
        ids.add(id);
        return id === anchor;
      })
    : undefined;
  if (anchor && !target) return null;
  const lines = md.split("\n");
  const literal = literalMarkdownLines(md);
  const byLine = new Map(headings.map((h) => [h.line, h]));
  const start = target?.line ?? 0;
  let section = target;
  const parts: string[] = [];
  for (let i = start; i < lines.length && parts.length < 2; i++) {
    if (literal.has(i)) continue;
    const line = lines[i]!.trim();
    // A quote is literal, so a ">" here opens a notice.
    if (!line || /^(?:```|~~~|:::|>|(?:-+|=+)$)/.test(line)) continue;
    const heading = byLine.get(i + 1);
    if (heading) {
      if (parts.length || (target && heading.level <= target.level)) break;
      if (!target) section = heading;
      continue;
    }
    const text = normalizeNoteTitle(line.slice(0, 800), "");
    if (text) parts.push(text);
  }
  return {
    title,
    section: section && (anchor || section.text !== title) ? Array.from(section.text).slice(0, NOTE_TITLE_MAX_LENGTH).join("") : null,
    text: parts.join(" "),
  };
}
