import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { differences, openEarly, rowsOnScreen, serverState, settle, startNoteServer } from "./note-preview.browser-fixture";
import { untidyNote } from "./untidy-notes.fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNoteServer>>;
beforeAll(async () => {
  server = await startNoteServer();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const MODES = { writing: "", reading: "&readonly", Markdown: "&mode=source" };
type Mode = keyof typeof MODES;

/** The bar above the text that asks to check a table. */
const barOnScreen = (page: Page) =>
  // settled: both callers have waited for the fonts and the frames after the last change.
  page.evaluate(() =>
    [...document.querySelectorAll(".k2b-ste-status > *")]
      .filter((part) => part.getBoundingClientRect().width > 0)
      .map((part) => {
        const { left, top, width, height } = part.getBoundingClientRect();
        return [part.textContent, ...[left, top, width, height].map(Math.round)].join(" ");
      }),
  );

/** What moves when the editor takes over this note. */
const moves = async (note: string, mode: Mode, width: number): Promise<string[]> => {
  const page = await browser.newPage({ viewport: { width, height: 1400 } });
  try {
    serverState.given = note;
    page.setDefaultTimeout(10_000);
    // On a phone the details cover the note.
    const { takeOver } = await openEarly(page, `given&page${width === 390 ? "" : "&details"}${MODES[mode]}`);
    const [before, bar] = [await rowsOnScreen(page), await barOnScreen(page)];
    await takeOver();
    if (mode !== "reading") await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await settle(page);
    const found = differences(before, await rowsOnScreen(page));
    const after = await barOnScreen(page);
    if (JSON.stringify(bar) !== JSON.stringify(after)) found.push(`the bar: ${bar.join(", ")} before, ${after.join(", ")} after`);
    return found;
  } finally {
    await page.close();
  }
};

const TABLE = "| Item | Count |\n| --- | --- |\n| Chair | 4 |";
/** What was found to move once, each with the text that showed it. */
const FOUND = {
  "a row with more cells than its header": `# Stock\n\n${TABLE}\n| Desk | 2 | oak |\n\nBelow the table.`,
  "a table without the line below its header": "# Stock\n\n| Item | Count |\n| Chair | 4 |\n\nBelow the table.",
  "a header indented like code": `# Stock\n\nWords above.\n\n    ${TABLE}\n\nWords below.`,
  "a header indented by a tab": `# Stock\n\nWords above.\n\n\t${TABLE}\n\nWords below.`,
  "a table indented like code": `# Stock\n\nWords above.\n\n${TABLE.replace(/^/gm, "    ")}\n\nWords below.`,
  "a list as the first line, before a table": `- One\n- Two\n\n${TABLE}\n\nBelow the table.`,
  "a table between two lists and nothing else": `- [ ] One\n\n${TABLE}\n- Two`,
  "a block as the first line": ":::data\nstatus: planned\n:::\n\nWords below.",
  "nothing but blocks": "$$\na = 1\n$$\n:::data\nstatus: planned\n:::",
  "Windows line ends": `# Stock\n\nFirst.\nSecond.\n\n- One\n- Two\n\n${TABLE}\n\nLast.`.replaceAll("\n", "\r\n"),
};
for (const [name, note] of Object.entries(FOUND))
  for (const width of [1440, 390])
    test(`nothing moves when the editor takes over: ${name}, ${width}px`, async () => {
      const found: string[] = [];
      for (const mode of ["writing", "reading", "Markdown"] as const)
        found.push(...(await moves(note, mode, width)).map((what) => `${mode}: ${what}`));
      expect(found).toEqual([]);
    }, 60_000);

for (const width of [1440, 390])
  test(`a note with Windows line ends that nobody changed is read whole, also far below its first view: ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      const rows = Array.from({ length: 200 }, (_, index) => `Line ${index + 1}.`).join("\n");
      const chart = ":::chart\ntype: bar\ntitle: Count\ndata: @stock\nx: Item\ny: Count\n:::";
      serverState.given = `# Stock\n\n:::toc\n:::\n\n@stock\n${TABLE}\n\n## Rows\n\n${rows}\n\n${chart}`.replaceAll("\n", "\r\n");
      const { takeOver } = await openEarly(page, "given&page&readonly");
      const before = await rowsOnScreen(page);
      const answered = page.waitForResponse("**/block-preview");
      await takeOver();
      await answered;
      await settle(page);
      expect(differences(before, await rowsOnScreen(page))).toEqual([]);
      await page.evaluate(() => {
        const port = document.querySelector(".cm-content")!.closest(".k2b-scroll-area")!;
        const end = () => {
          port.scrollTop = port.scrollHeight;
          if (!document.querySelector(".cm-content .notebook-book-chart")) requestAnimationFrame(end);
        };
        end();
      });
      await page.locator(".cm-content .notebook-book-chart svg").waitFor();
      expect(await page.getByText("The saved note changed").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 40_000);

// Always the same notes. Another seed shows another note: `untidyNote(seed)` prints it.
for (const [mode, width] of [
  ["writing", 1440],
  ["reading", 1440],
  ["Markdown", 1440],
  ["writing", 390],
  ["reading", 390],
  ["Markdown", 390],
] as const)
  for (const seeds of [
    [1, 2, 3],
    [4, 5, 6],
  ])
    test(`nothing moves when the editor takes over an untidy note: ${mode}, ${width}px, notes ${seeds}`, async () => {
      const found: string[] = [];
      for (const seed of seeds) {
        const note = untidyNote(seed * 100 + width + mode.length);
        found.push(...(await moves(note, mode, width)).slice(0, 3).map((what) => `${what} in ${JSON.stringify(note)}`));
      }
      expect(found).toEqual([]);
    }, 60_000);
