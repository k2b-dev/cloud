import type { FileEntry } from "../../contracts";
import { type PreviewVariant, previewSource, previewUrl } from "../preview-client";

/** The sign of a thing by its kind: the symbol and colour of `Mark`, the type on its corner. */
export function entrySign(entry: { name: string; directory: boolean }): { icon: string; color: string; kind?: string } {
  if (entry.directory) return { icon: "folder", color: "#2563eb" };
  const ext = entry.name.includes(".") ? entry.name.split(".").at(-1)!.toLowerCase() : "";
  if (ext === "pdf") return { icon: "file-type-pdf", color: "#dc2626", kind: "PDF" };
  if (["jpg", "jpeg", "png", "gif", "webp", "heic", "svg"].includes(ext))
    return { icon: "photo", color: "#0d9488", kind: ext.slice(0, 4).toUpperCase() };
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return { icon: "table", color: "#15803d", kind: "XLS" };
  if (["doc", "docx", "odt", "rtf", "txt"].includes(ext)) return { icon: "file-text", color: "#1d4ed8", kind: "DOC" };
  if (["ppt", "pptx", "odp"].includes(ext)) return { icon: "presentation", color: "#c2410c", kind: "PPT" };
  if (ext === "md") return { icon: "markdown", color: "#52525b", kind: "MD" };
  if (["mp4", "mov", "webm", "mkv"].includes(ext)) return { icon: "movie", color: "#7c3aed", kind: "VID" };
  if (["zip", "tar", "gz", "7z"].includes(ext)) return { icon: "file-zip", color: "#b45309", kind: "ZIP" };
  if (["dxf", "dwg"].includes(ext)) return { icon: "ruler-2", color: "#0284c7", kind: ext.toUpperCase() };
  return { icon: "file", color: "#71717a" };
}

/**
 * The picture of a thing from Files' preview service, for the kinds it draws as a picture (photos, PDFs, Office
 * documents). The address carries the version, so the browser keeps it; one still being drawn answers without a
 * picture, and the thing's sign stands in its place until the next visit.
 */
export const pictureOf = (baseId: string, entry: FileEntry, size: PreviewVariant) =>
  ["image", "pdf", "office"].includes(previewSource(entry) ?? "") ? previewUrl(baseId, entry, size) : undefined;
