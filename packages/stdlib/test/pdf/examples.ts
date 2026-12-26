import { resolve } from "node:path";

/** The example of `docs/pdf.md` that begins with this file name. It loads the entry point from this folder. */
export const exampleOf = async (file: string): Promise<string> => {
  const page = await Bun.file(resolve(import.meta.dir, "../../docs/pdf.md")).text();
  const found = page.split("```ts\n").find((part) => part.startsWith(`// ${file}\n`));
  if (!found) throw new Error(`docs/pdf.md has no example ${file}.`);
  return found.slice(0, found.indexOf("```")).replaceAll("@k2b/stdlib/pdf", resolve(import.meta.dir, "../../src/pdf/index.ts"));
};
