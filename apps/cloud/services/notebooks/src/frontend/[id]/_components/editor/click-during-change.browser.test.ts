/**
 * Somebody clicks into a note while another person writes in it: the text moves below the pressed button, and the click
 * must not become a selection that the next letter replaces (#7198). The rule itself, with its drags and its double
 * click, is tested in `packages/editor/src/steady-press.browser.test.ts`; this is the note editor with all its blocks.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";
import { openNote } from "./long-note.browser";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

const note = [
  "# Moving house",
  "",
  "A few words about the plan for the move.",
  "",
  "- [ ] Pack the books",
  "- [ ] Call the movers",
  "",
  "| Room | Boxes |",
  "| --- | --- |",
  "| Kitchen | 12 |",
  "| Study | 20 |",
  "",
  "The last words.",
].join("\n");

const pointAt = (page: Page, text: string, offset: number) =>
  page.evaluate(
    ({ text, offset }) => {
      const walker = document.createTreeWalker(document.querySelector(".cm-content")!, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = node.textContent!.indexOf(text);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(node, start + offset);
        range.setEnd(node, start + offset + 1);
        const box = range.getBoundingClientRect();
        return { x: box.left, y: (box.top + box.bottom) / 2 };
      }
      throw new Error(`"${text}" is not drawn.`);
    },
    { text, offset },
  );

const presses: [where: string, pressed: string, before: string, insert: string][] = [
  ["a task", "Call the movers", "- [ ] Pack", "- [ ] Measure the van\n"],
  ["a heading", "Moving house", "# Moving", "Draft\n\n"],
  ["a line of text", "words about", "A few", "Please read. "],
  ["a cell of a table", "Study", "| Kitchen", "| Cellar | 4 |\n"],
];

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  for (const [where, pressed, before, insert] of presses)
    test(`a click into ${where} replaces nothing when somebody writes above, width=${width}`, async () => {
      const page = await openNote(browser, server.url, note, "# Moving house", { width, height });
      try {
        const first = await pointAt(page, pressed, 3);
        // The first click into a cell places the caret at its end, also when nobody else writes.
        if (where === "a cell of a table") await page.mouse.click(first.x, first.y);
        await settled(page);
        const at = await pointAt(page, pressed, 3);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.evaluate(([at, insert]) => window.noteHarness.edit(at, at, insert, "peer"), [note.indexOf(before), insert] as const);
        await settled(page);
        await page.mouse.move(at.x + 2, at.y);
        await page.mouse.up();
        await page.keyboard.type("Hallo");
        const changed = note.replace(before, insert + before);
        expect(await page.evaluate(() => window.noteHarness.text())).toBe(
          changed.replace(pressed, `${pressed.slice(0, 3)}Hallo${pressed.slice(3)}`),
        );
      } finally {
        await page.close();
      }
    }, 20_000);
