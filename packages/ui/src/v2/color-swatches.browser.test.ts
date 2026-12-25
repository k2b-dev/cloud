import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-color-swatches.client";
import { measureV2Layout } from "./testing";

// A colour as one of a few (test/v2-color-swatches.client.tsx): only a row of swatches, named by its field, one Tab
// stop; the arrows move, Enter picks, the chosen one carries its ring; no code field and no picker of an own colour.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-color-swatches.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, touch = false) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: touch });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><form id="colours"><div id="root"></div></form></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const width of [1440, 1024, 390])
  test(`${width} px: only the swatches, named by the field, picked by pointer and keys with a ring on the chosen one`, async () => {
    await withPage(width, async (page) => {
      const list = page.getByRole("listbox", { name: "Farbe" });
      expect(await list.getByRole("option").count()).toBe(10);
      // ten swatches stand in one row of the field
      const tops = await list
        .getByRole("option")
        .evaluateAll((options) => new Set(options.map((option) => Math.round(option.getBoundingClientRect().top))).size);
      expect(tops).toBe(1);
      // square, as the colours of a thing are: 22 px with a 7 px radius, 6 px apart (spaces-v2-mockup v7, settings)
      const swatches = await list.getByRole("option").evaluateAll((options) =>
        options.slice(0, 2).map((option) => {
          const box = option.getBoundingClientRect();
          return { left: box.left, size: `${box.width}x${box.height}`, radius: getComputedStyle(option).borderRadius };
        }),
      );
      expect(swatches.map(({ size, radius }) => [size, radius])).toEqual([
        ["22x22", "7px"],
        ["22x22", "7px"],
      ]);
      expect(swatches[1]!.left - swatches[0]!.left).toBe(28);
      // the mark in the chosen colour stands before them, centred on their row
      const mark = page.locator(".k2-color-preview > .k2-mk");
      const [markBox, firstBox] = await Promise.all([mark.boundingBox(), list.getByRole("option").first().boundingBox()]);
      expect(firstBox!.x - (markBox!.x + markBox!.width)).toBe(12);
      expect(Math.abs(markBox!.y + markBox!.height / 2 - (firstBox!.y + firstBox!.height / 2))).toBeLessThanOrEqual(1);
      // where the row must wrap (a narrow place), the mark stays beside the first row of swatches
      await list.evaluate((row) => {
        row.style.maxWidth = "150px";
      });
      const [wrappedMark, wrappedFirst] = await Promise.all([mark.boundingBox(), list.getByRole("option").first().boundingBox()]);
      expect(Math.abs(wrappedMark!.y + wrappedMark!.height / 2 - (wrappedFirst!.y + wrappedFirst!.height / 2))).toBeLessThanOrEqual(1);
      await list.evaluate((row) => {
        row.style.maxWidth = "";
      });
      // no code and no picker of an own colour
      const space = page.locator(".k2-color").first();
      expect(await space.getByRole("textbox").count()).toBe(0);
      expect(await space.locator(".k2-color-swatch").count()).toBe(0);
      // the chosen one is selected, with its ring
      const chosen = list.locator("[aria-selected='true']");
      expect(await chosen.count()).toBe(1);
      expect(await chosen.evaluate((option) => getComputedStyle(option).boxShadow)).toContain("0px 0px 0px 4px");
      // one Tab stop: on the chosen swatch
      const stops = await list
        .getByRole("option")
        .evaluateAll((options) => options.filter((option) => option.getAttribute("tabindex") === "0").length);
      expect(stops).toBe(1);
      // the arrows move, Enter picks
      await chosen.focus();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await page.evaluate(() => window.__k2Colour)).toBe("#0891b2");
      // a press picks
      await list.getByRole("option").first().click();
      await settled(page);
      expect(await page.evaluate(() => window.__k2Colour)).toBe("#2563eb");
      expect(await list.getByRole("option").first().getAttribute("aria-selected")).toBe("true");
      // the mark follows the chosen colour
      const tint = await mark.evaluate((element) => getComputedStyle(element).getPropertyValue("--k2-c").trim());
      expect(tint).toBe("#2563eb");
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

const paint = (page: Page, name: string) =>
  page.locator(".k2-field", { has: page.locator(".k2-field-label", { hasText: name }) }).locator(".k2-color");

for (const width of [1440, 390, 320])
  test(`compact colours at ${width} px: six presets, no fill and the custom picker share the inspector line`, async () => {
    await withPage(width, async (page) => {
      for (const [label, count] of [
        ["Fläche", 7],
        ["Stift", 6],
      ] as const) {
        const row = paint(page, label);
        const list = row.getByRole("listbox", { name: label });
        await list.waitFor();
        expect(await list.getByRole("option").filter({ visible: true }).count()).toBe(count);
        expect(await row.getByRole("textbox").count()).toBe(0);
        const custom = row.getByRole("button", { name: "Eigene Farbe" });
        await custom.waitFor();
        expect(await custom.locator(".ti-color-picker").count()).toBe(1);
        for (const available of [280, 240]) {
          await row.evaluate((element, size) => {
            element.style.maxWidth = `${size}px`;
          }, available);
          await row.scrollIntoViewIfNeeded();
          const layout = await row.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const buttons = [...element.querySelectorAll(".k2-color-preset, .k2-color-swatch")];
            const boxes = buttons.map((item) => item.getBoundingClientRect());
            return {
              aligned: boxes.every((box) => Math.abs(box.top + box.height / 2 - rect.top - rect.height / 2) <= 1),
              inside: boxes.every((box) => box.width >= 24 && box.height >= 24 && box.left >= rect.left && box.right <= rect.right + 0.5),
              separate: boxes.every((box, i) => !i || box.left > boxes[i - 1]!.right),
              hit: boxes.every((box, i) =>
                buttons[i]!.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
              ),
            };
          });
          expect(layout).toEqual({ aligned: true, inside: true, separate: true, hit: true });
        }
      }
      expect(await paint(page, "Pinsel").getByRole("option").filter({ visible: true }).count()).toBe(7);
      expect(await paint(page, "Pinsel").getByRole("button").count()).toBe(0);
      expect(await paint(page, "Schatten").getByRole("button", { name: "Eigene Farbe" }).isDisabled()).toBe(true);
    });
  });

test("compact colours: a touch at the edge reaches the intended paint, its picker works without a preset and reset restores it", async () => {
  await withPage(
    320,
    async (page) => {
      const pen = paint(page, "Stift");
      const tip = pen.getByRole("button", { name: "Eigene Farbe" });
      const sent = () => page.locator("#colours").evaluate((form: HTMLFormElement) => new FormData(form).getAll("stift"));
      await pen.scrollIntoViewIfNeeded();
      const black = await pen.getByRole("option", { name: "Schwarz" }).boundingBox();
      if (!black) throw new Error("Missing pen colour");
      await page.touchscreen.tap(black.x + black.width / 2, black.y + black.height / 2 - 20);
      await settled(page);
      expect(await sent()).toEqual(["#111827"]);
      await tip.tap();
      const code = page.locator(".k2-color-pop").getByRole("textbox", { name: "Farbcode" });
      await code.fill("#456789");
      await code.press("Enter");
      await page.keyboard.press("Escape");
      await code.waitFor({ state: "hidden" });
      expect(await sent()).toEqual(["#456789"]);
      expect(await tip.getAttribute("aria-description")).toBe("Farbe #456789");
      await page.locator("#colours").evaluate((form: HTMLFormElement) => form.reset());
      await settled(page);
      expect(await sent()).toEqual(["#ef4444"]);
      expect(await tip.getAttribute("aria-description")).toBe("Farbe #ef4444");
      expect(await pen.getByRole("option", { name: "Rot" }).getAttribute("aria-selected")).toBe("true");
    },
    true,
  );
});

test("compact colours: Tab reaches the custom picker after the presets, Escape returns, and the form gets one value", async () => {
  await withPage(390, async (page) => {
    const row = paint(page, "Fläche");
    const custom = row.getByRole("button", { name: "Eigene Farbe" });
    const none = row.getByRole("option", { name: "Keine Farbe" });
    const sent = () => page.locator("#colours").evaluate((form: HTMLFormElement) => new FormData(form).getAll("flaeche"));
    expect(await sent()).toEqual([""]);
    await none.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    expect(await sent()).toEqual(["#111827"]);
    await page.keyboard.press("Tab");
    expect(await custom.evaluate((element) => element === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    const code = page.locator(".k2-color-pop").getByRole("textbox", { name: "Farbcode" });
    await code.waitFor();
    // At a limit half the thumb stands beside the colour area. The panel must leave that half and
    // its focus ring in view, also where the code spans the panel.
    const edges = await page.locator(".k2-color-pop").evaluate((panel) => {
      const bounds = panel.getBoundingClientRect();
      return [...panel.querySelectorAll(".k2-color-area, .k2-color-hue, .k2-input")].map((element) => {
        const box = element.getBoundingClientRect();
        return Math.min(box.left - bounds.left, bounds.right - box.right);
      });
    });
    expect(edges).toHaveLength(3);
    expect(Math.min(...edges)).toBeGreaterThanOrEqual(12);
    await code.fill("#6b21a8");
    await code.press("Enter");
    expect(await sent()).toEqual(["#6b21a8"]);
    await page.keyboard.press("Escape");
    await code.waitFor({ state: "hidden" });
    await settled(page);
    expect(await custom.evaluate((element) => element === document.activeElement)).toBe(true);
    await none.click();
    expect(await sent()).toEqual([""]);
    expect(await page.evaluate(() => window.__k2FillEvents)).toEqual([
      "change:#111827",
      "commit:#111827",
      "change:#6b21a8",
      "commit:#6b21a8",
      "change:",
      "commit:",
    ]);
  });
});

test('`none`: no colour is the first swatch, named, chosen while the value is empty, reached by the arrows and sent as ""', async () => {
  await withPage(1440, async (page) => {
    const list = page.getByRole("listbox", { name: "Akzent" });
    const options = list.getByRole("option");
    const none = list.getByRole("option", { name: "Keine Farbe" });
    const form = () =>
      page.evaluate(() => {
        const data = new FormData(document.getElementById("colours") as HTMLFormElement);
        return { akzent: data.getAll("akzent"), rahmen: data.getAll("rahmen"), hintergrund: data.getAll("hintergrund") };
      });
    const state = () => page.evaluate(() => ({ value: window.__k2Accent, commits: window.__k2AccentCommits }));
    // eleven swatches in one row, "Keine Farbe" first, of the same size and shape, with its name as a tip
    expect(await options.count()).toBe(11);
    expect(await options.first().getAttribute("aria-label")).toBe("Keine Farbe");
    expect(await none.getAttribute("data-k2-tip")).toBe("");
    const sizes = await options.evaluateAll((items) =>
      items
        .slice(0, 2)
        .map(
          (item) => `${item.getBoundingClientRect().width}x${item.getBoundingClientRect().height} ${getComputedStyle(item).borderRadius}`,
        ),
    );
    expect(sizes).toEqual(["22x22 7px", "22x22 7px"]);
    // while there is no colour it is the chosen one, with the ring, the one Tab stop, and the form gets ""
    expect(await list.locator("[aria-selected='true']").count()).toBe(1);
    expect(await none.getAttribute("aria-selected")).toBe("true");
    expect(await none.evaluate((item) => getComputedStyle(item).boxShadow)).toContain("0px 0px 0px 4px");
    expect(await options.evaluateAll((items) => items.filter((item) => item.getAttribute("tabindex") === "0").length)).toBe(1);
    expect(await none.getAttribute("tabindex")).toBe("0");
    // a disabled control sends nothing, also without a colour
    expect(await form()).toEqual({ akzent: [""], rahmen: [], hintergrund: [""] });
    // the arrows move without picking; Enter picks; onChange and onCommit get the colour, and so does the form
    await none.focus();
    await page.keyboard.press("ArrowRight");
    expect((await state()).value).toBe("");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await state()).toEqual({ value: "#2563eb", commits: ["#2563eb"] });
    expect(await none.getAttribute("aria-selected")).toBe("false");
    expect((await form()).akzent).toEqual(["#2563eb"]);
    // Home goes back to it and Enter takes the colour away: "" for both, and one ring, on it
    await page.keyboard.press("Home");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Keine Farbe");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await state()).toEqual({ value: "", commits: ["#2563eb", ""] });
    expect(await none.getAttribute("aria-selected")).toBe("true");
    expect(await list.locator("[aria-selected='true']").count()).toBe(1);
    expect((await form()).akzent).toEqual([""]);
    // a press picks too
    await options.nth(3).click();
    await none.click();
    await settled(page);
    expect((await state()).value).toBe("");
    // a transparent colour the caller holds is a colour, not none: no swatch is chosen, and the form sends it
    await page.evaluate(() => window.__k2SetAccent?.("#00000000"));
    await settled(page);
    expect(await none.getAttribute("aria-selected")).toBe("false");
    expect(await list.locator("[aria-selected='true']").count()).toBe(0);
    expect((await form()).akzent).toEqual(["#00000000"]);
    // ...and "Keine Farbe" still takes it away
    await none.click();
    await settled(page);
    expect((await state()).value).toBe("");
    expect((await form()).akzent).toEqual([""]);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
}, 20_000);

test("`none` with the picker of an own colour: editing starts from an opaque colour, never from none", async () => {
  await withPage(1440, async (page) => {
    // the one picker of an own colour on the page, the background's
    await page.getByRole("button", { name: "Farbe wählen" }).first().click();
    const surface = page.getByRole("slider", { name: "Sättigung und Helligkeit" });
    await surface.focus();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowRight");
    await settled(page);
    const picked = await page.evaluate(() => window.__k2Background ?? []);
    expect(picked.length).toBeGreaterThan(0);
    // every colour it sends is opaque (#rrggbb), so no edit ends in an invisible colour
    expect(picked.every((value) => /^#[0-9a-f]{6}$/.test(value))).toBe(true);
    await page.keyboard.press("Escape");
    // the swatches show the edited colour as no swatch, and "Keine Farbe" takes it away again
    // beside the picker the swatches carry the picker's own name
    const none = page.getByRole("listbox", { name: "Farbcode" }).first().getByRole("option", { name: "Keine Farbe" });
    expect(await none.getAttribute("aria-selected")).toBe("false");
    await none.click();
    await settled(page);
    expect(await page.evaluate(() => window.__k2Background?.at(-1))).toBe("");
    expect(await none.getAttribute("aria-selected")).toBe("true");
  });
}, 20_000);

test("`none` with the picker of an own colour: a typed colour equal to the one core edits from is a colour, not none", async () => {
  await withPage(1440, async (page) => {
    // the palette has no black, and core edits from black while there is no colour
    const code = page.getByRole("textbox", { name: "Farbcode" }).first();
    const none = page.getByRole("listbox", { name: "Farbcode" }).first().getByRole("option", { name: "Keine Farbe" });
    const sent = () => page.evaluate(() => new FormData(document.getElementById("colours") as HTMLFormElement).getAll("hintergrund"));
    // passing through the code picks nothing
    await code.focus();
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await page.evaluate(() => window.__k2Background)).toEqual([]);
    expect(await none.getAttribute("aria-selected")).toBe("true");
    // typing #000000 and Enter takes it
    await code.fill("#000000");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await page.evaluate(() => window.__k2Background)).toEqual(["#000000"]);
    expect(await none.getAttribute("aria-selected")).toBe("false");
    expect(await sent()).toEqual(["#000000"]);
    // back to none, then "black" and leaving the field takes it too
    await none.click();
    await settled(page);
    expect(await sent()).toEqual([""]);
    await code.fill("black");
    await code.blur();
    await settled(page);
    expect(await page.evaluate(() => window.__k2Background?.at(-1))).toBe("#000000");
    expect(await none.getAttribute("aria-selected")).toBe("false");
    expect(await sent()).toEqual(["#000000"]);
  });
}, 20_000);

test("`none` the picker keeps itself: a form's reset brings back none, or the colour it began with", async () => {
  await withPage(1440, async (page) => {
    const sent = () =>
      page.evaluate(() => {
        const data = new FormData(document.getElementById("colours") as HTMLFormElement);
        return { schatten: data.getAll("schatten"), linie: data.getAll("linie") };
      });
    const selected = (name: string) => page.getByRole("listbox", { name }).locator("[aria-selected='true']").getAttribute("aria-label");
    expect(await sent()).toEqual({ schatten: [""], linie: ["#dc2626"] });
    // none → a colour, a colour → none
    await page.getByRole("listbox", { name: "Schatten" }).getByRole("option").nth(1).click();
    await page.getByRole("listbox", { name: "Linie" }).getByRole("option", { name: "Keine Farbe" }).click();
    await settled(page);
    expect(await sent()).toEqual({ schatten: ["#2563eb"], linie: [""] });
    await page.evaluate(() => (document.getElementById("colours") as HTMLFormElement).reset());
    await settled(page);
    expect(await sent()).toEqual({ schatten: [""], linie: ["#dc2626"] });
    expect(await selected("Schatten")).toBe("Keine Farbe");
    // a tone of the data palette is named by its colour
    expect(await selected("Linie")).toBe("Rot");
  });
}, 20_000);

test("`none` in a disabled fieldset: the swatches are disabled with it, also when it is switched later", async () => {
  await withPage(1440, async (page) => {
    const list = page.getByRole("listbox", { name: "Kante" });
    const sent = () => page.evaluate(() => new FormData(document.getElementById("colours") as HTMLFormElement).getAll("kante"));
    const switchTo = (disabled: boolean) =>
      page.evaluate((off) => {
        (document.getElementById("gesperrt") as HTMLFieldSetElement).disabled = off;
      }, disabled);
    await switchTo(true);
    await settled(page);
    // disabled as a listbox, out of the Tab order, and a press picks nothing
    expect(await list.getAttribute("aria-disabled")).toBe("true");
    expect(
      await list.getByRole("option").evaluateAll((items) => items.filter((item) => item.getAttribute("tabindex") === "0").length),
    ).toBe(0);
    await list.getByRole("option").nth(1).click({ force: true });
    await list.getByRole("option").first().dispatchEvent("keydown", { key: "Enter" });
    await settled(page);
    expect(await page.evaluate(() => window.__k2Edge)).toEqual([]);
    expect(await sent()).toEqual([]);
    // enabled again, it picks
    await switchTo(false);
    await settled(page);
    expect(await list.getAttribute("aria-disabled")).toBeNull();
    await list.getByRole("option").nth(1).click();
    await settled(page);
    expect(await page.evaluate(() => window.__k2Edge)).toEqual(["#2563eb"]);
    expect(await sent()).toEqual(["#2563eb"]);
  });
}, 20_000);

test("`none` with the picker of an own colour: without a colour the code is empty and the swatch shows the slash", async () => {
  await withPage(1440, async (page) => {
    const head = page
      .locator(".k2-color")
      .filter({ has: page.getByRole("button", { name: "Farbe wählen" }) })
      .first();
    const code = head.getByRole("textbox", { name: "Farbcode" });
    const none = head.getByRole("listbox", { name: "Farbcode" }).getByRole("option", { name: "Keine Farbe" });
    const fill = head.locator(".k2-color-fill");
    const swatch = () =>
      fill.evaluate((element) => ({
        none: element.hasAttribute("data-none"),
        image: getComputedStyle(element).backgroundImage.startsWith("linear-gradient"),
        colour: getComputedStyle(element).backgroundColor,
      }));
    // no colour: an empty code with the format as its hint, and the slash, never black
    expect(await code.inputValue()).toBe("");
    expect(await code.getAttribute("placeholder")).toBe("#rrggbb");
    expect(await swatch()).toEqual({ none: true, image: true, colour: "rgba(0, 0, 0, 0)" });
    // a typed code becomes the colour: the code and the swatch show it, and the focus stays in the code
    await code.fill("#0f766e");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await code.inputValue()).toBe("#0f766e");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Farbcode");
    expect(await swatch()).toEqual({ none: false, image: false, colour: "rgb(15, 118, 110)" });
    expect(await page.evaluate(() => window.__k2Background)).toEqual(["#0f766e"]);
    // "Keine Farbe" again: empty code and the slash
    await none.click();
    await settled(page);
    expect(await code.inputValue()).toBe("");
    expect(await swatch()).toEqual({ none: true, image: true, colour: "rgba(0, 0, 0, 0)" });
    // text that is no colour empties the field and picks nothing
    await code.fill("keine");
    await code.blur();
    await settled(page);
    expect(await code.inputValue()).toBe("");
    expect(await page.evaluate(() => window.__k2Background?.at(-1))).toBe("");
  });
}, 20_000);

test("`none` code without a colour: Enter keeps the caret and the selection in the field that follows", async () => {
  await withPage(1440, async (page) => {
    const code = page.getByRole("textbox", { name: "Farbcode" }).first();
    await code.fill("#0f766e");
    await code.evaluate((input: HTMLInputElement) => input.setSelectionRange(1, 4, "backward"));
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await page.evaluate(() => window.__k2Background)).toEqual(["#0f766e"]);
    expect(
      await page.evaluate(() => {
        const input = document.activeElement as HTMLInputElement;
        return [input.getAttribute("aria-label"), input.value, input.selectionStart, input.selectionEnd, input.selectionDirection];
      }),
    ).toEqual(["Farbcode", "#0f766e", 1, 4, "backward"]);
  });
}, 20_000);

test("`none` code without a colour: an IME's Enter belongs to the composition and takes nothing", async () => {
  await withPage(1440, async (page) => {
    const code = page.getByRole("textbox", { name: "Farbcode" }).first();
    for (const text of ["#0f766e", "あか"]) {
      await code.fill(text);
      await code.evaluate((input: HTMLInputElement) => {
        input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
        // some IMEs report the composition only as key code 229
        const legacy = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
        Object.defineProperty(legacy, "keyCode", { value: 229 });
        input.dispatchEvent(legacy);
        input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      });
      await settled(page);
      // the text stays, in the same field, and nothing is picked
      expect(await code.inputValue()).toBe(text);
      expect(await page.evaluate(() => window.__k2Background)).toEqual([]);
    }
  });
}, 20_000);

test("`none` code without a colour: a control disabled after typing takes nothing when the field is left", async () => {
  await withPage(1440, async (page) => {
    const code = page.getByRole("textbox", { name: "Farbcode" }).first();
    await code.fill("#0f766e");
    await page.evaluate(() => {
      (document.getElementById("grund") as HTMLFieldSetElement).disabled = true;
    });
    await code.evaluate((input: HTMLInputElement) => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      input.blur();
    });
    await settled(page);
    expect(await page.evaluate(() => window.__k2Background)).toEqual([]);
  });
}, 20_000);

test("`none` code without a colour: a caller that keeps none gets each edit once", async () => {
  await withPage(1440, async (page) => {
    const code = page.getByRole("textbox", { name: "Farbcode" }).nth(1);
    const heard = () => page.evaluate(() => window.__k2Declined);
    await code.fill("#0f766e");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await heard()).toEqual(["change #0f766e", "commit #0f766e"]);
    // the caller keeps none: the text stays, and leaving the field or Enter again sends nothing more
    expect(await code.inputValue()).toBe("#0f766e");
    await page.keyboard.press("Enter");
    await code.blur();
    await settled(page);
    expect(await heard()).toEqual(["change #0f766e", "commit #0f766e"]);
    // a new edit is sent once
    await code.fill("#0f766f");
    await code.blur();
    await settled(page);
    expect(await heard()).toEqual(["change #0f766e", "commit #0f766e", "change #0f766f", "commit #0f766f"]);
  });
}, 20_000);

test("`none` code without a colour in a dialog: Escape first cancels the edit, then closes the dialog", async () => {
  await withPage(1440, async (page) => {
    await page.evaluate(() => window.__k2OpenDialog?.());
    const dialog = page.getByRole("dialog", { name: "Farbe im Dialog" });
    const code = dialog.getByRole("textbox", { name: "Farbcode" });
    await code.fill("#0f766e");
    await page.keyboard.press("Escape");
    await settled(page);
    // the edit is gone, the dialog stays, the focus stays in the code
    expect(await code.inputValue()).toBe("");
    expect(await page.evaluate(() => window.__k2DialogOpen?.())).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Farbcode");
    // Escape on the empty code is the dialog's
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await page.evaluate(() => window.__k2DialogOpen?.())).toBe(false);
  });
}, 20_000);

test("`none` code without a colour: a colour written another way puts the caret at the end of its code", async () => {
  await withPage(1440, async (page) => {
    const code = page.getByRole("textbox", { name: "Farbcode" }).first();
    await code.fill("red");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(
      await page.evaluate(() => {
        const input = document.activeElement as HTMLInputElement;
        return [input.value, input.selectionStart, input.selectionEnd];
      }),
    ).toEqual(["#ff0000", 7, 7]);
  });
}, 20_000);

test("a colour with transparency typed into the code is taken without it: the picker is opaque", async () => {
  await withPage(1440, async (page) => {
    const code = page.getByRole("textbox", { name: "Farbcode" }).first();
    const sent = () => page.evaluate(() => new FormData(document.getElementById("colours") as HTMLFormElement).getAll("hintergrund"));
    const type = async (text: string) => {
      await code.fill(text);
      await page.keyboard.press("Enter");
      await settled(page);
    };
    // first without a colour, then in core's own field, and once more with the colour it already holds
    await type("rgba(10, 20, 30, 0.4)");
    await type("#ff000080");
    await type("#ff000080");
    expect(await page.evaluate(() => window.__k2Background)).toEqual(["#0a141e", "#ff0000"]);
    expect(await code.inputValue()).toBe("#ff0000");
    expect(await sent()).toEqual(["#ff0000"]);
  });
}, 20_000);

// `COLOR_SWATCHES_SHOTS=<dir>` saves the field without a colour and with a typed one, light, at 390 and 1440 px.
const shots = process.env.COLOR_SWATCHES_SHOTS;
if (shots)
  for (const width of [390, 1440])
    test(`${width} px: pictures of the code without a colour and with a typed one`, async () => {
      await withPage(width, async (page) => {
        const field = page.locator("#grund");
        await field.screenshot({ path: `${shots}/color-none-empty-light-${width}.png` });
        const code = page.getByRole("textbox", { name: "Farbcode" }).first();
        await code.fill("#0f766e");
        await page.keyboard.press("Enter");
        await code.blur();
        await settled(page);
        await field.screenshot({ path: `${shots}/color-none-typed-light-${width}.png` });
      });
    }, 20_000);
