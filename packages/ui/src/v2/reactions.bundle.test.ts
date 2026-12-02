import { expect, test } from "bun:test";
import { basename, resolve } from "node:path";

/** Consumers bundle the published v2 entry with splitting, so check the shipped package as well as browser requests. */
for (const parts of ["Reactions", "Reactions, EmojiPicker"])
  test(`a page with ${parts} leaves the shared emoji data in a dynamic chunk`, async () => {
    const entry = resolve(import.meta.dir, "reactions-bundle.fixture.tsx");
    const build = await Bun.build({
      entrypoints: [entry],
      files: {
        [entry]: `import { ${parts} } from ${JSON.stringify(resolve(import.meta.dir, "../../dist/browser/v2/index.js"))}; console.log(${parts});`,
      },
      target: "browser",
      format: "esm",
      conditions: ["browser"],
      minify: true,
      splitting: true,
      metafile: true,
    });
    if (!build.success || !build.metafile) throw new AggregateError(build.logs, "reactions consumer build failed");
    const outputs = new Map(Object.entries(build.metafile.outputs).map(([path, output]) => [basename(path), output]));
    const first = [...outputs].find(([, output]) => output.entryPoint && resolve(output.entryPoint) === entry);
    if (!first) throw new Error("reactions entry missing");
    const closure = new Set([first[0]]);
    for (const name of closure)
      for (const edge of outputs.get(name)?.imports ?? []) if (edge.kind === "import-statement") closure.add(basename(edge.path));
    if (parts === "Reactions") {
      const inputs = [...closure].flatMap((name) => Object.keys(outputs.get(name)?.inputs ?? {}));
      expect(inputs.filter((input) => /\/(?:emoji-picker|emoji-index)\.js$/.test(input))).toEqual([]);
    }
    const text = new Map(await Promise.all(build.outputs.map(async (output) => [basename(output.path), await output.text()] as const)));
    const sample = "grinning face with big eyes";
    expect([...closure].some((name) => text.get(name)?.includes(sample))).toBe(false);
    expect([...text].filter(([, code]) => code.includes(sample))).toHaveLength(1);
    expect([...text].filter(([name, code]) => !closure.has(name) && code.includes(sample))).toHaveLength(1);
  });
