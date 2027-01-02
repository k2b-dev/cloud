import { expect, test } from "bun:test";
import { basename, resolve } from "node:path";

const src = resolve(import.meta.dir, "..");

/** What enters the browser's top layer and needs no place among the open layers of v2, with the reason. */
const stands = new Map([
  ["actions/drag-and-drop.ts", "the picture under the pointer while it drags, which takes no press and no key"],
  ["inputs/FileDropTarget.tsx", "the frame around a drop, which takes no press and no key"],
  ["content/chart-inspection-core.ts", "the tooltip inside its chart, which hears the keys before the layers do"],
  ["feedback/dialog-core.ts", "joins with `standAbove` for each of its levels"],
  ["feedback/toast.ts", "outlasts the layers with `outlastLayers`"],
  ["layout/FloatingWindow.tsx", "joins with `standAbove`, because Escape is its own only with the focus inside"],
  ["v2/attach.tsx", "a region of progress, which outlasts the layers in v2 itself"],
  ["v2/toast.tsx", "outlasts the layers in v2 itself"],
  ["v2/layout.tsx", "a region of progress, which outlasts the layers in v2 itself"],
  ["v2/code-field.tsx", "the list below the text, where the focus and Escape stay in the field"],
  ["v2/time-calendar/carry.ts", "the picture under the pointer while it drags, which takes no press and no key"],
  ["v2/table-edit.tsx", "the wait in a cell, which hears the keys before the layers do"],
  ["v2/table-edit-live.tsx", "the editor of a cell, which hears the keys before the layers do"],
]);

// A popover or a dialog that opens above a v2 dialog and is no layer of its stack closes that dialog with it: on a press
// in it, on Escape, or on both, and what a person typed there is lost (#6691, #6703).
test("what opens in the top layer stands among the open layers of v2", async () => {
  const missing: string[] = [];
  const found = new Set<string>();
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(src)) {
    if (/\.(?:test|fixture)\.tsx?$/.test(file) || file === "internal/top-layer.ts") continue;
    const text = await Bun.file(resolve(src, file)).text();
    const code = text.replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
    for (const call of code.matchAll(/(?<!const )\bshowPopover\b\(|\.showModal(?:\?\.)?\(\)/g)) {
      found.add(file);
      if (!stands.has(file) && !/standAbove/.test(code.slice(call.index, call.index + 200))) missing.push(file);
    }
  }
  expect(missing, "call `standAbovePopover(surface)` from internal/open-layers.ts right after the surface shows").toEqual([]);
  expect([...stands.keys()].filter((file) => !found.has(file))).toEqual([]);
});

// The surfaces reach the stack of v2 through `globalThis`; an import would bring v2 to every page that shows a menu.
test("a page with the surfaces of @k2b/ui alone loads nothing of v2, not even later", async () => {
  const entry = resolve(import.meta.dir, "popovers-above-entry.ts");
  const surfaces = [
    "AnchoredPopover",
    "AvatarStack",
    "Combobox",
    "ContextMenu",
    "DatePicker",
    "Dropdown",
    "HoverCard",
    "MovedHint",
    "PeriodPicker",
    "RichSelect",
    "Select",
    "SelectionToolbar",
    "Tooltip",
    "openFloatingWindow",
    "toast",
  ];
  const result = await Bun.build({
    entrypoints: [entry],
    files: {
      [entry]: `import { ${surfaces.join(", ")} } from ${JSON.stringify(resolve(src, "../dist/browser/index.js"))}; globalThis.surfaces = [${surfaces.join(", ")}];`,
    },
    target: "browser",
    conditions: ["browser", "production"],
    format: "esm",
    minify: true,
    splitting: true,
    metafile: true,
  });
  if (!result.success || !result.metafile) throw new AggregateError(result.logs, "The bundle of the surfaces failed");
  const inputs = Object.values(result.metafile.outputs).flatMap((output) => Object.entries(output.inputs));
  const bytes = inputs.reduce((sum, [, input]) => sum + input.bytesInOutput, 0);
  const joining = inputs.filter(([path]) => basename(path) === "open-layers.js");
  console.info(`Surfaces of @k2b/ui: ${bytes} bytes, of these ${joining[0]?.[1].bytesInOutput} for joining the layers of v2`);
  expect(joining.length).toBe(1);
  expect(inputs.map(([path]) => path).filter((path) => /@ui-sdk\/|\/dist\/browser\/v2\//.test(path))).toEqual([]);
}, 60_000);
