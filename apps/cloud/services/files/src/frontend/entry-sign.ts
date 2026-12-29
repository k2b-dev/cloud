import type { FolderItem } from "../contracts";

type Sign = { icon: string; color: string; kind?: string };

const kinds: [extensions: string[], sign: Sign][] = [
  [["pdf"], { icon: "file-type-pdf", color: "#dc2626", kind: "PDF" }],
  [["xls", "xlsx", "ods", "csv"], { icon: "table", color: "#15803d", kind: "XLS" }],
  [["doc", "docx", "odt", "rtf", "txt"], { icon: "file-text", color: "#1d4ed8", kind: "DOC" }],
  [["ppt", "pptx", "odp"], { icon: "presentation", color: "#c2410c", kind: "PPT" }],
  [["md"], { icon: "markdown", color: "#52525b", kind: "MD" }],
  [["mp4", "mov", "webm", "mkv"], { icon: "movie", color: "#7c3aed", kind: "VID" }],
  [["zip", "tar", "gz", "7z"], { icon: "file-zip", color: "#b45309", kind: "ZIP" }],
];
const pictures = ["jpg", "jpeg", "png", "gif", "webp", "heic", "svg"];
const drawings = ["dxf", "dwg"];

/** The sign of an entry by its kind: the symbol and colour of its `Mark`, and the type on the corner. */
export const entrySign = (entry: Pick<FolderItem, "type" | "name">): Sign => {
  if (entry.type === "folder") return { icon: "folder", color: "#2563eb" };
  const extension = entry.name.includes(".") ? (entry.name.split(".").at(-1) ?? "").toLowerCase() : "";
  if (pictures.includes(extension)) return { icon: "photo", color: "#0d9488", kind: extension.slice(0, 4).toUpperCase() };
  if (drawings.includes(extension)) return { icon: "ruler-2", color: "#0284c7", kind: extension.toUpperCase() };
  return kinds.find(([extensions]) => extensions.includes(extension))?.[1] ?? { icon: "file", color: "#71717a" };
};
