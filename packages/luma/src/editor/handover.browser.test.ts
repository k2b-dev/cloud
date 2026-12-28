import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { buildEditorPage, type EditorPage } from "../../test/editor-page";
import { photo, png } from "../../test/files";

setDefaultTimeout(60_000);
let browser: Browser;
let host: EditorPage;
beforeAll(async () => {
  [browser, host] = await Promise.all([launchBrowser(), buildEditorPage()]);
}, launchHookMs);
afterAll(() => browser?.close());

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const tab = (page: Page, name: string) => page.locator(".luma-tabs").getByRole("button", { name, exact: true });
const saveButton = (page: Page) => page.locator(".luma-store button");
const exportButton = (page: Page) => page.locator(".luma-out button");
const state = (page: Page, words: string) => page.locator(".luma-state", { hasText: words }).waitFor();
const isUnsaved = async (page: Page) => (await page.locator(".luma-facts").getByText("Not saved yet").count()) > 0;
const isOff = async (page: Page) => (await saveButton(page).getAttribute("aria-disabled")) === "true";
const count = (page: Page) => page.evaluate(() => [window.host.saved.length, window.host.files.length]);
const waitFor = (page: Page, saved: number, files: number) =>
  page.waitForFunction(([saved, files]) => window.host.saved.length === saved && window.host.files.length === files, [
    saved,
    files,
  ] as const);
type Next = Partial<Pick<typeof window.host, "answer" | "picks">>;
const next = (page: Page, next: Next) => page.evaluate((next) => void Object.assign(window.host, next), next);
/** Opens a photo in a browser that asks for the place of a file. */
const open = async (...[query, options]: [query?: Record<string, string>, options?: Parameters<EditorPage["open"]>[2]]) => {
  const opened = await host.open(browser, { file: "photo", picker: "yes", ...query }, options);
  await opened.page.locator(".luma-picture canvas").first().waitFor();
  return opened;
};
const mirror = async (page: Page) => {
  await tab(page, "Crop").click();
  await button(page, "Mirror").click();
};

describe(`"Save" and "Export" (${browserName})`, () => {
  test("a save and an export at the same time both arrive, each says that it is busy, and only one picture is read at once", async () => {
    const { page, errors } = await open();
    await mirror(page);
    await page.evaluate((size) => {
      const seen = { now: 0, most: 0 };
      Object.assign(window, { seen });
      const read = window.createImageBitmap.bind(window);
      window.createImageBitmap = (async (file: Blob) => {
        // The page of the caller looks at finished files as well.
        if (file.size !== size) return read(file);
        seen.most = Math.max(seen.most, ++seen.now);
        await new Promise((resolve) => setTimeout(resolve, 300));
        const bitmap = await read(file);
        const close = bitmap.close.bind(bitmap);
        bitmap.close = () => {
          seen.now--;
          close();
        };
        return bitmap;
      }) as typeof window.createImageBitmap;
    }, photo.length);
    await next(page, { answer: "wait" });
    await tab(page, "Export").click();
    await page.getByRole("combobox", { name: "Format" }).click();
    await page.getByRole("option", { name: "PNG" }).click();
    await saveButton(page).click();
    await exportButton(page).click();
    for (const way of [saveButton(page), exportButton(page)]) expect(await way.getAttribute("aria-busy")).toBe("true");
    // The export does not wait for the caller, only for its turn with the memory.
    await exportButton(page).getByText("Exported", { exact: true }).waitFor();
    expect([await count(page), await saveButton(page).getAttribute("aria-busy"), await isUnsaved(page)]).toEqual([[1, 1], "true", true]);
    await page.evaluate(() => window.host.release());
    await state(page, "Saved");
    expect(await page.evaluate(() => (window as unknown as { seen: { most: number } }).seen.most)).toBe(1);
    expect(
      await page.evaluate(() => [window.host.saved[0]!, window.host.files[0]!].map(({ name, blob }) => `${name} ${blob.type}`)),
    ).toEqual(["photo image/jpeg", "photo.png image/png"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("an export is no save where the caller can save: the dot stays, and leaving still asks", async () => {
    const { page, errors } = await open();
    await mirror(page);
    await tab(page, "Export").click();
    await exportButton(page).click();
    await exportButton(page).getByText("Exported", { exact: true }).waitFor();
    expect([await isUnsaved(page), await isOff(page), await count(page)]).toEqual([true, false, [0, 1]]);
    await button(page, "Close").click();
    await page.getByRole("dialog", { name: "Save changes?" }).getByRole("button", { name: "Keep editing" }).click();
    await page.keyboard.press("Control+s");
    await waitFor(page, 1, 1);
    await state(page, "Saved");
    await button(page, "Close").click();
    await page.waitForFunction(() => window.host.closed === 1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("without a way to save there is no such button, Ctrl+S exports, and that counts as saved", async () => {
    const { page, errors } = await open({ exports: "yes" });
    await mirror(page);
    expect(await saveButton(page).count()).toBe(0);
    await page.keyboard.press("Control+s");
    await state(page, "Saved");
    expect([await isUnsaved(page), await count(page)]).toEqual([false, [0, 1]]);
    await button(page, "Close").click();
    await page.waitForFunction(() => window.host.closed === 1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a browser that does not ask for a place downloads the file, which nobody can call saved", async () => {
    const { page, errors } = await host.open(browser, { file: "photo", exports: "yes" });
    await page.locator(".luma-picture canvas").first().waitFor();
    await tab(page, "Export").click();
    await page.getByRole("textbox", { name: "File name" }).fill("Größe 2.0");
    for (const word of ["Export", "Download started"]) {
      const download = page.waitForEvent("download");
      await exportButton(page).getByText(word, { exact: true }).click();
      // WebKit on Linux gives the file "_" for a space.
      expect((await download).suggestedFilename().replace("_", " ")).toBe("Größe 2.0.jpg");
      await exportButton(page).getByText("Download started", { exact: true }).waitFor();
    }
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a failed save and a failed export are two messages, each with another try of the same", async () => {
    const { page, errors } = await open();
    await mirror(page);
    await next(page, { answer: "refuse", picks: "cancel" });
    await saveButton(page).click();
    await tab(page, "Export").click();
    await exportButton(page).click();
    const [save, exported] = ["Not saved.", "Not exported."].map((title) => page.locator(".k2-notice", { hasText: title }));
    await save!.getByText("There is no space left in this folder.").waitFor();
    await exported!.getByText("No file was chosen").waitFor();
    await next(page, { answer: "take", picks: "take" });
    await exported!.getByRole("button", { name: "Try again" }).click();
    await exportButton(page).getByText("Exported", { exact: true }).waitFor();
    expect(await exported!.count()).toBe(0);
    expect([await count(page), await save!.count(), await isUnsaved(page)]).toEqual([[1, 1], 1, true]);
    await save!.getByRole("button", { name: "Try again" }).click();
    await state(page, "Saved");
    expect([await count(page), await save!.count(), await isUnsaved(page)]).toEqual([[2, 1], 0, false]);
    // Nobody has to export, so a person can also leave it at that.
    await next(page, { picks: "cancel" });
    await page.getByRole("textbox", { name: "File name" }).fill("another");
    await exportButton(page).click();
    await exported!.getByRole("button", { name: "Dismiss" }).click();
    expect(await exported!.count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the button keeps the focus when it goes off, says why, and takes no press", async () => {
    const { page, errors } = await open();
    await mirror(page);
    await saveButton(page).focus();
    await page.keyboard.press("Enter");
    await state(page, "Saved");
    await page.locator(".luma-store button:not([aria-busy])").waitFor();
    const hasFocus = () => saveButton(page).evaluate((button) => button === document.activeElement);
    expect([await isOff(page), await hasFocus()]).toEqual([true, true]);
    expect(await saveButton(page).getAttribute("aria-description")).toBe("There are no changes to save.");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+s");
    await Bun.sleep(300);
    expect([await count(page), await hasFocus()]).toEqual([[1, 0], true]);
    // An edit turns it on again under the same focus.
    await page.keyboard.press("Control+z");
    expect([await isOff(page), await hasFocus()]).toEqual([false, true]);
    expect(errors).toEqual([]);
    await page.close();
  });

  /**
   * Drags and holds until the page shows the last move. WebKit answers before the page has it, and a slider follows it with the
   * next frame. Later than the press on "Save", it would be a new edit.
   */
  const drag = async (page: Page, from: [number, number], to: [number, number]) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.evaluate((end) => {
      const arrived = new Promise<void>((resolve) =>
        window.addEventListener("pointermove", ({ clientX }) => Math.abs(clientX - end) < 1 && requestAnimationFrame(() => resolve())),
      );
      Object.assign(window, { arrived });
    }, to[0]);
    await page.mouse.move(...to, { steps: 3 });
    await page.evaluate(() => (window as unknown as { arrived: Promise<void> }).arrived);
  };
  const unfinished: Record<string, (page: Page) => Promise<unknown>> = {
    "a crop under the pointer": async (page) => {
      await tab(page, "Crop").click();
      await settled(page);
      const { x, y } = (await page.locator('.luma-crop-handle[data-handle="nw"]').boundingBox())!;
      await drag(page, [x + 22, y + 22], [x + 122, y + 102]);
    },
    "a slider under the pointer": async (page) => {
      await tab(page, "Adjust").click();
      await settled(page);
      const { x, y, width, height } = (await page.getByRole("slider", { name: "Brightness" }).boundingBox())!;
      await drag(page, [x + width / 2, y + height / 2], [x + width * 0.8, y + height / 2]);
    },
    "a text that is being written": async (page) => {
      await page.keyboard.press("3");
      await page.keyboard.press("t");
      await page.waitForFunction(() => [...document.fonts].some(({ family }) => family.includes("Luma Plain")));
      await page.keyboard.press("Enter");
      await page.keyboard.type("Garden");
    },
  };
  for (const [what, begin] of Object.entries(unfinished))
    test(`the first press on "Save" counts for ${what}`, async () => {
      const { page, errors } = await open();
      await begin(page);
      // Only the text has no pointer on it, so there a real press takes the focus away from its field first.
      if (what.includes("pointer")) await saveButton(page).evaluate((button) => (button as HTMLElement).click());
      else await saveButton(page).click();
      await waitFor(page, 1, 0);
      await page.mouse.up();
      await state(page, "Saved");
      expect([await isUnsaved(page), await isOff(page)]).toEqual([false, true]);
      expect(errors).toEqual([]);
      await page.close();
    });

  test("in the field for the name, Enter takes it, Escape takes it back and closes nothing, and Ctrl+S saves", async () => {
    const { page, errors } = await open({ place: "dialog" });
    await tab(page, "Export").click();
    const name = page.getByRole("textbox", { name: "File name" });
    await name.fill("in/out.png");
    await name.press("Enter");
    expect([await name.inputValue(), await count(page)]).toEqual(["in-out", [0, 0]]);
    await name.fill("something else");
    await name.press("Escape");
    expect([await name.inputValue(), await page.getByRole("dialog", { name: "Edit the photo" }).count()]).toEqual(["in-out", 1]);
    // Without a name, the file has that of the photo.
    await name.fill("  ");
    await exportButton(page).click();
    await waitFor(page, 0, 1);
    expect([await name.inputValue(), await page.evaluate(() => window.host.files[0]!.name)]).toEqual(["photo", "photo.jpg"]);
    await mirror(page);
    await tab(page, "Export").click();
    await name.fill("a file of my own");
    await page.keyboard.press("Control+s");
    await waitFor(page, 1, 1);
    expect(await page.evaluate(() => window.host.saved[0]!.name)).toBe("photo");
    expect(errors).toEqual([]);
    await page.close();
  });

  test("in the field for the name, Ctrl+S exports under that name where there is no way to save", async () => {
    const { page, errors } = await open({ exports: "yes" });
    await tab(page, "Export").click();
    await page.getByRole("textbox", { name: "File name" }).fill("a file of my own");
    await page.keyboard.press("Control+s");
    await waitFor(page, 0, 1);
    expect(await page.evaluate(() => window.host.files[0]!.name)).toBe("a file of my own.jpg");
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a hidden mark is told beside the name before a save, in every area", async () => {
    const { page, errors } = await open({}, phone);
    await page.keyboard.press("3");
    await page.keyboard.press("a");
    await page.keyboard.press("Enter");
    await button(page, "Hide Arrow").click();
    for (const name of ["Crop", "Adjust", "Mark up", "Export"]) {
      await tab(page, name).tap();
      await state(page, "Without hidden marks");
    }
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a loaded photo keeps its edits when the caller changes everything about it after a save, and nothing is loaded again", async () => {
    let bytes: Uint8Array = photo;
    const asked: string[] = [];
    const { page, errors } = await host.open(
      browser,
      { picker: "yes" },
      {
        serve: (name) => {
          asked.push(name);
          return name.startsWith("small/") ? png(60, 40, () => [90, 120, 90, 255]) : bytes;
        },
      },
    );
    await page.evaluate(() => {
      const all = window.host.folder({ to: 3 }).map((photo) => ({ ...photo, name: `${photo.name}.heic` }));
      // The caller converts the first one.
      const { load } = all[0]!;
      all[0]!.load = async (options) => ({ source: (await load(options)) as Blob, originalType: "image/heic" });
      window.host.setPhotos(all);
    });
    const at = async (name: string) => {
      await page.locator(".luma-facts", { hasText: name }).waitFor();
      await page.locator(".luma-editor:not([data-loading]):not([inert])").waitFor();
    };
    const go = async (name: string) => {
      await page.getByRole("navigation", { name: "Pictures" }).getByRole("button", { name }).click();
      await at(name);
    };
    await at("photo-1.heic");
    await mirror(page);
    await saveButton(page).click();
    await state(page, "Saved");
    expect(await page.evaluate(() => [window.host.saved[0]!.name, window.host.saved[0]!.blob.type])).toEqual(["photo-1.jpg", "image/jpeg"]);
    // The address delivers another picture now, and the caller says so with a new name, a new size and a new small picture.
    bytes = png(500, 500, () => [200, 40, 40, 255]);
    await page.evaluate(() => {
      const [first, ...others] = window.host.photos();
      if (first!.source) throw new Error("The photo is one that the editor loads");
      const changed = { ...first!, name: "photo-1.jpg", size: { width: 500, height: 500 }, thumbnail: "/files/small/photo-1?version=2" };
      window.host.setPhotos([changed, ...others]);
    });
    await at("photo-1.jpg");
    await go("photo-2");
    await go("photo-1");
    expect([await isUnsaved(page), await isOff(page), await button(page, "Undo").isEnabled()]).toEqual([false, true, true]);
    await page.locator(".luma-size", { hasText: "1600 × 1067" }).waitFor();
    expect(asked.filter((name) => name === "photo-1")).toHaveLength(1);
    // The next save starts from the same file as the first one.
    await button(page, "Undo").click();
    await saveButton(page).click();
    await waitFor(page, 2, 0);
    expect(await page.evaluate(() => [window.host.saved[1]!.name, window.host.saved[1]!.width])).toEqual(["photo-1.jpg", 1600]);
    expect(errors).toEqual([]);
    await page.close();
  });

  for (const lang of ["de", "en"])
    test(`on a phone, everything at the top has one line and nothing moves with the state (${lang})`, async () => {
      const long = "Ein sehr langer Name für ein Foto aus dem Garten im Sommer.jpg";
      for (const width of [360, 390]) {
        const { page, errors } = await host.open(
          browser,
          { picker: "yes" },
          { ...phone, lang, viewport: { width, height: 844 }, serve: (name) => (name.startsWith("small/") ? undefined : photo) },
        );
        await page.evaluate((long) => {
          const all = window.host.folder({ to: 200, thumbnails: false }).map((photo) => ({ ...photo, name: long }));
          window.host.setPhotos(all, "folder/photo-198");
        }, long);
        await page.locator(".luma-picture canvas").first().waitFor();
        await page.locator(".luma-editor:not([data-loading])").waitFor();
        const places = async () => {
          await settled(page);
          return page.evaluate(() =>
            [".luma-close", ".luma-facts", ".luma-sign", ".luma-name", ".luma-position", ".luma-store", ".luma-store .k2-btn-label"].map(
              (part) => {
                const { left, right, top, bottom } = document.querySelector(part)!.getBoundingClientRect();
                return { part, left, right, top, bottom };
              },
            ),
          );
        };
        await page.keyboard.press("3");
        await page.keyboard.press("a");
        await page.keyboard.press("Enter");
        await page.locator(".luma-layers-list .k2-row-end button").first().click();
        await next(page, { answer: "wait" });
        const unsaved = await places();
        await saveButton(page).tap();
        await waitFor(page, 1, 0);
        const saving = await places();
        await page.evaluate(() => window.host.release());
        await state(page, lang === "de" ? "Gespeichert" : "Saved");
        await page.locator(".luma-store button:not([aria-busy])").waitFor();
        const saved = await places();
        expect([width, saving]).toEqual([width, unsaved]);
        expect([width, saved]).toEqual([width, unsaved]);
        const find = (part: string) => unsaved.find((one) => one.part === part)!;
        // In one line, from one edge to the other, and a name of which a person can read something.
        expect(new Set([".luma-close", ".luma-facts", ".luma-store"].map((part) => find(part).top)).size).toBe(1);
        expect([find(".luma-close").left, find(".luma-store").right]).toEqual([8, width - 8]);
        expect(find(".luma-facts").right).toBeLessThanOrEqual(find(".luma-store").left - 8);
        expect(find(".luma-name").right - find(".luma-name").left).toBeGreaterThan(40);
        expect(find(".luma-store .k2-btn-label").right).toBeLessThanOrEqual(width - 8);
        expect(errors).toEqual([]);
        await page.close();
      }
    });
});
