import { posix } from "node:path";

/** Platform-owned entries. Authors cannot select package versions or other subpaths. */
export const CODE_LIBRARY_IMPORTS = {
  "@k2b/stdlib": "index.d.ts",
  "@k2b/stdlib/finance": "finance/index.d.ts",
} as const;
export const isCodePlatformImport = (name: string) => name === "@sdk" || Object.hasOwn(CODE_LIBRARY_IMPORTS, name);

/** Resolve only supplied project files. No directories, packages, absolute paths or traversal outside the project. */
export function resolveLocal(specifier: string, containing: string, files: Record<string, string>): string | undefined {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(containing), specifier));
  if (base.startsWith("../") || base.startsWith("/")) return undefined;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, ".ts"), `${base}/index.ts`];
  return candidates.find((name) => /\.tsx?$/.test(name) && Object.hasOwn(files, name));
}
