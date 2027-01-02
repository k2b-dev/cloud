import { noteBody, propertyBlockEnd } from "@k2b/editor/markdown/lib/property-block";

export const NOTE_TITLE_MAX_LENGTH = 200;
export const UNTITLED_NOTE_TITLE = "Untitled";

type Fence = {
  marker: "`" | "~";
  length: number;
};

const decodeEntity = (entity: string): string => {
  const named: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    quot: '"',
  };
  const body = entity.slice(1, -1);
  if (body in named) return named[body]!;
  if (!body.startsWith("#")) return entity;
  const point = /^#x/i.test(body) ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
  if (Number.isInteger(point) && point >= 0 && point <= 0x10ffff) return String.fromCodePoint(point);
  return entity;
};

/** One line of Markdown without its marks. */
export const toPlainText = (value: string): string => {
  let text = value.trim();
  text = text.replace(/^\s{0,3}(?:>\s*|[-+*]\s+|\d+[.)]\s+)/, "");
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/<[^>]+>/g, "");
  text = text.replace(/(`+)(.*?)\1/g, "$2");
  text = text.replace(/~~([^~]+)~~/g, "$1");
  text = text.replace(/(\*\*|__)(.*?)\1/g, "$2");
  text = text.replace(/([*_])([^*_]+)\1/g, "$2");
  text = text.replace(/\\([\\`*_[\]{}()#+.!~-])/g, "$1");
  text = text.replace(/&(?:#\d+|#x[\da-f]+|amp|apos|gt|lt|quot);/gi, decodeEntity);
  return text.replace(/\s+/g, " ").trim();
};

export const normalizeNoteTitle = (value: string, fallback = UNTITLED_NOTE_TITLE): string => {
  const normalized = toPlainText(value);
  if (!normalized) return fallback;
  return Array.from(normalized).slice(0, NOTE_TITLE_MAX_LENGTH).join("");
};

const fenceForLine = (line: string): Fence | null => {
  const match = line.match(/^\s{0,3}(`{3,}|~{3,})/);
  if (!match?.[1]) return null;
  return {
    marker: match[1][0] as Fence["marker"],
    length: match[1].length,
  };
};

const closesFence = (line: string, fence: Fence): boolean => {
  const marker = fence.marker === "`" ? "`" : "~";
  return new RegExp(`^\\s{0,3}${marker}{${fence.length},}\\s*$`).test(line);
};

/** `line` is the line that holds the title, counted from 0 behind the properties; of a heading with `===` below it the upper one. */
type TitleCandidate = { text: string; heading: boolean; line: number };

const findNoteTitleCandidate = (markdown: string | null | undefined): TitleCandidate | null => {
  const lines = noteBody(markdown ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  let fence: Fence | null = null;
  let fallback: TitleCandidate | null = null;
  let previousContentLine: string | null = null;

  for (const [index, line] of lines.entries()) {
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }

    const openingFence = fenceForLine(line);
    if (openingFence) {
      fence = openingFence;
      previousContentLine = null;
      continue;
    }

    const atxHeading = line.match(/^\s{0,3}#(?:[\t ]+|$)(.*)$/);
    if (atxHeading) {
      const heading = atxHeading[1]?.replace(/[\t ]+#+[\t ]*$/, "") ?? "";
      if (normalizeNoteTitle(heading, "")) return { text: heading, heading: true, line: index };
      previousContentLine = null;
      continue;
    }

    if (/^\s{0,3}=+\s*$/.test(line) && previousContentLine !== null) {
      if (normalizeNoteTitle(previousContentLine, "")) return { text: previousContentLine, heading: true, line: index - 1 };
      previousContentLine = null;
      continue;
    }

    const trimmed = line.trim();
    const isRule = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line);
    if (trimmed && !isRule && !/^\s{0,3}-+\s*$/.test(line) && normalizeNoteTitle(line, "")) {
      fallback ??= { text: line, heading: false, line: index };
      previousContentLine = line;
    } else {
      previousContentLine = null;
    }
  }

  return fallback;
};

export const hasUsableNoteTitle = (markdown: string | null | undefined): boolean => {
  const candidate = findNoteTitleCandidate(markdown);
  return candidate !== null && normalizeNoteTitle(candidate.text, "").length > 0;
};

/** True when the title comes from a level-1 heading rather than the first content line. */
export const hasNoteTitleHeading = (markdown: string | null | undefined): boolean => findNoteTitleCandidate(markdown)?.heading ?? false;

export const deriveNoteTitle = (markdown: string | null | undefined): string =>
  normalizeNoteTitle(findNoteTitleCandidate(markdown)?.text ?? "");

export const createInitialNoteMarkdown = (title: string, content = ""): string => {
  const start = propertyBlockEnd(content);
  const heading = `${content.slice(0, start)}# ${normalizeNoteTitle(title)}\n`;
  return content.length > start ? `${heading}\n${content.slice(start)}` : heading;
};

/** A title as it stands behind `# `, so that `deriveNoteTitle` gives the same words back. */
const writtenTitle = (title: string): string => {
  const plain = Array.from(title.replace(/\s+/g, " ").trim()).slice(0, NOTE_TITLE_MAX_LENGTH).join("");
  const marked = plain.replace(/[\\`*_[\]{}()#+.!~-]/g, "\\$&");
  return [plain, marked].find((text) => deriveNoteTitle(`# ${text}`) === plain) ?? plain;
};

/** The same text with another title. Without a heading that holds it, the note gets one, and its words stay. */
export const retitled = (content: string, title: string): string => {
  const written = writtenTitle(title);
  if (!written) return content;
  const candidate = findNoteTitleCandidate(content);
  if (!candidate?.heading) return withNoteTitle(content, written);
  const start = propertyBlockEnd(content);
  const lines = content.slice(start).split("\n");
  const before = lines[candidate.line]!;
  const mark = /^\s{0,3}#[\t ]*/.exec(before) ? "# " : "";
  lines[candidate.line] = `${mark}${written}${before.endsWith("\r") ? "\r" : ""}`;
  return content.slice(0, start) + lines.join("\n");
};

/** A text without a title gets one. The properties of the note stay above it. */
export const withNoteTitle = (content: string, title: string): string => {
  const start = propertyBlockEnd(content);
  return `${content.slice(0, start)}# ${title}\n\n${content.slice(start)}`;
};
