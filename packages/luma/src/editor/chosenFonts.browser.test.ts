import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser } from "playwright";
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

/** Empty sheets, so that every dark pixel belongs to the text. */
const sheet = png(800, 600, () => [255, 255, 255, 255]);
const files = { Headline: "anton", Serif: "lora" };
type Late = keyof typeof files;

/**
 * Two photos. The first one has a selected text in "Plain" and is saved. Then the person chooses "Headline", whose file is
 * held back until the test lets it go or fail.
 */
const begin = async () => {
  const opened = await host.open(browser, { file: "one,two" }, { files: { one: sheet, two: sheet } });
  const { page } = opened;
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
  await page.locator(".luma-picture canvas").first().waitFor();

  const ways = Object.fromEntries(Object.values(files).map((file) => [file, { ...Promise.withResolvers<void>(), isBroken: false }]));
  for (const [file, way] of Object.entries(ways))
    await page.route(
      (url) => url.pathname.includes(file),
      async (route) => {
        await way.promise;
        await (way.isBroken ? route.abort() : route.fallback());
      },
    );
  const answer = async (name: Late, isBroken: boolean) => {
    const way = ways[files[name]]!;
    way.isBroken = isBroken;
    way.resolve();
    if (isBroken) return;
    await page.waitForFunction((name) => [...document.fonts].some(({ family }) => family.includes(`Luma ${name}`)), name);
    await settled(page);
  };

  /** After a file failed, the next try gets it. */
  const repair = (name: Late) => {
    ways[files[name]]!.isBroken = false;
  };

  /** Where the dark pixels of the preview or of the last file begin and end, in thousandths of its width. */
  const ink = async (from: "preview" | "file" = "preview") => {
    await settled(page);
    return page.evaluate(async (from) => {
      const canvas = document.createElement("canvas");
      const source =
        from === "preview"
          ? document.querySelector<HTMLCanvasElement>(".luma-picture canvas")!
          : await createImageBitmap(window.host.saved.at(-1)!.blob);
      Object.assign(canvas, { width: 1000, height: 750 });
      const context = canvas.getContext("2d")!;
      context.imageSmoothingQuality = "high";
      context.drawImage(source, 0, 0, 1000, 750);
      const { data } = context.getImageData(0, 0, 1000, 750);
      const columns = new Set<number>();
      for (let pixel = 0; pixel < data.length / 4; pixel++) if (data[pixel * 4]! < 128) columns.add(pixel % 1000);
      return [Math.min(...columns), Math.max(...columns)];
    }, from);
  };
  const near = (a: number[], b: number[]) => a.every((at, side) => Math.abs(at - b[side]!) <= 4);
  /** The picture follows with a later frame, so this asks until it is there. */
  const isDrawn = async (inPlain: boolean) => {
    for (let turn = 0; turn < 40; turn++) {
      if (near(await ink(), plain) === inPlain) return;
      await Bun.sleep(50);
    }
    expect({ inPlain, ink: await ink() }).toEqual({ inPlain, ink: plain });
  };
  const count = () => page.evaluate(() => window.host.saved.length);
  /** The person has this many files, and the last one has the font that the person sees. */
  const hasFile = async (number: number) => {
    await page.waitForFunction((number) => window.host.saved.length === number, number);
    const [file, shown] = [await ink("file"), await ink()];
    expect({ file, isAsShown: near(file, shown) }).toEqual({ file, isAsShown: true });
  };
  const pick = async (name: Late) => {
    await button(/^Font: /).click();
    await page.getByRole("dialog", { name: "Font" }).getByRole("button", { name, exact: true }).click();
    await button(`Font: ${name}`).waitFor();
  };
  const go = async (name: "one" | "two") => {
    await page
      .getByRole("navigation", { name: "Pictures" })
      .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
      .click();
    await page.locator(".luma-facts", { hasText: name }).waitFor();
    await page.locator(".luma-editor:not([inert])").waitFor();
    await settled(page);
  };
  const select = () => page.locator(".luma-layers").getByRole("button", { name: "“Größe äöü ß €”", exact: true }).click();
  const state = (word: string) => page.locator(".luma-state", { hasText: word }).waitFor();
  const isUnsaved = async () => (await page.locator(".luma-facts .luma-dot").count()) > 0;

  await page.keyboard.press("3");
  await page.keyboard.press("t");
  await page.waitForFunction(() => [...document.fonts].some(({ family }) => family.includes("Luma Plain")));
  await page.getByRole("radio", { name: "Black", exact: true }).check({ force: true });
  await settled(page);
  const box = (await page.locator(".luma-marks").boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.4);
  await page.keyboard.insertText("Größe äöü ß €");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+s");
  await state("Saved");
  const plain = await ink();
  await pick("Headline");
  return { ...opened, button, answer, repair, isDrawn, count, hasFile, pick, go, select, state, isUnsaved };
};
type Editor = Awaited<ReturnType<typeof begin>>;
const notLoaded = "The font “Headline” could not be loaded.";

const cases: Record<string, (editor: Editor) => Promise<void>> = {
  "Save waits for it": async ({ page, button, answer, isDrawn, count, hasFile }) => {
    await button("Export").click();
    await button("Save").click();
    await page.locator('.luma-save [aria-busy="true"]').waitFor();
    // Longer than the button is busy for any photo, and than the notice about a slow font takes to appear.
    await page.getByText("The font is loading").waitFor();
    await Bun.sleep(700);
    expect([await count(), await page.locator('.luma-save [aria-busy="true"]').count()]).toEqual([1, 1]);
    await answer("Headline", false);
    await isDrawn(false);
    await hasFile(2);
    await button("Saved").waitFor();
  },
  "Ctrl+S waits for it, also while another photo is open": async ({ page, answer, isDrawn, count, hasFile, go, state, isUnsaved }) => {
    await page.keyboard.press("Control+s");
    await state("Saving");
    await go("two");
    expect(await count()).toBe(1);
    await answer("Headline", false);
    await page.waitForFunction(() => window.host.saved.length === 2);
    await go("one");
    await isDrawn(false);
    await hasFile(2);
    await state("Saved");
    expect(await isUnsaved()).toBe(false);
  },
  "Close asks, because the font is not saved": async ({ page, button, answer, isDrawn, hasFile, isUnsaved }) => {
    const question = page.getByRole("alertdialog", { name: "Discard your edits?" });
    expect(await isUnsaved()).toBe(true);
    await button("Close").click();
    await question.waitFor();
    await button("Keep editing").click();
    await question.waitFor({ state: "hidden" });
    await answer("Headline", false);
    await isDrawn(false);
    await page.keyboard.press("Control+s");
    await hasFile(2);
    await button("Close").click();
    await page.waitForFunction(() => window.host.closed === 1);
  },
  "another photo changes nothing": async ({ page, button, answer, isDrawn, go, select }) => {
    await page.getByText("The font is loading").waitFor();
    await go("two");
    // The other photo waits for nothing.
    expect(await page.getByText("The font is loading").count()).toBe(0);
    await answer("Headline", false);
    await go("one");
    await isDrawn(false);
    await select();
    await button("Font: Headline").waitFor();
  },
  "it also arrives after the person came back": async ({ button, answer, isDrawn, go, select }) => {
    await go("two");
    await go("one");
    await select();
    await button("Font: Headline").waitFor();
    await isDrawn(true);
    await answer("Headline", false);
    await isDrawn(false);
  },
  "undo takes it back, and redo brings it again": async ({ page, button, answer, isDrawn, state, isUnsaved }) => {
    await page.keyboard.press("Control+z");
    await button("Font: Plain").waitFor();
    await state("Saved");
    await answer("Headline", false);
    await isDrawn(true);
    expect(await isUnsaved()).toBe(false);
    await page.keyboard.press("Control+Shift+Z");
    await button("Font: Headline").waitFor();
    await isDrawn(false);
    await page.keyboard.press("Control+z");
    await button("Font: Plain").waitFor();
    await isDrawn(true);
    expect(await isUnsaved()).toBe(false);
  },
  "a second choice counts, and the first one is a step before it": async ({ page, button, answer, isDrawn, pick }) => {
    await pick("Serif");
    await answer("Headline", false);
    await isDrawn(true);
    await answer("Serif", false);
    await isDrawn(false);
    await button("Font: Serif").waitFor();
    await page.keyboard.press("Control+z");
    await button("Font: Headline").waitFor();
    await isDrawn(false);
    await page.keyboard.press("Control+z");
    await button("Font: Plain").waitFor();
    await isDrawn(true);
  },
  "a file that fails is said on both photos, and saving tries it again": async (editor) => {
    const { page, button, answer, repair, isDrawn, count, hasFile, go } = editor;
    await go("two");
    await answer("Headline", true);
    await page.getByText("A font in “one” could not be loaded.").waitFor();
    await button("Open the picture").click();
    await page.getByText(notLoaded).waitFor();
    expect(await page.getByText("A font in “one” could not be loaded.").count()).toBe(0);
    await isDrawn(true);
    await page.keyboard.press("Control+s");
    await page.getByText("Not saved.").waitFor();
    expect([await count(), await page.getByText(notLoaded).count()]).toEqual([1, 1]);
    repair("Headline");
    await button("Try again").click();
    await isDrawn(false);
    await hasFile(2);
    expect(await page.getByText(/could not be loaded|Not saved/).count()).toBe(0);
  },
  "a file that fails during a save makes no file, and the person can choose the old font": async (editor) => {
    const { page, button, answer, isDrawn, count, hasFile } = editor;
    await page.keyboard.press("Control+s");
    await answer("Headline", true);
    await page.getByText("Not saved.").waitFor();
    expect(await count()).toBe(1);
    await button("Save with the old font").click();
    await hasFile(2);
    await isDrawn(true);
    await button("Font: Plain").waitFor();
    expect(await page.getByText(/could not be loaded|Not saved/).count()).toBe(0);
  },
  "choosing the font again after its file failed tries it again": async (editor) => {
    const { page, button, answer, repair, isDrawn, pick } = editor;
    await answer("Headline", true);
    await page.getByText(notLoaded).waitFor();
    await page.keyboard.press("Control+z");
    await page.getByText(notLoaded).waitFor({ state: "hidden" });
    await button("Font: Plain").waitFor();
    repair("Headline");
    await pick("Headline");
    await isDrawn(false);
    expect(await page.getByText(notLoaded).count()).toBe(0);
  },
  "after a file that failed, the person can keep the old font and write in it": async ({ page, button, answer, isDrawn }) => {
    await answer("Headline", true);
    await page.getByText(notLoaded).waitFor();
    await button("Keep the old font").click();
    await button("Font: Plain").waitFor();
    await isDrawn(true);
    expect(await page.getByText("could not be loaded").count()).toBe(0);
    await page.keyboard.press("t");
    await settled(page);
    const box = (await page.locator(".luma-marks").boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.7);
    const field = page.getByRole("textbox", { name: "Text on the picture" });
    await field.waitFor();
    expect(await field.evaluate((field) => getComputedStyle(field).fontFamily)).toContain("Luma Plain");
  },
};

describe(`a chosen font belongs to the edits of its photo, also before its file is there (${browserName})`, () => {
  test.each(Object.entries(cases))("%s", async (_, run) => {
    const editor = await begin();
    await run(editor);
    // Only a file that the test let fail says so.
    expect(editor.errors.filter((error) => !/load|ERR_FAILED|blocked/i.test(error))).toEqual([]);
    await editor.page.close();
  });
});
