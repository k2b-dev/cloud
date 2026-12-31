import { expect, test } from "bun:test";
import { basename, resolve } from "node:path";

const dist = resolve(import.meta.dir, "../../dist");

test("a page with a text field keeps the Markdown editor out of its first script and loads it on demand", async () => {
  const entry = resolve(import.meta.dir, "text-input-bundle-entry.ts");
  const result = await Bun.build({
    entrypoints: [entry],
    files: {
      [entry]: `import { TextInput } from ${JSON.stringify(resolve(dist, "browser/index.js"))}; globalThis.field = TextInput;`,
    },
    target: "browser",
    conditions: ["browser", "production"],
    format: "esm",
    splitting: true,
    metafile: true,
  });
  if (!result.success || !result.metafile) throw new AggregateError(result.logs, "Text field bundle failed");
  const outputs = new Map(Object.entries(result.metafile.outputs).map(([path, output]) => [basename(path), output]));
  const inputsOf = (dynamic: boolean): string[] => {
    const seen = new Set(["text-input-bundle-entry.js"]);
    // for...of also visits the names added while it runs.
    for (const name of seen)
      for (const edge of outputs.get(name)!.imports) if (dynamic || edge.kind !== "dynamic-import") seen.add(basename(edge.path));
    return [...seen].flatMap((name) =>
      Object.entries(outputs.get(name)!.inputs).flatMap(([path, input]) => (input.bytesInOutput ? path : [])),
    );
  };
  const eager = inputsOf(false);
  const reachable = inputsOf(true);

  expect(eager.some((input) => input.endsWith("/inputs/TextInput.js"))).toBe(true);
  for (const part of ["MarkdownEditor.js", "Toolbar.js", "actions.js"].map((file) => `/inputs/markdown/${file}`)) {
    expect(eager.filter((input) => input.endsWith(part))).toEqual([]);
    expect(reachable.some((input) => input.endsWith(part))).toBe(true);
  }
}, 60_000);
