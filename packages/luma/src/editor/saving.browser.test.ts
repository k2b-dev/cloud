import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { buildEditorPage, type EditorPage } from "../../test/editor-page";
import { avif, gif } from "../../test/files";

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
/** The button that saves stands in the area "Export". */
const saveInExport = async (page: Page) => {
  await button(page, "Export").click();
  await button(page, "Save").click();
};
const files = (page: Page) => page.evaluate(() => window.host.saved.length);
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
  for (const by of ["mouse", "keyboard"] as const)
    test(`the page shows that it saves before the work holds it, and a second press by ${by} meanwhile does nothing`, async () => {
      const { page, errors } = await edited();
      await button(page, "Export").click();
      await page.evaluate(() => {
        const seen = { shown: 0, painted: 0, started: 0, ended: 0, presses: [] as number[] };
        Object.assign(window, { seen });
        const save = document.querySelector(".luma-save")!;
        new MutationObserver(() => {
          if (seen.shown || !save.textContent?.includes("Saving")) return;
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
      });
      const save = page.locator(".luma-save button");
      await save.focus();
      await settled(page);
      const place = (await save.boundingBox())!;
      const press = () => (by === "mouse" ? page.mouse.click(place.x + 20, place.y + 15) : page.keyboard.press("Enter"));
      const held = page.waitForEvent("console", (message) => message.text() === "held");
      await press();
      await held;
      // These presses wait in the browser until the page answers again.
      await Promise.all([press(), press()]);
      await button(page, "Saved").waitFor();
      const seen = await page.evaluate(
        () => (window as unknown as { seen: { shown: number; painted: number; started: number; ended: number; presses: number[] } }).seen,
      );
      expect(seen.shown).toBeGreaterThan(0);
      expect(seen.painted).toBeGreaterThan(seen.shown);
      expect(seen.started).toBeGreaterThanOrEqual(seen.painted);
      expect(seen.presses).toHaveLength(3);
      expect(seen.presses[1]!).toBeGreaterThanOrEqual(seen.ended);
      await Bun.sleep(300);
      expect(await files(page)).toBe(1);
      expect(await isUnsaved(page)).toBe(false);
      expect(errors).toEqual([]);
      await page.close();
    });

  test("a file that the caller refuses keeps the edits, says why, and can be tried again", async () => {
    const { page, errors } = await edited();
    await page.evaluate(() => {
      window.host.answer = "refuse";
    });
    await saveInExport(page);
    const problem = page.getByText("There is no space left in this folder. Your edits are still here.");
    await problem.waitFor();
    expect(await isUnsaved(page)).toBe(true);
    expect(await asksBeforeUnload(page)).toBe(true);
    await page.evaluate(() => {
      window.host.answer = "take";
    });
    await button(page, "Try again").click({ trial: false });
    await button(page, "Saved").waitFor();
    expect(await problem.count()).toBe(0);
    expect([await files(page), await isUnsaved(page), await asksBeforeUnload(page)]).toEqual([2, false, false]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("an edit while the caller stores the file is not marked as saved, and going back to the saved one is", async () => {
    const { page, errors } = await edited();
    await page.evaluate(() => {
      window.host.answer = "wait";
    });
    await saveInExport(page);
    await page.waitForFunction(() => window.host.saved.length === 1);
    expect(await button(page, "Saving…").getAttribute("aria-disabled")).toBe("true");
    await button(page, "Adjust").click();
    await page.getByRole("slider", { name: "Contrast" }).press("ArrowRight");
    await button(page, "Export").click();
    await page.evaluate(() => window.host.release());
    await button(page, "Save").waitFor();
    expect(await isUnsaved(page)).toBe(true);
    await button(page, "Undo").click();
    await button(page, "Saved").waitFor();
    expect(await isUnsaved(page)).toBe(false);
    // Another size is another file, also without an edit.
    await chooseSize(page, "Long edge");
    await page.getByRole("textbox", { name: "Long edge" }).fill("500");
    await page.keyboard.press("Enter");
    await button(page, "Save").waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  test("without enough memory a smaller size is offered, and only the person takes it", async () => {
    const { page, errors } = await edited();
    await page.evaluate(() => {
      // A browser that gives no file above one million pixels.
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
        if (this.width * this.height > 1_000_000) callback(null);
        else encode.call(this, callback, ...rest);
      };
    });
    await saveInExport(page);
    await page.getByText("This device does not have enough memory for a picture of this size. Your edits are still here.").waitFor();
    expect([await files(page), await isUnsaved(page)]).toEqual([0, true]);
    await button(page, "Save with 1131 × 754 px").click();
    await button(page, "Saved").waitFor();
    expect(await page.evaluate(() => window.host.saved.map(({ width, height }) => [width, height]))).toEqual([[1131, 754]]);
    expect(await isUnsaved(page)).toBe(false);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("an accepted smaller size is the size of the output, for the next try and until the full size comes back", async () => {
    const { page, errors } = await edited();
    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      const memory = { limit: 1_000_000 };
      Object.assign(window, { memory });
      HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
        if (this.width * this.height > memory.limit) callback(null);
        else encode.call(this, callback, ...rest);
      };
      window.host.answer = "refuse";
    });
    const limit = (limit: number) =>
      page.evaluate((limit) => Object.assign((window as unknown as { memory: object }).memory, { limit }), limit);
    const sizes = () => page.evaluate(() => window.host.saved.map(({ width, height }) => [width, height]));
    const smaller = button(page, "Save with 1131 × 754 px");
    const named = async (size: string, edge: string) => {
      await page.locator(".luma-size").getByText(size).waitFor();
      expect(await page.getByRole("textbox", { name: "Long edge" }).inputValue()).toBe(edge);
      await page.getByText(`The saved picture has ${size}`).waitFor();
    };

    await saveInExport(page);
    await smaller.click();
    // The caller refuses it. The next try is the same file, without the question again.
    await button(page, "Try again").waitFor();
    await page.evaluate(() => (window.host.answer = "take"));
    const before = await files(page);
    await button(page, "Try again").click();
    await button(page, "Saved").waitFor();
    expect((await sizes()).slice(before)).toEqual([[1131, 754]]);
    await named("1131 × 754 px", "1131");

    // The full size fails again. The caller has the smaller file already, so the button only says so.
    await chooseSize(page, "Original size");
    await button(page, "Save").click();
    await smaller.click();
    await button(page, "Saved").waitFor();
    expect([await smaller.count(), (await sizes()).length]).toEqual([0, before + 1]);

    await limit(Number.MAX_SAFE_INTEGER);
    await named("1131 × 754 px", "1131");
    await chooseSize(page, "Original size");
    await button(page, "Save").click();
    await button(page, "Saved").waitFor();
    expect((await sizes()).slice(before)).toEqual([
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
    const question = page.getByRole("alertdialog", { name: "Discard your edits?" });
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
    const question = page.getByRole("alertdialog", { name: "Discard your edits?" });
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
    await saveInExport(page);
    await page.waitForFunction(() => window.host.saved.length === 1);
    await page.evaluate(() => window.host.choose("logo"));
    const question = page.getByRole("alertdialog", { name: "Discard your edits?" });
    await question.getByRole("button", { name: "Keep editing" }).click();
    await page.waitForFunction(() => window.host.kept === 1);
    expect([await isUnsaved(page), await page.evaluate(() => window.host.signal!.aborted)]).toEqual([true, false]);
    await page.evaluate(() => window.host.choose("logo"));
    await question.getByRole("button", { name: "Discard" }).click();
    await page.getByText("logo", { exact: true }).waitFor();
    await page.waitForFunction(() => window.host.signal!.aborted);
    await page.evaluate(() => window.host.release());
    await button(page, "Export").click();
    await button(page, "Save").waitFor();
    expect([await isUnsaved(page), await asksBeforeUnload(page), await button(page, "Undo").isDisabled()]).toEqual([false, false, true]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a link to another page of the application asks first", async () => {
    const { page, errors } = await edited({ nav: "yes" });
    const address = page.url();
    await page.getByRole("link", { name: "Elsewhere" }).click();
    const question = page.getByRole("alertdialog", { name: "Discard your edits?" });
    await question.getByRole("button", { name: "Keep editing" }).click();
    expect([page.url(), await isUnsaved(page)]).toEqual([address, true]);
    await page.getByRole("link", { name: "Elsewhere" }).click();
    await question.getByRole("button", { name: "Discard" }).click();
    await page.waitForURL("**/elsewhere");
    expect(errors).toEqual([]);
    await page.close();
  });

  /** Opens a photo without an edit and saves it in another size, up to the moment at which the caller stores it. */
  const storing = async (query: Record<string, string> = {}) => {
    const opened = await host.open(browser, { file: "photo", ...query });
    const { page } = opened;
    await button(page, "Export").click();
    await chooseSize(page, "Long edge");
    await page.getByRole("textbox", { name: "Long edge" }).fill("800");
    await page.keyboard.press("Enter");
    await page.evaluate(() => {
      window.host.answer = "wait";
    });
    await button(page, "Save").click();
    await page.waitForFunction(() => window.host.saved.length === 1);
    expect(await isUnsaved(page)).toBe(false);
    return { ...opened, question: page.getByRole("alertdialog", { name: "Stop saving?" }) };
  };

  test("while the caller stores a file without an edit, every way out asks first", async () => {
    const { page, errors, question } = await storing({ nav: "yes" });
    const address = page.url();
    const ways: Record<string, () => Promise<unknown>> = {
      close: () => button(page, "Close").click(),
      escape: () => page.keyboard.press("Escape"),
      link: () => page.getByRole("link", { name: "Elsewhere" }).click(),
      photo: () => page.evaluate(() => window.host.choose("logo")),
    };
    for (const way of Object.values(ways)) {
      await way();
      await question.getByRole("button", { name: "Keep saving" }).click();
      await question.waitFor({ state: "detached" });
    }
    expect(await asksBeforeUnload(page)).toBe(true);
    await page.waitForFunction(() => window.host.kept === 1);
    expect(await page.evaluate(() => [window.host.closed, window.host.signal!.aborted])).toEqual([0, false]);
    expect(page.url()).toBe(address);
    // The file has arrived, so nothing is lost any more.
    await page.evaluate(() => window.host.release());
    await button(page, "Saved").waitFor();
    expect(await asksBeforeUnload(page)).toBe(false);
    await button(page, "Close").click();
    await page.waitForFunction(() => window.host.closed === 1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a dialog of the caller asks as well while the file is stored, and the person can stop it", async () => {
    const { page, errors, question } = await storing({ place: "dialog" });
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
    const { page, errors } = await host.open(browser, { file: "photo" });
    await page.locator(".luma-picture canvas").first().waitFor();
    await page.evaluate(() => {
      const read = window.createImageBitmap.bind(window);
      window.createImageBitmap = ((file: Blob) =>
        new Promise<void>((resolve) => Object.assign(window, { goOn: resolve })).then(() => read(file))) as typeof read;
    });
    await saveInExport(page);
    await page.waitForFunction(() => "goOn" in window);
    expect(await asksBeforeUnload(page)).toBe(true);
    await button(page, "Close").click();
    await page.getByRole("alertdialog", { name: "Stop saving?" }).getByRole("button", { name: "Stop saving" }).click();
    await page.waitForFunction(() => window.host.closed === 1);
    await page.evaluate(() => (window as unknown as { goOn: () => void }).goOn());
    await Bun.sleep(300);
    expect(await files(page)).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  const edge = (page: Page) => page.getByRole("textbox", { name: /^(Long edge|Lange Kante)/ });
  const ways: Record<string, (page: Page) => Promise<unknown>> = {
    "a click on Save": (page) => button(page, "Save").click(),
    "a click beside the panel": async (page) => {
      await page.locator(".luma-stage").click({ position: { x: 20, y: 400 } });
      await button(page, "Save").click();
    },
    Tab: async (page) => {
      await page.keyboard.press("Tab");
      await button(page, "Save").click();
    },
    Enter: async (page) => {
      await page.keyboard.press("Enter");
      await button(page, "Save").click();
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
        const { page, errors } = await host.open(browser, { file: "photo" });
        await button(page, "Export").click();
        await chooseSize(page, "Long edge");
        await edge(page).click();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.type("1200");
        await goOn(page);
        await page.waitForFunction(() => window.host.saved.length === 1);
        const { width, height } = await page.evaluate(() => window.host.saved[0]!);
        expect([way, width, height]).toEqual([way, 1200, 800]);
        expect(errors).toEqual([]);
        await page.close();
      }),
    );
  });

  test("a tap on Save takes the long edge as well", async () => {
    const { page, errors } = await host.open(
      browser,
      { file: "photo" },
      { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    );
    await button(page, "Export").tap();
    await chooseSize(page, "Long edge");
    await edge(page).tap();
    await edge(page).fill("1200");
    await button(page, "Save").tap();
    await page.waitForFunction(() => window.host.saved.length === 1);
    expect(await page.evaluate(() => window.host.saved[0]!.width)).toBe(1200);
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
      const { page, errors } = await host.open(browser, { file: "photo" }, { lang });
      await button(page, "Export").click();
      await chooseSize(page, lang === "de" ? "Lange Kante" : "Long edge");
      await edge(page).fill(text);
      await edge(page).press("Enter");
      expect([text, await edge(page).inputValue()]).toEqual([text, String(width)]);
      await button(page, lang === "de" ? "Speichern" : "Save").click();
      await page.waitForFunction(() => window.host.saved.length === 1);
      expect(await page.evaluate(() => window.host.saved[0]!.width)).toBe(width);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("a text that is no size of the picture is named, and nothing is saved in another size", async () => {
    const { page, errors } = await host.open(browser, { file: "photo" });
    await button(page, "Export").click();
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
    // Save brings the person back to the field, also from another area.
    for (const way of ["a click on Save", "a click beside the panel", "Ctrl+S in the field", "Ctrl+S in another area"]) {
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
    await page.waitForFunction(() => window.host.saved.length === 1);
    expect(await page.evaluate(() => window.host.saved[0]!.width)).toBe(1200);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("after every change of the crop, the field, the line below it and the saved file have the same size", async () => {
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
        await button(page, "Export").click();
        await chooseSize(page, "Long edge");
        await edge(page).fill(text);
        await button(page, "Crop").click();
      };
    const format: Step = async (page) => {
      await button(page, "Export").click();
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
            await page.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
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
      const { page, errors } = await host.open(browser, { file: "photo" });
      await page.locator(".luma-picture canvas").first().waitFor();
      await page.keyboard.press("1");
      for (const step of steps) await step(page);
      await button(page, "Export").click();
      // Another photo starts with its original size.
      if ((await edge(page).count()) === 0) await chooseSize(page, "Long edge");
      const field = Number(await edge(page).inputValue());
      const isWrong = (await edge(page).getAttribute("aria-invalid")) === "true";
      expect([name, await page.getByText("Enter a whole number").count()]).toEqual([name, isWrong ? 1 : 0]);
      const line = isWrong
        ? undefined
        : (await page.getByText("The saved picture has").innerText())
            .match(/(\d+) × (\d+)/)!
            .slice(1)
            .map(Number);
      await button(page, "Save").click();
      if (isWrong) {
        await edge(page).waitFor();
        expect([name, expected, field, await files(page)]).toEqual([name, "wrong", 1200, 0]);
      } else {
        await page.waitForFunction(() => window.host.saved.length === 1);
        const saved = await page.evaluate(() => [window.host.saved[0]!.width, window.host.saved[0]!.height]);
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

  test("the format that the editor names is the one of the file", async () => {
    for (const [file, name, type] of [
      ["photo", "JPEG", "image/jpeg"],
      ["logo", "PNG", "image/png"],
      ["avif", "JPEG", "image/jpeg"],
      ["gif", "PNG", "image/png"],
    ] as const) {
      const { page, errors } = await host.open(browser, { file }, { files: { avif, gif } });
      await page.locator(".luma-picture canvas").first().waitFor();
      expect([file, await page.locator(".luma-facts").innerText()]).toEqual([file, expect.stringMatching(new RegExp(`${name}$`))]);
      await button(page, "Export").click();
      expect(await page.getByRole("combobox", { name: "Format" }).innerText()).toContain(name);
      expect(await page.getByText(`This browser cannot save ${file.toUpperCase()}.`).count()).toBe(
        type === `image/${file}` || ["photo", "logo"].includes(file) ? 0 : 1,
      );
      await button(page, "Save").click();
      await page.waitForFunction(() => window.host.saved.length === 1);
      expect([file, await page.evaluate(() => window.host.saved[0]!.blob.type)]).toEqual([file, type]);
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
    expect([await seen(), await files(page)]).toEqual([[false], 0]);
    await page.keyboard.press("Control+s");
    await page.locator(".luma-state", { hasText: "Saved" }).waitFor();
    await page.getByRole("slider", { name: "Contrast" }).press("ArrowRight");
    await page.keyboard.press("Meta+s");
    await page.locator(".luma-state", { hasText: "Saved" }).waitFor();
    expect([await seen(), await files(page)]).toEqual([[false, true, true], 2]);
    expect(errors).toEqual([]);
    await page.close();
  });
});
