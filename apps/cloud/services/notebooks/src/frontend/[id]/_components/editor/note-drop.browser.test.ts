import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import { startOfflineNotebookFixture } from "../../../lib/yjs/offline.browser-fixture";

// Files dropped straight onto the note's text upload and land at the cursor: the note's drop target takes them before
// the editor, which would read a text file into the note and drop any other file without a word.

let browser: Browser;
let server: Awaited<ReturnType<typeof startOfflineNotebookFixture>>;
beforeAll(async () => {
  server = await startOfflineNotebookFixture();
  browser = await launchBrowser();
}, 60_000);
beforeEach(() => server.reset());
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

for (const [kind, file] of [
  ["a text file", { name: "Liste.txt", type: "text/plain", body: "Geheimer Inhalt der Liste" }],
  ["a picture", { name: "Lager-Süd.png", type: "image/png", body: "\u0089PNG" }],
] as const)
  test(`${kind} dropped on the note's text uploads and lands as a link at the cursor, not as its contents`, async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 800 } });
    try {
      const page = await context.newPage();
      const errors = pageErrors(page);
      await page.goto(server.url.href);
      await page.waitForFunction(() => window.offlineNotebook?.ready() && window.offlineNotebook.text() === "Saved\n", null, {
        timeout: 5000,
      });
      await page.evaluate((one) => {
        const at = document.querySelector(".cm-content")!;
        const data = new DataTransfer();
        data.items.add(new File([one.body], one.name, { type: one.type }));
        for (const type of ["dragenter", "dragover", "drop"])
          at.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
      }, file);
      await page.waitForFunction(() => window.offlineNotebook.text().includes("attach://Att01"), null, { timeout: 5000 });
      expect(server.uploads()).toEqual([file.name]);
      const text = await page.evaluate(() => window.offlineNotebook.text());
      expect(text).not.toContain(file.body);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 20_000);
