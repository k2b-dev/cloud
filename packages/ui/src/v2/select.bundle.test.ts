// Guard of the Select's weight: a page that draws a Select loads its trigger at once and the list's behaviour (the
// listbox, its keys, typeahead and position from @ui-sdk/core) only when someone reaches for the select.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { transform } from "../../../ssr/src/transform";

const build = async (directory: string, source: string) => {
  const entry = join(directory, "entry.tsx");
  await Bun.write(entry, source);
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: join(directory, "out"),
    target: "browser",
    conditions: ["browser", "production"],
    minify: true,
    splitting: true,
    metafile: true,
    plugins: [
      {
        name: "select-entry-solid",
        setup(builder) {
          builder.onResolve({ filter: /^solid-js(?:\/(?:web|store))?$/ }, (args) => {
            const module = args.path === "solid-js" ? "solid" : args.path.slice("solid-js/".length);
            return { path: Bun.resolveSync(`${args.path}/dist/${module}.js`, import.meta.dir) };
          });
          builder.onLoad({ filter: /\.(tsx|jsx)$/ }, async ({ path }) => ({
            contents: await transform(await Bun.file(path).text(), path, "dom"),
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!result.success || !result.metafile) throw new AggregateError(result.logs, "select entry build failed");
  const outputs = new Map(Object.entries(result.metafile.outputs).map(([path, output]) => [basename(path), output]));
  const first = [...outputs].find(([, output]) => output.entryPoint && resolve(output.entryPoint) === entry);
  if (!first) throw new Error("select entry missing");
  const closure = new Set([first[0]]);
  for (const name of closure)
    for (const edge of outputs.get(name)?.imports ?? []) if (edge.kind === "import-statement") closure.add(basename(edge.path));
  return {
    inputs: [...closure].flatMap((name) => Object.keys(outputs.get(name)?.inputs ?? {})),
    lazy: [...outputs].filter(([name]) => !closure.has(name)).flatMap(([, output]) => Object.keys(output.inputs)),
    bytes: [...closure].reduce((sum, name) => sum + (outputs.get(name)?.bytes ?? 0), 0),
  };
};

test("a Select loads the list's behaviour only when someone reaches for it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "k2-v2-select-entry-"));
  try {
    const controls = JSON.stringify(resolve(import.meta.dir, "controls.tsx"));
    const select = await build(
      directory,
      `import { render } from "solid-js/web";\nimport { Select } from ${controls};\nrender(() => <Select label="Kunde" options={["Anna", "Ben"]} />, document.body);\n`,
    );
    // the trigger is the page's; the select primitive of core and the live trigger are one lazy step away
    expect(select.inputs.filter((input) => input.includes("@ui-sdk/core/dist/components/select/"))).toEqual([]);
    expect(select.inputs.some((input) => input.endsWith("select-live.tsx"))).toBe(false);
    expect(select.lazy.some((input) => input.endsWith("select-live.tsx"))).toBe(true);
    expect(select.lazy.some((input) => input.includes("@ui-sdk/core/dist/components/select/"))).toBe(true);
    // the search in the field is a lazy step as well: its shell stands in the page, its list and its keys do not
    expect(select.inputs.filter((input) => input.includes("@ui-sdk/core/dist/components/combobox/"))).toEqual([]);
    expect(select.inputs.some((input) => input.endsWith("select-search-live.tsx"))).toBe(false);
    expect(select.lazy.some((input) => input.endsWith("select-search-live.tsx"))).toBe(true);
    console.info(`select entry static closure: ${select.bytes} bytes`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
