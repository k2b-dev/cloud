import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { buildEditorPage, type EditorPage } from "../../test/editor-page";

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
const files = (page: Page) => page.evaluate(() => window.host.saved.length);
const isUnsaved = async (page: Page) => (await page.getByText("Not saved yet").count()) > 0;
const asksBeforeUnload = (page: Page) =>
  page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });

describe(`saving and leaving (${browserName})`, () => {
  for (const by of ["mouse", "keyboard"] as const)
    test(`the page shows that it saves before the work holds it, and a second press by ${by} meanwhile does nothing`, async () => {
      const { page, errors } = await edited();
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
    await button(page, "Save").click();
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
    await button(page, "Save").click();
    await page.waitForFunction(() => window.host.saved.length === 1);
    expect(await button(page, "Saving…").getAttribute("aria-disabled")).toBe("true");
    await page.getByRole("slider", { name: "Contrast" }).press("ArrowRight");
    await page.evaluate(() => window.host.release());
    await button(page, "Save").waitFor();
    expect(await isUnsaved(page)).toBe(true);
    await button(page, "Undo").click();
    await button(page, "Saved").waitFor();
    expect(await isUnsaved(page)).toBe(false);
    // Another size is another file, also without an edit.
    await page.getByRole("button", { name: "Output" }).click();
    await page.getByRole("textbox", { name: "Long edge" }).fill("500");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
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
    await button(page, "Save").click();
    await page.getByText("This device does not have enough memory for a picture of this size. Your edits are still here.").waitFor();
    expect([await files(page), await isUnsaved(page)]).toEqual([0, true]);
    await button(page, "Save with 1131 × 754 px").click();
    await button(page, "Saved").waitFor();
    expect(await page.evaluate(() => window.host.saved.map(({ width, height }) => [width, height]))).toEqual([[1131, 754]]);
    expect(await isUnsaved(page)).toBe(false);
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
    await button(page, "Save").click();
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
});
