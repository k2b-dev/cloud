import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { buildChunked } from "../test/field-chunks";

// `@k2b/editor/field` costs a page almost nothing until someone edits: its static closure is the formatted text it
// shows (`Prose` from @k2b/ui/v2) and a few hundred bytes of its own, and the editor (CodeMirror, the text editor, the
// toolbar) comes only through `import()`. Measured against an entry that imports `Prose` alone, built together.

const field = resolve(import.meta.dir, "field.tsx");
const proseOnly = resolve(import.meta.dir, "field.bundle-fixture.ts");

test("the field's static closure holds no editor; the editor loads on demand", async () => {
  const built = await buildChunked([field, proseOnly]);
  const size = (names: Set<string>) => [...names].reduce((sum, name) => sum + built.files.get(name)!.length, 0);
  const fieldStatic = built.staticClosure("field.js");
  const proseStatic = built.staticClosure("field.bundle-fixture.js");
  const later = built.dynamicOnly("field.js");
  const text = (names: Set<string>) => [...names].map((name) => built.files.get(name)!).join("\n");
  // The editor's own code and CodeMirror stand only in what loads later.
  for (const marker of ["cm-editor", "k2b-ste-toolbar", "EditorSelection"]) {
    expect(text(fieldStatic)).not.toContain(marker);
  }
  expect(text(later)).toContain("cm-editor");
  // What the field adds to a page that already shows formatted text: its frame, its words and its loader.
  const added = size(fieldStatic) - size(proseStatic);
  // Measured 2026-12-23: 7,259 B before the floating send button and the quiet look (#6589), 8,842 B with them.
  expect(added).toBeLessThan(9 * 1024);
  // And what it saves: the editor is many times that, loaded only with the first edit.
  expect(size(later)).toBeGreaterThan(50 * added);
});
