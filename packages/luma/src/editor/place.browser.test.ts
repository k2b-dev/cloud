import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { buildEditorPage, type EditorPage } from "../../test/editor-page";
import { logo, photo } from "../../test/files";

setDefaultTimeout(120_000);
let browser: Browser;
let host: EditorPage;
beforeAll(async () => {
  [browser, host] = await Promise.all([launchBrowser(), buildEditorPage()]);
}, launchHookMs);
afterAll(() => browser?.close());

/** Every width of a phone, then low places such as a phone held sideways, then the tools beside the photo. */
const places = [
  ...Array.from({ length: 12 }, (_, step) => [320 + step * 10, 700] as const),
  [344, 882],
  [375, 548],
  [360, 460],
  [400, 400],
  [568, 320],
  [640, 360],
  [667, 375],
  [740, 360],
  [844, 390],
  [932, 430],
  [641, 800],
  [660, 800],
  [690, 800],
  [1024, 700],
  [1440, 900],
] as const;

/** What is cut off, covered, out of its row or out of its tile. It measures the box of the editor, never the window. */
const faults = (page: Page) =>
  page.evaluate(() => {
    const wrong: string[] = [];
    const editor = document.querySelector(".luma-editor")!;
    const place = editor.getBoundingClientRect();
    const slack = 0.6;
    const seen = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
    const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter(seen);
    const name = (element: Element) =>
      element.getAttribute("aria-label") || element.textContent?.trim().slice(0, 30) || element.className.toString();
    const inside = (inner: DOMRect, outer: DOMRect) => inner.left >= outer.left - slack && inner.right <= outer.right + slack;
    const meet = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > slack && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > slack;
    const text = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect();
    };

    // In a small place, a sign stands for "Save" and for some words about it, which are then there for a screen reader only.
    const hasSign = (part: Element) => [...part.children].some((word) => getComputedStyle(word).position === "absolute");

    // The parts over the photo stay inside the editor and clear of each other.
    const parts = all(".luma-top > *, .luma-view, .luma-pane, .luma-strip-beside");
    for (const part of parts) {
      const box = part.getBoundingClientRect();
      if (!inside(box, place) || box.top < place.top - slack || box.bottom > place.bottom + slack)
        wrong.push(`${part.className} leaves the editor: ${Math.round(box.left)} to ${Math.round(box.right)}`);
      for (const other of parts)
        if (other !== part && meet(box, other.getBoundingClientRect())) wrong.push(`${part.className} meets ${other.className}`);
    }

    // Every control can be reached: it lies in the editor, or in a row or a panel that scrolls to it, and nothing covers it.
    const open = all("[popover], dialog").filter((panel) => panel.matches(":popover-open, dialog[open]"));
    // The frame of the crop lies on the photo and moves with it, so it is not one of them.
    const controls = all(
      "button, [role=combobox], input:not([type=radio], [aria-hidden=true], [tabindex='-1']), .luma-ruler, label:has(input[type=radio])",
    ).filter((control) => !control.closest(".luma-stage") && (open.length === 0 || open.some((panel) => panel.contains(control))));
    for (const control of controls) {
      control.scrollIntoView({ block: "nearest", inline: "nearest" });
      const box = control.getBoundingClientRect();
      const panel = open.find((panel) => panel.contains(control));
      const around = panel?.getBoundingClientRect() ?? control.closest(".k2b-overlay-surface")?.getBoundingClientRect() ?? place;
      if (!inside(box, around)) wrong.push(`${name(control)} is cut off: ${Math.round(box.left)} to ${Math.round(box.right)}`);
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const disabled = control.matches(":disabled, :has(:disabled)");
      if (!disabled && !(top && (control.contains(top) || top.contains(control))))
        wrong.push(`${name(control)} is covered by ${top ? name(top) : "nothing"}`);
      // The scale of a ruler runs on, a busy button has a word for screen readers only, and the button of a row has none. The
      // name of a picture ends with "…", so its box counts, and so does that of a word beside one for screen readers only. A
      // small picture that is still being made has nothing in it.
      const words =
        control.querySelector(".luma-names, .luma-mark-tool, .luma-mark-paint, .luma-font")?.getBoundingClientRect() ?? text(control);
      if (!control.matches("input, .luma-ruler, [aria-busy], .k2-row-open") && words.width > 0 && !hasSign(control) && !inside(words, box))
        wrong.push(`${name(control)} is longer than its button`);
      for (const other of control.parentElement!.children)
        if (other !== control && other.matches("button") && meet(box, other.getBoundingClientRect()))
          wrong.push(`${name(control)} meets ${name(other)}`);
    }
    for (const scroller of all(
      ".luma-looks, .luma-settings, .luma-shapes, .luma-mark-look, .luma-layers-list, .luma-export, .luma-tools",
    )) {
      scroller.scrollLeft = 0;
      scroller.scrollTop = 0;
    }

    // The tiles of a row are even, and no name leaves its own.
    const sizes = (selector: string, sides: ("width" | "height")[]) => {
      for (const side of sides) {
        const found = new Set(all(selector).map((element) => Math.round(element.getBoundingClientRect()[side])));
        if (found.size > 1) wrong.push(`${selector} has the ${side}s ${[...found]}`);
      }
    };
    sizes(".luma-look", ["width", "height"]);
    sizes(".luma-look label", ["width", "height"]);
    sizes(".luma-turns button", ["width", "height"]);
    sizes(".luma-settings > *", ["height"]);
    sizes(".luma-shapes > *", ["height"]);
    if (new Set(all(".luma-look label").map((tile) => Math.round(tile.getBoundingClientRect().top))).size > 1)
      wrong.push("the looks stand on different heights");
    for (const look of all(".luma-look > span")) {
      if (!inside(text(look), look.parentElement!.getBoundingClientRect())) wrong.push(`${look.textContent} leaves its tile`);
      if (look.scrollWidth > look.clientWidth) wrong.push(`${look.textContent} is cut off`);
    }
    // A part of a pixel is enough to lose the last word.
    for (const part of all(".luma-size, .luma-state, .luma-field-head > *, .luma-head > *"))
      if (!hasSign(part) && text(part).width > part.getBoundingClientRect().width + 0.02) wrong.push(`${name(part)} is cut off`);
    if (document.documentElement.scrollWidth > innerWidth) wrong.push(`the page is ${document.documentElement.scrollWidth} wide`);
    return wrong;
  });

describe(`the place of the editor (${browserName})`, () => {
  const words = {
    en: { crop: "Crop", adjust: "Adjust", mark: "Mark up", hide: "Hide Arrow 1", export: "Export", look: "Mono hard" },
    de: {
      crop: "Zuschnitt",
      adjust: "Anpassen",
      mark: "Markieren",
      hide: "Pfeil 1 ausblenden",
      export: "Export",
      look: "Schwarzweiß",
    },
  };
  /**
   * The place is the window of a phone, or a box that the caller has in a wide window, where only the box says how much room
   * there is. Not every phone has the font of this machine, so the phone writes a sixth wider.
   */
  const open = async (
    lang: "en" | "de",
    by: "phone" | "box",
    files: Record<string, Uint8Array> = { photo },
    more: Record<string, string> = {},
  ) => {
    const query = { file: Object.keys(files).join(), ...more };
    const { page, errors } = await host.open(
      browser,
      by === "box" ? { ...query, place: "1200x800" } : query,
      by === "box" ? { files, lang, viewport: { width: 1600, height: 1000 } } : { files, lang, isMobile: true, hasTouch: true },
    );
    await page.locator(".luma-picture canvas").first().waitFor();
    if (by === "phone") await page.addStyleTag({ content: "* { letter-spacing: 0.1em !important; }" });
    // The longest texts: a look with a strength, an edit that is not saved, and three digits of the zoom.
    await page.getByRole("radio", { name: words[lang].look, exact: true }).check({ force: true });
    await page.keyboard.press("Shift+Digit0");
    // Three marks, one of them hidden, so that the list, its buttons and the notice before saving are there.
    await page.keyboard.press("3");
    await page.keyboard.press("a");
    for (let mark = 0; mark < 3; mark++) {
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
    }
    await page.getByRole("button", { name: words[lang].hide }).click();
    await settled(page);
    const resize = async ([width, height]: readonly [number, number]) => {
      if (by === "phone") return page.setViewportSize({ width, height });
      await page
        .locator(".luma")
        .evaluate((element, size) => Object.assign(element.parentElement!.style, size), { width: `${width}px`, height: `${height}px` });
    };
    const found: string[] = [];
    const look = async ([width, height]: readonly [number, number], state: string) => {
      await settled(page);
      for (const fault of await faults(page)) found.push(`${width} × ${height}, ${state}: ${fault}`);
    };
    return { page, errors, found, resize, look };
  };

  test("a tooltip goes with its button when the place gets too narrow for it, and the page reports nothing", async () => {
    const { page, errors } = await host.open(browser, { file: "photo" }, { viewport: { width: 500, height: 390 } });
    await page.locator(".luma-picture canvas").first().waitFor();
    const zoom = page.locator(".luma-view").getByRole("button", { name: "Zoom out", exact: true });
    await zoom.hover();
    await page.locator(".k2-tip:visible").waitFor();
    await settled(page);
    // Playwright hands on this message only from WebKit, and there only the first one of a page.
    await page.evaluate(() => {
      window.addEventListener("error", (event) => document.body.setAttribute("data-reported", event.message));
    });
    await page.setViewportSize({ width: 360, height: 460 });
    await zoom.waitFor({ state: "detached" });
    await settled(page);
    expect(await page.locator(".k2-tip:visible").count()).toBe(0);
    expect(await page.locator("body").getAttribute("data-reported")).toBeNull();
    expect(errors).toEqual([]);
    await page.close();
  });

  for (const lang of ["en", "de"] as const)
    for (const by of ["phone", "box"] as const) {
      test(`every control is in reach, clear of the others and as large as its name (${lang}, ${by})`, async () => {
        const t = words[lang];
        // Three pages share the places, because each place is looked at with four panels.
        const lanes = [0, 1, 2].map(async (lane) => {
          const { page, errors, found, resize, look } = await open(lang, by);
          // The choice with the most fields.
          await page.getByRole("button", { name: t.export, exact: true }).click();
          await page.getByRole("combobox", { name: lang === "de" ? "Größe" : "Size" }).click();
          await page.getByRole("option", { name: lang === "de" ? "Breite und Höhe" : "Width and height" }).click();
          for (const place of places.filter((_, index) => index % 3 === lane)) {
            await resize(place);
            for (const area of [t.crop, t.adjust, t.mark]) {
              await page.getByRole("button", { name: area, exact: true }).click();
              await look(place, area);
            }
            // A shape has two colors, and a text has a font.
            for (const key of ["s", "t"]) {
              await page.keyboard.press(key);
              await look(place, `tool ${key}`);
            }
            await page.getByRole("button", { name: t.export, exact: true }).click();
            await look(place, t.export);
            for (const field of await page.getByRole("textbox").all()) await field.fill("99999");
            await look(place, `${t.export}, a wrong size`);
            for (const field of await page.getByRole("textbox").all()) await field.fill("");
          }
          await page.close();
          return [...found, ...errors];
        });
        expect((await Promise.all(lanes)).flat()).toEqual([]);
      });
    }

  for (const by of ["phone", "box"] as const)
    test(`with several pictures, their names and the strip leave room for everything else (${by})`, async () => {
      const long = "A walk through the garden in the early summer 2026.jpg";
      const files = { [long]: photo, ...Object.fromEntries(Array.from({ length: 24 }, (_, at) => [`${at}.png`, logo])) };
      const lanes = [0, 1, 2].map(async (lane) => {
        const { page, errors, found, resize, look } = await open("de", by, files);
        for (const place of places.filter((_, index) => index % 3 === lane)) {
          await resize(place);
          await look(place, "strip");
          const name = page.getByRole("button", { name: /1 von 25/ });
          // Either the strip is there, or the name opens it. Never both, and never none.
          const ways = [await page.locator(".luma-strip-beside").count(), await name.count()];
          if (ways.join() !== "1,0" && ways.join() !== "0,1") found.push(`${place.join(" × ")}: ${ways.join()} ways to the pictures`);
          if (!ways[1]) continue;
          // The name gives way, but never so far that nobody can read which picture is open.
          const [shown, position] = [
            await page.locator(".luma-name").boundingBox(),
            await page.getByText("1/25", { exact: true }).boundingBox(),
          ];
          if (!shown || shown.width < 40 || !position) found.push(`${place.join(" × ")}: the name has ${shown?.width} px`);
          await name.click();
          await page.getByRole("navigation", { name: "Bilder" }).waitFor();
          await look(place, "panel");
          await page.keyboard.press("Escape");
          await page.getByRole("navigation", { name: "Bilder" }).waitFor({ state: "detached" });
        }
        await page.close();
        return [...found, ...errors];
      });
      expect((await Promise.all(lanes)).flat()).toEqual([]);
    });

  for (const lang of ["en", "de"] as const)
    test(`without a way to save, the size stays whole beside every word about an export (${lang})`, async () => {
      const { page, errors, found, resize, look } = await open(lang, "phone", { photo }, { exports: "yes", picker: "yes" });
      await page.keyboard.press("1");
      for (const place of [
        [320, 700],
        [360, 700],
        [390, 700],
        [568, 320],
      ] as const) {
        await resize(place);
        await page.evaluate(() => {
          window.host.picks = "wait";
          window.host.files = [];
        });
        await page.keyboard.press("Control+s");
        await page.waitForFunction(() => window.host.files.length === 1);
        await look(place, "saving");
        await page.evaluate(() => window.host.goOn());
        await page.locator(".luma-state", { hasText: lang === "de" ? /^Gespeichert$/ : /^Saved$/ }).waitFor();
        await look(place, "saved");
        // A turn, so that the next place has something to save again.
        await page.keyboard.press("r");
      }
      expect([...found, ...errors]).toEqual([]);
      await page.close();
    });
});
