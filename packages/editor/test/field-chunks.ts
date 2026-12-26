/**
 * Test helper (not exported): builds entries with code splitting and tells, per entry, which output files load with
 * it (its static closure) and which only on demand (`import()`), so tests can weigh what an entry costs on its own and
 * hold back the code that comes later.
 */
import { solidTestPlugin } from "../../ui/test/solid-test-plugin";

export type Chunked = {
  /** Every output by its file name, such as `field.js` or `chunk-ab12.js`. */
  files: Map<string, string>;
  /** Every file that the code only names, such as a font, by its file name. */
  assets: Map<string, Uint8Array>;
  /** The files an entry loads at once: itself and what it imports statically, transitively. */
  staticClosure: (entry: string) => Set<string>;
  /** The files an entry may load later through `import()`, minus its static closure. */
  dynamicOnly: (entry: string) => Set<string>;
};

const staticImports = (code: string) =>
  [...code.matchAll(/(?:^|[;\n])\s*(?:import|export)\s*(?:[^"'()]*?from\s*)?["']\.\/([^"']+)["']/g)].map((match) => match[1]!);
const dynamicImports = (code: string) => [...code.matchAll(/import\(\s*["']\.\/([^"']+)["']\s*\)/g)].map((match) => match[1]!);

export const buildChunked = async (entrypoints: string[]): Promise<Chunked> => {
  const build = await Bun.build({
    entrypoints,
    target: "browser",
    conditions: ["browser"],
    format: "esm",
    splitting: true,
    minify: true,
    naming: { entry: "[name].js", chunk: "chunk-[hash].js" },
    plugins: [solidTestPlugin()],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not build the field's chunks.");
  const files = new Map<string, string>();
  const assets = new Map<string, Uint8Array>();
  for (const output of build.outputs) {
    const name = output.path.split("/").at(-1)!;
    if (output.kind === "asset") assets.set(name, new Uint8Array(await output.arrayBuffer()));
    else files.set(name, await output.text());
  }
  const closure = (entry: string, follow: (code: string) => string[]) => {
    const seen = new Set<string>();
    const visit = (name: string) => {
      if (seen.has(name) || !files.has(name)) return;
      seen.add(name);
      for (const next of follow(files.get(name)!)) visit(next);
    };
    visit(entry);
    return seen;
  };
  return {
    files,
    assets,
    staticClosure: (entry) => closure(entry, staticImports),
    dynamicOnly: (entry) => {
      const near = closure(entry, staticImports);
      const all = closure(entry, (code) => [...staticImports(code), ...dynamicImports(code)]);
      return new Set([...all].filter((name) => !near.has(name)));
    },
  };
};
