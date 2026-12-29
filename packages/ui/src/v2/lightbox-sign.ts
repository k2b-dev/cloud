import { fileIcons } from "@k2b/stdlib";
import { getMimeType } from "@k2b/stdlib/browser";
import { fileViewExtension, getFileViewPreviewKind } from "../content/file-view-preview";
import type { LightboxItem } from "./lightbox";

/** A file's sign: its Tabler glyph and, for the types a reader tells apart by colour, the colour of the Lightbox. */
export type FileSign = { icon: string; color?: string };

const PAPER = "var(--k2-lightbox-paper)";
const TABLE = "var(--k2-lightbox-table)";
const WORDS = "var(--k2-lightbox-words)";
const SOUND = "var(--k2-lightbox-sound)";

/** By extension first: a Word file with a preview PDF stays a Word file. */
const byExtension: Record<string, FileSign> = {
  pdf: { icon: "file-type-pdf", color: PAPER },
  csv: { icon: "file-type-csv", color: TABLE },
  tsv: { icon: "table", color: TABLE },
  xlsx: { icon: "table", color: TABLE },
  xls: { icon: "table", color: TABLE },
  ods: { icon: "table", color: TABLE },
  docx: { icon: "file-type-docx", color: WORDS },
  doc: { icon: "file-type-doc", color: WORDS },
  odt: { icon: "file-type-doc", color: WORDS },
};

const byKind: Partial<Record<NonNullable<ReturnType<typeof getFileViewPreviewKind>>, FileSign>> = {
  pdf: { icon: "file-type-pdf", color: PAPER },
  "delimited-text": { icon: "table", color: TABLE },
  image: { icon: "photo", color: TABLE },
  markdown: { icon: "markdown", color: WORDS },
  audio: { icon: "volume", color: SOUND },
  video: { icon: "video", color: WORDS },
};

/** The Tabler name in a class such as "ti ti-pencil", as v2's `icon` takes it. */
export const tabler = (icon: string): string | undefined =>
  icon
    .split(/\s+/)
    .find((token) => token.startsWith("ti-"))
    ?.slice(3);

/** The ending of a name or path is one of a file. A title for people can end in anything, such as "Sales 3.2026". */
const known = (name: string) => {
  const extension = fileViewExtension(name);
  return getMimeType(extension) !== null || fileIcons.getFileCategory({ name: `.${extension}`, type: "file" }) !== "other";
};

/**
 * What is shown is a picture or text made of the file, such as one of a preview service, and says nothing about the file
 * itself: its path is the name of the file with one more ending. The name alone never tells, because it can be a title.
 */
export const standIn = ({ name, file }: LightboxItem): boolean => {
  const path = file?.path ?? "";
  return path.slice(path.lastIndexOf("/") + 1).startsWith(`${name}.`) && known(name) && known(path);
};

/** What tells the kind of a file: its media type, then the ending of its path, then the one of its name. */
export const kindSource = (item: LightboxItem): { name: string; mediaType?: string } => {
  const { name, file } = item;
  if (!file || standIn(item)) return { name };
  const { mediaType } = file;
  if (/^(?:image|audio|video)\//i.test(mediaType ?? "")) return { name: "", mediaType };
  const path = known(file.path) || !known(name) ? file.path : name;
  return { name: path.slice(path.lastIndexOf("/") + 1), mediaType };
};

/** The sign of a file by its name and media type. A type without a colour here takes the glyph of `fileIcons`. */
export const fileSign = (item: LightboxItem): FileSign => {
  const path = item.file?.path ?? item.name;
  const mediaType = item.file?.mediaType;
  const kind = getFileViewPreviewKind({ path, mediaType });
  const known = byExtension[fileViewExtension(path)] ?? (kind ? byKind[kind] : undefined);
  if (known) return known;
  const found: unknown = fileIcons.getFileIcon({ name: path, type: "file", mimeType: mediaType });
  return { icon: (typeof found === "string" ? tabler(found) : undefined) ?? "file" };
};
