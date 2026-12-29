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

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
/** So many made-up photos, named `photo-1` and so on. Each has a width of its own, which tells the saved files apart. */
const made = (count: number) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, at) => [
      `photo-${at + 1}`,
      png(300 + at * 10, 200, (x, y) => [(at * 61 + x / 4) % 256, (at * 97 + y / 3) % 256, 120, 255]),
    ]),
  );
type Options = Parameters<EditorPage["open"]>[2] & { query?: Record<string, string> };
const open = async (count: number, { query, ...options }: Options = {}) => {
  const files = { ...made(count), ...options.files };
  const names = Object.keys(made(count)).join();
  const opened = await host.open(browser, { file: names, ...query }, { ...options, files });
  await opened.page.locator(".luma-picture canvas").first().waitFor();
  await settled(opened.page);
  return opened;
};
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
/** One of the four areas. The button in "Export" has the same name. */
const tab = (page: Page, name: string) => page.locator(".luma-tabs").getByRole("button", { name, exact: true });
const strip = (page: Page) => page.getByRole("navigation", { name: "Pictures" });
const list = (page: Page) => page.locator(".luma-tiles");
const tiles = (page: Page) => page.locator(".luma-tile:not(.luma-tile-add)");
const tile = (page: Page, number: number) => strip(page).getByRole("button", { name: new RegExp(`^photo-${number}(,|$)`) });
/** The numbers on the tiles that a screen reader calls open, and those with a sign for unsaved edits. */
const marks = (page: Page) =>
  page.evaluate(() => {
    const tiles = [...document.querySelectorAll(".luma-tile:not(.luma-tile-add)")];
    const numbers = (find: (tile: Element) => boolean) => tiles.flatMap((tile, at) => (find(tile) ? [at + 1] : []));
    return {
      open: numbers((tile) => tile.matches("[aria-current]")),
      unsaved: numbers((tile) => tile.querySelector(".luma-dot") !== null),
    };
  });
/** Chooses a picture and waits until it is the one in the editor. */
const go = async (page: Page, number: number) => {
  await tile(page, number).click();
  await ready(page, number);
};
const ready = async (page: Page, number: number) => {
  await page.locator(".luma-facts", { hasText: `photo-${number}` }).waitFor();
  await page.locator(".luma-editor:not([inert])").waitFor();
};
const brighter = (page: Page, steps = 1) =>
  page
    .getByRole("slider", { name: "Brightness" })
    .press("ArrowRight")
    .then(async () => {
      for (let step = 1; step < steps; step++) await page.getByRole("slider", { name: "Brightness" }).press("ArrowRight");
    });
const value = (page: Page) => page.getByRole("slider", { name: "Brightness" }).inputValue();
/** Saving works from every area, and the word about it stands beside the name. */
const isSaved = (page: Page) => page.locator(".luma-state", { hasText: "Saved" }).waitFor();
/** Limits one length in "Export", and goes back to the sliders. */
const limit = async (page: Page, name: string, value: string) => {
  await tab(page, "Export").click();
  await page.getByRole("combobox", { name: "Size" }).click();
  await page.getByRole("option", { name, exact: true }).click();
  await page.getByRole("textbox", { name }).fill(value);
  await button(page, "Adjust").click();
};
/** The files that a person got, with a browser that asks for their place. */
const exported = (page: Page) => page.evaluate(() => window.host.files.map(({ name, width, height }) => `${name} ${width} × ${height}`));
const exportButton = (page: Page) => page.locator(".luma-out button");
const saved = (page: Page) =>
  page.evaluate(() => window.host.savedAs.map((name, at) => `${name} ${window.host.saved[at]!.width} × ${window.host.saved[at]!.height}`));
const answers = (page: Page, next: Record<string, "take" | "refuse" | "wait">) =>
  page.evaluate((next) => void Object.assign(window.host.answers, next), next);

/** Scrolls until a tile stands just behind the right end of the row. It is in the page then, and not in sight yet. */
const comeNear = async (page: Page, number: number) => {
  await list(page).evaluate((list, at) => {
    const pitch = list.querySelector<HTMLElement>(".luma-tile")!.offsetWidth + 4;
    list.scrollTo({ left: at * pitch - list.clientWidth });
  }, number - 1);
  await tile(page, number).waitFor();
};

/** Whether the tile that a selector finds stands in the row as a whole, clear of the sides that fade. */
const inSight = (page: Page, selector: string) =>
  list(page).evaluate((list, selector) => {
    const item = selector === ":focus" ? document.activeElement! : list.querySelector(selector)!;
    if (!list.contains(item)) return "not in the strip";
    const [box, place] = [list.getBoundingClientRect(), item.getBoundingClientRect()];
    const fade = (side: string) => ((list as HTMLElement).dataset.fade?.includes(side) ? 44 : 0);
    const clear = place.left >= box.left + fade("start") - 0.5 && place.right <= box.right - fade("end") + 0.5;
    return clear ? "in sight" : `${place.left}-${place.right} in ${box.left}-${box.right}, fades: ${(list as HTMLElement).dataset.fade}`;
  }, selector);
/** The strip stands between the bar with the zoom and the tools, and covers neither. */
const fitsBeside = (page: Page) =>
  page.evaluate(() => {
    const box = (name: string) => document.querySelector(name)!.getBoundingClientRect();
    const [bar, strip, pane] = [box(".luma-view"), box(".luma-strip-beside"), box(".luma-pane")];
    return strip.left > bar.right && strip.right < pane.left && Math.abs(strip.height - bar.height) < 1 && strip.bottom === bar.bottom;
  });
const overlaps = (page: Page) =>
  page.locator(".luma-tile").evaluateAll((tiles) => {
    const boxes = tiles.map((tile) => tile.getBoundingClientRect());
    return boxes.some((box, at) =>
      boxes.some(
        (other, index) =>
          index > at && box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom,
      ),
    );
  });

describe(`the strip with several pictures (${browserName})`, () => {
  test("it moves the focus with the arrow keys, names the open and the unsaved pictures, and opens with Enter", async () => {
    const { page, errors } = await open(4);
    expect(await marks(page)).toEqual({ open: [1], unsaved: [] });
    await brighter(page);
    await go(page, 2);
    expect(await strip(page).getByRole("button", { name: "photo-1, not saved", exact: true }).count()).toBe(1);
    expect(await strip(page).getByRole("button", { name: "photo-2, open", exact: true }).count()).toBe(1);
    await tile(page, 2).focus();
    await page.keyboard.press("ArrowRight");
    expect(await tile(page, 3).evaluate((tile) => tile === document.activeElement)).toBe(true);
    // Only the focus moves. The picture stays until a person opens another one.
    expect(await marks(page)).toEqual({ open: [2], unsaved: [1] });
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await ready(page, 4);
    expect(await page.locator(".luma-facts").innerText()).toContain("4/4");
    // The focus stays where the person works, and the keys of the editor work from there.
    expect(await tile(page, 4).evaluate((tile) => tile === document.activeElement)).toBe(true);
    await page.keyboard.press("1");
    await page.locator(".luma-crop").waitFor();
    // Only the tile with the focus is a stop for the Tab key, and without the focus the open one is.
    await page.keyboard.press("Home");
    expect(await page.locator('.luma-tile[tabindex="0"]').count()).toBe(1);
    await page.locator(".luma-stage").focus();
    expect(await tile(page, 4).getAttribute("tabindex")).toBe("0");
    expect(errors).toEqual([]);
    await page.close();
  });

  test("each small picture shows its own photo, and one that cannot be read has a sign", async () => {
    const { page, errors } = await open(3, {
      files: { broken: new TextEncoder().encode("Only words") },
      query: { file: "photo-1,photo-2,broken" },
    });
    await page.locator(".luma-tile canvas").nth(1).waitFor();
    await strip(page).getByRole("button", { name: "broken" }).locator(".k2-icon").waitFor();
    const colors = await page.locator(".luma-tile canvas").evaluateAll((all) =>
      (all as HTMLCanvasElement[]).map((canvas) => {
        const middle = canvas.width / 2;
        return [...canvas.getContext("2d")!.getImageData(middle, middle, 1, 1).data.slice(0, 2)];
      }),
    );
    // The middle of the photo as `made` draws it.
    for (const [at, color] of colors.entries())
      for (const [channel, expected] of [at * 61 + (150 + at * 5) / 4, at * 97 + 100 / 3].entries())
        expect(Math.abs(color[channel]! - expected)).toBeLessThanOrEqual(3);
    // The broken one says why, and the way to the others stays.
    await strip(page).getByRole("button", { name: "broken" }).click();
    await page.getByText("This file is not a picture.").waitFor();
    await tile(page, 2).click();
    await ready(page, 2);
    expect(errors).toEqual([]);
    await page.close();
  });

  for (const place of ["wide", "phone"])
    test(`neighbors never overlap, whichever picture is open (${place})`, async () => {
      const { page, errors } = await open(28, place === "phone" ? phone : {});
      const show = async () => {
        if (place === "phone") await button(page, /1?\d of 28|2\d of 28/).click();
        await tiles(page).first().waitFor();
        await settled(page);
      };
      for (const number of [1, 14, 28]) {
        await show();
        expect(await overlaps(page)).toBe(false);
        if (place === "wide") await comeNear(page, number);
        await tile(page, number).click();
        await ready(page, number);
        if (place === "phone") continue;
        await list(page).evaluate((list) => list.scrollTo({ left: list.scrollWidth / 3 }));
        await settled(page);
        expect(await overlaps(page)).toBe(false);
      }
      expect(errors).toEqual([]);
      await page.close();
    });

  test("the open picture is in sight at the first, a middle and the last place, and scrolling stays as the person left it", async () => {
    const { page, errors } = await open(28, { query: { add: "yes" } });
    for (const number of [1, 14, 28]) {
      await comeNear(page, number);
      await tile(page, number).evaluate((tile) => (tile as HTMLElement).click());
      await ready(page, number);
      await settled(page);
      expect(await inSight(page, "[aria-current]")).toBe("in sight");
      expect(await fitsBeside(page)).toBe(true);
    }
    await list(page).evaluate((list) => list.scrollTo({ left: 0 }));
    await page.locator(".luma-tile canvas").nth(8).waitFor();
    // The page hands over the same photos in a new list.
    await page.evaluate(() => window.host.setPhotos(window.host.photos().map((photo) => ({ ...photo }))));
    await settled(page);
    expect(await list(page).evaluate((list) => list.scrollLeft)).toBe(0);
    expect(await overlaps(page)).toBe(false);
    await list(page).evaluate((list) => list.scrollTo({ left: list.scrollWidth }));
    await settled(page);
    expect(await inSight(page, ".luma-tile-add")).toBe("in sight");
    // A mouse wheel turns up and down, and the row goes to the side.
    await tile(page, 26).hover();
    await page.mouse.wheel(0, -300);
    await page.waitForFunction(() => {
      const list = document.querySelector(".luma-tiles")!;
      return list.scrollLeft < list.scrollWidth - list.clientWidth - 100;
    });
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the keys keep the tile with the focus clear of the ends, through to the one that adds pictures", async () => {
    const { page, errors } = await open(28, { query: { add: "yes" } });
    await tile(page, 1).focus();
    await page.keyboard.press("End");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Add pictures");
    await settled(page);
    expect(await inSight(page, ":focus")).toBe("in sight");
    // Also after the window got another width.
    await page.setViewportSize({ width: 1300, height: 900 });
    await settled(page);
    expect(await inSight(page, ":focus")).toBe("in sight");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.host.added)).toBe(1);
    await page.keyboard.press("ArrowLeft");
    expect(await tile(page, 28).evaluate((tile) => tile === document.activeElement)).toBe(true);
    await page.keyboard.press("Home");
    await settled(page);
    expect(await inSight(page, ":focus")).toBe("in sight");
    for (let step = 1; step < 28; step++) {
      await page.keyboard.press("ArrowRight");
      await settled(page);
      expect([step, await inSight(page, ":focus")]).toEqual([step, "in sight"]);
    }
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a place that gets its room later shows the open picture", async () => {
    const { page, errors } = await open(28, { query: { place: "1400x800" } });
    const resize = (width: string) =>
      page.locator(".luma").evaluate((editor, width) => {
        (editor.parentElement as HTMLElement).style.width = width;
      }, width);
    await tile(page, 20).evaluate((tile) => (tile as HTMLElement).click());
    await ready(page, 20);
    for (const width of ["0px", "900px", "700px", "1400px"]) {
      await resize(width);
      await settled(page);
    }
    expect(await inSight(page, "[aria-current]")).toBe("in sight");
    // Without room beside the bar, the name of the picture opens a panel with all of them.
    await resize("700px");
    await button(page, /photo-20/).click();
    await tile(page, 3).click();
    await ready(page, 3);
    expect(await strip(page).count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("on a phone the arrow keys go through the rows of the panel, and End reaches the way to add pictures", async () => {
    const { page, errors } = await open(28, { ...phone, query: { add: "yes" } });
    await button(page, /1 of 28/).click();
    await tile(page, 1).focus();
    await page.keyboard.press("ArrowDown");
    await settled(page);
    const [first, below] = await page.evaluate(() =>
      [document.querySelector(".luma-tile")!, document.activeElement!].map((tile) => {
        const { x, y } = tile.getBoundingClientRect();
        return { x, y };
      }),
    );
    expect(below!.x).toBeCloseTo(first!.x, 0);
    expect(below!.y).toBeGreaterThan(first!.y + 40);
    await page.keyboard.press("End");
    const add = button(page, "Add pictures");
    expect(await add.evaluate((add) => add === document.activeElement)).toBe(true);
    await settled(page);
    const box = (await add.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    expect(await overlaps(page)).toBe(false);
    // Escape closes the panel and not the editor.
    await page.keyboard.press("Escape");
    await strip(page).waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.host.closed)).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a new list with the same photos keeps the focus, and a press that it interrupts still opens the picture", async () => {
    const { page, errors } = await open(4);
    const refresh = () => page.evaluate(() => window.host.setPhotos(window.host.photos().map((photo) => ({ ...photo }))));
    await tile(page, 1).focus();
    await tile(page, 1).evaluate((tile) => Object.assign(window, { tile }));
    await refresh();
    await settled(page);
    expect(await tile(page, 1).evaluate((tile) => [tile === document.activeElement, "tile" in window && window.tile === tile])).toEqual([
      true,
      true,
    ]);
    const { x, y, width, height } = (await tile(page, 3).boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await refresh();
    await settled(page);
    await page.mouse.up();
    await ready(page, 3);
    expect(errors).toEqual([]);
    await page.close();
  });
});

describe(`the edits of several pictures (${browserName})`, () => {
  test("five photos in one go: each file belongs to its photo, and nothing is lost on the way out", async () => {
    const { page, errors } = await open(5);
    for (let number = 1; number <= 5; number++) {
      if (number > 1) await go(page, number);
      await brighter(page, number);
    }
    expect(await marks(page)).toEqual({ open: [5], unsaved: [1, 2, 3, 4, 5] });
    // Each one has its own steps, also after another one was open.
    for (const number of [1, 2, 3, 4]) {
      await go(page, number);
      expect(await value(page)).toBe(String(number));
      expect(await button(page, "Undo").isEnabled()).toBe(true);
    }
    // The first one is stored at once.
    await go(page, 1);
    await page.keyboard.press("Control+s");
    await isSaved(page);
    // The second one is still being stored when the person goes on, and an edit there does not end it.
    await answers(page, { "photo-2": "wait", "photo-3": "refuse" });
    await go(page, 2);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.host.savedAs.at(-1) === "photo-2");
    await go(page, 3);
    await brighter(page);
    expect((await marks(page)).unsaved).toEqual([2, 3, 4, 5]);
    await page.evaluate(() => window.host.release());
    await page.waitForFunction(() => document.querySelectorAll(".luma-tile .luma-dot").length === 3);
    expect(await page.evaluate(() => window.host.signal!.aborted)).toBe(false);
    // The third one fails while the fourth one is open.
    await page.keyboard.press("Control+s");
    await tile(page, 4).click();
    await ready(page, 4);
    await page.getByText("“photo-3” is not saved.").waitFor();
    expect(await strip(page).getByRole("button", { name: "photo-3, could not be saved", exact: true }).count()).toBe(1);
    expect(await value(page)).toBe("4");
    expect(await saved(page)).toEqual(["photo-1 300 × 200", "photo-2 310 × 200", "photo-3 320 × 200"]);

    // Every way out asks, and the open picture is not the only one that counts.
    await go(page, 1);
    expect(await page.locator(".luma-facts .luma-dot").count()).toBe(0);
    await button(page, "Close").click();
    const question = page.getByRole("dialog", { name: "Save changes?" });
    expect(await question.innerText()).toContain("3 pictures are not saved yet.");
    await question.getByRole("button", { name: "Keep editing" }).click();
    expect(await page.evaluate(() => window.host.closed)).toBe(0);
    // From the message, the person comes to the photo with the reason, and saves it.
    await button(page, "Open the picture").click();
    await ready(page, 3);
    await page.getByText("There is no space left in this folder. Your edits are still here.").waitFor();
    expect(await value(page)).toBe("4");
    await answers(page, { "photo-3": "take" });
    await button(page, "Try again").click();
    await isSaved(page);
    await go(page, 4);
    await button(page, "Undo").click();
    expect(await value(page)).toBe("3");
    await button(page, "Redo").click();
    expect((await marks(page)).unsaved).toEqual([4, 5]);
    for (const number of [4, 5]) {
      await go(page, number);
      await page.keyboard.press("Control+s");
      await isSaved(page);
    }
    await button(page, "Close").click();
    await page.waitForFunction(() => window.host.closed === 1);
    expect((await saved(page)).slice(3)).toEqual(["photo-3 320 × 200", "photo-4 330 × 200", "photo-5 340 × 200"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the saved pixels are those of the photo that was open at the press, also when the person goes on at once", async () => {
    const { page, errors } = await open(3);
    await brighter(page, 10);
    await page.keyboard.press("Control+s");
    await tile(page, 2).click();
    await ready(page, 2);
    await brighter(page);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.host.saved.length === 2);
    const colors = await page.evaluate(async () => {
      const colors: Record<string, number[]> = {};
      for (const [at, { blob }] of window.host.saved.entries()) {
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d")!;
        context.drawImage(bitmap, 0, 0);
        colors[window.host.savedAs[at]!] = [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      }
      return colors;
    });
    expect(Object.keys(colors).toSorted()).toEqual(["photo-1", "photo-2"]);
    // The first corner of photo 1 is 0, 0, 120 and ten steps brighter; that of photo 2 is 61, 97, 120 and one step brighter.
    expect(colors["photo-1"]![0]).toBeLessThan(5);
    expect(colors["photo-1"]![2]).toBeGreaterThan(125);
    for (const [channel, expected] of [61, 97, 120].entries())
      expect(Math.abs(colors["photo-2"]![channel]! - expected)).toBeLessThanOrEqual(5);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a save that failed is in sight wherever the person goes, also with several and when it failed just before", async () => {
    const { page, errors } = await open(3);
    await answers(page, { "photo-1": "refuse", "photo-2": "refuse" });
    const refused = page.getByText("There is no space left in this folder.");
    await brighter(page);
    await page.keyboard.press("Control+s");
    await refused.waitFor();
    await go(page, 2);
    await page.getByText("“photo-1” is not saved.").waitFor();
    await brighter(page);
    await page.keyboard.press("Control+s");
    await refused.waitFor();
    await go(page, 3);
    await page.getByText("“photo-1” and 1 more are not saved.").waitFor();
    await answers(page, { "photo-1": "take", "photo-2": "take" });
    for (const _ of [1, 2]) {
      await button(page, "Open the picture").click();
      await button(page, "Try again").click();
      await isSaved(page);
    }
    expect(await page.getByText("not saved").count()).toBe(0);
    expect((await saved(page)).slice(2)).toEqual(["photo-1 300 × 200", "photo-2 310 × 200"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("each photo keeps its output settings, the tools stay open, and a drag on its way counts", async () => {
    const { page, errors } = await open(2);
    await limit(page, "Long edge", "100");
    await page.keyboard.press("1");
    await settled(page);
    const { x, y } = (await page.locator('.luma-crop-handle[data-handle="nw"]').boundingBox())!;
    await page.mouse.move(x + 22, y + 22);
    await page.mouse.down();
    await page.mouse.move(x + 82, y + 62);
    await tile(page, 2).evaluate((tile) => (tile as HTMLElement).click());
    await ready(page, 2);
    await page.mouse.up();
    // "Crop" is still there for the next photo, which nobody has cropped.
    expect(await page.locator(".luma-crop").count()).toBe(1);
    expect(await page.locator(".luma-size").first().innerText()).toBe("310 × 200 px");
    expect(await marks(page)).toEqual({ open: [2], unsaved: [1] });
    await go(page, 1);
    await page.keyboard.press("4");
    await page.getByText(/^The file has (100 × \d+|\d+ × 100) px\.$/).waitFor();
    await button(page, "Undo").click();
    expect((await marks(page)).unsaved).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test('"Export" shows and changes the settings of the open photo only', async () => {
    const { page, errors } = await open(3, { query: { picker: "yes" } });
    const settings = async () => ({
      format: (await page.getByRole("combobox", { name: "Format" }).innerText()).trim(),
      size: (await page.getByRole("combobox", { name: "Size" }).innerText()).trim(),
      // The last one is the name of the file.
      fields: await page.getByRole("textbox").evaluateAll((all) => (all as HTMLInputElement[]).map(({ value }) => value)),
    });
    const choose = async (name: string, option: string | RegExp) => {
      await page.getByRole("combobox", { name }).click();
      await page.getByRole("option", { name: option }).click();
    };
    await page.keyboard.press("4");
    const untouched = await settings();
    await choose("Size", /^Width and height/);
    await page.getByRole("textbox", { name: "Width" }).fill("150");
    await page.getByRole("textbox", { name: "Height" }).fill("80");
    // The area stays, with the settings of the next photo. What stood in a field counts, also without a word from the browser.
    await go(page, 2);
    expect(await settings()).toEqual({ ...untouched, fields: ["photo-2"] });
    await page.getByRole("textbox", { name: "File name" }).fill("A garden");
    await choose("Format", /^JPEG/);
    await choose("Size", /^Width$/);
    await page.getByRole("textbox", { name: "Width" }).fill("9999");
    await go(page, 3);
    expect(await settings()).toEqual({ ...untouched, fields: ["photo-3"] });
    await exportButton(page).click();
    await button(page, "Exported").waitFor();
    await go(page, 1);
    expect(await settings()).toEqual({ ...untouched, size: "Width and height", fields: ["150", "80", "photo-1"] });
    await exportButton(page).click();
    await button(page, "Exported").waitFor();
    // The wrong number is still there, and only this photo is held back.
    await go(page, 2);
    expect(await settings()).toEqual({ format: "JPEG", size: "Width", fields: ["9999", "A garden"] });
    await page.getByText("Enter a whole number from 1 to 310.").waitFor();
    await exportButton(page).click();
    await page.locator('.luma-export [aria-invalid="true"]:focus').waitFor();
    expect(await exported(page)).toEqual(["photo-3.png 320 × 200", "photo-1.png 120 × 80"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("each photo keeps its own marks and steps, and a text that is still open counts", async () => {
    const { page, errors } = await open(2);
    const rows = () => page.locator(".luma-layers .k2-row-title").allInnerTexts();
    await page.keyboard.press("3");
    await page.keyboard.press("s");
    await page.keyboard.press("Enter");
    await page.keyboard.press("t");
    await page.waitForFunction(() => [...document.fonts].some(({ family }) => family.includes("Luma Plain")));
    await page.locator(".luma-marks").click({ position: { x: 20, y: 20 } });
    await page.keyboard.type("First");
    await go(page, 2);
    expect(await rows()).toEqual([]);
    expect(await marks(page)).toEqual({ open: [2], unsaved: [1] });
    // From the strip, too, the letter of a tool and Enter place a mark.
    await tile(page, 2).focus();
    await page.keyboard.press("a");
    await page.keyboard.press("Enter");
    expect(await rows()).toEqual(["Arrow"]);
    await go(page, 1);
    expect(await rows()).toEqual(["“First”", "Rectangle"]);
    await page.keyboard.press("Control+z");
    expect(await rows()).toEqual(["Rectangle"]);
    await go(page, 2);
    expect(await rows()).toEqual(["Arrow"]);
    await page.keyboard.press("Control+z");
    expect(await rows()).toEqual([]);
    expect(await marks(page)).toEqual({ open: [2], unsaved: [1] });
    expect(errors).toEqual([]);
    await page.close();
  });

  test("while a photo is being opened, no key reaches the one before, and the way back is open", async () => {
    const { page, errors } = await open(3);
    await brighter(page);
    // The browser takes its time from now on.
    await page.evaluate(() => {
      const read = window.createImageBitmap.bind(window);
      window.createImageBitmap = (async (file: Blob) => {
        await new Promise<void>((resolve) => Object.assign(window, { go: resolve }));
        return read(file);
      }) as typeof window.createImageBitmap;
    });
    const waits = async () => {
      await page.waitForFunction(() => "go" in window);
      await page.getByText("Opening the picture…").waitFor();
    };
    await tile(page, 2).click();
    await waits();
    await page.keyboard.press("Control+s");
    await page.keyboard.press("Control+z");
    expect(await saved(page)).toEqual([]);
    await tile(page, 1).click();
    await ready(page, 1);
    expect([await value(page), await marks(page)]).toEqual(["1", { open: [1], unsaved: [1] }]);
    await page.evaluate(() => (window as unknown as { go: () => void }).go());
    await settled(page);
    expect(await marks(page)).toEqual({ open: [1], unsaved: [1] });
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a photo that the caller takes away asks first when only its edits would go, and the others stay as they are", async () => {
    const { page, errors } = await open(3);
    await brighter(page);
    await go(page, 2);
    await brighter(page);
    const without = (name: string) =>
      page.evaluate((name) => window.host.setPhotos(window.host.photos().filter((photo) => photo.name !== name)), name);
    // Nothing to lose, nothing to ask.
    await without("photo-3");
    await page.locator(".luma-facts", { hasText: "2/2" }).waitFor();
    await without("photo-1");
    const question = page.getByRole("dialog", { name: "Save changes?" });
    expect(await question.innerText()).toContain("“photo-1” is not saved yet.");
    await question.getByRole("button", { name: "Keep editing" }).click();
    await page.waitForFunction(() => window.host.kept === 1);
    expect(await marks(page)).toEqual({ open: [2], unsaved: [1, 2] });
    // The open one goes: its neighbor is next, with its edit.
    await without("photo-2");
    await question.getByRole("button", { name: "Discard" }).click();
    await page.locator(".luma-facts", { hasText: "photo-1" }).waitFor();
    expect(await value(page)).toBe("1");
    // With one photo left, there is no strip and no number.
    expect(await page.locator(".luma-strip-beside").count()).toBe(0);
    expect(await page.locator(".luma-facts").innerText()).not.toContain("1/1");
    // More photos can come at any time.
    await page.evaluate(() => {
      window.host.setPhotos([...window.host.photos(), { source: window.host.photos()[0]!.source!.slice(0) }]);
    });
    await strip(page).getByRole("button", { name: "Picture 2", exact: true }).waitFor();
    expect(await marks(page)).toEqual({ open: [1], unsaved: [1] });
    expect(errors).toEqual([]);
    await page.close();
  });

  test("while another photo is being stored, leaving asks as well, and names it", async () => {
    const { page, errors } = await open(2, { query: { nav: "yes" } });
    await answers(page, { "photo-1": "wait" });
    await brighter(page);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.host.savedAs.length === 1);
    // Nothing on the photo is unsaved then, but its edit is still on the way.
    await button(page, "Undo").click();
    await go(page, 2);
    await page.getByRole("link", { name: "Elsewhere" }).click();
    const question = page.getByRole("alertdialog", { name: "Stop saving?" });
    expect(await question.innerText()).toContain("“photo-1” is not stored yet.");
    await question.getByRole("button", { name: "Keep saving" }).click();
    await page.evaluate(() => window.host.release());
    await go(page, 1);
    await button(page, "Redo").click();
    await isSaved(page);
    await button(page, "Close").click();
    await page.waitForFunction(() => window.host.closed === 1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("leaving names the edits of one photo and the file of another one that is still being stored", async () => {
    const { page, errors } = await open(4);
    // The edit is taken back while it is being stored, so this photo has nothing unsaved of its own.
    await answers(page, { "photo-1": "wait" });
    await brighter(page);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.host.savedAs.length === 1);
    await button(page, "Undo").click();
    await go(page, 2);
    await brighter(page);
    await button(page, "Close").click();
    const question = page.getByRole("dialog", { name: "Save changes?" });
    const says = "“photo-2” is not saved yet. “photo-1” is still being saved, and “Discard” stops that as well.";
    expect(await question.innerText()).toContain(says);
    await question.getByRole("button", { name: "Keep editing" }).click();
    await question.waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.host.signal!.aborted)).toBe(false);
    // A photo that goes alone is asked about alone.
    await page.evaluate(() => window.host.setPhotos(window.host.photos().filter(({ name }) => name !== "photo-2")));
    expect(await question.innerText()).toContain("“photo-2” is not saved yet.");
    expect(await question.innerText()).not.toContain("photo-1");
    await question.getByRole("button", { name: "Keep editing" }).click();
    await page.waitForFunction(() => window.host.kept === 1);
    // Once it is stored, only the edits are left.
    await page.evaluate(() => window.host.release());
    await go(page, 1);
    await button(page, "Redo").click();
    await isSaved(page);
    await button(page, "Close").click();
    expect(await question.innerText()).not.toContain("photo-1");
    await question.getByRole("button", { name: "Discard" }).click();
    await page.waitForFunction(() => window.host.closed === 1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a failed save and a failed export are forgotten once nothing of them is left, and a person can put the message away", async () => {
    const { page, errors } = await open(3, { query: { picker: "yes" } });
    await answers(page, { "photo-1": "refuse" });
    const refused = page.getByText("There is no space left in this folder.");
    const message = page.getByText("“photo-1” is not saved.");
    const kept = page.getByText("Your edits are still here.");
    const failed = strip(page).getByRole("button", { name: /^photo-1.*could not be saved$/ });
    const fail = async () => {
      await page.keyboard.press("Control+s");
      await refused.waitFor();
    };
    // Every edit is taken back.
    await brighter(page, 3);
    await fail();
    await button(page, "Undo").click();
    expect(await refused.count()).toBe(1);
    await button(page, "Undo").click();
    await button(page, "Undo").click();
    await refused.waitFor({ state: "detached" });
    await go(page, 2);
    expect([await message.count(), await failed.count()]).toEqual([0, 0]);
    // An export with a setting of its own: the message stays without a word about edits, until the setting is taken back.
    await go(page, 1);
    await page.evaluate(() => (window.host.picks = "cancel"));
    await limit(page, "Long edge", "100");
    await page.keyboard.press("4");
    await exportButton(page).click();
    const cancelled = page.getByText("No file was chosen, so nothing was exported.");
    await cancelled.waitFor();
    await go(page, 2);
    await page.getByText("“photo-1” is not exported.").waitFor();
    const notExported = strip(page).getByRole("button", { name: "photo-1, could not be exported", exact: true });
    expect([await notExported.count(), await failed.count(), await kept.count()]).toEqual([1, 0, 0]);
    await go(page, 1);
    await limit(page, "Long edge", "");
    await cancelled.waitFor({ state: "detached" });
    // With edits, the message can be put away, and the edits stay marked.
    await brighter(page);
    await fail();
    await go(page, 2);
    await kept.waitFor();
    await button(page, "Dismiss").click();
    await message.waitFor({ state: "detached" });
    expect(await marks(page)).toEqual({ open: [2], unsaved: [1] });
    await button(page, "Close").click();
    await page.getByRole("dialog", { name: "Save changes?" }).getByText("“photo-1” is not saved yet.").waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  test("with one picture there is no strip and no number", async () => {
    const { page, errors } = await open(1);
    expect(await page.locator(".luma-strip-beside, .luma-position, .luma-facts button").count()).toBe(0);
    await brighter(page);
    await button(page, "Close").click();
    const question = page.getByRole("dialog", { name: "Save changes?" });
    expect(await question.innerText()).toContain("“photo-1” is not saved yet.");
    expect(errors).toEqual([]);
    await page.close();
  });
});
