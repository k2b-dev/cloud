import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { buildEditorPage, type EditorPage } from "../../test/editor-page";
import { png } from "../../test/files";

setDefaultTimeout(60_000);
let browser: Browser;
let host: EditorPage;
beforeAll(async () => {
  [browser, host] = await Promise.all([launchBrowser(), buildEditorPage()]);
}, launchHookMs);
afterAll(() => browser?.close());

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const question = (page: Page) => page.getByRole("dialog", { name: "Save changes?" });
const answer = (page: Page, name: string) => question(page).getByRole("button", { name, exact: true });
const closed = (page: Page) => page.waitForFunction(() => window.host.closed === 1);
const savedAs = (page: Page) => page.evaluate(() => window.host.savedAs);
const answers = (page: Page, next: Record<string, "take" | "refuse" | "wait">) =>
  page.evaluate((next) => void Object.assign(window.host.answers, next), next);
const unsaved = (page: Page) =>
  page.locator(".luma-tile:has(.luma-dot)").evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("aria-label")!.split(",")[0]!));
const go = async (page: Page, number: number) => {
  await page.locator(`.luma-tile:is([aria-label="photo-${number}"], [aria-label^="photo-${number},"])`).click();
  await page.locator(".luma-facts", { hasText: `photo-${number}` }).waitFor();
  await page.locator(".luma-editor:not([data-loading]):not([inert])").waitFor();
};
type Options = Parameters<EditorPage["open"]>[2] & { query?: Record<string, string>; edited?: number[] };
/** A folder whose photos the editor loads. Each has a width of its own, and those in `edited` have a mirrored picture. */
const open = async (count: number, { query, edited = [1], ...options }: Options = {}) => {
  const asked: string[] = [];
  const opened = await host.open(browser, query ?? {}, {
    serve: (name) => {
      asked.push(name);
      const number = Number(name.split("-")[1]);
      return name.startsWith("small/")
        ? png(60, 40, () => [90, number * 20, 90, 255])
        : png(300 + number * 10, 200, (x) => [x % 256, 90, 60, 255]);
    },
    ...options,
  });
  const { page } = opened;
  await page.evaluate((to) => window.host.setPhotos(window.host.folder({ to })), count);
  await page.locator(".luma-picture canvas").first().waitFor();
  await page.locator(".luma-editor:not([data-loading]):not([inert])").waitFor();
  if (edited.length) await page.keyboard.press("1");
  for (const number of edited) {
    if (number > 1) await go(page, number);
    await page.keyboard.press("r");
    await page.locator(".luma-facts .luma-dot").waitFor();
  }
  return { ...opened, asked };
};

describe(`the question before edits are lost (${browserName})`, () => {
  test("it names the photo, shows its small picture, and Save stores it and leaves", async () => {
    const { page, errors } = await open(1);
    await button(page, "Close").click();
    await question(page).getByText("“photo-1” is not saved yet.").waitFor();
    expect(await question(page).locator(".luma-asked img").count()).toBe(1);
    const names = question(page).locator('[data-slot="foot"] button');
    expect(await names.allInnerTexts()).toEqual(["Keep editing", "Discard", "Save"]);
    expect(await answer(page, "Save").evaluate((button) => button === document.activeElement)).toBe(true);
    await answer(page, "Save").click();
    await closed(page);
    expect(await savedAs(page)).toEqual(["photo-1"]);
    expect(await question(page).count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("Discard leaves without a save, and without a way to save the question has only two answers", async () => {
    for (const saves of [true, false]) {
      const { page, errors } = await open(2, { query: saves ? {} : { exports: "yes" } });
      await button(page, "Close").click();
      const asked = saves ? question(page) : page.getByRole("alertdialog", { name: "Discard your edits?" });
      await asked.getByText(saves ? "“photo-1” is not saved yet." : "“photo-1” has edits that are not saved yet.").waitFor();
      expect(await asked.getByRole("button", { name: "Save", exact: true }).count()).toBe(saves ? 1 : 0);
      await asked.getByRole("button", { name: "Discard", exact: true }).click();
      await closed(page);
      expect(await savedAs(page)).toEqual([]);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("Save stores photos that were loaded later one after another, from the files that their edits belong to", async () => {
    const { page, errors, asked } = await open(4, { edited: [1, 3] });
    await go(page, 4);
    await answers(page, { "photo-1": "wait" });
    const before = asked.filter((name) => !name.startsWith("small/"));
    await button(page, "Close").click();
    await question(page).getByText("2 pictures are not saved yet.").waitFor();
    await answer(page, "Save").click();
    await page.waitForFunction(() => window.host.savedAs.length === 1);
    // The second one waits for the first, and another press changes nothing.
    await page.keyboard.press("Control+s");
    await answer(page, "Save").click({ force: true });
    await Bun.sleep(300);
    expect([await savedAs(page), await answer(page, "Save").getAttribute("aria-busy")]).toEqual([["photo-1"], "true"]);
    expect(await answer(page, "Discard").isDisabled()).toBe(true);
    await page.evaluate(() => window.host.release());
    await closed(page);
    expect(await page.evaluate(() => window.host.saved.map(({ name, width, height }) => `${name} ${width} × ${height}`))).toEqual([
      "photo-1 200 × 310",
      "photo-3 200 × 330",
    ]);
    expect(asked.filter((name) => !name.startsWith("small/"))).toEqual(before);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("when the second of three fails, the first is saved, the editor stays, names it, and another try goes on", async () => {
    const { page, errors } = await open(4, { edited: [1, 2, 3] });
    await answers(page, { "photo-2": "refuse" });
    await button(page, "Close").click();
    await answer(page, "Save").click();
    await question(page).waitFor({ state: "detached" });
    await page.getByText("“photo-2” is not saved.").waitFor();
    expect([await savedAs(page), await unsaved(page), await page.evaluate(() => window.host.closed)]).toEqual([
      ["photo-1", "photo-2"],
      ["photo-2", "photo-3"],
      0,
    ]);
    await answers(page, { "photo-2": "take" });
    await button(page, "Open the picture").click();
    await page.getByText("There is no space left in this folder. Your edits are still here.").waitFor();
    await button(page, "Try again").click();
    await page.locator(".luma-state", { hasText: "Saved" }).waitFor();
    await button(page, "Close").click();
    await question(page).getByText("“photo-3” is not saved yet.").waitFor();
    await answer(page, "Save").click();
    await closed(page);
    expect(await savedAs(page)).toEqual(["photo-1", "photo-2", "photo-2", "photo-3"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a save that runs already is not made twice, and an edit from meanwhile gets one of its own", async () => {
    for (const isEdited of [false, true]) {
      const { page, errors } = await open(2);
      await answers(page, { "photo-1": "wait" });
      await page.keyboard.press("Control+s");
      await page.waitForFunction(() => window.host.savedAs.length === 1);
      if (isEdited) await page.keyboard.press("r");
      await button(page, "Close").click();
      await answer(page, "Save").click();
      await answers(page, { "photo-1": "take" });
      await page.evaluate(() => window.host.release());
      await closed(page);
      const sizes = await page.evaluate(() => window.host.saved.map(({ width }) => width));
      expect(sizes).toEqual(isEdited ? [200, 310] : [200]);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("Keep editing is there while it saves: that save goes on, no other photo begins, and the editor stays", async () => {
    const { page, errors } = await open(3, { edited: [1, 2] });
    await answers(page, { "photo-1": "wait" });
    await button(page, "Close").click();
    await answer(page, "Save").click();
    await page.waitForFunction(() => window.host.savedAs.length === 1);
    await answer(page, "Keep editing").click();
    await question(page).waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.host.signal!.aborted)).toBe(false);
    await page.evaluate(() => window.host.release());
    await page.waitForFunction(() => document.querySelectorAll(".luma-tile .luma-dot").length === 1);
    await settled(page);
    await Bun.sleep(300);
    expect([await savedAs(page), await unsaved(page), await page.evaluate(() => window.host.closed)]).toEqual([
      ["photo-1"],
      ["photo-2"],
      0,
    ]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("an export that runs is waited for, and Discard would stop it", async () => {
    const { page, errors } = await open(2, { query: { picker: "yes" }, edited: [2] });
    await go(page, 1);
    await page.evaluate(() => {
      window.host.picks = "wait";
    });
    await page.keyboard.press("4");
    await page.locator(".luma-out button").click();
    await page.waitForFunction(() => window.host.files.length === 1);
    await button(page, "Close").click();
    await question(page)
      .getByText("“photo-2” is not saved yet. “photo-1” is still being saved, and “Discard” stops that as well.")
      .waitFor();
    await answer(page, "Save").click();
    await page.waitForFunction(() => window.host.savedAs.length === 1);
    await Bun.sleep(700);
    expect(await page.evaluate(() => window.host.closed)).toBe(0);
    await page.evaluate(() => window.host.goOn());
    await closed(page);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("Escape goes back to where the person was, from every way out", async () => {
    const { page, errors } = await open(2, { query: { nav: "yes" } });
    const address = page.url();
    const way = button(page, "Close");
    const ways = [
      () => way.press("Enter"),
      () => page.keyboard.press("Escape"),
      () => page.evaluate(() => void window.host.handle!.mayLeave()),
      () => page.evaluate(() => window.host.setPhotos(window.host.photos().slice(1))),
    ];
    await way.focus();
    for (const leave of ways) {
      await leave();
      await question(page).waitFor();
      await page.keyboard.press("Escape");
      await question(page).waitFor({ state: "detached" });
      expect(await way.evaluate((button) => button === document.activeElement)).toBe(true);
    }
    await page.getByRole("link", { name: "Elsewhere" }).click();
    await page.keyboard.press("Escape");
    await question(page).waitFor({ state: "detached" });
    expect([page.url(), await savedAs(page), await page.evaluate(() => window.host.closed)]).toEqual([address, [], 0]);
    // With Ctrl+S, the question saves as the editor does. Then the page goes on.
    await page.getByRole("link", { name: "Elsewhere" }).click();
    await question(page).waitFor();
    await page.keyboard.press("Control+s");
    await page.waitForURL("**/elsewhere");
    expect(errors).toEqual([]);
    await page.close();
  });

  test("when the caller takes a photo away, Save is about that photo only", async () => {
    const { page, errors } = await open(3, { edited: [1, 2] });
    await page.evaluate(() => window.host.setPhotos(window.host.photos().slice(1)));
    await question(page).getByText("“photo-1” is not saved yet.").waitFor();
    await answer(page, "Save").click();
    await page.locator(".luma-facts", { hasText: "1/2" }).waitFor();
    expect([await savedAs(page), await unsaved(page)]).toEqual([["photo-1"], ["photo-2"]]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("with many photos it shows three small pictures and how many more there are, and every answer has room on a phone", async () => {
    const { page, errors } = await open(6, { edited: [1, 2, 3, 4], lang: "de" });
    const german = page.getByRole("dialog", { name: "Änderungen speichern?" });
    const places = () => german.locator(".luma-asked > span").allInnerTexts();
    const ask = () => button(page, "Schließen").click();
    await ask();
    await german.getByText("4 Bilder sind noch nicht gespeichert.").waitFor();
    expect(await places()).toEqual(["", "", "", ""]);
    await german.getByRole("button", { name: "Weiter bearbeiten" }).click();
    await go(page, 5);
    await page.keyboard.press("r");
    await ask();
    await german.getByText("5 Bilder sind noch nicht gespeichert.").waitFor();
    expect(await places()).toEqual(["", "", "", "+2"]);
    for (const width of [1440, 390, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
      const buttons = await german.locator('[data-slot="foot"] button').evaluateAll((buttons) =>
        buttons.map((button) => {
          const { left, right, bottom } = button.getBoundingClientRect();
          return left >= 0 && right <= innerWidth && bottom <= innerHeight && button.scrollWidth <= button.clientWidth;
        }),
      );
      expect([width, ...buttons]).toEqual([width, true, true, true]);
      // The small pictures begin where the words do.
      const [pictures, words] = await Promise.all(
        [".luma-asked > span", ".k2-dialog-title"].map(async (part) => (await german.locator(part).first().boundingBox())!.x),
      );
      expect([width, pictures]).toEqual([width, words]);
    }
    expect(errors).toEqual([]);
    await page.close();
  });
});
