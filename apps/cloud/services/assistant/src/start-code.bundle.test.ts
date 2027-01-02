// What the Assistant loads only when somebody needs it stays out of the code its page, phone part and panel load before
// they work. The rule `island-bundles` limits the size of that code; this test names the parts, so that an import that
// brings one of them back says which.
import { expect, test } from "bun:test";
import { basename, resolve } from "node:path";
import { buildIslandClosure } from "../../../../../scripts/fixtures/island-closure";

const entries = ["frontend/AssistantWorkspace.island.tsx", "pwa/AssistantPwa.island.tsx", "frontend/AssistantPanel.island.tsx"].map(
  (file) => resolve(import.meta.dir, file),
);

/**
 * A chat without a map needs no map, and only the import or export of a Skill's file needs YAML. The views beside the chat
 * load after it works.
 */
const onDemand = [
  "packages/cloud/src/ai/chat/map-widget.tsx",
  "packages/cloud/src/geo/CloudMap.tsx",
  "/content/MapDialog.js",
  "/content/MapView.js",
  "src/frontend/assistant-skill-files.ts",
  "packages/cloud/src/ai/skill-markdown.ts",
  "node_modules/yaml/",
  "src/frontend/v2/AssistantAppsV2.port.tsx",
  "src/frontend/v2/AssistantCodeProjectV2.port.tsx",
  "src/frontend/v2/AssistantPrefsV2.port.tsx",
  "src/frontend/v2/assistant-ai-gateway.port.tsx",
  "src/frontend/v2/AssistantProjectV2.port.tsx",
  "packages/cloud/src/ssr/code-page/v2/CodeProject.tsx",
];

/** What only the page and the panel need: a file the phone part shares with them brings all of it to the phone. */
const notOnThePhone = [
  "packages/cloud/src/ai/model-chooser.tsx",
  "packages/cloud/src/ai/chat/composer-draft.ts",
  "packages/cloud/src/browser/search-bridge.ts",
  "src/frontend/chat-sidebar-model.ts",
];

test("maps, the files of Skills and the views beside the chat stay out of the start code of the page, the phone part and the panel", async () => {
  const { metafile } = await buildIslandClosure(entries);
  const outputs = new Map(Object.entries(metafile!.outputs).map(([path, output]) => [basename(path), output]));
  const modules = (names: Iterable<string>) =>
    [...names].flatMap((name) =>
      Object.entries(outputs.get(name)?.inputs ?? {}).flatMap(([path, input]) => (input.bytesInOutput ? path : [])),
    );
  const found = (paths: string[], parts = onDemand) => parts.filter((part) => paths.some((path) => path.includes(part)));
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
    if (entry.includes("/pwa/")) expect(found(modules(closure), notOnThePhone)).toEqual([]);
  }
}, 60_000);
