import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { earlyViewExtensions } from "./early-view";
import { earlyViewStyles } from "./early-view-styles";

const file = resolve(import.meta.dir, "../../../../styles/note-early-view.css");

// Writes the file with `UPDATE_EARLY_VIEW=1 bun test early-view-styles.test.ts`.
test("the early view's stylesheet has the editor's rules", async () => {
  const extensions = earlyViewExtensions({ notebookId: "book01", locale: "en", editable: true, titleMeta: null });
  const css = `/* Written by early-view-styles.test.ts from the editor's own themes. Change the editor, then run it with UPDATE_EARLY_VIEW=1. */\n${earlyViewStyles(extensions)}\n`;
  // A generated class of the editor's own would style the editor itself, and in another process something else.
  expect(css).not.toContain("ͼ");
  if (process.env.UPDATE_EARLY_VIEW) await Bun.write(file, css);
  expect(await Bun.file(file).text()).toBe(css);
});
