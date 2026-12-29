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
/** What the caller got to store. */
const stored = (page: Page) => page.evaluate(() => window.host.saved.length);
const isStored = (page: Page, count: number) => page.waitForFunction((count) => window.host.saved.length === count, count);
/** What the person got as a file. */
const files = (page: Page) => page.evaluate(() => window.host.files.length);
const isFile = (page: Page, count: number) => page.waitForFunction((count) => window.host.files.length === count, count);
/** The area "Export", whose button has the same word. */
const tab = (page: Page, name: string) => page.locator(".luma-tabs").getByRole("button", { name, exact: true });
const exportButton = (page: Page) => page.locator(".luma-out button");
const areas = [
  ["1", "Crop"],
  ["2", "Adjust"],
  ["3", "Mark up"],
  ["4", "Export"],
] as const;
/** Chooses in "Export" which lengths limit the size. */
const chooseSize = async (page: Page, choice: string) => {
  await page.getByRole("combobox", { name: /^(Size|Größe)/ }).click();
  await page.getByRole("option", { name: new RegExp(`^${choice}( fits| passt|$)`) }).click();
};
/** What the person reads about a save, beside the name. */
const says = (page: Page, words: string) => page.locator(".luma-state", { hasText: words }).waitFor();
const isIn = async (page: Page, name: string) => expect(await page.locator(".luma-tabs [aria-current]").innerText()).toBe(name);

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
      await isStored(page, ++count);
      await says(page, "Saving…");
      await page.keyboard.press("Control+s");
      await page.evaluate(() => window.host.release());
      await says(page, "Saved");
      expect([area, await stored(page)]).toEqual([area, count]);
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
      for (const [, name] of areas) {
        await press("Crop");
        await press("Rotate right");
        await (by === "touch" ? tab(page, name).tap() : tab(page, name).click());
        await answer(page, "refuse");
        if (name === "Export") await press("Save");
        else await page.keyboard.press("Control+s");
        await page.getByText("There is no space left in this folder. Your edits are still here.").waitFor();
        await isIn(page, name);
        expect(await page.getByText("Not saved yet").count()).toBe(1);
        await answer(page, "take");
        await press("Try again");
        await says(page, "Saved");
        expect(await page.getByText("Not saved.", { exact: true }).count()).toBe(0);
        count += 2;
        expect([name, await stored(page)]).toEqual([name, count]);
      }
      expect(errors).toEqual([]);
      await page.close();
    });

  test("without a way to save, Ctrl+S exports, every area offers a smaller size, and a format that fails leads to the formats", async () => {
    const { page, errors } = await open({ file: "photo", exports: "yes", picker: "yes" });
    expect(await button(page, "Save").count()).toBe(0);
    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
        if (this.width * this.height > 1_000_000) callback(null);
        else encode.call(this, callback, ...rest);
      };
    });
    let count = 0;
    for (const [key, name] of areas) {
      await page.keyboard.press(key);
      await page.keyboard.press("Control+s");
      await button(page, "Save with 1131 × 754 px").click();
      await isFile(page, ++count);
      // In "Export", the button says it.
      await (name === "Export" ? button(page, "Saved").waitFor() : says(page, "Saved"));
      await isIn(page, name);
      await page.keyboard.press("4");
      await chooseSize(page, "Original size");
      // An edit, because the person has the smaller file already.
      await button(page, "Crop").click();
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

  test("without enough memory, a save offers no other size, but says where the person gets a smaller file", async () => {
    const { page, errors } = await open({ file: "photo", picker: "yes" });
    await button(page, "Crop").click();
    await button(page, "Mirror").click();
    await page.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      Object.assign(window, { repair: () => (HTMLCanvasElement.prototype.toBlob = encode) });
      HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
        if (this.width * this.height > 1_000_000) callback(null);
        else encode.call(this, callback, ...rest);
      };
    });
    await button(page, "Save").click();
    await page.getByText("Under “Export” you can choose a smaller size for a file of your own.").waitFor();
    expect(await button(page, "Save with 1131 × 754 px").count()).toBe(0);
    await page.keyboard.press("4");
    await exportButton(page).click();
    await button(page, "Export with 1131 × 754 px").click();
    await isFile(page, 1);
    // The smaller file changes nothing about the photo of the caller.
    await page.evaluate(() => (window as unknown as { repair: () => void }).repair());
    await button(page, "Try again").click();
    await isStored(page, 1);
    expect(
      await page.evaluate(() => [window.host.saved[0]!, window.host.files[0]!].map(({ width, height }) => `${width} × ${height}`)),
    ).toEqual(["1600 × 1067", "1131 × 754"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the four names are whole, the photo keeps its place in all four areas, and Close comes first at the top", async () => {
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
          const facts = await box(page, ".luma-facts");
          if (options === places[0][1] || "place" in query) {
            // At the same height: the way out, what is open, and the tools at the other end.
            expect([close.x - place.x, close.y, facts.y, pane.y].map(Math.round)).toEqual([12, ...Array(3).fill(place.y + 12)]);
            expect([close.width, close.height, facts.x - close.x - close.width]).toEqual([44, 44, 8]);
            expect(facts.x + facts.width).toBeLessThanOrEqual(pane.x - 12);
            expect(before.x + before.width).toBeLessThanOrEqual(pane.x);
          } else {
            expect([close.width, close.height, close.x, close.y]).toEqual([44, 44, 8, 8]);
          }
          expect(errors).toEqual([]);
          await page.close();
        }),
      );
  });

  test("on a phone Escape does the same in all four areas: it leaves the editor, and asks first when edits would be lost", async () => {
    const { page, errors } = await open({ file: "photo" }, phone);
    await button(page, "Crop").tap();
    await button(page, "Rotate right").tap();
    const question = page.getByRole("dialog", { name: "Save changes?" });
    for (const [, name] of areas) {
      await tab(page, name).tap();
      await page.keyboard.press("Escape");
      await question.getByRole("button", { name: "Keep editing" }).tap();
      await question.waitFor({ state: "detached" });
      await isIn(page, name);
    }
    // An open list takes the key first.
    await page.getByRole("combobox", { name: "Format" }).tap();
    await page.getByRole("listbox").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("listbox").waitFor({ state: "detached" });
    expect([await question.count(), await page.evaluate(() => window.host.closed)]).toEqual([0, 0]);
    await page.keyboard.press("Escape");
    await question.getByRole("button", { name: "Discard" }).tap();
    await page.waitForFunction(() => window.host.closed === 1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("an export with a wrong size shows what is wrong, also in a small place and beside the note about hidden marks", async () => {
    const places = [
      [390, 844],
      [360, 700],
      [375, 548],
      [390, 500],
      [360, 460],
      [568, 320],
    ] as const;
    await Promise.all(
      [
        [false, "Long edge", "Long edge", "1,600"],
        [true, "Long edge", "Long edge", "1,600"],
        [false, "Width and height", "Width", "1,600"],
        [true, "Width and height", "Height", "1,067"],
      ].map(async ([hides, choice, name, longest]) => {
        const { page, errors } = await open({ file: "photo", exports: "yes", picker: "yes" }, phone);
        if (hides) {
          await page.keyboard.press("3");
          await page.keyboard.press("a");
          await page.keyboard.press("Enter");
          await button(page, "Hide Arrow").click();
        }
        const problem = page.getByText(`Enter a whole number from 1 to ${longest}.`);
        /** Whether nothing cuts off the words and nothing lies over them. */
        const isRead = async () => {
          await problem.waitFor();
          await settled(page);
          return problem.evaluate((element) => {
            const words = document.createRange();
            words.selectNodeContents(element);
            const { left, top, bottom } = words.getBoundingClientRect();
            const view = element.closest(".luma-export")!.getBoundingClientRect();
            const isOnTop = [top + 1, bottom - 1].every((y) => element.contains(document.elementFromPoint(left + 4, y)));
            const isWhole = top >= view.top && bottom <= view.bottom;
            return (isOnTop && isWhole) || `${top} to ${bottom} in ${view.top} to ${view.bottom}, ${isOnTop ? "on top" : "covered"}`;
          });
        };
        /** The new size reaches a busy page late. Everything after it belongs to that size. */
        const resize = async ([width, height]: readonly [number, number]) => {
          await page.setViewportSize({ width, height });
          await page.waitForFunction(
            ([width, height]) => {
              const { clientWidth, clientHeight } = document.querySelector(".luma-editor")!;
              return clientWidth === width && clientHeight === height;
            },
            [width, height] as const,
          );
          await settled(page);
        };
        const field = page.getByRole("textbox", { name: `${name}` });
        await page.keyboard.press("4");
        await chooseSize(page, `${choice}`);
        for (const [width, height] of places) {
          await resize([width, height]);
          await page.keyboard.press("4");
          await field.fill("99999");
          expect([width, height, hides, name, "typed", await isRead()]).toEqual([width, height, hides, name, "typed", true]);
          // The person looks at the format again, and then exports.
          await page.locator(".luma-export").evaluate((settings) => settings.scrollTo({ top: 0 }));
          await exportButton(page).tap();
          expect([width, height, hides, name, "tap", await isRead()]).toEqual([width, height, hides, name, "tap", true]);
          await button(page, "Crop").tap();
          await page.keyboard.press("Control+s");
          await isIn(page, "Export");
          expect(await field.evaluate((element) => element === document.activeElement)).toBe(true);
          expect([width, height, hides, name, "Ctrl+S", await isRead()]).toEqual([width, height, hides, name, "Ctrl+S", true]);
          await resize([height, width]);
          expect([width, height, hides, name, "turned", await isRead()]).toEqual([width, height, hides, name, "turned", true]);
          await field.fill("");
        }
        expect(await files(page)).toBe(0);
        expect(errors).toEqual([]);
        await page.close();
      }),
    );
  });

  test("the size follows the lengths that the person limits, and the file has exactly that size", async () => {
    const { page, errors } = await open({ file: "photo", exports: "yes", picker: "yes" });
    await page.keyboard.press("4");
    const field = (name: string) => page.getByRole("textbox", { name });
    let count = 0;
    /** The line below the fields, the bar at the top and the file say the same. */
    const isSize = async (width: number, height: number) => {
      await page.getByText(`The file has ${width} × ${height} px.`).waitFor();
      await page.locator(".luma-size").getByText(`${width} × ${height}`).waitFor();
      await page.keyboard.press("Control+s");
      await isFile(page, ++count);
      expect(await page.evaluate(() => window.host.files.map(({ width, height }) => [width, height]).at(-1))).toEqual([width, height]);
      await button(page, "Saved").waitFor();
    };
    // Only the name of the file.
    expect(await page.getByRole("textbox").count()).toBe(1);
    await isSize(1600, 1067);
    await chooseSize(page, "Long edge");
    await field("Long edge").fill("800");
    await isSize(800, 534);
    // Another choice goes on with the size that is there.
    await chooseSize(page, "Height");
    expect(await field("Height").inputValue()).toBe("534");
    await field("Height").fill("600");
    await isSize(900, 600);
    await chooseSize(page, "Width");
    expect(await field("Width").inputValue()).toBe("900");
    await field("Width").fill("1000");
    await isSize(1000, 667);
    await chooseSize(page, "Width and height");
    expect([await field("Width").inputValue(), await field("Height").inputValue()]).toEqual(["1000", "1067"]);
    await field("Height").fill("400");
    await isSize(600, 400);
    await field("Width").fill("500");
    await isSize(500, 333);
    // An upright picture has its long edge in the other direction.
    await button(page, "Crop").click();
    await button(page, "Rotate right").click();
    await page.keyboard.press("4");
    await isSize(267, 400);
    await chooseSize(page, "Width");
    await field("Width").fill("800");
    await isSize(800, 1200);
    // Never larger than the photo, and never without a word about it.
    await field("Width").fill("1068");
    await page.getByText("Enter a whole number from 1 to 1,067.").waitFor();
    await page.keyboard.press("Control+s");
    await chooseSize(page, "Original size");
    await isSize(1067, 1600);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("on a phone the fields of a choice come into sight at once, together with the size that comes out", async () => {
    for (const lang of ["en", "de"]) {
      const { page, errors } = await open({ file: "photo" }, { ...phone, lang });
      await page.keyboard.press("4");
      for (const choice of lang === "de" ? ["Lange Kante", "Breite und Höhe"] : ["Long edge", "Width and height"]) {
        await page.locator(".luma-export").evaluate((settings) => settings.scrollTo({ top: 0 }));
        await chooseSize(page, choice);
        await settled(page);
        const view = await box(page, ".luma-export");
        const [chosen, sizes] = [await box(page, ".luma-sizes .k2-input"), await box(page, ".luma-sizes")];
        expect([lang, choice, chosen.y >= view.y - 1, sizes.y + sizes.height <= view.y + view.height]).toEqual([lang, choice, true, true]);
      }
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("all bars over the photo are equally high", async () => {
    for (const [query, options, height] of [
      [{ file: "photo" }, {}, 44],
      [{ file: "photo", place: "700x500" }, {}, 44],
      [{ file: "photo" }, { ...phone, viewport: { width: 1024, height: 700 } }, 52],
    ] as const) {
      const { page, errors } = await open(query, options);
      const bars = [".luma-facts", ".luma-close", ".luma-store", ".luma-view"].map(async (bar) => (await box(page, bar)).height);
      expect(await Promise.all(bars)).toEqual([height, height, height, height]);
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("everything in the tools begins and ends 16 px before their edges, with a scrollbar and without one", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("3");
    for (let mark = 0; mark < 8; mark++) {
      await page.keyboard.press("p");
      await page.keyboard.press("Enter");
    }
    const parts = [
      ["1", ".luma-shapes, .luma-turns, .luma-ruler, .luma-section"],
      ["2", ".luma-section, .luma-section .k2-field"],
      ["3", ".luma-mark-tools, .luma-mark-colors, .luma-mark-sizes, .luma-layers-head"],
      ["4", ".luma-export .k2-field, .luma-export .k2-input, .luma-out > *, .luma-foot"],
    ] as const;
    const wrong: string[] = [];
    for (const size of [
      { width: 1440, height: 900 },
      { width: 1440, height: 500 },
      { width: 700, height: 500 },
      { width: 390, height: 500 },
    ])
      for (const [key, selector] of parts) {
        await page.setViewportSize(size);
        await page.keyboard.press(key);
        await settled(page);
        const found = await page.evaluate((selector) => {
          const pane = document.querySelector(".luma-pane")!.getBoundingClientRect();
          const isNarrow = document.querySelector(".luma-editor[data-narrow]") !== null;
          // Under the photo, the names stand in the middle, two settings share a row, and some rows scroll sideways.
          const inside = (element: Element) => {
            const { paddingLeft, paddingRight } = getComputedStyle(element);
            const { left, right } = element.getBoundingClientRect();
            return [left + Number.parseFloat(paddingLeft) - pane.left, pane.right - right + Number.parseFloat(paddingRight)];
          };
          const edges = [
            ...document.querySelectorAll(isNarrow ? ".luma-tools > :is(.luma-section, .luma-turns), .luma-foot" : selector),
          ].map((element) => ({
            name: element.className,
            edges: element.matches(".k2-input, .luma-out > *")
              ? [element.getBoundingClientRect().left - pane.left, pane.right - element.getBoundingClientRect().right]
              : inside(element),
          }));
          const tabs = [...document.querySelectorAll(".luma-tabs .k2-tabs > .k2-tab")].map((tab) => tab.getBoundingClientRect());
          if (!isNarrow) edges.push({ name: "tabs", edges: [tabs[0]!.left - pane.left, pane.right - tabs.at(-1)!.right] });
          // The last button of a row has its edge there as well.
          for (const row of isNarrow ? [] : document.querySelectorAll(".luma-layers-list .k2-row")) {
            const { left } = row.querySelector(".k2-row-lead")!.getBoundingClientRect();
            const { right } = row.querySelector(".k2-row-end > .k2-btn:last-child")!.getBoundingClientRect();
            edges.push({ name: "row", edges: [left - pane.left, pane.right - right] });
          }
          return edges.filter(({ edges }) => edges.some((edge) => Math.abs(edge - 16) > 0.6)).map(({ name, edges }) => `${name}: ${edges}`);
        }, selector);
        wrong.push(...found.map((fault) => `${size.width} × ${size.height}, ${key}, ${fault}`));
      }
    expect(wrong).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("on a phone the format takes one line, so it is as high as the other fields", async () => {
    for (const lang of ["en", "de"])
      for (const width of [320, 360, 390]) {
        const { page, errors } = await open({ file: "photo" }, { ...phone, lang, viewport: { width, height: 844 } });
        await page.keyboard.press("4");
        const format = page.locator(".luma-export .k2-input").first();
        for (const name of ["JPEG", "WebP", "PNG"]) {
          // The longest name is that of a WebP photo. Only the letters count here, so the test needs no such photo.
          await format.locator(".k2-input-value").evaluate((value, name) => {
            const words = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
            while (words.nextNode()) words.currentNode.nodeValue = words.currentNode.nodeValue!.replace(/JPEG|WebP|PNG/, name);
          }, name);
          await settled(page);
          expect(await format.innerText()).toContain(`Original (${name})`);
          const fields = await page.locator(".luma-export .k2-input").all();
          const heights = await Promise.all(fields.map(async (field) => (await field.boundingBox())!.height));
          expect([lang, width, name, ...heights]).toEqual([lang, width, name, 44, 44, 44]);
          // At 320 px, each setting has a row of its own.
          const widths = await Promise.all(fields.map(async (field) => (await field.boundingBox())!.width));
          expect([width, ...widths.map(Math.round)]).toEqual([width, width === 320 ? 288 : 176, width - 32, width - 32]);
        }
        expect(errors).toEqual([]);
        await page.close();
      }
  });

  test("the Tab key goes from the photo to Close, Save, the view and the tools", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("4");
    await page.locator(".luma-stage").focus();
    const order: string[] = [];
    // The last button has the word of its area.
    for (let press = 0; press < 40 && order.filter((name) => name === "Export").length < 2; press++) {
      // Safari reaches buttons with the Tab key only together with Alt.
      await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
      order.push(
        await page.evaluate(() => (document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent) ?? ""),
      );
    }
    // A button that is off stays in reach, because it says why.
    const places = [...["Close", "Save", "Fit", "Crop", "Export"].map((name) => order.indexOf(name)), order.lastIndexOf("Export")];
    expect(places).toEqual([...new Set(places)].sort((a, b) => a - b));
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
