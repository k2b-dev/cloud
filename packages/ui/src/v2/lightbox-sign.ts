import { fileIcons } from "@k2b/stdlib";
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

/**
 * What is shown is a picture or text made of the file, such as one of a preview service: its path has another ending than
 * the name, or one more. It says nothing about the file itself.
 */
export const standIn = ({ name, file }: LightboxItem): boolean => {
  const path = file?.path ?? "";
  const [named, drawn] = [fileViewExtension(name), fileViewExtension(path)];
  return Boolean(named && drawn) && (named !== drawn || path.slice(path.lastIndexOf("/") + 1).startsWith(`${name}.`));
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
