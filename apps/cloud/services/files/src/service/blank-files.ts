import { appAssetPath } from "@k2b/cloud/server";
import type { Result } from "@k2b/stdlib";
import type { BlankFile, Entry } from "../contracts";
import type { StorageCaller } from "../permissions";
import { createFile } from "./files";

const extensions = { document: "docx", spreadsheet: "xlsx", presentation: "pptx", note: "md" } as const;

/** Creates a file somebody can start to write in. A note starts with nothing; the others need a file their program accepts. */
export const createBlankFile = async (caller: StorageCaller, folderId: string, { name, type }: BlankFile): Promise<Result<Entry>> => {
  const extension = extensions[type];
  const content = type === "note" ? new Blob([]) : Bun.file(appAssetPath("templates", `empty.${extension}`));
  const full = !name.trim() || name.trim().toLowerCase().endsWith(`.${extension}`) ? name : `${name.trim()}.${extension}`;
  return createFile(caller, folderId, { name: full }, { body: content.stream(), length: content.size });
};
