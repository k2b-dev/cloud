import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../packages/ui/test/dialog-small-window";
import { buildFilesDialogs, openFilesDialogs } from "./files-dialogs.fixture";

let harness: string;
let browser: Browser;
beforeAll(async () => {
  [harness, browser] = await Promise.all([buildFilesDialogs(), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const widths = [1440, 390];
type Question = Parameters<typeof window.openReplace>[0];
const names = (count: number) => Array.from({ length: count }, (_, index) => `file-${index + 1}.jpg`);
const ask = async (page: Page, question: Question) => {
  await page.evaluate((value) => window.openReplace(value), question);
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await settled(page);
  return dialog;
};
const said = async (page: Page, dialog: Locator) => {
  await dialog.waitFor({ state: "detached" });
  return page.evaluate(() => window.answer);
};
const heading = (dialog: Locator) => dialog.getByRole("heading").first().innerText();
const cards = (dialog: Locator) =>
  dialog.locator(".k2-tile-button").evaluateAll((all) => all.map((card) => (card as HTMLElement).innerText.split("\n").filter(Boolean)));
const foot = (dialog: Locator) =>
  dialog
    .locator('[data-slot="foot"] .k2-bar-end')
    .getByRole("button")
    .evaluateAll((all) => all.map((button) => button.getAttribute("aria-label") ?? (button as HTMLElement).innerText.trim()));

for (const width of widths)
  test(`${width} px: the title counts, each card says what becomes of the files, and nothing moves`, async () => {
    const { page, errors } = await openFilesDialogs(browser, harness, { width, lang: "de" });
    try {
      let dialog = await ask(page, { names: names(2), total: 3, versioned: true });
      expect(await heading(dialog)).toBe("2 der 3 Dateien gibt es hier schon");
      expect(await dialog.getByText("file-1.jpg und file-2.jpg", { exact: true }).count()).toBe(1);
      expect(await cards(dialog)).toEqual([
        ["Nur die neue", "Die beiden vorhandenen bleiben, wie sie sind."],
        ["Alle drei", "Die beiden vorhandenen werden ersetzt. Ihr alter Stand bleibt meist als Version."],
      ]);
      const main = () => dialog.locator('button[type="submit"]');
      const before = await dialogPlaces(dialog);
      expect(await main().innerText()).toContain("1 Datei hochladen");
      await dialog.getByRole("radio", { name: /^Alle drei/ }).check();
      expect(await main().innerText()).toContain("3 Dateien hochladen");
      expect(await dialogPlaces(dialog)).toEqual(before);
      expect(await inSmallWindow(dialog, 300)).toEqual({ buttons: true, end: true });
      await main().click();
      expect(await said(page, dialog)).toBe("overwrite");
      dialog = await ask(page, { names: names(2), total: 3, versioned: true });
      await main().click();
      expect(await said(page, dialog)).toBe("skip");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

test("with no new file, or only one file, a short question offers only what makes sense", async () => {
  const { page } = await openFilesDialogs(browser, harness, {});
  try {
    for (const [question, title, words] of [
      [
        { names: ["Plan.pdf"], total: 1, versioned: false },
        "“Plan.pdf” is already here",
        "Replace the existing file? Its old content is gone afterwards.",
      ],
      [
        { names: names(2), total: 2, versioned: true },
        "Both files are already here",
        "Replace the existing files? Their old content usually stays as a version.",
      ],
      [
        { names: names(5), total: 5, versioned: true },
        "All 5 files are already here",
        "Replace the existing files? Their old content usually stays as a version.",
      ],
    ] as const) {
      for (const [button, answer] of [
        ["Skip", "skip"],
        ["Replace", "overwrite"],
      ] as const) {
        const dialog = await ask(page, { ...question, names: [...question.names] });
        expect(await heading(dialog)).toBe(title);
        expect(await dialog.getByText(words, { exact: true }).count()).toBe(1);
        expect(await dialog.getByRole("radio").count()).toBe(0);
        // the harmless answer has the focus first, as before
        expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Skip");
        await dialog.getByRole("button", { name: button }).click();
        expect(await said(page, dialog)).toBe(answer);
      }
    }
  } finally {
    await page.close();
  }
}, 30_000);

test("the words follow the counts, and a storage without versions says that the old content is gone", async () => {
  const { page } = await openFilesDialogs(browser, harness, {});
  try {
    for (const [there, total, title, list, first, second, button] of [
      [
        1,
        2,
        "1 of the 2 files is already here",
        "file-1.jpg",
        ["Only the new one", "The existing one stays as it is."],
        ["Both", "The existing one is replaced. Its old content is gone afterwards."],
        "Upload 1 file",
      ],
      [
        4,
        13,
        "4 of the 13 files are already here",
        "file-1.jpg, file-2.jpg, file-3.jpg, and file-4.jpg",
        ["Only the 9 new ones", "The 4 existing ones stay as they are."],
        ["All 13", "The 4 existing ones are replaced. Their old content is gone afterwards."],
        "Upload 9 files",
      ],
      [
        40,
        52,
        "40 of the 52 files are already here",
        "file-1.jpg, file-2.jpg, file-3.jpg, and 37 others",
        ["Only the 12 new ones", "The 40 existing ones stay as they are."],
        ["All 52", "The 40 existing ones are replaced. Their old content is gone afterwards."],
        "Upload 12 files",
      ],
    ] as const) {
      const dialog = await ask(page, { names: names(there), total, versioned: false });
      expect(await heading(dialog)).toBe(title);
      expect(await dialog.getByText(list, { exact: true }).count()).toBe(1);
      expect(await cards(dialog)).toEqual([[...first], [...second]]);
      expect((await foot(dialog))[0]).toBe("Cancel");
      expect(await dialog.locator('button[type="submit"]').innerText()).toContain(button);
      await page.keyboard.press("Escape");
      expect(await said(page, dialog)).toBeNull();
    }
  } finally {
    await page.close();
  }
}, 30_000);

test("the keyboard and every way out answer as before", async () => {
  const { page } = await openFilesDialogs(browser, harness, {});
  const question = { names: names(2), total: 3, versioned: true };
  try {
    // Enter takes the harmless answer that has the focus
    let dialog = await ask(page, question);
    await page.keyboard.press("Enter");
    expect(await said(page, dialog)).toBe("skip");
    dialog = await ask(page, question);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    expect(await said(page, dialog)).toBe("overwrite");
    for (const leave of [
      () => page.keyboard.press("Escape"),
      () => page.mouse.click(5, 5),
      () => dialog.getByRole("button", { name: "Cancel" }).click(),
      () => page.evaluate(() => window.endUpload()),
    ]) {
      dialog = await ask(page, question);
      await dialog.getByRole("radio", { name: /^All three/ }).check();
      await leave();
      expect(await said(page, dialog)).toBeNull();
    }
  } finally {
    await page.close();
  }
}, 30_000);
