import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { type Shown, shownIn } from "../../../../lib/drawn.fixture";
import { drawnInEditor, partsOf } from "../../../../lib/drawn-parts";
import { randomNote } from "../../../../lib/random-note.fixture";
import { NOTE_HEAD_EVENT } from "./head-events";
import { NOW, startNotePage } from "./note-page.browser-fixture";

let site: Awaited<ReturnType<typeof startNotePage>>;
let browser: Browser;
beforeAll(async () => {
  site = await startNotePage();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  site?.stop();
});

const SEEDS = Array.from({ length: 24 }, (_, index) => index + 1);
const idsOf = (text: string, kind: "N" | "F") => [...new Set(text.match(new RegExp(`${kind}\\d{5}`, "g")))];
const plural = (count: number, word: string) => (count ? [`${count} ${word}${count === 1 ? "" : "s"}`] : []);
/** The line under the title for what the page shows. */
const lineOf = ({ links, files, tasks }: Shown) => [
  ...plural(links.length, "link"),
  ...plural(files.length, "file"),
  ...(tasks.length ? [`${tasks.filter(Boolean).length} of ${tasks.length} done`] : []),
];

for (const [first, last] of [
  [0, 12],
  [12, 24],
] as const)
  test(`the open editor's line and panels show what its text draws while somebody writes: random notes ${first + 1} to ${last}`, async () => {
    const texts = SEEDS.slice(first, last).map((seed) => ({ title: `Random ${seed}`, text: randomNote(seed) }));
    const all = texts.map(({ text }) => text).join("\n");
    const address = site.serve({
      text: "# Plan\n\nWords.",
      notes: idsOf(all, "N").map((id) => ({
        noteId: id,
        title: id,
        sentence: null,
        icon: null,
        notebookId: "book01",
        notebookName: "Harbour",
        updatedAt: NOW,
      })),
      files: idsOf(all, "F").map((id) => ({
        id,
        notebookId: "book01",
        filename: `${id}.txt`,
        mimeType: "text/plain",
        sizeBytes: 2048,
        kind: "file" as const,
        createdBy: null,
        createdAt: NOW,
      })),
    });
    // High enough for a whole note: the editor draws no more than the screen shows.
    const context = await browser.newContext({ viewport: { width: 1440, height: 8000 }, colorScheme: "light" });
    try {
      const tab = await context.newPage();
      tab.setDefaultTimeout(20_000);
      await tab.goto(address);
      await tab.locator('.cm-content[contenteditable="true"] .nb-head').waitFor();
      await tab.evaluate((event) => {
        window.addEventListener(event, (read) => {
          document.documentElement.dataset.read = (read as CustomEvent<{ outline: { text: string }[] }>).detail.outline[0]?.text;
        });
      }, NOTE_HEAD_EVENT);
      // The first edit of the page opens its connection.
      await tab.locator(".cm-line", { hasText: "Words." }).click();
      await tab.keyboard.press("End");
      await tab.keyboard.type(" Here.");
      while (!site.text().includes("Words. Here.")) await Bun.sleep(20);
      await tab.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const content = tab.locator(".cm-content");
      const parts = tab.locator(".cm-content .nb-title-meta .nb-part:not([data-nb-part=change])");
      for (const { title, text } of texts) {
        site.write((note) => {
          note.delete(0, note.length);
          note.insert(0, `# ${title}\n\n${text}`);
        });
        await tab.waitForFunction((title) => document.documentElement.dataset.read === title, title);
        const counted = partsOf(drawnInEditor(text));
        const look = async () => {
          const shown = await shownIn(await content.innerHTML(), counted);
          return { shown, line: await parts.allInnerTexts() };
        };
        // The editor reads a long text in steps, and names that are new are looked up first.
        let now = await look();
        for (let wait = 0; wait < 50 && now.line.join() !== lineOf(now.shown).join(); wait++) {
          await Bun.sleep(100);
          now = await look();
        }
        const { shown, line } = now;
        expect([title, text, line]).toEqual([title, text, lineOf(shown)]);
        const entries = async (name: string, selector: string) => {
          await tab.locator(`.nb-head [data-nb-part="${name}"]`).click();
          const panel = tab.locator(`.nb-panel[data-part="${name}"]`);
          await panel.waitFor();
          const found = await panel.locator(selector).evaluateAll((all) => all.map((entry) => entry.textContent!.trim()));
          await tab.keyboard.press("Escape");
          await panel.waitFor({ state: "detached" });
          return found;
        };
        if (shown.links.length)
          expect([title, (await entries("links", ".nb-link .nb-nm")).toSorted()]).toEqual([title, shown.links.toSorted()]);
        if (shown.files.length)
          expect([title, (await entries("files", ".nb-file .nb-nm")).toSorted()]).toEqual([
            title,
            shown.files.map((id) => `${id}.txt`).toSorted(),
          ]);
        if (shown.tasks.length) expect([title, (await entries("tasks", "label")).length]).toEqual([title, shown.tasks.length]);
      }
    } finally {
      await context.close();
    }
  }, 120_000);
