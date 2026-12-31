// Spaces on the phone has text fields and no Markdown field, so the code it loads before it works holds no Markdown
// editor. The rule `island-bundles` limits the size of that code; this test names the part that must stay out.
import { expect, test } from "bun:test";
import { basename, resolve } from "node:path";
import { buildIslandClosure } from "../../../../../../scripts/fixtures/island-closure";

const entry = resolve(import.meta.dir, "SpacesPwa.island.tsx");

test("the Markdown editor stays out of the start code of Spaces on the phone", async () => {
  const { metafile } = await buildIslandClosure([entry]);
  const outputs = new Map(Object.entries(metafile!.outputs).map(([path, output]) => [basename(path), output]));
  const modules = (names: Iterable<string>) =>
    [...names].flatMap((name) =>
      Object.entries(outputs.get(name)?.inputs ?? {}).flatMap(([path, input]) => (input.bytesInOutput ? path : [])),
    );
  const start = [...outputs].find(([, output]) => output.entryPoint && resolve(output.entryPoint) === entry);
  if (!start) throw new Error("Missing the Spaces part");
  const closure = new Set([start[0]]);
  // for...of also visits the names added while it runs.
  for (const name of closure)
    for (const edge of outputs.get(name)?.imports ?? []) if (edge.kind === "import-statement") closure.add(basename(edge.path));
  const editor = "/inputs/markdown/MarkdownEditor.js";
  // The editor is still built, so a renamed module cannot pass unnoticed, and the text field still brings it on demand.
  expect(modules(outputs.keys()).some((path) => path.endsWith(editor))).toBe(true);
  expect(modules(closure).some((path) => path.endsWith("/inputs/TextInput.js"))).toBe(true);
  expect(modules(closure).filter((path) => path.endsWith(editor))).toEqual([]);
}, 60_000);
