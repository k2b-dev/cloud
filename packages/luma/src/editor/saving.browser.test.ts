import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { buildEditorPage, type EditorPage } from "../../test/editor-page";
import { avif, gif, logo, photo } from "../../test/files";

setDefaultTimeout(60_000);
let browser: Browser;
let host: EditorPage;
beforeAll(async () => {
  [browser, host] = await Promise.all([launchBrowser(), buildEditorPage()]);
}, launchHookMs);
afterAll(() => browser?.close());

/** Opens a photo and makes one edit. */
const edited = async (query: Record<string, string> = {}) => {
  const opened = await host.open(browser, { file: "photo", ...query });
  await opened.page.getByRole("slider", { name: "Brightness" }).press("ArrowRight");
  await opened.page.getByText("Not saved yet").waitFor();
  return opened;
};
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** The area "Export", whose button has the same word. */
const area = (page: Page) => page.locator(".luma-tabs").getByRole("button", { name: "Export", exact: true });
const exportButton = (page: Page) => page.locator(".luma-out button");
const isExported = (page: Page) => exportButton(page).getByText("Exported", { exact: true }).waitFor();
/** The state beside the name. */
const isSaved = (page: Page) => page.locator(".luma-state", { hasText: "Saved" }).waitFor();
/** What the caller got to store, and what the person got as a file. */
const stored = (page: Page) => page.evaluate(() => window.host.saved.length);
const files = (page: Page) => page.evaluate(() => window.host.files.length);
const isFile = (page: Page) => page.waitForFunction(() => window.host.files.length === 1);
/** A caller without a way to save, and a browser that asks for the place of a file. */
const exportsOnly = { exports: "yes", picker: "yes" };
const isUnsaved = async (page: Page) => (await page.getByText("Not saved yet").count()) > 0;
const asksBeforeUnload = (page: Page) =>
  page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });

/** Chooses in "Export" which lengths limit the size. */
const chooseSize = async (page: Page, choice: string) => {
  await page.getByRole("combobox", { name: /^(Size|Größe)/ }).click();
  await page.getByRole("option", { name: new RegExp(`^${choice}( fits| passt|$)`) }).click();
};

describe(`saving and leaving (${browserName})`, () => {
  for (const [by, way] of [
    ["mouse", "save"],
    ["keyboard", "save"],
    ["mouse", "export"],
    ["keyboard", "export"],
  ] as const)
    test(`the page shows the ${way} before the work holds it, and a second press by ${by} meanwhile does nothing`, async () => {
      const { page, errors } = await edited({ picker: "yes" });
      await area(page).click();
      const place = way === "save" ? ".luma-store" : ".luma-out";
      await page.evaluate((place) => {
        const seen = { shown: 0, painted: 0, started: 0, ended: 0, presses: [] as number[] };
        Object.assign(window, { seen });
        const save = document.querySelector(place)!;
        new MutationObserver(() => {
          if (seen.shown || !/Saving|Exporting/.test(save.textContent ?? "")) return;
          seen.shown = performance.now();
          // The task after a frame is the first moment at which this text is on the screen.
          requestAnimationFrame(() => setTimeout(() => (seen.painted = performance.now()), 0));
        }).observe(save, { subtree: true, childList: true, characterData: true });
        for (const type of ["pointerdown", "keydown"]) save.addEventListener(type, () => seen.presses.push(performance.now()), true);
        // A browser that holds the page while it reads the photo, as WebKit does with a large one.
        const read = window.createImageBitmap.bind(window);
        window.createImageBitmap = ((file: Blob) => {
          if (!seen.started) console.info("held");
          seen.started ||= performance.now();
          while (performance.now() < seen.started + 1200);
          seen.ended ||= performance.now();
          return read(file);
        }) as typeof window.createImageBitmap;
      }, place);
      const save = page.locator(`${place} button`);
      await save.focus();
      await settled(page);
      const at = (await save.boundingBox())!;
      const press = () => (by === "mouse" ? page.mouse.click(at.x + 20, at.y + 15) : page.keyboard.press("Enter"));
      const held = page.waitForEvent("console", (message) => message.text() === "held");
      await press();
      await held;
      // These presses wait in the browser until the page answers again.
      await Promise.all([press(), press()]);
      await (way === "save" ? isSaved(page) : isExported(page));
      const seen = await page.evaluate(
        () => (window as unknown as { seen: { shown: number; painted: number; started: number; ended: number; presses: number[] } }).seen,
      );
      expect(seen.shown).toBeGreaterThan(0);
      expect(seen.painted).toBeGreaterThan(seen.shown);
      expect(seen.started).toBeGreaterThanOrEqual(seen.painted);
      expect(seen.presses).toHaveLength(3);
      expect(seen.presses[1]!).toBeGreaterThanOrEqual(seen.ended);
      await Bun.sleep(300);
      expect([await stored(page), await files(page)]).toEqual(way === "save" ? [1, 0] : [0, 1]);
      expect(await isUnsaved(page)).toBe(way === "export");
      expect(errors).toEqual([]);
      await page.close();
    });

  test("a photo that the caller refuses keeps the edits, says why, and can be tried again", async () => {
    const { page, errors } = await edited();
    await page.evaluate(() => {
      window.host.answer = "refuse";
    });
    await button(page, "Save").click();
    const problem = page.getByText("There is no space left in this folder. Your edits are still here.");
    await problem.waitFor();
    expect(await isUnsaved(page)).toBe(true);
    expect(await asksBeforeUnload(page)).toBe(true);
    await page.evaluate(() => {
      window.host.answer = "take";
    });
    await button(page, "Try again").click({ trial: false });
    await isSaved(page);
    expect(await problem.count()).toBe(0);
    expect([await stored(page), await isUnsaved(page), await asksBeforeUnload(page)]).toEqual([2, false, false]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("an edit while the caller stores the photo is not marked as saved, and going back to the saved one is", async () => {
    const { page, errors } = await edited();
    await page.evaluate(() => {
      window.host.answer = "wait";
    });
    await button(page, "Save").click();
    await page.waitForFunction(() => window.host.saved.length === 1);
    expect(await button(page, "Saving…").getAttribute("aria-disabled")).toBe("true");
    await page.getByRole("slider", { name: "Contrast" }).press("ArrowRight");
    await page.evaluate(() => window.host.release());
    await page.locator('.luma-store button:not([aria-disabled="true"])').waitFor();
    expect(await isUnsaved(page)).toBe(true);
    await button(page, "Undo").click();
    await isSaved(page);
    expect([await isUnsaved(page), await button(page, "Save").getAttribute("aria-disabled")]).toEqual([false, "true"]);
    // The photo before the first edit is not the stored one any more, so it can be saved as well.
    await button(page, "Undo").click();
    expect([await isUnsaved(page), await button(page, "Save").getAttribute("aria-disabled")]).toEqual([true, null]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("without enough memory an export offers a smaller size, and only the person takes it", async () => {
    const { page, errors } = await edited(exportsOnly);
    await page.evaluate(() => {
      // A browser that gives no file above one million pixels.
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
        if (this.width * this.height > 1_000_000) callback(null);
        else encode.call(this, callback, ...rest);
      };
    });
    await area(page).click();
    await exportButton(page).click();
    await page.getByText("This device does not have enough memory for a picture of this size. Your edits are still here.").waitFor();
    expect([await files(page), await isUnsaved(page)]).toEqual([0, true]);
    await button(page, "Save with 1131 × 754 px").click();
    await button(page, "Saved").waitFor();
    expect(await page.evaluate(() => window.host.files.map(({ width, height }) => [width, height]))).toEqual([[1131, 754]]);
    expect(await isUnsaved(page)).toBe(false);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("an accepted smaller size is the size of the output, for the next try and until the full size comes back", async () => {
    const { page, errors } = await edited(exportsOnly);
    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      const memory = { limit: 1_000_000 };
      Object.assign(window, { memory });
      HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
        if (this.width * this.height > memory.limit) callback(null);
        else encode.call(this, callback, ...rest);
      };
      window.host.picks = "cancel";
    });
    const limit = (limit: number) =>
      page.evaluate((limit) => Object.assign((window as unknown as { memory: object }).memory, { limit }), limit);
    const sizes = () => page.evaluate(() => window.host.files.map(({ width, height }) => [width, height]));
    const smaller = button(page, "Save with 1131 × 754 px");
    const named = async (size: string, edge: string) => {
      await page.locator(".luma-size").getByText(size).waitFor();
      expect(await page.getByRole("textbox", { name: "Long edge" }).inputValue()).toBe(edge);
      await page.getByText(`The file has ${size}`).waitFor();
    };

    await area(page).click();
    await exportButton(page).click();
    await smaller.click();
    // The person chooses no place for it. The next try is the same file, without the question again.
    await page.getByText("No file was chosen, so nothing was saved.").waitFor();
    await page.evaluate(() => (window.host.picks = "take"));
    await button(page, "Try again").click();
    await button(page, "Saved").waitFor();
    expect(await sizes()).toEqual([[1131, 754]]);
    await named("1131 × 754 px", "1131");

    // The full size fails again. The person has the smaller file already, so the button only says so.
    await chooseSize(page, "Original size");
    await exportButton(page).click();
    await smaller.click();
    await button(page, "Saved").waitFor();
    expect([await smaller.count(), (await sizes()).length]).toEqual([0, 1]);

    await limit(Number.MAX_SAFE_INTEGER);
    await named("1131 × 754 px", "1131");
    await chooseSize(page, "Original size");
    await exportButton(page).click();
    await button(page, "Saved").waitFor();
    expect(await sizes()).toEqual([
      [1131, 754],
      [1600, 1067],
    ]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("closing with unsaved edits asks first, once, and keeping them keeps everything", async () => {
    const { page, errors } = await edited();
    const closed = () => page.evaluate(() => window.host.closed);
    await button(page, "Close").click();
    const question = page.getByRole("dialog", { name: "Save changes?" });
    await question.waitFor();
    // The caller asks at the same time, and gets the same answer.
    const answer = page.evaluate(() => window.host.handle!.mayLeave());
    expect(await question.count()).toBe(1);
    await question.getByRole("button", { name: "Keep editing" }).click();
    expect(await answer).toBe(false);
    expect([await closed(), await isUnsaved(page)]).toEqual([0, true]);
    await page.keyboard.press("Escape");
    await question.getByRole("button", { name: "Discard" }).click();
    await page.waitForFunction(() => window.host.closed === 1);
    expect(await asksBeforeUnload(page)).toBe(false);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("without edits, or after going back to the start, nothing asks", async () => {
    const { page, errors } = await edited();
    await page.keyboard.press("Control+z");
    expect(await asksBeforeUnload(page)).toBe(false);
    expect(await page.evaluate(() => window.host.handle!.mayLeave())).toBe(true);
    await button(page, "Close").click();
    await page.waitForFunction(() => window.host.closed === 1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a dialog of the caller that wants to close asks as well", async () => {
    const { page, errors } = await edited({ place: "dialog" });
    const dialog = page.getByRole("dialog", { name: "Edit the photo" });
    await dialog.getByRole("button", { name: "Close" }).last().click();
    const question = page.getByRole("dialog", { name: "Save changes?" });
    await question.getByRole("button", { name: "Keep editing" }).click();
    expect(await isUnsaved(page)).toBe(true);
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await question.getByRole("button", { name: "Discard" }).click();
    await dialog.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
    await page.close();
  });

  test("another photo of the caller asks first, and then ends what still runs for the old one", async () => {
    const { page, errors } = await edited();
    await page.evaluate(() => {
      window.host.answer = "wait";
    });
    await button(page, "Save").click();
    await page.waitForFunction(() => window.host.saved.length === 1);
    await page.evaluate(() => window.host.choose("logo"));
    const question = page.getByRole("dialog", { name: "Save changes?" });
    await question.getByRole("button", { name: "Keep editing" }).click();
    await page.waitForFunction(() => window.host.kept === 1);
    expect([await isUnsaved(page), await page.evaluate(() => window.host.signal!.aborted)]).toEqual([true, false]);
    await page.evaluate(() => window.host.choose("logo"));
    await question.getByRole("button", { name: "Discard" }).click();
    await page.getByText("logo", { exact: true }).waitFor();
    await page.waitForFunction(() => window.host.signal!.aborted);
    await page.evaluate(() => window.host.release());
    await page.locator('.luma-store [aria-disabled="true"]:not([aria-busy])').waitFor();
    expect([await isUnsaved(page), await asksBeforeUnload(page), await button(page, "Undo").isDisabled()]).toEqual([false, false, true]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a link to another page of the application asks first", async () => {
    const { page, errors } = await edited({ nav: "yes" });
    const address = page.url();
    await page.getByRole("link", { name: "Elsewhere" }).click();
    const question = page.getByRole("dialog", { name: "Save changes?" });
    await question.getByRole("button", { name: "Keep editing" }).click();
    expect([page.url(), await isUnsaved(page)]).toEqual([address, true]);
    await page.getByRole("link", { name: "Elsewhere" }).click();
    await question.getByRole("button", { name: "Discard" }).click();
    await page.waitForURL("**/elsewhere");
    expect(errors).toEqual([]);
    await page.close();
  });

  /**
   * Nothing on the photo is unsaved, but it is still on its way: the caller stores an edit that the person took back meanwhile, or
   * the disk writes a file.
   */
  const storing = async (way: "save" | "export", query: Record<string, string> = {}) => {
    const opened = await (way === "save" ? edited(query) : host.open(browser, { file: "photo", picker: "yes", ...query }));
    const { page } = opened;
    await page.evaluate(() => Object.assign(window.host, { answer: "wait", picks: "wait" }));
    if (way === "save") {
      await button(page, "Save").click();
      await page.waitForFunction(() => window.host.saved.length === 1);
      await button(page, "Undo").click();
    } else {
      await area(page).click();
      await exportButton(page).click();
      await isFile(page);
    }
    expect(await isUnsaved(page)).toBe(false);
    return { ...opened, question: page.getByRole("alertdialog", { name: way === "save" ? "Stop saving?" : "Stop exporting?" }) };
  };

  for (const way of ["save", "export"] as const)
    test(`while a photo without an edit is on its way by ${way}, every way out asks first`, async () => {
      const { page, errors, question } = await storing(way, { nav: "yes" });
      const address = page.url();
      const ways: Record<string, () => Promise<unknown>> = {
        close: () => button(page, "Close").click(),
        escape: () => page.keyboard.press("Escape"),
        link: () => page.getByRole("link", { name: "Elsewhere" }).click(),
        photo: () => page.evaluate(() => window.host.choose("logo")),
      };
      const says =
        way === "save"
          ? "This picture is not stored yet."
          : "This picture is still being exported. If you stop, only this file is missing. The picture stays saved.";
      for (const leave of Object.values(ways)) {
        await leave();
        await question.getByText(says, { exact: true }).waitFor();
        await question.getByRole("button", { name: way === "save" ? "Keep saving" : "Keep exporting" }).click();
        await question.waitFor({ state: "detached" });
      }
      expect(await asksBeforeUnload(page)).toBe(true);
      await page.waitForFunction(() => window.host.kept === 1);
      expect(await page.evaluate(() => [window.host.closed, window.host.signal?.aborted ?? false])).toEqual([0, false]);
      expect(page.url()).toBe(address);
      if (way === "save") {
        // The caller has the edit now, and the photo is shown without it.
        await page.evaluate(() => window.host.release());
        await page.getByText("Not saved yet").waitFor({ state: "attached" });
        await button(page, "Redo").click();
        await isSaved(page);
      } else {
        await page.evaluate(() => window.host.goOn());
        await isExported(page);
      }
      // It has arrived, so nothing is lost any more.
      expect(await asksBeforeUnload(page)).toBe(false);
      await button(page, "Close").click();
      await page.waitForFunction(() => window.host.closed === 1);
      expect(errors).toEqual([]);
      await page.close();
    });

  test("a dialog of the caller asks as well while the file is stored, and the person can stop it", async () => {
    const { page, errors, question } = await storing("save", { place: "dialog" });
    const dialog = page.getByRole("dialog", { name: "Edit the photo" });
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await question.getByRole("button", { name: "Keep saving" }).click();
    await question.waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.host.signal!.aborted)).toBe(false);
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await question.getByRole("button", { name: "Stop saving" }).click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => window.host.signal!.aborted);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("while the file is still being made, closing asks as well, and stopping it hands nothing over", async () => {
    const { page, errors } = await host.open(browser, { file: "photo", picker: "yes" });
    await page.locator(".luma-picture canvas").first().waitFor();
    await page.evaluate(() => {
      const read = window.createImageBitmap.bind(window);
      window.createImageBitmap = ((file: Blob) =>
        new Promise<void>((resolve) => Object.assign(window, { goOn: resolve })).then(() => read(file))) as typeof read;
    });
    await area(page).click();
    await exportButton(page).click();
    await page.waitForFunction(() => "goOn" in window);
    expect(await asksBeforeUnload(page)).toBe(true);
    await button(page, "Close").click();
    await page.getByRole("alertdialog", { name: "Stop exporting?" }).getByRole("button", { name: "Stop exporting" }).click();
    await page.waitForFunction(() => window.host.closed === 1);
    await page.evaluate(() => (window as unknown as { goOn: () => void }).goOn());
    await Bun.sleep(300);
    expect(await files(page)).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  const edge = (page: Page) => page.getByRole("textbox", { name: /^(Long edge|Lange Kante)/ });
  const ways: Record<string, (page: Page) => Promise<unknown>> = {
    "a click on Export": (page) => exportButton(page).click(),
    "a click beside the panel": async (page) => {
      await page.locator(".luma-stage").click({ position: { x: 20, y: 400 } });
      await exportButton(page).click();
    },
    Tab: async (page) => {
      await page.keyboard.press("Tab");
      await exportButton(page).click();
    },
    Enter: async (page) => {
      await page.keyboard.press("Enter");
      await exportButton(page).click();
    },
    "Ctrl+S in the field": (page) => page.keyboard.press("Control+s"),
    "Ctrl+S in another area": async (page) => {
      await button(page, "Crop").click();
      await page.keyboard.press("Control+s");
    },
  };
  test("a long edge that stands in the field counts, however the person goes on", async () => {
    await Promise.all(
      Object.entries(ways).map(async ([way, goOn]) => {
        const { page, errors } = await host.open(browser, { file: "photo", ...exportsOnly });
        await area(page).click();
        await chooseSize(page, "Long edge");
        await edge(page).click();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.type("1200");
        await goOn(page);
        await isFile(page);
        const { width, height } = await page.evaluate(() => window.host.files[0]!);
        expect([way, width, height]).toEqual([way, 1200, 800]);
        expect(errors).toEqual([]);
        await page.close();
      }),
    );
  });

  test("a tap on Export takes the long edge as well", async () => {
    const { page, errors } = await host.open(
      browser,
      { file: "photo", ...exportsOnly },
      { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    );
    await area(page).tap();
    await chooseSize(page, "Long edge");
    await edge(page).tap();
    await edge(page).fill("1200");
    await exportButton(page).tap();
    await isFile(page);
    expect(await page.evaluate(() => window.host.files[0]!.width)).toBe(1200);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the long edge is read in the language of the editor, and the field shows the size that is used", async () => {
    for (const [lang, text, width] of [
      ["de", "1.200", 1200],
      ["en", "1,200", 1200],
      ["de", " 800 ", 800],
      ["en", "", 1600],
    ] as const) {
      const { page, errors } = await host.open(browser, { file: "photo", ...exportsOnly }, { lang });
      await area(page).click();
      await chooseSize(page, lang === "de" ? "Lange Kante" : "Long edge");
      await edge(page).fill(text);
      await edge(page).press("Enter");
      expect([text, await edge(page).inputValue()]).toEqual([text, String(width)]);
      await exportButton(page).click();
      await isFile(page);
      expect(await page.evaluate(() => window.host.files[0]!.width)).toBe(width);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("a text that is no size of the picture is named, and nothing is exported in another size", async () => {
    const { page, errors } = await host.open(browser, { file: "photo", ...exportsOnly });
    await area(page).click();
    await chooseSize(page, "Long edge");
    const problem = page.getByText("Enter a whole number from 1 to 1,600.");
    for (const text of ["abc", "0", "-5", "99999", "1.5", "1200 px"]) {
      await edge(page).fill("900");
      await problem.waitFor({ state: "detached" });
      await edge(page).fill(text);
      await problem.waitFor();
      await edge(page).press("Enter");
      expect(await edge(page).inputValue()).toBe(text);
    }
    expect(await edge(page).getAttribute("aria-invalid")).toBe("true");
    // Export brings the person back to the field, also from another area.
    for (const way of ["a click on Export", "a click beside the panel", "Ctrl+S in the field", "Ctrl+S in another area"]) {
      await ways[way]!(page);
      await problem.waitFor();
      expect([way, await edge(page).inputValue()]).toEqual([way, "1200 px"]);
      expect([way, await edge(page).evaluate((element) => element === document.activeElement)]).toEqual([way, true]);
    }
    await Bun.sleep(300);
    expect([await files(page), await button(page, "Saving…").count()]).toEqual([0, 0]);
    await edge(page).fill("1200");
    await problem.waitFor({ state: "detached" });
    await page.keyboard.press("Control+s");
    await isFile(page);
    expect(await page.evaluate(() => window.host.files[0]!.width)).toBe(1200);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("after every change of the crop, the field, the line below it and the file have the same size", async () => {
    type Step = (page: Page) => Promise<unknown>;
    const shape =
      (name: string): Step =>
      (page) =>
        page.getByRole("radio", { name, exact: true }).check({ force: true });
    const drag =
      (share: number): Step =>
      async (page) => {
        await settled(page);
        const [whole, crop] = [(await page.locator(".luma-picture").boundingBox())!, (await page.locator(".luma-crop").boundingBox())!];
        await page.mouse.move(crop.x + crop.width, crop.y + crop.height);
        await page.mouse.down();
        await page.mouse.move(whole.x + whole.width * share, whole.y + whole.height * share, { steps: 3 });
        await page.mouse.up();
      };
    const press =
      (name: string): Step =>
      (page) =>
        button(page, name).click();
    const write =
      (text: string): Step =>
      async (page) => {
        await area(page).click();
        await chooseSize(page, "Long edge");
        await edge(page).fill(text);
        await button(page, "Crop").click();
      };
    const format: Step = async (page) => {
      await area(page).click();
      await page.getByRole("combobox", { name: "Format" }).click();
      await page.getByRole("option", { name: "PNG" }).click();
      await button(page, "Crop").click();
    };
    /** Half of each length leaves about 800 pixels, so 1200 does not fit. */
    const tooLarge = [drag(0.5), write("1200")];
    const table: [name: string, steps: Step[], expected: number | "wrong" | "full"][] = [
      ["nothing", tooLarge, "wrong"],
      ["undo", [...tooLarge, press("Undo")], 1200],
      ["undo and redo", [...tooLarge, press("Undo"), press("Redo")], "full"],
      ["reset", [...tooLarge, press("Reset crop")], 1200],
      ["wider", [...tooLarge, drag(0.95)], 1200],
      ["a little wider", [...tooLarge, drag(0.6)], "wrong"],
      ["a shape", [...tooLarge, shape("Original")], 1200],
      ["rotate", [...tooLarge, press("Rotate right")], "wrong"],
      ["rotate back and forth, then undo all", [...tooLarge, press("Rotate right"), press("Undo"), press("Undo")], 1200],
      ["straighten", [...tooLarge, (page) => page.getByRole("slider", { name: "Straighten" }).press("Shift+ArrowRight")], "wrong"],
      ["another format", [...tooLarge, format], "wrong"],
      ["another format, then reset", [...tooLarge, format, press("Reset crop")], 1200],
      [
        "another photo",
        [
          ...tooLarge,
          async (page) => {
            await page.evaluate(() => window.host.choose("logo"));
            await page.getByRole("alertdialog", { name: "Discard your edits?" }).getByRole("button", { name: "Discard" }).click();
            await page.getByText("logo", { exact: true }).waitFor();
          },
        ],
        "full",
      ],
      ["narrower than the size", [write("600"), drag(0.25)], "full"],
      ["narrower and back", [write("600"), drag(0.25), press("Undo")], 600],
      ["the size of the crop, then wider", [drag(0.5), write("700"), press("Reset crop")], 700],
      ["full size of the crop, then wider", [drag(0.5), write(""), press("Reset crop")], 1600],
    ];
    const agree = async ([name, steps, expected]: (typeof table)[number]) => {
      const { page, errors } = await host.open(browser, { file: "photo", ...exportsOnly });
      await page.locator(".luma-picture canvas").first().waitFor();
      await page.keyboard.press("1");
      for (const step of steps) await step(page);
      await area(page).click();
      // Another photo starts with its original size.
      if ((await edge(page).count()) === 0) await chooseSize(page, "Long edge");
      const field = Number(await edge(page).inputValue());
      const isWrong = (await edge(page).getAttribute("aria-invalid")) === "true";
      expect([name, await page.getByText("Enter a whole number").count()]).toEqual([name, isWrong ? 1 : 0]);
      const line = isWrong
        ? undefined
        : (await page.getByText("The file has").innerText())
            .match(/(\d+) × (\d+)/)!
            .slice(1)
            .map(Number);
      await exportButton(page).click();
      if (isWrong) {
        await edge(page).waitFor();
        expect([name, expected, field, await files(page)]).toEqual([name, "wrong", 1200, 0]);
      } else {
        await isFile(page);
        const saved = await page.evaluate(() => [window.host.files[0]!.width, window.host.files[0]!.height]);
        expect([name, saved, Math.max(...saved)]).toEqual([name, line!, field]);
        if (typeof expected === "number") expect([name, field]).toEqual([name, expected]);
        else expect([name, expected]).toEqual([name, "full"]);
      }
      expect(errors).toEqual([]);
      await page.close();
    };
    // A few at a time, because each has a browser page with a photo.
    for (let row = 0; row < table.length; row += 5) await Promise.all(table.slice(row, row + 5).map(agree));
  });

  test("a photo is stored and exported in the format that the editor names, under a name that fits it", async () => {
    for (const [file, name, type, stored] of [
      ["photo.jpeg", "JPEG", "image/jpeg", "photo.jpeg"],
      ["logo.v2", "PNG", "image/png", "logo.v2"],
      ["garden.avif", "JPEG", "image/jpeg", "garden.jpg"],
      ["moving.gif", "PNG", "image/png", "moving.png"],
    ] as const) {
      const { page, errors } = await host.open(
        browser,
        { file, picker: "yes" },
        { files: { "photo.jpeg": photo, "logo.v2": logo, "garden.avif": avif, "moving.gif": gif } },
      );
      await page.locator(".luma-picture canvas").first().waitFor();
      expect([file, await page.locator(".luma-facts").innerText()]).toEqual([file, expect.stringMatching(new RegExp(`${name}$`))]);
      await area(page).click();
      expect(await page.getByRole("combobox", { name: "Format" }).innerText()).toContain(name);
      const isKept = stored === file;
      expect(await page.getByText(/^This browser cannot save (AVIF|GIF)\.$/).count()).toBe(isKept ? 0 : 1);
      await exportButton(page).click();
      await isFile(page);
      await button(page, "Crop").click();
      await button(page, "Mirror").click();
      await button(page, "Save").click();
      await isSaved(page);
      const [given, exported] = await page.evaluate(() =>
        [window.host.saved[0]!, window.host.files[0]!].map(({ name, blob }) => ({ name, type: blob.type })),
      );
      const ending = type === "image/png" ? ".png" : ".jpg";
      const stem = file.replace(/\.(jpeg|avif|gif)$/, "");
      expect([given, exported]).toEqual([
        { name: stored, type },
        { name: `${stem}${ending}`, type },
      ]);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("Ctrl+S and Cmd+S save, and the browser does not take the key", async () => {
    const { page, errors } = await edited();
    await page.evaluate(() => {
      const seen: boolean[] = [];
      Object.assign(window, { seen });
      window.addEventListener("keydown", (event) => {
        if (event.key === "s") seen.push(event.defaultPrevented);
      });
    });
    const seen = () => page.evaluate(() => (window as unknown as { seen: boolean[] }).seen);
    await page.keyboard.press("s");
    await Bun.sleep(300);
    expect([await seen(), await stored(page)]).toEqual([[false], 0]);
    await page.keyboard.press("Control+s");
    await page.locator(".luma-state", { hasText: "Saved" }).waitFor();
    await page.getByRole("slider", { name: "Contrast" }).press("ArrowRight");
    await page.keyboard.press("Meta+s");
    await page.locator(".luma-state", { hasText: "Saved" }).waitFor();
    expect([await seen(), await stored(page)]).toEqual([[false, true, true], 2]);
    expect(errors).toEqual([]);
    await page.close();
  });
});
