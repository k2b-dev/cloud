import { join, posix } from "node:path";
import { z } from "zod";
import { CODE_LIBRARY_IMPORTS } from "./checker-imports";

const CodeStdlibSchema = z.object({
  version: z.string(),
  runtime: z.record(z.string(), z.string()),
  declarations: z.record(z.string(), z.string()),
});
export type CodeStdlib = z.infer<typeof CodeStdlibSchema>;
export const CODE_STDLIB_ROOT = "/__cloud_stdlib__/";

/** This directory comes from the checker host, never from a Code request. */
export async function readCodeStdlib(directory: string): Promise<CodeStdlib | undefined> {
  const file = Bun.file(join(directory, "stdlib.json"));
  return (await file.exists()) ? CodeStdlibSchema.parse(await file.json()) : undefined;
}

export function resolveCodeStdlib(specifier: string, containing: string, library: CodeStdlib | undefined): string | undefined {
  if (!library) return undefined;
  const entry = Object.entries(CODE_LIBRARY_IMPORTS).find(([name]) => name === specifier)?.[1];
  if (entry) return CODE_STDLIB_ROOT + entry;
  if (!containing.startsWith(CODE_STDLIB_ROOT) || !specifier.startsWith(".")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(containing.slice(CODE_STDLIB_ROOT.length)), specifier));
  return [base, `${base}.d.ts`, `${base}/index.d.ts`]
    .find((name) => Object.hasOwn(library.declarations, name))
    ?.replace(/^/, CODE_STDLIB_ROOT);
}
