import type { MenuEntry } from "@k2b/ui/v2";
import type { BlankFile } from "../contracts";
import type { FilesMessages } from "./messages";

export const blankFiles = {
  document: { extension: "docx", icon: "file-text", color: "#1d4ed8", name: "newDocument" },
  spreadsheet: { extension: "xlsx", icon: "table", color: "#15803d", name: "newSpreadsheet" },
  presentation: { extension: "pptx", icon: "presentation", color: "#c2410c", name: "newPresentation" },
  note: { extension: "md", icon: "markdown", color: "#52525b", name: "newNote" },
} as const satisfies Record<BlankFile["type"], { extension: string; icon: string; color: string; name: keyof FilesMessages }>;

const types = ["document", "spreadsheet", "presentation", "note"] as const satisfies readonly BlankFile["type"][];

/** What "New" offers in a folder somebody may write in. */
export const newMenu = (
  t: FilesMessages,
  run: { upload: () => void; folder: () => void; blank: (type: BlankFile["type"]) => void },
): MenuEntry[] => [
  { label: t.upload, icon: "upload", onClick: run.upload },
  "separator",
  { label: t.newFolder, icon: "folder-plus", onClick: run.folder },
  {
    label: t.blankFile,
    icon: "file-plus",
    items: types.map((type) => ({
      label: t[type],
      icon: blankFiles[type].icon,
      color: blankFiles[type].color,
      meta: `.${blankFiles[type].extension}`,
      onClick: () => run.blank(type),
    })),
  },
];
