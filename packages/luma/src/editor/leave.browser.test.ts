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
    // The picture comes from its address, so it may arrive after the words. It is the 60 px one in the colour of photo-1.
    const picture = question(page).locator(".luma-asked img");
    await picture.waitFor();
    expect(await picture.count()).toBe(1);
    const shows = await picture.evaluate(async (image: HTMLImageElement) => {
      await image.decode();
      const context = document.createElement("canvas").getContext("2d")!;
      context.drawImage(image, 0, 0);
      return [image.naturalWidth, ...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    });
    expect(shows).toEqual([60, 90, 20, 90]);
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

  /** Photo 1 is being stored with its edit, and photo 2 has one that is not saved. `then` happens to photo 1 in the meantime. */
  const stored = async (then: readonly string[], query: Record<string, string> = {}) => {
    const opened = await open(3, { query });
    const { page } = opened;
    // The page may be gone at the end, so it tells what it got.
    const got: string[] = [];
    page.on("console", (message) => message.text().startsWith("got ") && got.push(message.text().slice(4)));
    await page.evaluate(() => {
      const push = window.host.saved.push.bind(window.host.saved);
      window.host.saved.push = (saved) => {
        console.info(`got ${saved.name} ${saved.width} × ${saved.height}`);
        return push(saved);
      };
    });
    await answers(page, { "photo-1": "wait" });
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.host.savedAs.length === 1);
    for (const key of then) await page.keyboard.press(key);
    await go(page, 2);
    await page.keyboard.press("r");
    await page.locator(".luma-facts .luma-dot").waitFor();
    await answers(page, { "photo-1": "take" });
    return { ...opened, got };
  };
  const [turned, plain, second] = ["photo-1 200 × 310", "photo-1 310 × 200", "photo-2 200 × 320"];
  const [undo, redo] = ["Control+z", "Control+Shift+z"];
  const meanwhile: Record<string, { then: string[]; has: string[] }> = {
    nothing: { then: [], has: [turned, second] },
    "the edit is taken back": { then: [undo], has: [turned, second, plain] },
    "the edit is taken back and made again": { then: [undo, redo], has: [turned, second] },
    "another edit is made": { then: ["r"], has: [turned, plain, second] },
    "another edit is made and taken back": { then: ["r", undo], has: [turned, second] },
  };
  for (const [what, { then, has }] of Object.entries(meanwhile))
    test(`while a photo is stored, ${what}: Save leaves once the caller has every photo as it is shown`, async () => {
      const { page, errors, got } = await stored(then);
      await button(page, "Close").click();
      await answer(page, "Save").click();
      await page.evaluate(() => window.host.release());
      await closed(page);
      expect(got).toEqual(has);
      expect(errors).toEqual([]);
      await page.close();
    });

  const ways: Record<string, { leave: (page: Page) => Promise<unknown>; isGone: (page: Page) => Promise<unknown> }> = {
    Escape: { leave: (page) => page.keyboard.press("Escape"), isGone: closed },
    "a dialog of the caller": {
      leave: (page) => page.evaluate(() => void window.host.handle!.mayLeave().then((may) => Object.assign(window, { may }))),
      isGone: (page) => page.waitForFunction(() => (window as unknown as { may?: boolean }).may === true),
    },
    "another page": {
      leave: (page) => page.getByRole("link", { name: "Elsewhere" }).click(),
      isGone: (page) => page.waitForURL("**/elsewhere"),
    },
    "a list without these photos": {
      leave: (page) => page.evaluate(() => window.host.setPhotos(window.host.photos().slice(2))),
      isGone: (page) => page.locator(".luma-facts", { hasText: "photo-3" }).waitFor(),
    },
  };
  for (const [what, { leave, isGone }] of Object.entries(ways))
    test(`an edit that was taken back while it was stored is stored again before ${what} leaves`, async () => {
      const { page, errors, got } = await stored([undo], { nav: "yes" });
      await leave(page);
      await question(page)
        .getByText("“photo-2” is not saved yet. “photo-1” is still being saved, and “Discard” stops that as well.")
        .waitFor();
      await answer(page, "Save").click();
      await page.evaluate(() => window.host.release());
      await isGone(page);
      expect(got).toEqual([turned, second, plain]);
      expect(errors).toEqual([]);
      await page.close();
    });

  test("when the second save of a photo fails, the editor stays, and tries it no third time", async () => {
    const { page, errors, got } = await stored([undo]);
    await button(page, "Close").click();
    await answer(page, "Save").click();
    await page.waitForFunction(() => window.host.savedAs.length === 2);
    await answers(page, { "photo-1": "refuse" });
    await page.evaluate(() => window.host.release());
    await page.getByText("“photo-1” is not saved.").waitFor();
    await question(page).waitFor({ state: "detached" });
    expect([got, await unsaved(page), await page.evaluate(() => window.host.closed)]).toEqual([[turned, second, plain], ["photo-1"], 0]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a save that runs already and fails ends it, whether it is waited for or another photo is being stored", async () => {
    for (const isFirst of [true, false]) {
      const { page, errors } = await open(3, { edited: [1, 2] });
      const [runs, other] = isFirst ? (["photo-1", "photo-2"] as const) : (["photo-2", "photo-1"] as const);
      await go(page, isFirst ? 1 : 2);
      await answers(page, { "photo-1": "wait", "photo-2": "wait" });
      await page.keyboard.press("Control+s");
      await page.waitForFunction(() => window.host.savedAs.length === 1);
      await page.evaluate(() => Object.assign(window, { refuse: window.host.refuse }));
      await button(page, "Close").click();
      await answer(page, "Save").click();
      if (!isFirst) await page.waitForFunction(() => window.host.savedAs.length === 2);
      await page.evaluate(() => (window as unknown as { refuse: () => void }).refuse());
      if (!isFirst) {
        // Its failure is told before the other photo is stored.
        await page.locator(`.luma-tile[aria-label^="photo-2,"] .luma-dot[data-failed]`).waitFor();
        await page.evaluate(() => window.host.release());
      }
      await question(page).waitFor({ state: "detached" });
      expect([await savedAs(page), await unsaved(page), await page.evaluate(() => window.host.closed)]).toEqual([
        isFirst ? [runs] : [runs, other],
        isFirst ? ["photo-1", "photo-2"] : ["photo-2"],
        0,
      ]);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("an export that fails while a photo is stored keeps the editor open and is told", async () => {
    const { page, errors } = await open(2, { query: { picker: "yes" }, edited: [2] });
    await go(page, 1);
    await page.evaluate(() => Object.assign(window.host, { picks: "wait" }));
    await page.keyboard.press("4");
    await page.locator(".luma-out button").click();
    await page.waitForFunction(() => window.host.files.length === 1);
    await answers(page, { "photo-2": "wait" });
    await button(page, "Close").click();
    await answer(page, "Save").click();
    await page.waitForFunction(() => window.host.savedAs.length === 1);
    await page.evaluate(() => window.host.break());
    await page.locator('.luma-tile[aria-label^="photo-1,"] .luma-dot[data-failed]').waitFor();
    await page.evaluate(() => window.host.release());
    await question(page).waitFor({ state: "detached" });
    await page.getByText("Not exported.").waitFor();
    expect(await page.evaluate(() => window.host.closed)).toBe(0);
    await page.close();
    // The page of the caller has no part in the disk, so the failure is reported there.
    expect(errors.filter((error) => !error.includes("The disk is full"))).toEqual([]);
  });

  test("Keep editing while an old save is waited for begins no other save", async () => {
    const { page, errors, got } = await stored([undo]);
    await button(page, "Close").click();
    await answer(page, "Save").click();
    await page.waitForFunction(() => window.host.savedAs.length === 2);
    await page.locator('.luma-tile[aria-label="photo-2, open"]').waitFor();
    await answer(page, "Keep editing").click();
    await question(page).waitFor({ state: "detached" });
    await page.evaluate(() => window.host.release());
    await page.locator('.luma-tile[aria-label="photo-1, not saved"]').waitFor();
    await Bun.sleep(700);
    expect([got, await unsaved(page), await page.evaluate(() => window.host.closed)]).toEqual([[turned, second], ["photo-1"], 0]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a photo that the caller takes away while the question stores it goes once it is stored", async () => {
    const { page, errors, got } = await stored([undo]);
    await button(page, "Close").click();
    await answer(page, "Save").click();
    await page.evaluate(() => window.host.setPhotos(window.host.photos().slice(1)));
    await settled(page);
    expect(await page.locator(".luma-tile").count()).toBe(3);
    await page.evaluate(() => window.host.release());
    await closed(page);
    expect(got).toEqual([turned, second, plain]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("when a save ends behind a question and leaves a photo unsaved, the answer does not cover it", async () => {
    const { page, errors } = await open(1);
    await answers(page, { "photo-1": "wait" });
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.host.savedAs.length === 1);
    await page.keyboard.press(undo);
    await button(page, "Close").click();
    const stop = page.getByRole("alertdialog", { name: "Stop saving?" });
    await stop.getByText("This picture is not stored yet.", { exact: true }).waitFor();
    await page.evaluate(() => window.host.release());
    await page.locator(".luma-facts .luma-dot").waitFor({ state: "attached" });
    await answers(page, { "photo-1": "take" });
    await stop.getByRole("button", { name: "Stop saving" }).click();
    await question(page).getByText("“photo-1” is not saved yet.", { exact: true }).waitFor();
    expect(await page.evaluate(() => window.host.closed)).toBe(0);
    await answer(page, "Save").click();
    await closed(page);
    expect(await page.evaluate(() => window.host.saved.map(({ width }) => width))).toEqual([200, 310]);
    expect(errors).toEqual([]);
    await page.close();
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
      .getByText("“photo-2” is not saved yet. “photo-1” is still being exported, and “Discard” stops that as well.")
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

  test("each question calls a save a save and an export an export", async () => {
    const files = (page: Page, count: number) => page.waitForFunction((count) => window.host.files.length === count, count);
    const words = {
      en: {
        close: "Close",
        both: "“photo-1” is not saved yet. “photo-1” is still being exported, and “Discard” stops that as well.",
        keep: "Keep editing",
        first: "Save changes?",
        saving: ["Stop saving?", "“photo-1” is not stored yet. “photo-1” is still being exported, and that stops as well.", "Keep saving"],
        exporting: [
          "Stop exporting?",
          "“photo-1” is still being exported. If you stop, only this file is missing. The picture stays saved.",
          "Stop exporting",
          "Keep exporting",
        ],
      },
      de: {
        close: "Schließen",
        both: "„photo-1“ ist noch nicht gespeichert. „photo-1“ wird noch exportiert, und „Verwerfen“ bricht auch das ab.",
        keep: "Weiter bearbeiten",
        first: "Änderungen speichern?",
        saving: [
          "Speichern abbrechen?",
          "„photo-1“ ist noch nicht abgelegt. „photo-1“ wird noch exportiert, und auch das bricht dann ab.",
          "Weiter speichern",
        ],
        exporting: [
          "Export abbrechen?",
          "„photo-1“ wird noch exportiert. Wenn du abbrichst, fehlt nur diese Datei. Das Bild bleibt gespeichert.",
          "Nicht exportieren",
          "Weiter exportieren",
        ],
      },
    } as const;
    for (const lang of ["en", "de"] as const) {
      const t = words[lang];
      const { page, errors } = await open(2, { query: { picker: "yes" }, lang });
      await page.evaluate(() => Object.assign(window.host, { picks: "wait", answer: "wait" }));
      await page.keyboard.press("4");
      await page.locator(".luma-out button").click();
      await files(page, 1);
      // The photo has an edit, and a file with it is still being written.
      await button(page, t.close).click();
      const first = page.getByRole("dialog", { name: t.first });
      await first.getByText(t.both, { exact: true }).waitFor();
      await first.getByRole("button", { name: t.keep }).click();
      // The edit is taken back while it is being stored.
      await page.keyboard.press("Control+s");
      await page.waitForFunction(() => window.host.savedAs.length === 1);
      await page.keyboard.press("Control+z");
      await button(page, t.close).click();
      const saving = page.getByRole("alertdialog", { name: t.saving[0] });
      await saving.getByText(t.saving[1], { exact: true }).waitFor();
      await saving.getByRole("button", { name: t.saving[2] }).click();
      // It is there again and saved, and only the file is still being written.
      await page.keyboard.press("Control+Shift+z");
      await page.evaluate(() => window.host.release());
      await page.locator(".luma-tile .luma-dot").waitFor({ state: "detached" });
      await button(page, t.close).click();
      const exporting = page.getByRole("alertdialog", { name: t.exporting[0] });
      await exporting.getByText(t.exporting[1], { exact: true }).waitFor();
      expect(await exporting.getByRole("button", { name: t.exporting[3] }).count()).toBe(1);
      await exporting.getByRole("button", { name: t.exporting[2] }).click();
      await closed(page);
      expect(errors).toEqual([]);
      await page.close();
    }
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
