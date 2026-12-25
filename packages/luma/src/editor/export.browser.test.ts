import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { buildEditorPage, type EditorPage } from "../../test/editor-page";

setDefaultTimeout(60_000);
let browser: Browser;
let host: EditorPage;
beforeAll(async () => {
  // Chromium hides the scrollbars in a test otherwise, and one test looks at them.
  const options = browserName === "chromium" ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {};
  [browser, host] = await Promise.all([launchBrowser(options), buildEditorPage()]);
}, launchHookMs);
afterAll(() => browser?.close());

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const open = async (...[query, options]: [query?: Record<string, string>, options?: Parameters<EditorPage["open"]>[2]]) => {
  const opened = await host.open(browser, query, options);
  await opened.page.locator(".luma-picture canvas").first().waitFor();
  return opened;
};
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;
const answer = (page: Page, answer: "take" | "refuse" | "wait") =>
  page.evaluate((answer) => {
    window.host.answer = answer;
  }, answer);
const files = (page: Page) => page.evaluate(() => window.host.saved.length);
const isFile = (page: Page, count: number) => page.waitForFunction((count) => window.host.saved.length === count, count);
const areas = [
  ["1", "Crop"],
  ["2", "Adjust"],
  ["3", "Mark up"],
  ["4", "Export"],
] as const;
/** What the person reads about the save: around the button in "Export", beside the name everywhere else. */
const says = (page: Page, area: string, words: string) =>
  page.locator(area === "Export" ? ".luma-save button" : ".luma-state", { hasText: words }).waitFor();
const isIn = async (page: Page, area: string) => expect(await page.locator(".luma-tabs [aria-current]").innerText()).toBe(area);

describe(`the area "Export" (${browserName})`, () => {
  test("Ctrl+S saves from every area, says so there, and a second press meanwhile does nothing", async () => {
    const { page, errors } = await open();
    let count = 0;
    for (const [key, area] of areas) {
      await page.keyboard.press("1");
      await button(page, "Rotate right").click();
      await page.keyboard.press(key);
      await answer(page, "wait");
      await page.keyboard.press("Control+s");
      await isFile(page, ++count);
      await says(page, area, "Saving…");
      await page.keyboard.press("Control+s");
      await page.evaluate(() => window.host.release());
      await says(page, area, "Saved");
      expect([area, await files(page)]).toEqual([area, count]);
      await isIn(page, area);
    }
    expect(errors).toEqual([]);
    await page.close();
  });

  for (const by of ["mouse", "touch"] as const)
    test(`a save that fails is told in the area where the person is, and each area has the way on by ${by}`, async () => {
      const { page, errors } = await open({ file: "photo" }, by === "touch" ? phone : {});
      const press = (name: string) => (by === "touch" ? button(page, name).tap() : button(page, name).click());
      let count = 0;
      for (const [, area] of areas) {
        await press("Crop");
        await press("Rotate right");
        await press(area);
        await answer(page, "refuse");
        if (area === "Export") await press("Save");
        else await page.keyboard.press("Control+s");
        await page.getByText("There is no space left in this folder. Your edits are still here.").waitFor();
        await isIn(page, area);
        expect(await page.getByText("Not saved yet").count()).toBe(1);
        await answer(page, "take");
        await press("Try again");
        await says(page, area, "Saved");
        expect(await page.getByText("Not saved.", { exact: true }).count()).toBe(0);
        count += 2;
        expect([area, await files(page)]).toEqual([area, count]);
      }
      expect(errors).toEqual([]);
      await page.close();
    });

  test("without enough memory every area offers the smaller size, and a format that fails leads to the formats", async () => {
    const { page, errors } = await open();
    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
        if (this.width * this.height > 1_000_000) callback(null);
        else encode.call(this, callback, ...rest);
      };
    });
    for (const [key, area] of areas) {
      await page.keyboard.press(key);
      await page.keyboard.press("Control+s");
      await button(page, "Save with 1131 × 754 px").click();
      await says(page, area, "Saved");
      await isIn(page, area);
      await page.keyboard.press("4");
      await button(page, "Full size").click();
      // An edit, because the caller has the smaller file already.
      await page.keyboard.press("1");
      await button(page, "Mirror").click();
    }
    // A browser that answers with another format than the one it was asked for.
    await page.evaluate(() => {
      HTMLCanvasElement.prototype.toBlob = (callback) => callback(new Blob(["x"], { type: "image/bmp" }));
    });
    await page.keyboard.press("Control+s");
    await button(page, "Choose a format").click();
    await isIn(page, "Export");
    await button(page, "Try again").waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the four names are whole, the photo keeps its place in all four areas, and nothing lies under Close", async () => {
    const places = [
      [{ file: "photo" }, { viewport: { width: 1440, height: 900 } }],
      [{ file: "photo" }, { ...phone, viewport: { width: 360, height: 700 } }],
      [{ file: "photo" }, phone],
      [{ file: "photo", place: "700x500" }, {}],
    ] as const;
    for (const lang of ["en", "de"])
      await Promise.all(
        places.map(async ([query, options]) => {
          const { page, errors } = await open(query, { ...options, lang });
          const names = await page.locator(".luma-tabs").evaluate((row) => {
            const { left, right } = row.getBoundingClientRect();
            const all = [...row.querySelectorAll(".k2-tabs > .k2-tab")].map((tab) => {
              const words = document.createRange();
              words.selectNodeContents(tab);
              const place = words.getBoundingClientRect();
              const isWhole = getComputedStyle(tab).visibility === "visible" && place.left >= left && place.right <= right;
              return { name: isWhole ? tab.textContent : `${tab.textContent} is cut`, left: place.left, right: place.right };
            });
            // Between two names there is always more room than between two words.
            const isApart = all.every((name, index) => index === 0 || name.left - all[index - 1]!.right >= 8);
            return isApart ? all.map(({ name }) => name) : ["The names meet"];
          });
          expect(names).toEqual(lang === "de" ? ["Zuschnitt", "Anpassen", "Markieren", "Export"] : ["Crop", "Adjust", "Mark up", "Export"]);
          const close = await box(page, ".luma-close");
          const pane = await box(page, ".luma-pane");
          const place = await box(page, ".luma");
          const before = await box(page, ".luma-picture");
          for (const [key] of areas) {
            await page.keyboard.press(key);
            await settled(page);
            expect([key, await box(page, ".luma-picture"), await box(page, ".luma-pane")]).toEqual([key, before, pane]);
          }
          if (options === places[0][1] || "place" in query) {
            expect([close.width, close.height, close.y - place.y, place.x + place.width - close.x - close.width]).toEqual([44, 44, 12, 12]);
            expect([pane.y - close.y - close.height, pane.x + pane.width]).toEqual([12, close.x + close.width]);
            expect(before.x + before.width).toBeLessThanOrEqual(close.x);
          } else {
            expect([close.width, close.height, close.x, close.y]).toEqual([44, 44, 8, 8]);
          }
          expect(errors).toEqual([]);
          await page.close();
        }),
      );
  });

  test("the Tab key goes from the photo to Close, the view and the tools", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("4");
    await page.locator(".luma-stage").focus();
    const order: string[] = [];
    for (let press = 0; press < 40 && order.at(-1) !== "Save"; press++) {
      // Safari reaches buttons with the Tab key only together with Alt.
      await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
      order.push(
        await page.evaluate(() => (document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent) ?? ""),
      );
    }
    const places = ["Close", "Fit", "Crop", "Export", "Save"].map((name) => order.indexOf(name));
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(places[0]).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the scrollbar under the looks shows only for the pointer or the keyboard, and nothing moves", async () => {
    const { page, errors } = await open();
    const looks = await box(page, ".luma-looks");
    /** Whether the strip under the names has more than one color. */
    const hasBar = async () => {
      await settled(page);
      const clip = { x: looks.x + 4, y: looks.y + looks.height - 5, width: looks.width - 8, height: 2 };
      const picture = (await page.screenshot({ clip })).toString("base64");
      return page.evaluate(async (picture) => {
        const image = new Image();
        image.src = `data:image/png;base64,${picture}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [image.width, image.height];
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        const light = [...new Uint8Array(data.buffer)].filter((_, index) => index % 4 === 0);
        return Math.max(...light) - Math.min(...light) > 30;
      }, picture);
    };
    const below = await box(page, ".luma-looks ~ *, .luma-section:has(.luma-looks) + *");
    await page.mouse.move(400, 400);
    expect(await hasBar()).toBe(false);
    await page.mouse.move(looks.x + 40, looks.y + 30);
    expect(await hasBar()).toBe(true);
    expect([await box(page, ".luma-looks"), await box(page, ".luma-looks ~ *, .luma-section:has(.luma-looks) + *")]).toEqual([
      looks,
      below,
    ]);
    await page.mouse.move(400, 400);
    expect(await hasBar()).toBe(false);
    await page.getByRole("radio", { name: "No look", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    expect(await hasBar()).toBe(true);
    // A click leaves the focus in the row, and that is no keyboard.
    await page.getByRole("radio", { name: "No look", exact: true }).check({ force: true });
    await page.mouse.move(400, 400);
    expect(await hasBar()).toBe(false);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the first look is no look, and the chosen one comes into sight as a whole by key and by touch", async () => {
    for (const options of [{}, phone]) {
      const { page, errors } = await open({ file: "photo" }, options);
      const names = page.locator(".luma-looks input");
      expect(await names.first().getAttribute("aria-label")).toBe("No look");
      expect(await names.first().isChecked()).toBe(true);
      const isWhole = async () => {
        await settled(page);
        const [row, chosen] = [await box(page, ".luma-looks"), await box(page, ".luma-look[data-chosen]")];
        return chosen.x >= row.x && chosen.x + chosen.width <= row.x + row.width;
      };
      await names.first().focus();
      const count = await names.count();
      for (let press = 1; press < count; press++) {
        await page.keyboard.press("ArrowRight");
        expect([press, await names.nth(press).isChecked(), await isWhole()]).toEqual([press, true, true]);
      }
      // The chosen look is out of sight, and the keyboard comes back to it.
      await page.locator(".luma-stage").focus();
      await page.locator(".luma-looks").evaluate((row) => row.scrollTo({ left: 0 }));
      expect(await isWhole()).toBe(false);
      await page.keyboard.press("ArrowRight");
      await names.last().focus();
      expect(await isWhole()).toBe(true);
      if ("hasTouch" in options) {
        for (const look of [6, 5, 3, 4]) {
          // Only a part of the look is in sight at the end of the row.
          const at = await page
            .locator(".luma-look")
            .nth(look)
            .evaluate((tile) => {
              const row = tile.parentElement!;
              const place = () => tile.getBoundingClientRect().left - row.getBoundingClientRect().right;
              row.scrollLeft += place() + 24;
              return { x: tile.getBoundingClientRect().left + 12, y: tile.getBoundingClientRect().top + 30 };
            });
          await page.touchscreen.tap(at.x, at.y);
          await page.waitForFunction((look) => document.querySelectorAll<HTMLInputElement>(".luma-looks input")[look]!.checked, look);
          expect([look, await isWhole()]).toEqual([look, true]);
        }
      }
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("the list of shortcuts is as wide as its panel and shows every key whole", async () => {
    for (const lang of ["en", "de"])
      for (const keyboard of ["other", "apple"]) {
        const { page, errors } = await open({ file: "photo" }, { lang });
        await page.evaluate((keyboard) => document.documentElement.setAttribute("data-k2-keyboard", keyboard), keyboard);
        for (const [key] of areas) {
          await page.keyboard.press(key);
          await page.keyboard.press("?");
          await page.locator(".luma-shortcuts").waitFor();
          await settled(page);
          const wrong = await page.locator(".luma-shortcuts").evaluate((list) => {
            const panel = list.closest<HTMLElement>("[popover]")!;
            const { left, right } = panel.getBoundingClientRect();
            const cut = [...list.querySelectorAll("dt, .luma-keys > *, .luma-keys kbd kbd")].filter((element) => {
              const place = element.getBoundingClientRect();
              return place.width > 0 && (place.left < left + 15.5 || place.right > right - 15.5);
            });
            const scrolls = panel.scrollWidth > panel.clientWidth ? ["the panel scrolls sideways"] : [];
            return [...scrolls, ...cut.map((element) => element.textContent)];
          });
          expect([lang, keyboard, key, wrong]).toEqual([lang, keyboard, key, []]);
          await page.keyboard.press("Escape");
          await page.locator(".luma-shortcuts").waitFor({ state: "hidden" });
        }
        expect(errors).toEqual([]);
        await page.close();
      }
  });
});
