import { type AiMessageQuote, aiQuoteModelText } from "./quote-markers";
import { aiResourceMarker } from "./resource-markers";
import type { AiDraftContentPart, AiDraftUpload } from "./types";

/** A file of a Project in a draft or a queued message stored before Projects went away. Nothing writes this part any more. */
type FormerProjectFilePart = { type: "project-file"; path: string; inline?: boolean };
export type StoredAiDraftContentPart = AiDraftContentPart | FormerProjectFilePart;

export const hasFormerProjectFile = (content: readonly StoredAiDraftContentPart[]): boolean =>
  content.some((part) => part.type === "project-file");

/** Whether `text` still names a file of a former Project that `content` holds, by its path or by its file name. */
export const namesFormerProjectFile = (content: readonly StoredAiDraftContentPart[], text: string): boolean =>
  content.some((part) => part.type === "project-file" && text.includes(part.path.split("/").at(-1) || part.path));

/** Stored content as it is used today: the file of a former Project is gone, its path stays as words of the person. */
export const readAiDraftContent = (content: readonly StoredAiDraftContentPart[]): AiDraftContentPart[] => {
  const read: AiDraftContentPart[] = [];
  for (const part of content) {
    const last = read.at(-1);
    if (part.type !== "project-file") {
      // The words behind the path belong to the same text: every part of its own would start a new line in the queue.
      if (part.type === "text" && last?.type === "text" && hasFormerProjectFile(content)) last.text += part.text;
      else read.push({ ...part });
      continue;
    }
    const text = part.inline || !read.length ? part.path : `\n${part.path}`;
    if (last?.type === "text") last.text += text;
    else read.push({ type: "text", text });
  }
  return read;
};

/** The files of the draft that `content` names, each once. */
export const aiDraftUploads = (content: readonly AiDraftContentPart[]): AiDraftUpload[] => [
  ...new Map(content.flatMap((part) => (part.type === "upload" ? [[part.id, aiDraftUpload(part)] as const] : []))).values(),
];
export const aiDraftUpload = ({ id, name, mediaType, size }: AiDraftUpload): AiDraftUpload => ({ id, name, mediaType, size });

/** How a message names a file of the draft until it is in the chat. The ID tells two files with one name apart. */
export const aiUploadPath = (file: Pick<AiDraftUpload, "id" | "name">): string => `/${file.id}/${file.name}`;

/** Whether the part stands between the words. A file of the draft never does. */
const isInline = (part: AiDraftContentPart): boolean => (part.type === "resource" || part.type === "file") && Boolean(part.inline);

export const aiDraftPartLabel = (part: AiDraftContentPart): string =>
  part.type === "text" || part.type === "quote"
    ? part.text
    : part.type === "upload"
      ? part.name
      : part.type === "resource"
        ? (part.title ?? part.ref.id)
        : part.path.split("/").at(-1) || part.path;

export const aiDraftText = (content: readonly AiDraftContentPart[]) =>
  content.map((part) => (part.type === "text" || isInline(part) ? aiDraftPartLabel(part) : "")).join("");

/** Queue text edits preserve untouched inline identities and ordinary attachments. */
export function editAiDraftText(content: readonly AiDraftContentPart[], text: string): AiDraftContentPart[] {
  const before = aiDraftText(content);
  let start = 0,
    oldEnd = before.length,
    newEnd = text.length;
  while (start < oldEnd && start < newEnd && before[start] === text[start]) start++;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === text[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  let position = 0;
  const retained = content.flatMap((part) => {
    if (part.type === "text") {
      position += part.text.length;
      return [];
    }
    if (!isInline(part)) return [];
    const from = position;
    position += aiDraftPartLabel(part).length;
    if (position <= start) return [{ from, end: position, part }];
    if (from >= oldEnd) return [{ from: from + newEnd - oldEnd, end: position + newEnd - oldEnd, part }];
    return [];
  });
  const result: AiDraftContentPart[] = [];
  let offset = 0;
  for (const item of retained) {
    if (item.from > offset) result.push({ type: "text", text: text.slice(offset, item.from) });
    result.push(item.part);
    offset = item.end;
  }
  if (offset < text.length) result.push({ type: "text", text: text.slice(offset) });
  result.push(...content.filter((part) => part.type !== "text" && !isInline(part)));
  return result;
}

/** The text a Cloud item in a draft sends to the model. */
export const aiDraftPartTurnText = (part: Extract<AiDraftContentPart, { type: "resource" }>): string =>
  aiResourceMarker({ ref: part.ref, title: part.title, icon: part.icon, href: part.href });

/**
 * A draft's content as the parts a turn sends: text as typed, files as attachments, Cloud items as text, and
 * each quote as the text Cloud writes for the checked quote at the same place, so the model reads it there.
 */
export const aiDraftTurnContent = (content: readonly AiDraftContentPart[], quotes: readonly AiMessageQuote[]) => {
  let quote = 0;
  return content.map((part) => {
    if (part.type === "text") return { type: "text" as const, text: part.text };
    if (part.type === "file") return { type: "attachment" as const, path: part.path, mediaType: part.mediaType, size: part.size };
    if (part.type === "upload")
      return { type: "attachment" as const, path: aiUploadPath(part), mediaType: part.mediaType, size: part.size };
    if (part.type === "quote") return { type: "text" as const, text: aiQuoteModelText(quotes[quote++]!) };
    return { type: "text" as const, text: aiDraftPartTurnText(part) };
  });
};

/** The quotes of a draft, in their order. */
export const aiDraftQuotes = (content: readonly AiDraftContentPart[]) =>
  content.flatMap((part) => (part.type === "quote" ? [{ messageId: part.messageId, text: part.text }] : []));
