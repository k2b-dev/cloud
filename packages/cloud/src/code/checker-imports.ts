import { posix } from "node:path";

/** Resolve only supplied project files. No directories, packages, absolute paths or traversal outside the project. */
export function resolveLocal(specifier: string, containing: string, files: Record<string, string>): string | undefined {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(containing), specifier));
  if (base.startsWith("../") || base.startsWith("/")) return undefined;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, ".ts"), `${base}/index.ts`];
  return candidates.find((name) => Object.hasOwn(files, name));
}
