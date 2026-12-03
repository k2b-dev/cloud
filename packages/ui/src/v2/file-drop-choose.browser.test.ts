import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-file-drop-choose.client";

// A place to drop or pick files whose way to choose is the app's own (`FileDrop choose`, such as Cloud's chooser of
// this device or another app; test/v2-file-drop-choose.client.tsx): its button asks the app's chooser, never the
// device's dialog, by pointer and by key; the chosen files pass `accept`, `maxSize` and `single` as picked ones do; a
// cancelled choice changes nothing; a second press while it runs asks nothing; a chooser that fails says so, in the
// place's own words and never in the cause's, in place of the hint until the next choice.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-file-drop-choose.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page, dialogs: () => number) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  let deviceDialogs = 0;
  page.on("filechooser", () => {
    deviceDialogs += 1;
  });
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page, () => deviceDialogs);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** What the app's chooser gives next: files of these names, types and sizes, a cancel (`[]`), or a failure. */
const nextChoice = (page: Page, choice: { files: [name: string, type: string, size: number][] } | { fails: string }) =>
  page.evaluate((next) => {
    window.__k2DropChoose =
      "fails" in next
        ? () => Promise.reject(new Error(next.fails))
        : async () => next.files.map(([name, type, size]) => new File(["x".repeat(size)], name, { type }));
  }, choice);
/** The place for several files ("mehrere") or the one for one ("eine"), by its order: a failure replaces its hint. */
const place = (page: Page, hint: "mehrere" | "eine") => page.locator(".k2-file-drop").nth(hint === "mehrere" ? 0 : 1);
const chosen = (page: Page) => page.evaluate(() => window.__k2DropChosen);

test("the button asks the app's chooser, not the device's dialog; its files pass accept and maxSize", async () => {
  await withPage(async (page, dialogs) => {
    await nextChoice(page, {
      files: [
        ["Angebot.pdf", "application/pdf", 10],
        ["notes.zip", "application/zip", 10],
        ["Foto.png", "image/png", 5000],
      ],
    });
    await place(page, "mehrere").getByRole("button", { name: "Dateien auswählen" }).click();
    await page.waitForFunction(() => window.__k2DropChosen.length > 1);
    expect(await chosen(page)).toEqual(["several:Angebot.pdf", "several-reject:notes.zip,Foto.png"]);
    expect(dialogs()).toBe(0);
  });
});

test("a cancelled choice changes nothing; by key the button asks the chooser too", async () => {
  await withPage(async (page, dialogs) => {
    await nextChoice(page, { files: [] });
    const button = place(page, "mehrere").getByRole("button", { name: "Dateien auswählen" });
    await button.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__k2DropAsked === 1);
    await settled(page);
    expect(await chosen(page)).toEqual([]);
    expect(await place(page, "mehrere").getByRole("alert").count()).toBe(0);
    expect(dialogs()).toBe(0);
  });
});

test("one file at a time takes the first that fits", async () => {
  await withPage(async (page) => {
    await nextChoice(page, {
      files: [
        ["Bild.png", "image/png", 10],
        ["Vertrag.pdf", "application/pdf", 10],
        ["Anlage.pdf", "application/pdf", 10],
      ],
    });
    await place(page, "eine").getByRole("button", { name: "Dateien auswählen" }).click();
    await page.waitForFunction(() => window.__k2DropChosen.length > 1);
    expect(await chosen(page)).toEqual(["one:Vertrag.pdf", "one-reject:Bild.png"]);
  });
});

test("a chooser that fails says so in the place's words, not the cause's, in place of the hint until the next choice", async () => {
  await withPage(async (page) => {
    const here = place(page, "mehrere");
    await nextChoice(page, { fails: "TypeError: fetch failed (provider files)" });
    await here.getByRole("button", { name: "Dateien auswählen" }).click();
    await here.getByRole("alert").filter({ hasText: "Die Dateien konnten nicht geladen werden." }).waitFor();
    expect(await here.getByText("fetch failed").count()).toBe(0);
    expect(await here.getByText("mehrere").count()).toBe(0);
    await nextChoice(page, { files: [["Angebot.pdf", "application/pdf", 10]] });
    await here.getByRole("button", { name: "Dateien auswählen" }).click();
    await page.waitForFunction(() => window.__k2DropChosen.length > 0);
    await here.getByText("mehrere").waitFor();
    expect(await here.getByRole("alert").count()).toBe(0);
  });
});

test("a second press while the chooser runs asks nothing; the button stays as it is, in its place", async () => {
  await withPage(async (page, dialogs) => {
    // a chooser that answers when the test says so
    await page.evaluate(() => {
      window.__k2DropChoose = () =>
        new Promise((done) => {
          Object.assign(window, { __k2DropAnswer: () => done([new File(["x"], "Angebot.pdf", { type: "application/pdf" })]) });
        });
    });
    const button = place(page, "mehrere").getByRole("button", { name: "Dateien auswählen" });
    const before = await button.boundingBox();
    await button.click();
    await page.waitForFunction(() => window.__k2DropAsked === 1);
    await button.click();
    await settled(page);
    expect(await page.evaluate(() => window.__k2DropAsked)).toBe(1);
    expect(await button.isEnabled()).toBe(true);
    expect(await button.boundingBox()).toEqual(before);
    await page.evaluate(() => (window as unknown as { __k2DropAnswer: () => void }).__k2DropAnswer());
    await page.waitForFunction(() => window.__k2DropChosen.length > 0);
    expect(await chosen(page)).toEqual(["several:Angebot.pdf"]);
    // the next press asks again
    await nextChoice(page, { files: [] });
    await button.click();
    await page.waitForFunction(() => window.__k2DropAsked === 2);
    expect(dialogs()).toBe(0);
  });
});
