import type { FolderItem } from "../contracts";

type Sign = { icon: string; color: string };

const kinds: [extensions: string[], sign: Sign][] = [
  [["pdf"], { icon: "file-type-pdf", color: "#dc2626" }],
  [["xls", "xlsx", "ods"], { icon: "file-type-xls", color: "#15803d" }],
  [["csv"], { icon: "file-type-csv", color: "#15803d" }],
  [["doc", "docx", "odt", "rtf"], { icon: "file-type-doc", color: "#1d4ed8" }],
  [["ppt", "pptx", "odp"], { icon: "file-type-ppt", color: "#c2410c" }],
  [["md"], { icon: "markdown", color: "#52525b" }],
  [["mp4", "mov", "webm", "mkv"], { icon: "movie", color: "#7c3aed" }],
  [["zip", "tar", "gz", "7z"], { icon: "file-zip", color: "#b45309" }],
  [["txt"], { icon: "file-text", color: "#52525b" }],
];
const pictures = ["jpg", "jpeg", "png", "gif", "webp", "heic", "svg"];
const drawings = ["dxf", "dwg"];

/** The sign of an entry by its kind: the symbol and colour of its `Mark`. */
export const entrySign = (entry: Pick<FolderItem, "type" | "name">): Sign => {
  if (entry.type === "folder") return { icon: "folder", color: "#2563eb" };
  const extension = entry.name.includes(".") ? (entry.name.split(".").at(-1) ?? "").toLowerCase() : "";
  if (pictures.includes(extension)) return { icon: "photo", color: "#0d9488" };
  if (drawings.includes(extension)) return { icon: "ruler-2", color: "#0284c7" };
  return kinds.find(([extensions]) => extensions.includes(extension))?.[1] ?? { icon: "file", color: "#71717a" };
};
