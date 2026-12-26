import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
const open = async (...[query, options]: [query?: Record<string, string>, options?: Parameters<EditorPage["open"]>[2]]) => {
  const opened = await host.open(browser, query, options);
  await opened.page.locator(".luma-picture canvas").first().waitFor();
  return opened;
};
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const slider = (page: Page, name: string) => page.getByRole("slider", { name, exact: true });
/** A small copy of the shown picture, as one number for each channel of 64 × 64 pixels. */
const shown = (page: Page, canvas = 0) =>
  page.evaluate((index) => {
    const small = document.createElement("canvas");
    small.width = small.height = 64;
    const context = small.getContext("2d")!;
    context.drawImage(document.querySelectorAll<HTMLCanvasElement>(".luma-picture canvas")[index]!, 0, 0, 64, 64);
    return [...context.getImageData(0, 0, 64, 64).data];
  }, canvas);
const brightness = (pixels: number[]) =>
  pixels.reduce((sum, value, index) => (index % 4 === 3 ? sum : sum + value), 0) / (pixels.length * 0.75);
const difference = (a: number[], b: number[]) => a.reduce((sum, value, index) => sum + Math.abs(value - b[index]!), 0) / a.length;
const isUnsaved = async (page: Page) => (await page.getByText("Not saved yet").count()) > 0;
const box = async (page: Page, selector: string) => {
  await settled(page);
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is not on the page`);
  return { ...found, right: found.x + found.width, bottom: found.y + found.height };
};
const drag = async (page: Page, from: { x: number; y: number }, dx: number, dy: number, release = true) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2);
  await page.mouse.move(from.x + dx, from.y + dy);
  if (release) await page.mouse.up();
};
const middle = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => ({
  x: x + width / 2,
  y: y + height / 2,
});
const save = async (page: Page) => {
  const before = await page.evaluate(() => window.host.saved.length);
  await button(page, "Save").click();
  await page.waitForFunction((before) => window.host.saved.length > before, before);
  return page.evaluate(() => {
    const { width, height, blob } = window.host.saved.at(-1)!;
    return { width, height, type: blob.type, size: blob.size };
  });
};

describe(`the photo editor (${browserName})`, () => {
  test("the browser drops no selector and no declaration of the stylesheet", async () => {
    const source = readFileSync(resolve(import.meta.dir, "editor.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const parts = [...source.matchAll(/([^{};]*)([{};])/g)].map(([, text, end]) => ({ text: text!.trim(), isHead: end === "{" }));
    const selectors = parts.filter(({ text, isHead }) => isHead && !text.startsWith("@")).map(({ text }) => text);
    const declarations = parts
      .filter(({ text, isHead }) => text && !isHead && !text.startsWith("--"))
      .map(({ text }) => [text.slice(0, text.indexOf(":")).trim(), text.slice(text.indexOf(":") + 1).trim()] as const);
    expect(declarations.length).toBeGreaterThan(300);
    // Only several photos show the strip, which has variables of its own.
    const { page, errors } = await open({ file: "photo,logo" });
    await page.locator(".luma-tile").first().waitFor();
    // A value with a variable is only checked when the browser uses it, so every variable gets the value it has on the page.
    const values: Record<string, string> = {};
    const names = [...new Set(source.match(/(?<=var\()--[\w-]+/g))];
    // The frame of a mark and the field for text have variables of their own.
    for (const keys of [["3"], ["s", "Enter"], ["t", "Enter"]]) {
      for (const key of keys) await page.keyboard.press(key);
      await settled(page);
      const found = await page.evaluate((names) => {
        const styles = [...document.querySelectorAll(".luma, .luma *")].map((element) => getComputedStyle(element));
        return names.map((name) => [name, styles.map((style) => style.getPropertyValue(name).trim()).find(Boolean)] as const);
      }, names);
      for (const [name, value] of found) if (value) values[name] = value;
    }
    const dropped = await page.evaluate(
      ({ selectors, declarations, values }) => {
        const isSelector = (text: string) => {
          try {
            document.querySelector(text);
            return true;
          } catch {
            return false;
          }
        };
        const filled = (value: string) => value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => values[name] ?? "");
        // Chromium knows the blur of the glass only by its name without the prefix, which stands beside it.
        const isKnown = (name: string, value: string) => CSS.supports(name, value) || CSS.supports(name.replace("-webkit-", ""), value);
        return [
          ...selectors.filter((text) => !isSelector(text)),
          ...declarations.filter(([name, value]) => !isKnown(name, filled(value))).map((declaration) => declaration.join(": ")),
        ];
      },
      { selectors, declarations, values },
    );
    expect(dropped).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a drag of a slider changes the picture on the way and is one step to undo", async () => {
    const { page, errors } = await open();
    const before = await shown(page);
    const thumb = middle(
      (await slider(page, "Brightness").locator("xpath=ancestor::*[contains(@class, 'k2-slider-thumb')]").boundingBox())!,
    );
    // One movement, so that there is only one picture on the way.
    await page.mouse.move(thumb.x, thumb.y);
    await page.mouse.down();
    await page.mouse.move(thumb.x + 60, thumb.y);
    // The picture follows with the next frame.
    let onTheWay = await shown(page);
    for (let look = 0; look < 40 && brightness(onTheWay) < brightness(before) + 5; look++) {
      await Bun.sleep(50);
      onTheWay = await shown(page);
    }
    expect(brightness(onTheWay)).toBeGreaterThan(brightness(before) + 5);
    await page.mouse.up();
    expect(difference(await shown(page), onTheWay)).toBeLessThan(2);
    expect(await isUnsaved(page)).toBe(true);
    await button(page, "Undo").click();
    expect(await shown(page)).toEqual(before);
    expect(await isUnsaved(page)).toBe(false);
    expect(await button(page, "Undo").isDisabled()).toBe(true);
    await button(page, "Redo").click();
    expect(brightness(await shown(page))).toBeGreaterThan(brightness(before) + 5);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("Auto moves the sliders, is one step, and a change on the way lets it arrive first", async () => {
    const { page, errors } = await open({ file: "photo" }, { reducedMotion: "no-preference" });
    const tags = () => page.locator(".luma-tools").getByText("Auto", { exact: true }).count();
    const values = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.luma-tools [role="slider"], .luma-tools input[type="range"]')].map(
          (slider) => slider.getAttribute("aria-valuetext") ?? (slider as HTMLInputElement).value,
        ),
      );
    const before = await shown(page);
    await button(page, "Auto: Light and color from the picture").click();
    await page.keyboard.press("Shift+A");
    await slider(page, "Vignette").press("ArrowRight");
    const changed = await values();
    expect(await tags()).toBeGreaterThan(1);
    await page.keyboard.press("Control+z");
    const automatic = await values();
    expect(automatic.slice(0, 4)).toEqual(changed.slice(0, 4));
    await page.keyboard.press("Control+z");
    expect(await shown(page)).toEqual(before);
    // Without "Auto", a person who chooses the same value chose it. Only the button is still called so.
    const contrast = Number(automatic[1]?.match(/-?\d+/)?.[0]);
    const step = contrast < 0 ? "ArrowLeft" : "ArrowRight";
    for (let press = 0; press < Math.abs(contrast); press++) await slider(page, "Contrast").press(step);
    expect((await values())[1]).toBe(automatic[1]!);
    expect(await tags()).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the arrow keys choose a look, and the look and its strength are steps", async () => {
    const { page, errors } = await open();
    const before = await shown(page);
    const look = (name: string) => page.getByRole("radio", { name, exact: true });
    await look("Natural").focus();
    await page.keyboard.press("ArrowRight");
    expect(await look("Vivid").isChecked()).toBe(true);
    expect(await look("Vivid").evaluate((element) => element === document.activeElement)).toBe(true);
    const vivid = await shown(page);
    expect(difference(vivid, before)).toBeGreaterThan(1);
    // A look at the end of the row is in sight when the row appears again.
    await look("Vintage").check({ force: true });
    await page.keyboard.press("1");
    await page.keyboard.press("2");
    const [row, chosen] = [await box(page, ".luma-looks"), await box(page, ".luma-look[data-chosen]")];
    expect(chosen.x).toBeGreaterThanOrEqual(row.x);
    expect(chosen.right).toBeLessThanOrEqual(row.right);
    await page.keyboard.press("Control+z");
    await slider(page, "Strength").press("Home");
    expect(difference(await shown(page), before)).toBeLessThan(1);
    await page.keyboard.press("Control+z");
    expect(await shown(page)).toEqual(vivid);
    await page.keyboard.press("Control+z");
    expect(await shown(page)).toEqual(before);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a fixed shape survives a turn, a size change by key and the saved file", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("1");
    await page.getByRole("radio", { name: "4:5" }).check({ force: true });
    await button(page, "Rotate right").click();
    expect(await page.getByRole("radio", { name: "5:4" }).isChecked()).toBe(true);
    const crop = page.getByRole("button", { name: /^Crop\./ });
    await crop.focus();
    const full = await box(page, ".luma-crop");
    await page.keyboard.down("Shift");
    for (let press = 0; press < 5; press++) await page.keyboard.down("ArrowLeft");
    await page.keyboard.up("ArrowLeft");
    await page.keyboard.up("Shift");
    const smaller = await box(page, ".luma-crop");
    expect(smaller.width).toBeLessThan(full.width * 0.97);
    expect(smaller.width / smaller.height).toBeCloseTo(1.25, 1);
    // All five presses of the held key are one step.
    await page.keyboard.press("Control+z");
    expect((await box(page, ".luma-crop")).width).toBeCloseTo(full.width, 0);
    await page.keyboard.press("Control+Shift+z");
    const { width, height } = await save(page);
    expect(width / height).toBeCloseTo(1.25, 1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the crop follows the mouse, an edge changes one length, and Escape takes the drag back", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("1");
    const full = await box(page, ".luma-crop");
    await drag(page, { x: full.right, y: full.bottom }, -200, -100);
    const corner = await box(page, ".luma-crop");
    expect([corner.x, corner.y, corner.width, corner.height].map(Math.round)).toEqual(
      [full.x, full.y, full.width - 200, full.height - 100].map(Math.round),
    );
    await drag(page, { x: corner.x, y: middle(corner).y }, 80, 30);
    const edge = await box(page, ".luma-crop");
    expect([edge.x, edge.y, edge.right, edge.height].map(Math.round)).toEqual(
      [corner.x + 80, corner.y, corner.right, corner.height].map(Math.round),
    );
    await drag(page, middle(edge), 50, 40, false);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await box(page, ".luma-crop")).toEqual(edge);
    expect(await page.evaluate(() => window.host.closed)).toBe(0);
    // The straightened picture still fills the crop.
    await slider(page, "Straighten").press("Shift+ArrowRight");
    expect(await slider(page, "Straighten").getAttribute("aria-valuenow")).toBe("5");
    await page.keyboard.press("2");
    const pixels = await shown(page);
    expect(pixels.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("two fingers zoom and move the photo, and the second one takes the drag of a crop back", async () => {
    const { page, errors } = await open({ file: "photo" }, phone);
    await page.getByRole("button", { name: "Crop", exact: true }).click();
    const full = await box(page, ".luma-crop");
    const zoom = async () => Number((await page.locator(".luma-zoom").innerText()).match(/\d+/)?.[0]);
    const fits = await zoom();
    await page.evaluate(({ x, y }) => {
      const target = document.elementFromPoint(x, y)!;
      const send = (type: string, pointerId: number, clientX: number, clientY: number) =>
        target.dispatchEvent(
          new PointerEvent(type, {
            pointerId,
            clientX,
            clientY,
            pointerType: "touch",
            isPrimary: pointerId === 1,
            bubbles: true,
            cancelable: true,
          }),
        );
      // Made-up fingers cannot be captured.
      Element.prototype.setPointerCapture = () => {};
      send("pointerdown", 1, x, y);
      send("pointermove", 1, x - 30, y - 30);
      send("pointerdown", 2, x + 40, y + 40);
      send("pointermove", 2, x + 120, y + 120);
      send("pointerup", 2, x + 120, y + 120);
      send("pointerup", 1, x - 30, y - 30);
    }, middle(full));
    expect(await isUnsaved(page)).toBe(false);
    expect(await zoom()).toBeGreaterThan(fits * 1.5);
    await button(page, "Fit").click();
    await page.locator(".luma-zoom").getByText(`${fits} %`).waitFor();
    expect(await box(page, ".luma-crop")).toEqual(full);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the wheel zooms at the pointer, a drag moves the photo, a double click changes between fit and every pixel", async () => {
    const { page, errors } = await open();
    const fit = await box(page, ".luma-picture");
    const at = { x: fit.x + fit.width / 4, y: fit.y + fit.height / 4 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -100);
    await page.waitForFunction((width) => document.querySelector(".luma-picture")!.getBoundingClientRect().width > width + 10, fit.width);
    const zoomed = await box(page, ".luma-picture");
    expect((at.x - zoomed.x) / zoomed.width).toBeCloseTo(0.25, 2);
    await drag(page, at, 70, -50);
    const moved = await box(page, ".luma-picture");
    expect([moved.x - zoomed.x, moved.y - zoomed.y].map(Math.round)).toEqual([70, -50]);
    await page.mouse.dblclick(middle(moved).x, middle(moved).y);
    await page.waitForFunction(
      (width) => Math.abs(document.querySelector(".luma-picture")!.getBoundingClientRect().width - width) < 1,
      fit.width,
    );
    await page.mouse.dblclick(at.x, at.y);
    await page.waitForFunction(() => Math.round(document.querySelector(".luma-picture")!.getBoundingClientRect().width) === 1600);
    // Every pixel of the photo has one on the canvas soon after.
    await page.waitForFunction(() => document.querySelector<HTMLCanvasElement>(".luma-picture canvas")!.width === 1600);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("comparing shows the photo without its adjustments and with its crop, beside the edited one or alone", async () => {
    const { page, errors } = await open();
    await page.keyboard.press("1");
    await page.getByRole("radio", { name: "1:1" }).check({ force: true });
    await page.keyboard.press("2");
    const cropped = await shown(page);
    await page.getByRole("radio", { name: "Mono", exact: true }).check({ force: true });
    await button(page, "Compare").click();
    expect(await shown(page, 1)).toEqual(cropped);
    expect(difference(await shown(page), cropped)).toBeGreaterThan(1);
    const divider = slider(page, "Line between before and after");
    await divider.press("ArrowRight");
    expect(await divider.getAttribute("aria-valuenow")).toBe("52");
    await drag(page, middle(await box(page, ".luma-divider-grip")), -100, 0);
    expect(Number(await divider.getAttribute("aria-valuenow"))).toBeLessThan(45);
    await button(page, "Compare").click();
    expect(await page.locator(".luma-picture canvas").count()).toBe(1);
    await page.keyboard.down("o");
    expect(await shown(page, 1)).toEqual(cropped);
    await page.keyboard.up("o");
    expect(await page.locator(".luma-picture canvas").count()).toBe(1);
    await page.keyboard.press("1");
    expect(await button(page, "Compare").isDisabled()).toBe(true);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the output has the chosen format, quality and size, and a lossless format has no quality", async () => {
    const { page, errors } = await open();
    const original = await save(page);
    expect(original).toMatchObject({ width: 1600, height: 1067, type: "image/jpeg" });
    await page.getByRole("button", { name: "Output" }).click();
    await slider(page, "Quality").press("Home");
    const edge = page.getByRole("textbox", { name: "Long edge" });
    await edge.fill("800");
    await edge.press("Enter");
    await page.getByText("The saved picture has 800 × 534 px.").waitFor();
    await page.keyboard.press("Escape");
    const small = await save(page);
    expect(small).toMatchObject({ width: 800, height: 534, type: "image/jpeg" });
    expect(small.size).toBeLessThan(original.size / 4);
    await page.getByRole("button", { name: "Output" }).click();
    await page.getByRole("combobox", { name: "Format" }).click();
    await page.getByRole("option", { name: "PNG" }).click();
    expect(await slider(page, "Quality").count()).toBe(0);
    await page.getByText("A PNG keeps every pixel").waitFor();
    await page.keyboard.press("Escape");
    expect(await save(page)).toMatchObject({ width: 800, height: 534, type: "image/png" });
    expect(await page.evaluate(() => window.host.closed)).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the photo stays clear of the tools in every place, also after the place changes, and a small one is not enlarged", async () => {
    const small = png(120, 90, () => [200, 80, 40, 255]);
    await Promise.all(
      (
        [
          [{ file: "photo" }, {}],
          [{ file: "photo", place: "dialog" }, {}],
          [{ file: "photo", place: "700x500" }, {}],
          [{ file: "photo", place: "390x700" }, {}],
          [{ file: "photo" }, phone],
          [{ file: "small" }, { files: { small } }],
        ] as const
      ).map(async ([query, options]) => {
        const { page, errors } = await open(query, options);
        const clear = async () => {
          const picture = await box(page, ".luma-picture");
          const [place, top, view, pane] = [
            await box(page, ".luma"),
            await box(page, ".luma-top"),
            await box(page, ".luma-view"),
            await box(page, ".luma-pane"),
          ];
          expect(picture.y).toBeGreaterThan(top.bottom);
          expect(picture.bottom).toBeLessThan(view.y);
          expect(picture.x).toBeGreaterThan(place.x);
          expect(picture.right).toBeLessThan(place.width > 640 ? pane.x : place.right);
          expect(Math.max(top.right, view.right, pane.right)).toBeLessThanOrEqual(place.right);
          return picture;
        };
        const picture = await clear();
        if (query.file === "small") expect([picture.width, picture.height]).toEqual([120, 90]);
        if (!("place" in query) && !("isMobile" in options)) {
          await page.setViewportSize({ width: 500, height: 800 });
          await page.locator(".luma-editor[data-narrow]").waitFor();
          await clear();
        }
        expect(errors).toEqual([]);
        await page.close();
      }),
    );
  });

  for (const lang of ["en", "de"])
    test(`with 390 px everything is reachable, named and large enough for a finger (${lang})`, async () => {
      const { page, errors } = await open({ file: "photo" }, { ...phone, lang, dark: lang === "de" });
      const problems = async () => {
        await settled(page);
        return page.evaluate(() => {
          const wrong: string[] = [];
          for (const element of document.querySelectorAll<HTMLElement>(
            ".luma button, .luma-ruler, .luma .k2-slider, .luma [role=combobox], .luma label:has(input)",
          )) {
            const { width, height } = element.getBoundingClientRect();
            if (!width) continue;
            const after = getComputedStyle(element, "::after");
            const reach =
              after.position === "absolute"
                ? { width: Number.parseFloat(after.width), height: Number.parseFloat(after.height) }
                : { width: 0, height: 0 };
            const label = document.getElementById(element.getAttribute("aria-labelledby") ?? "");
            const name = element.getAttribute("aria-label") || (label ?? element).textContent?.trim() || element.title;
            const says = `${element.tagName}.${element.className} "${name}"`;
            if (Math.max(width, reach.width || 0) < 43.9 || Math.max(height, reach.height || 0) < 43.9)
              wrong.push(`${says}: ${width} × ${height}`);
            if (!name && !element.matches(".k2-slider")) wrong.push(`${says}: no name`);
          }
          const { scrollWidth, clientWidth } = document.documentElement;
          if (scrollWidth > clientWidth) wrong.push(`the page is ${scrollWidth} wide`);
          return wrong;
        });
      };
      expect(await problems()).toEqual([]);
      const last = page.getByRole("radio", { name: lang === "de" ? /Körnung/ : /Grain/ });
      await last.check({ force: true });
      const grain = slider(page, lang === "de" ? "Körnung" : "Grain");
      await grain.press("End");
      expect((await page.locator(".luma-settings").innerText()).split("\n").at(-1)).toMatch(/100$/);
      expect(await problems()).toEqual([]);
      await page.getByRole("button", { name: lang === "de" ? "Zuschnitt" : "Crop", exact: true }).click();
      const reset = button(page, lang === "de" ? "Zuschnitt zurücksetzen" : "Reset crop");
      await reset.scrollIntoViewIfNeeded();
      await reset.waitFor({ state: "visible" });
      expect(await problems()).toEqual([]);
      await page.keyboard.press("3");
      expect(await problems()).toEqual([]);
      for (const key of ["p", "e"]) {
        await page.keyboard.press(key);
        await page.keyboard.press("Enter");
      }
      await page.locator(".luma-mark-frame").waitFor();
      expect(await problems()).toEqual([]);
      await page.getByRole("button", { name: lang === "de" ? "Ausgabe" : "Output" }).click();
      await page.getByRole("combobox").waitFor();
      expect(await problems()).toEqual([]);
      // The messages over the photo, with their buttons: a caller that refuses the file, then a preview that cannot be drawn.
      await page.keyboard.press("Escape");
      await page.getByRole("combobox").waitFor({ state: "hidden" });
      await page.evaluate(() => {
        window.host.answer = "refuse";
      });
      await button(page, lang === "de" ? "Speichern" : "Save").click();
      await page.getByText(lang === "de" ? "Nicht gespeichert." : "Not saved.").waitFor();
      expect(await problems()).toEqual([]);
      await page.evaluate(() => {
        HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext;
      });
      await page.getByRole("button", { name: lang === "de" ? "Anpassen" : "Adjust", exact: true }).click();
      await last.check({ force: true });
      await grain.press("ArrowLeft");
      await page.getByText(lang === "de" ? "Die Vorschau konnte nicht gezeichnet werden." : "The preview could not be drawn.").waitFor();
      expect(await problems()).toEqual([]);
      expect(errors).toEqual([]);
      await page.close();
    });

  test("with two editors on a page, a key pressed beside them reaches only the one used last", async () => {
    const { page, errors } = await open({ file: "photo", place: "700x500", second: "logo" });
    const editors = page.locator(".luma-editor");
    await editors.nth(1).waitFor();
    await editors
      .nth(0)
      .locator(".luma-stage")
      .click({ position: { x: 5, y: 480 } });
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("1");
    expect(await page.locator(".luma-crop").count()).toBe(1);
    expect(await editors.nth(0).locator(".luma-crop").count()).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a key that an input method uses is no shortcut", async () => {
    const { page, errors } = await open();
    const press = (key: string, composing: { isComposing?: boolean; keyCode?: number }) =>
      page.evaluate(
        ([key, { isComposing = false, keyCode = 0 }]) => {
          const event = new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true });
          // Safari says only with this number that the key ends a word.
          Object.defineProperty(event, "keyCode", { value: keyCode });
          document.querySelector(".luma-stage")!.dispatchEvent(event);
          return event.defaultPrevented;
        },
        [key, composing] as const,
      );
    expect(await press("?", { isComposing: true })).toBe(false);
    expect(await press("?", { keyCode: 229 })).toBe(false);
    expect(await page.getByText("Keyboard shortcuts").count()).toBe(0);
    expect(await press("?", {})).toBe(true);
    await page.getByText("Keyboard shortcuts").first().waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  for (const by of ["mouse", "keyboard"] as const)
    test(`Escape after "Full size" by ${by} closes the panel and not the editor`, async () => {
      const { page, errors } = await open();
      const panel = page.getByRole("dialog", { name: "Output" });
      const closed = () => page.evaluate(() => window.host.closed);
      await page.getByRole("button", { name: "Output", exact: true }).click();
      const edge = page.getByRole("textbox", { name: "Long edge" });
      await edge.fill("800");
      const full = panel.getByRole("button", { name: "Full size" });
      if (by === "mouse") await full.click();
      else {
        await full.focus();
        await page.keyboard.press("Enter");
      }
      await full.waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      expect(await closed()).toBe(0);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => window.host.closed === 1);
      expect(errors).toEqual([]);
      await page.close();
    });

  test("the key ? works where the list has its button, and is not kept for later elsewhere", async () => {
    const { page, errors } = await open({ file: "photo" }, { viewport: { width: 1000, height: 760 } });
    const list = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    const keys = page.getByRole("button", { name: "Keyboard shortcuts" });
    await page.keyboard.press("?");
    await list.waitFor();
    // The list goes with its button, and does not come back with it.
    for (const press of [false, true]) {
      await page.setViewportSize({ width: 600, height: 760 });
      await keys.waitFor({ state: "detached" });
      if (press) await page.keyboard.press("?");
      await settled(page);
      expect(await list.count()).toBe(0);
      await page.setViewportSize({ width: 1000, height: 760 });
      await keys.waitFor();
      await settled(page);
      expect(await list.count()).toBe(0);
    }
    await page.keyboard.press("?");
    await list.waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  /** Opens a photo of twelve million pixels whose columns are black and white in turn, which a smaller copy shows as gray. */
  const openLarge = async (options?: Parameters<EditorPage["open"]>[2]) => {
    const opened = await host.open(browser, {}, options);
    await opened.page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 4000;
      canvas.height = 3000;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, 4000, 3000);
      context.fillStyle = "#000";
      for (let x = 0; x < 4000; x += 2) context.fillRect(x, 0, 1, 3000);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      await window.host.choose("large", blob!);
    });
    await opened.page.locator(".luma-picture canvas").first().waitFor();
    return opened;
  };
  const notice = "The saved picture is sharper than this preview.";

  test("each pixel of a large photo gets one on the screen, also after a move and beside the photo before", async () => {
    // A screen with two pixels for each one of the page shows every pixel of the photo with 50 %.
    for (const [deviceScaleFactor, zoom] of [
      [1, "100 %"],
      [2, "50 %"],
    ] as const) {
      const { page, errors } = await openLarge({ deviceScaleFactor });
      /** How many neighbors in a row of the screen in the middle of the place go from black to white or back. */
      const changes = async () => {
        const picture = (await page.screenshot({ clip: { x: 500, y: 440, width: 200, height: 4 } })).toString("base64");
        return page.evaluate(async (picture) => {
          const image = new Image();
          image.src = `data:image/png;base64,${picture}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = 1;
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          const { data } = context.getImageData(0, 0, image.width, 1);
          let changes = 0;
          for (let x = 1; x < image.width; x++) if (Math.abs(data[x * 4]! - data[x * 4 - 4]!) > 200) changes++;
          return changes / (image.width - 1);
        }, picture);
      };
      const isSharp = async () => {
        let share = 0;
        for (let look = 0; look < 100 && share < 1; look++) {
          await Bun.sleep(50);
          share = await changes();
        }
        return share;
      };
      expect(await changes()).toBeLessThan(0.1);
      await page.locator(".luma-zoom button").click();
      await page.getByRole("menuitem", { name: zoom }).click();
      expect(await isSharp()).toBe(1);
      expect(await page.getByText(notice).count()).toBe(0);
      await page.locator(".luma-stage").focus();
      for (let press = 0; press < 3; press++) await page.keyboard.press("Shift+ArrowLeft");
      expect(await isSharp()).toBe(1);
      await button(page, "Compare").click();
      expect(await isSharp()).toBe(1);
      expect(await page.locator(".luma-detail").count()).toBe(2);
      await page.keyboard.press("Shift+Digit1");
      await page.locator(".luma-detail").first().waitFor({ state: "detached" });
      expect(errors).toEqual([]);
      await page.close();
    }
  });

  test("the editor says that the saved picture is sharper only while 100 % cannot show every pixel", async () => {
    const { page, errors } = await openLarge();
    await page.evaluate(() => {
      const [read, Original] = [window.createImageBitmap, window.Worker];
      Object.assign(window, {
        heal: () => {
          window.createImageBitmap = read;
          window.Worker = Original;
        },
      });
      window.createImageBitmap = () => Promise.reject(new DOMException("No memory"));
      window.Worker = class {
        constructor() {
          throw new Error("No worker");
        }
      } as unknown as typeof Worker;
    });
    expect(await page.getByText(notice).count()).toBe(0);
    await page.keyboard.press("Shift+Digit0");
    await page.getByText(notice).waitFor();
    await page.keyboard.press("Shift+Digit1");
    await page.getByText(notice).waitFor({ state: "detached" });
    await page.evaluate(() => (window as unknown as { heal: () => void }).heal());
    await page.keyboard.press("Shift+Digit0");
    await page.waitForFunction(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(".luma-detail");
      const { data } = canvas?.getContext("2d")?.getImageData(0, 0, 2, 1) ?? {};
      return data && Math.abs(data[0]! - data[4]!) > 200;
    });
    expect(await page.getByText(notice).count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("after a strong crop both halves of a comparison are equally sharp", async () => {
    const { page, errors } = await openLarge();
    // The comparison is on before the crop, so both halves have to become sharp.
    await button(page, "Compare").click();
    await page.keyboard.press("1");
    const full = await box(page, ".luma-crop");
    await drag(page, { x: full.right, y: full.bottom }, -full.width * 0.8, -full.height * 0.8);
    await page.keyboard.press("2");
    // Without an edit of the colors, both halves are the same picture.
    const halves = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLCanvasElement>(".luma-picture canvas")].map((canvas) => {
          const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
          let sum = 0;
          for (let index = 4; index < data.length; index += 4) sum += Math.abs(data[index]! - data[index - 4]!);
          return { width: canvas.width, contrast: Math.round(sum / (data.length / 4)) };
        }),
      );
    await page.waitForFunction(() => {
      const canvases = [...document.querySelectorAll<HTMLCanvasElement>(".luma-picture canvas")];
      return canvases.length === 2 && canvases.every((canvas) => canvas.width > 700);
    });
    const [after, before] = await halves();
    expect(before).toEqual(after!);
    expect(after!.contrast).toBeGreaterThan(30);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the angle follows the language of the editor, also on a page in another one", async () => {
    const { page, errors } = await open({ file: "photo", provider: "de" }, { lang: "en" });
    await button(page, "Zuschnitt").click();
    const ruler = slider(page, "Begradigen");
    for (let press = 0; press < 3; press++) await ruler.press("ArrowRight");
    expect(await ruler.getAttribute("aria-valuetext")).toBe("+1,5°");
    expect(await page.locator(".luma-field", { has: ruler }).locator(".luma-value").innerText()).toBe("+1,5°");
    expect(errors).toEqual([]);
    await page.close();
  });

  test("on a phone every button of the crop shows its glyph, has a name and is in sight with all the other tools", async () => {
    const { page, errors } = await open({ file: "photo" }, phone);
    await button(page, "Crop").click();
    await settled(page);
    const buttons = await page.locator(".luma-turns button").evaluateAll((all) =>
      all.map((button) => {
        const glyph = button.querySelector("i");
        const { width, height } = glyph?.getBoundingClientRect() ?? { width: 0, height: 0 };
        // The sign comes from the font of the icons; without it, the element would only be an empty box.
        const sign = glyph ? getComputedStyle(glyph, "::before").content : "none";
        const icon = [...(glyph?.classList ?? [])].find((name) => name.startsWith("ti-"));
        return `${button.getAttribute("aria-label")}: ${width >= 16 && height >= 16 && sign.length > 2 ? icon : "nothing"}`;
      }),
    );
    expect(buttons).toEqual([
      "Rotate left: ti-rotate-2",
      "Rotate right: ti-rotate-clockwise-2",
      "Mirror: ti-flip-horizontal",
      "Flip: ti-flip-vertical",
      "Swap portrait and landscape: ti-arrows-exchange",
      "Reset crop: ti-restore",
    ]);
    const [tools, ruler] = [await box(page, ".luma-tools"), await box(page, ".luma-ruler")];
    expect(ruler.bottom).toBeLessThanOrEqual(tools.bottom);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the settings of a phone name the chosen look, and its strength needs one", async () => {
    const { page, errors } = await open({ file: "photo" }, phone);
    const settings = page.getByRole("radiogroup", { name: "Setting" });
    const look = settings.getByRole("radio", { name: /^Look/ });
    const strength = settings.getByRole("radio", { name: /^Strength/ });
    const text = () => settings.innerText();
    expect(await text()).toMatch(/Look\s+Natural[\s\S]*Strength\s+100 %/);
    expect([await look.isChecked(), await strength.isDisabled()]).toEqual([true, true]);
    await page.getByRole("radio", { name: "Vivid", exact: true }).check({ force: true });
    expect(await text()).toMatch(/Look\s+Vivid/);
    expect(await strength.isDisabled()).toBe(false);
    await strength.check({ force: true });
    expect(await slider(page, "Strength").count()).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("in a low window the tools beside the photo scroll to their last slider and end above Save", async () => {
    const { page, errors } = await open({ file: "photo" }, { viewport: { width: 1440, height: 600 } });
    const tools = page.locator(".luma-tools");
    const isAbove = async () => {
      await settled(page);
      const grain = (await page.locator(".luma-tools .k2-field", { hasText: "Grain" }).boundingBox())!;
      const [place, foot] = [await box(page, ".luma-tools"), await box(page, ".luma-foot")];
      expect(place.bottom).toBeLessThanOrEqual(foot.y);
      return grain.y + grain.height <= place.bottom;
    };
    expect(await isAbove()).toBe(false);
    await tools.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    expect(await isAbove()).toBe(true);
    expect((await box(page, ".luma-foot")).bottom).toBeLessThanOrEqual(600);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the photo keeps its place when the tool changes, and nothing is wider than the page", async () => {
    for (const options of [{}, phone]) {
      const { page, errors } = await open({ file: "photo" }, { ...options, dark: true });
      const before = await box(page, ".luma-picture");
      for (const tool of ["Crop", "Mark up", "Adjust", "Mark up", "Crop"]) {
        await button(page, tool).click();
        expect([tool, await box(page, ".luma-picture")]).toEqual([tool, before]);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
      await page.close();
    }
  });
});
