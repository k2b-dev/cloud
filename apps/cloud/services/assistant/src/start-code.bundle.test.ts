// What the Assistant loads only when somebody needs it stays out of the code its page, phone part and panel load before
// they work. The rule `island-bundles` limits the size of that code; this test names the parts, so that an import that
// brings one of them back says which.
import { expect, test } from "bun:test";
import { basename, resolve } from "node:path";
import { buildIslandClosure } from "../../../../../scripts/fixtures/island-closure";

const entries = ["frontend/AssistantWorkspace.island.tsx", "pwa/AssistantPwa.island.tsx", "frontend/AssistantPanel.island.tsx"].map(
  (file) => resolve(import.meta.dir, file),
);

/** A chat without a map needs no map, and only the import or export of a Skill's file needs YAML. */
const onDemand = [
  "packages/cloud/src/ai/chat/map-widget.tsx",
  "packages/cloud/src/geo/CloudMap.tsx",
  "/content/MapDialog.js",
  "/content/MapView.js",
  "src/frontend/assistant-skill-files.ts",
  "packages/cloud/src/ai/skill-markdown.ts",
  "node_modules/yaml/",
];

test("maps and the files of Skills stay out of the start code of the page, the phone part and the panel", async () => {
  const { metafile } = await buildIslandClosure(entries);
  const outputs = new Map(Object.entries(metafile!.outputs).map(([path, output]) => [basename(path), output]));
  const modules = (names: Iterable<string>) =>
    [...names].flatMap((name) =>
      Object.entries(outputs.get(name)?.inputs ?? {}).flatMap(([path, input]) => (input.bytesInOutput ? path : [])),
    );
  const found = (paths: string[]) => onDemand.filter((part) => paths.some((path) => path.includes(part)));
  // Each part is still built, so a renamed module cannot pass unnoticed.
  expect(found(modules(outputs.keys()))).toEqual(onDemand);
  for (const entry of entries) {
    const start = [...outputs].find(([, output]) => output.entryPoint && resolve(output.entryPoint) === entry);
    if (!start) throw new Error(`Missing entry ${entry}`);
    const closure = new Set([start[0]]);
    // for...of also visits the names added while it runs.
    for (const name of closure)
      for (const edge of outputs.get(name)?.imports ?? []) if (edge.kind === "import-statement") closure.add(basename(edge.path));
    expect({ entry: basename(entry), found: found(modules(closure)) }).toEqual({ entry: basename(entry), found: [] });
  }
}, 60_000);
