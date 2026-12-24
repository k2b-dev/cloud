import type { FileEntry } from "../../contracts";
import { previewSource, previewUrl } from "../preview-client";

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
 * The picture of a thing in a row, from Files' preview service. A row has room for a photo alone; the page of a document
 * would be an empty white square there, so every document keeps its sign. The address carries the version, so the
 * browser keeps it; one still being drawn answers without a picture, and the sign stands in its place until the next
 * visit.
 */
export const rowPicture = (baseId: string, entry: FileEntry) =>
  previewSource(entry) === "image" ? previewUrl(baseId, entry, "small") : undefined;
