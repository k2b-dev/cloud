import { fileTypeOf } from "./FileTypeIcon";
import { resolveFileListMessages } from "./file-list-messages";

/**
 * The readable kind of a file in `locale`, such as "PDF", "Image", or "Spreadsheet", for a meta line like
 * "PDF · 4.2 MB" instead of a media type. An unknown kind names the file's extension ("ICC"), and a file without
 * one reads "File". A module of its own: a page that only draws the icon does not load the words.
 */
export const fileKindLabel = (file: { name: string; mediaType?: string; folder?: boolean }, locale: string): string => {
  const t = resolveFileListMessages(locale);
  const type = fileTypeOf(file);
  if (type !== "other") return t[type];
  const dot = file.name.lastIndexOf(".");
  const extension = dot > 0 ? file.name.slice(dot + 1) : "";
  return /^[a-z0-9]+$/i.test(extension) ? extension.toUpperCase() : t.file;
};
