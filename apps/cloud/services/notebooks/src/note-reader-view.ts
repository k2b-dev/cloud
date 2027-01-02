import type { BlockView } from "@k2b/cloud/blocks";
import { noteBody } from "@k2b/editor/markdown/lib/property-block";
import { dates } from "@k2b/stdlib";
import { notebookCapabilityMessages } from "./capability-messages";
import { extractHeadingLines } from "./lib/note-insights";

/** What a note preview shows at most; the note itself stays one click away. */
export const NOTE_PREVIEW_LIMITS = Object.freeze({ outline: 12, tags: 12, properties: 12, excerptLines: 24, excerptChars: 1_500 });

export type NoteReaderViewSource = {
  title: string;
  notebook: string;
  updatedAt: string;
  tags: readonly string[];
  /** The note's properties with a value. */
  properties?: readonly { name: string; text: string }[];
  markdown: string;
  locale?: string;
  timeZone: string;
};

/**
 * The opening of a note as Markdown: without its title heading and without fenced or directive blocks (queries,
 * charts, data, code), which only the editor draws. Cut at a line, so no list or table is split in the middle of a row.
 */
const excerpt = (markdown: string, title: string): string => {
  const lines: string[] = [];
  let length = 0;
  let fence: string | null = null;
  let directives = 0;
  for (const line of noteBody(markdown).replace(/\r\n?/g, "\n").split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence)) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (/^\s*:::\s*$/.test(line)) {
      directives = Math.max(0, directives - 1);
      continue;
    }
    if (/^\s*:::/.test(line)) {
      directives++;
      continue;
    }
    if (directives) continue;
    if (!lines.length && !line.trim()) continue;
    if (!lines.length && /^#\s+/.test(line) && line.replace(/^#\s+/, "").trim() === title.trim()) continue;
    // One very long first paragraph still shows its beginning.
    if (!lines.length && line.length > NOTE_PREVIEW_LIMITS.excerptChars) return `${line.slice(0, NOTE_PREVIEW_LIMITS.excerptChars - 1)}…`;
    if (lines.length >= NOTE_PREVIEW_LIMITS.excerptLines || length + line.length > NOTE_PREVIEW_LIMITS.excerptChars) break;
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join("\n").trim();
};

/** Words as Markdown that shows them as they are. */
const asMarkdown = (words: string): string => words.replace(/[\\`*_~[\]<>&#^$=|]|^(?=[-+])|(?<=^\d+)(?=[.)])/g, "\\$&");

/** A note preview for the search and other capability readers: where it lives, its outline, and how it begins. */
export const noteReaderView = (source: NoteReaderViewSource): BlockView => {
  const { t } = notebookCapabilityMessages.resolve(source.locale ? [source.locale] : []);
  // The title heading is the note's name, already in the preview's head.
  const outline = extractHeadingLines(source.markdown, { minDepth: 2, maxDepth: 3 }).slice(0, NOTE_PREVIEW_LIMITS.outline);
  const tags = source.tags.slice(0, NOTE_PREVIEW_LIMITS.tags);
  const opening = excerpt(source.markdown, source.title);
  return {
    version: 1,
    blocks: [
      {
        kind: "Detail",
        title: t.note,
        items: [
          { label: t.notebook, value: source.notebook.slice(0, 500) },
          {
            label: t.previewModified,
            value: dates.formatDate(source.updatedAt, { locale: source.locale, timeZone: source.timeZone, style: "numeric" }),
          },
          ...(source.properties ?? [])
            .slice(0, NOTE_PREVIEW_LIMITS.properties)
            .map(({ name, text }) => ({ label: name, value: text.slice(0, 500) })),
          ...(tags.length ? [{ label: t.previewTags, value: tags.map((tag) => `#${tag}`).join(" ") }] : []),
        ],
      },
      // One heading is no outline; two or more show how the note is built.
      ...(outline.length > 1
        ? [
            {
              kind: "Section" as const,
              title: t.previewOutline,
              children: [
                {
                  kind: "Text" as const,
                  format: "markdown" as const,
                  text: outline.map((heading) => `${heading.level === 3 ? "  " : ""}- ${asMarkdown(heading.text)}`).join("\n"),
                },
              ],
            },
          ]
        : []),
      ...(opening ? [{ kind: "Text" as const, format: "markdown" as const, text: opening }] : []),
    ],
  };
};
