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
const files = { Plain: "onest", Headline: "anton", Serif: "lora" };
type Late = keyof typeof files;

/** Two photos. The files of the fonts are held back until the test lets them go or fail. */
const openLate = async (options: Parameters<EditorPage["open"]>[2] = {}) => {
  const opened = await host.open(browser, { file: "one,two" }, { ...options, files: { one: sheet, two: sheet } });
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
  /** Where the text ends in "Plain". */
  let plain: number[] = [];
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

  /** Clicks or taps on a place of the picture, in shares of it. */
  const press = async ([x, y]: readonly [x: number, y: number]) => {
    await settled(page);
    const box = (await page.locator(".luma-marks").boundingBox())!;
    const at = [box.x + box.width * x, box.y + box.height * y] as const;
    await (options.hasTouch ? page.touchscreen.tap(...at) : page.mouse.click(...at));
  };
  const field = page.getByRole("textbox", { name: "Text on the picture" });
  const rows = () => page.locator(".luma-layers .k2-row-title").allInnerTexts();
  const setPlain = (ink: number[]) => {
    plain = ink;
  };

  await page.keyboard.press("3");
  await page.keyboard.press("t");
  await page.getByRole("radio", { name: "Black", exact: true }).check({ force: true });
  const helpers = {
    button,
    answer,
    repair,
    ink,
    setPlain,
    isDrawn,
    count,
    hasFile,
    pick,
    go,
    select,
    state,
    isUnsaved,
    press,
    field,
    rows,
  };
  return { ...opened, ...helpers };
};
/** The first photo has a selected text in "Plain" and is saved. Then the person chooses "Headline", whose file is on its way. */
const begin = async () => {
  const editor = await openLate();
  const { page, answer, press, state, ink, setPlain, pick } = editor;
  await answer("Plain", false);
  await press([0.2, 0.4]);
  await page.keyboard.insertText("Größe äöü ß €");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+s");
  await state("Saved");
  setPlain(await ink());
  await pick("Headline");
  return editor;
};
type Editor = Awaited<ReturnType<typeof openLate>>;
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
  "after a file that failed, the person can keep the old font and write in it": async ({ page, button, answer, isDrawn, press, field }) => {
    await answer("Headline", true);
    await page.getByText(notLoaded).waitFor();
    await button("Keep the old font").click();
    await button("Font: Plain").waitFor();
    await isDrawn(true);
    expect(await page.getByText("could not be loaded").count()).toBe(0);
    await page.keyboard.press("t");
    await press([0.2, 0.7]);
    await field.waitFor();
    expect(await field.evaluate((field) => getComputedStyle(field).fontFamily)).toContain("Luma Plain");
  },
};

/** Only a file that the test let fail says so. */
const end = async ({ page, errors }: Editor) => {
  expect(errors.filter((error) => !/load|ERR_FAILED|blocked/i.test(error))).toEqual([]);
  await page.close();
};

describe(`a chosen font belongs to the edits of its photo, also before its file is there (${browserName})`, () => {
  test.each(Object.entries(cases))("%s", async (_, run) => {
    const editor = await begin();
    await run(editor);
    await end(editor);
  });
});

/** Every letter and every digit here is a key of the editor: for a tool, for an area, and "R" turns the photo in "Crop". */
const words = "Map 1 Tor 2 R";
const place = [0.1, 0.4] as const;
/** The text for which the file is on its way: the first one of the editor, or the next one after another font was chosen. */
const waits: Record<string, { font: Late; prepare: (editor: Editor) => Promise<void> }> = {
  "the first text": { font: "Plain", prepare: async () => {} },
  "a font chosen for the next text": {
    font: "Headline",
    prepare: async ({ answer, pick }) => {
      await answer("Plain", false);
      await pick("Headline");
    },
  },
};
type Waiting = Editor & { font: Late };
const writes: Record<string, (editor: Waiting) => Promise<void>> = {
  "the words are text, and the font comes without touching them or the caret": async (editor) => {
    const { page, font, field, answer, press, rows, hasFile, button } = editor;
    await press(place);
    // At once, as a person types who does not know about the file.
    await page.keyboard.type(words);
    expect([await field.inputValue(), await rows()]).toEqual([words, [`“${words}”`]]);
    await page.getByText("The font is loading").waitFor();
    for (let step = 0; step < 4; step++) await page.keyboard.press("ArrowLeft");
    await answer(font, false);
    await page.getByText("The font is loading").waitFor({ state: "hidden" });
    await page.keyboard.type("s");
    await settled(page);
    expect(await field.inputValue()).toBe("Map 1 Tors 2 R");
    expect(await field.evaluate((field) => getComputedStyle(field).fontFamily)).toContain(`Luma ${font}`);
    expect(await page.getByRole("radio", { name: "Text", exact: true }).isChecked()).toBe(true);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+s");
    await hasFile(1);
    await button(`Font: ${font}`).waitFor();
    // The words with their font are one step, and nothing else happened to the photo.
    await page.keyboard.press("Control+z");
    expect(await rows()).toEqual([]);
    expect(await page.locator(".luma-picture canvas").evaluate((canvas: HTMLCanvasElement) => canvas.width > canvas.height)).toBe(true);
    await button("Redo").click();
    expect(await rows()).toEqual(["“Map 1 Tors 2 R”"]);
  },
  "it stays while it waits, also finished, and a save waits for the font": async (editor) => {
    const { page, font, field, answer, press, rows, count, hasFile, ink } = editor;
    await press(place);
    await page.keyboard.type(words);
    await page.keyboard.press("Enter");
    await field.waitFor({ state: "detached" });
    // The person sees their words before the file is there.
    expect((await ink()).every(Number.isFinite)).toBe(true);
    await page.keyboard.press("Control+s");
    await page.locator(".luma-state[data-turning]").waitFor();
    await page.getByText("The font is loading").waitFor();
    expect(await count()).toBe(0);
    await answer(font, false);
    await hasFile(1);
    expect(await rows()).toEqual([`“${words}”`]);
  },
  "Escape takes it back, a click beside it and another tool finish it": async (editor) => {
    const { page, font, field, answer, press, rows, isUnsaved } = editor;
    await press(place);
    await page.keyboard.type(words);
    await page.keyboard.press("Escape");
    await field.waitFor({ state: "detached" });
    expect([await rows(), await isUnsaved()]).toEqual([[], false]);
    await press(place);
    await page.keyboard.type("Map");
    await press([0.1, 0.7]);
    await page.keyboard.type("Oat");
    expect(await rows()).toEqual(["“Oat”", "“Map”"]);
    await page.getByRole("radio", { name: "Pen", exact: true }).check({ force: true });
    await field.waitFor({ state: "detached" });
    await answer(font, false);
    expect(await rows()).toEqual(["“Oat”", "“Map”"]);
    for (const name of await rows()) {
      await page.locator(".luma-layers").getByRole("button", { name, exact: true }).click();
      await page.getByRole("button", { name: `Font: ${font}`, exact: true }).waitFor();
    }
  },
  "with the keyboard alone, and the font comes while the field is empty": async ({ page, font, field, answer, rows }) => {
    await page.keyboard.press("t");
    await page.keyboard.press("Enter");
    await field.waitFor();
    await answer(font, false);
    expect(await field.evaluate((field) => getComputedStyle(field).fontFamily)).toContain(`Luma ${font}`);
    await page.keyboard.type(words);
    expect(await rows()).toEqual([`“${words}”`]);
  },
  "a file that fails takes no word, and another try brings the font": async (editor) => {
    const { page, font, field, answer, repair, press, rows, count, hasFile, button } = editor;
    const message = page.getByText(`The font “${font}” could not be loaded.`);
    await press(place);
    await page.keyboard.type("Map");
    await answer(font, true);
    await message.waitFor();
    await page.keyboard.type(" 1 Tor");
    expect([await field.inputValue(), await message.count()]).toEqual(["Map 1 Tor", 1]);
    await page.keyboard.press("Enter");
    // No file in another font.
    await page.keyboard.press("Control+s");
    await page.getByText("Not saved.").waitFor();
    // Without a font from before there is none to keep.
    const hasOld = font === "Plain" ? 0 : 1;
    expect([await count(), await message.count(), await button("Save with the old font").count()]).toEqual([0, 1, hasOld]);
    repair(font);
    await button("Try again").click();
    await hasFile(1);
    expect([await rows(), await page.getByText(/could not be loaded|Not saved/).count()]).toEqual([["“Map 1 Tor”"], 0]);
  },
  "after a file that failed before the click, the words are text as well": async (editor) => {
    const { page, font, answer, press, rows, hasFile, pick } = editor;
    const message = page.getByText(`The font “${font}” could not be loaded.`);
    await answer(font, true);
    await message.waitFor();
    await press(place);
    await page.keyboard.type(words);
    await message.waitFor();
    expect(await rows()).toEqual([`“${words}”`]);
    // Another font is a way on, too.
    await page.keyboard.press("Enter");
    await pick("Serif");
    await answer("Serif", false);
    await message.waitFor({ state: "hidden" });
    await page.keyboard.press("Control+s");
    await hasFile(1);
  },
};
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

describe.each(Object.entries(waits))(`%s waits for its file (${browserName})`, (_, { font, prepare }) => {
  describe.each([
    ["1440 px", {}],
    ["a tap at 390 px", phone],
  ] as const)("%s", (_, options) => {
    test.each(Object.entries(writes))("%s", async (_, run) => {
      const editor = await openLate(options);
      await prepare(editor);
      await run({ ...editor, font });
      await end(editor);
    });
  });
});
