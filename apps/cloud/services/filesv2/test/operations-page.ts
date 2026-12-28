import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const PAGE = resolve(import.meta.dir, "../../../docs/docs/en/operations/files-save-before-update.md");

/** The commands on the operations page, block by block. */
export async function pageCommands(): Promise<string[]> {
  const page = await readFile(PAGE, "utf8");
  return [...page.matchAll(/^```bash\n([\s\S]*?)^```/gm)].map((block) => block[1]!);
}
