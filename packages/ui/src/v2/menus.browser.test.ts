import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-menus.demo";
import { heights } from "./tokens";

// Menu, Popover and Toast of v2 in a real engine, with v2.css: the shapes of the mockup (entries of 32 px in a menu
// of at least 232 px, lined up with the end of a button on the right, a line before the dangerous deed; a panel of
// 280 px; a toast at the bottom right), and what the behaviour layer promises through them: keys, submenus to
// the side, a context menu at the pointer, ticks that update in place, a hint on hover, Undo, Escape and focus return.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// Icons take one em without their font, so the layout does not depend on a font file in the test.
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; padding: 8px; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
let delayedSheetBundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, delayedSheetBundle, markup, browser] = await Promise.all([
    demoBundle("../v2-menus"),
    demoBundle("../v2-menus", { delaySheet: true }),
    serverMarkup("../v2-menus"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Options = { width?: number; height?: number; touch?: boolean; theme?: "light" | "dark"; slowSheet?: boolean; reducedMotion?: boolean };

// Core loads its sheet module on its own time (a dynamic import, a chunk of its own in an app). The bundle of a slow
// load waits for the page's `__k2LoadSheet()`, so a test can let it come after everything else of the popover.
declare global {
  interface Window {
    __k2LoadSheet?: () => void;
  }
}

const withPage = async (
  run: (page: Page) => Promise<void>,
  { width = 1440, height = 900, touch = false, theme = "light", slowSheet = false, reducedMotion = false }: Options = {},
) => {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    colorScheme: theme,
    reducedMotion: reducedMotion ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"${theme === "dark" ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: slowSheet ? delayedSheetBundle : bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  if (!found) throw new Error("no box");
  return found;
};
const deeds = (page: Page) => page.evaluate(() => window.__deeds ?? []);
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
const menu = ".k2-menu";
const headMenu = (page: Page) => page.getByRole("button", { name: "Weitere Aktionen" });
const closed = (page: Page, selector: string) => page.waitForFunction((s) => !document.querySelector(s), selector);

test("server markup: the menu's button is named and says it opens a menu; no popup is sent", () => {
  expect(markup).toContain('aria-label="Weitere Aktionen"');
  expect(markup).toContain('aria-haspopup="menu"');
  expect(markup).not.toContain("k2-menu");
  expect(markup).not.toContain("k2-pop");
});

test("menu: under the end of its button, entries of 32 px, at least 232 px, a line before the dangerous deed", async () => {
  await withPage(async (page) => {
    const trigger = headMenu(page);
    await trigger.click();
    await page.locator(menu).waitFor();
    await settled(page);
    const [t, m] = [await box(trigger), await box(page.locator(menu))];
    expect(Math.abs(m.x + m.width - (t.x + t.width))).toBeLessThanOrEqual(1);
    expect(Math.abs(m.y - (t.y + t.height + 4))).toBeLessThanOrEqual(1);
    expect(m.width).toBeGreaterThanOrEqual(232);
    const entries = page.locator(`${menu} > .k2-mi`);
    expect(await entries.count()).toBe(6);
    for (const height of await entries.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height))) {
      expect(height).toBe(heights.dense);
    }
    // air parts "Verwerfen" from the rest, no line
    const order = await page
      .locator(`${menu} > *`)
      .evaluateAll((all) => all.map((el) => (el.classList.contains("k2-msep") ? "—" : el.textContent?.trim())));
    expect(order.at(-2)).toBe("—");
    expect(order.at(-1)).toBe("Verwerfen");
    const apart = page.locator(`${menu} > .k2-msep`);
    expect((await box(apart)).height).toBe(8);
    expect(await apart.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    // the words of every entry start at the same x, with or without a symbol
    const starts = await page
      .locator(`${menu} .k2-mi-label`)
      .evaluateAll((all) => [...new Set(all.map((el) => el.getBoundingClientRect().left))]);
    expect(starts.length).toBe(1);
    expect(await page.locator(`${menu} .k2-mi[data-danger]`).evaluate((el) => getComputedStyle(el).color)).toBe("rgb(185, 28, 28)");
    await page.getByRole("menuitem", { name: "Auftrag duplizieren" }).click();
    await closed(page, menu);
    expect(await deeds(page)).toEqual(["duplicate"]);
  });
});

test("menu: keys open it, walk it, open the submenu to the side, skip nothing disabled silently, Escape returns focus", async () => {
  await withPage(async (page) => {
    const trigger = headMenu(page);
    await trigger.focus();
    await page.keyboard.press("Enter");
    await page.locator(menu).waitFor();
    expect(await focused(page)).toBe("Als Vorlage speichern");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toBe("Verschieben nach");
    await page.keyboard.press("ArrowRight");
    await page.locator(menu).nth(1).waitFor();
    await settled(page);
    expect(await focused(page)).toBe("Werkstatt");
    const [parent, sub] = [await box(page.locator(menu).first()), await box(page.locator(menu).nth(1))];
    // to the side: right of the menu, or left of it where the menu stands at the right edge of the window
    expect(sub.x >= parent.x + parent.width - 1 || sub.x + sub.width <= parent.x + 1).toBe(true);
    // a disabled entry stays in reach of the keys (it can be found), but does nothing
    expect(await page.getByRole("menuitem", { name: "Archiv" }).getAttribute("aria-disabled")).toBe("true");
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => document.querySelectorAll(".k2-menu").length === 1);
    expect(await focused(page)).toBe("Verschieben nach");
    await page.keyboard.press("Escape");
    await closed(page, menu);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Weitere Aktionen");
    await trigger.click();
    await page.getByRole("menuitem", { name: "Verschieben nach" }).hover();
    await page.getByRole("menuitem", { name: "Lager" }).click();
    await closed(page, menu);
    expect(await deeds(page)).toEqual(["move:lager"]);
  });
});

test("menu: opening a side menu reveals its trigger even when focus did not scroll the parent", async () => {
  await withPage(
    async (page) => {
      await headMenu(page).click();
      const parent = page.locator(menu).first();
      const trigger = parent.getByRole("menuitem", { name: "Verschieben nach" });
      await trigger.evaluate((item) => item.focus({ preventScroll: true }));
      await settled(page);
      const original = await box(parent);
      expect((await box(trigger)).y + (await box(trigger)).height).toBeGreaterThan(original.y + original.height);
      await page.keyboard.press("ArrowRight");
      const child = page.locator(menu).nth(1);
      await child.locator('[role="menuitem"]:focus').waitFor();
      await settled(page);
      const [row, popup] = [await box(trigger), await box(child)];
      expect(row.y).toBeGreaterThanOrEqual(original.y);
      expect(row.y + row.height).toBeLessThanOrEqual(original.y + original.height);
      expect(popup.y).toBeGreaterThanOrEqual(0);
      expect(popup.y + popup.height).toBeLessThanOrEqual(132);
      await page.keyboard.press("ArrowLeft");
      await trigger.and(page.locator(":focus")).waitFor();
    },
    { height: 132, reducedMotion: true },
  );
});

test("menu: a tick flips in place (the same element) and stands at the end of its entry", async () => {
  await withPage(async (page) => {
    await headMenu(page).click();
    await page.locator(menu).waitFor();
    await settled(page);
    const tick = page.getByRole("menuitemcheckbox", { name: "Nur offene zeigen" });
    expect(await tick.getAttribute("aria-checked")).toBe("true");
    const [entry, mark] = [await box(tick), await box(tick.locator(".k2-mi-tick"))];
    expect(Math.round(entry.x + entry.width - (mark.x + mark.width))).toBe(8);
    const element = await tick.elementHandle();
    await tick.click();
    await page.waitForFunction(() => document.querySelector('[role="menuitemcheckbox"]')?.getAttribute("aria-checked") === "false");
    // the same element: new data for an open menu updates its entries in place
    expect(await page.evaluate((el) => el?.isConnected, element)).toBe(true);
    expect(await deeds(page)).toEqual(["open-only:false"]);
    // an entry that came in stands where the tick stood: it is a plain deed with its own handler, not the old tick
    const added = page.getByRole("menuitem", { name: "Alle zeigen" });
    expect(await added.getAttribute("aria-checked")).toBeNull();
    expect(await page.getByRole("menuitemcheckbox", { name: "Nur offene zeigen" }).getAttribute("aria-checked")).toBe("false");
    await added.click();
    await closed(page, menu);
    expect(await deeds(page)).toEqual(["open-only:false", "show-all"]);
  });
});

test("menu: sections with headings; a choice is one radio group, choosing closes the menu and moves the tick", async () => {
  await withPage(async (page) => {
    const trigger = page.getByRole("button", { name: "Antwort" });
    await trigger.click();
    await page.locator(menu).waitFor();
    await settled(page);
    // each section is a group named by its heading; air stands between sections, none inside one
    const groups = await page
      .locator(`${menu} [role=group]`)
      .evaluateAll((all) => all.map((el) => document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent));
    expect(groups).toEqual(["Antwortart", "Absender", "Entwurf"]);
    expect(await page.locator(`${menu} > .k2-msep`).count()).toBe(2);
    expect(await page.locator(`${menu} .k2-mgroup .k2-msep`).count()).toBe(0);
    const options = page.getByRole("menuitemradio");
    expect(await options.count()).toBe(5);
    const reply = page.getByRole("menuitemradio", { name: "Antworten", exact: true });
    expect(await reply.getAttribute("aria-checked")).toBe("true");
    expect(await reply.locator(".k2-mi-tick .k2-icon").count()).toBe(1);
    // the heading: 28 px, its words on the edge of the entries' ticks
    const heading = await box(page.locator(`${menu} .k2-mh`).first());
    expect(heading.height).toBe(28);
    const words = await page
      .locator(`${menu} .k2-mh`)
      .first()
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().left;
      });
    expect(Math.abs(words - (await box(reply)).x - 8)).toBeLessThanOrEqual(1);
    await page.getByRole("menuitemradio", { name: "Allen antworten" }).click();
    await closed(page, menu);
    expect(await deeds(page)).toEqual(["kind:all"]);
    // with the keys: the chosen one carries the tick now, and Enter on another sender chooses it
    await trigger.focus();
    await page.keyboard.press("Enter");
    await page.locator(menu).waitFor();
    expect(await page.getByRole("menuitemradio", { name: "Allen antworten" }).getAttribute("aria-checked")).toBe("true");
    expect(await reply.getAttribute("aria-checked")).toBe("false");
    for (let step = 0; step < 4; step++) await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toBe("info@werkstatt.example");
    await page.keyboard.press("Enter");
    await closed(page, menu);
    expect(await deeds(page)).toEqual(["kind:all", "sender:info@werkstatt.example"]);
  });
});

test("menu: the '…' at the end of a row stays where it is while its menu is open", async () => {
  await withPage(async (page) => {
    const button = page.getByRole("button", { name: "Aktionen für Küchenfront" });
    const before = await box(button);
    await button.click();
    await page.locator(menu).waitFor();
    await settled(page);
    expect(await box(button)).toEqual(before);
    await page.keyboard.press("Escape");
    await closed(page, menu);
  });
});

test("context menu: a right-click on a row opens the row's menu at the pointer; the row keeps its own element", async () => {
  await withPage(async (page) => {
    // no wrapper: the rows are still the list's children
    expect(await page.locator(".k2-list > .k2-row").count()).toBe(3);
    // A closed context menu adds nothing to the page: its layer at the end of the page comes when it opens. One for every
    // row, added as the page went live, moved the rows and restyled the page once per row (#5605).
    const rowMenuLayers = () => page.evaluate(() => [...document.body.children].filter((layer) => layer.matches(".k2-ui:empty")).length);
    expect(await rowMenuLayers()).toBe(0);
    const row = page.locator(".k2-list > .k2-row").nth(1);
    const r = await box(row);
    await page.mouse.click(r.x + 200, r.y + 10, { button: "right" });
    await page.locator(menu).waitFor();
    await settled(page);
    const m = await box(page.locator(menu));
    // at the pointer: core leaves a gap of a few px so the pointer does not rest on the first entry
    expect(Math.abs(m.x - (r.x + 200))).toBeLessThanOrEqual(4);
    expect(Math.abs(m.y - (r.y + 10))).toBeLessThanOrEqual(4);
    // the menu stands outside the list: a list holds only its rows
    expect(await page.locator(menu).evaluate((el) => el.closest(".k2-list, [role=list]") === null)).toBe(true);
    expect(await page.locator(".k2-list > *").count()).toBe(3);
    await page.getByRole("menuitem", { name: "Duplizieren" }).click();
    await closed(page, menu);
    expect(await rowMenuLayers()).toBe(0);
    expect(await deeds(page)).toEqual(["duplicate:A-1043"]);
    // the "…" at the end of the row opens the same deeds under its button
    await page.getByRole("button", { name: "Aktionen für Regal Archiv" }).click();
    await page.getByRole("menuitem", { name: "Löschen" }).click();
    expect(await deeds(page)).toEqual(["duplicate:A-1043", "delete:A-1044"]);
  });
});

// A row's menu layer comes only when the menu opens (#5605), with its popup already open: the layer takes the theme of
// the row's scope from the popup it starts with, not only from a popup that opens later in it (#5514).
test("context menu: the layer that comes with the opening menu takes the dark theme of the row's scope at once", async () => {
  await withPage(
    async (page) => {
      const row = page.locator(".k2-list > .k2-row").nth(1);
      const r = await box(row);
      await page.mouse.click(r.x + 200, r.y + 10, { button: "right" });
      await page.locator(menu).waitFor();
      await settled(page);
      expect(await page.locator(menu).evaluate((el) => el.closest(".k2-ui")?.getAttribute("data-theme"))).toBe("dark");
      await page.keyboard.press("Escape");
      await closed(page, menu);
      // opened again, the new layer takes it again
      await page.mouse.click(r.x + 200, r.y + 10, { button: "right" });
      await page.locator(menu).waitFor();
      await settled(page);
      expect(await page.locator(menu).evaluate((el) => el.closest(".k2-ui")?.getAttribute("data-theme"))).toBe("dark");
    },
    { theme: "dark" },
  );
});

test("context menu: Shift+F10 opens it at the row; a long press shows no link preview of the system", async () => {
  await withPage(async (page) => {
    const row = page.locator(".k2-list > .k2-row").nth(2);
    // iOS opens its own preview on a long press unless the area says no: core's long press binding writes
    // `-webkit-touch-callout: none` on the area. Only iOS keeps that property, so the test reads the mark the same
    // binding leaves in every engine, its delay.
    expect(await row.evaluate((el) => el.style.getPropertyValue("--hold-delay"))).toBe("500ms");
    // Safari (WebKit) fires no context menu event for Shift+F10, a key macOS does not know; there the "…" of the row
    // is the way with the keys (the skill asks for both)
    if (browserName === "webkit") return;
    await row.locator("button, a").first().focus();
    await page.keyboard.press("Shift+F10");
    await page.locator(menu).waitFor();
    await settled(page);
    expect(await focused(page)).toBe("Öffnen");
    await page.keyboard.press("Escape");
    await closed(page, menu);
  });
});

// On the phone a context menu is a sheet, as a menu behind a button is there (mockup cloud/grids-v2-templates-board v5,
// "Status ändern"): its title and the thing's name head it under the grip; beside the pointer on a wide screen it stays
// a popover without that head. Both name the menu for a screen reader.
// Core keeps a menu opened from a context area a popover (vercel-labs/ui#1947); on the phone the area opens it as a menu
// without a trigger, which core presents as a sheet (behavior/menu.tsx `bindSheetContext`).
const rowBoxes = (page: Page) =>
  page.evaluate(() => ({
    rows: [...document.querySelectorAll(".k2-list > .k2-row")].map((row) => {
      const { x, y, width, height } = row.getBoundingClientRect();
      return [x, y, width, height].map(Math.round);
    }),
    across: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }));
const shownMenu = (page: Page) =>
  page.evaluate(() => {
    const shown = document.querySelector<HTMLElement>(".k2-menu")!;
    const head = shown.querySelector<HTMLElement>(".k2-mhead");
    const box = shown.getBoundingClientRect();
    return {
      presentation: shown.getAttribute("data-presentation"),
      name: shown.getAttribute("aria-label"),
      head: head ? [...head.children].map((part) => part.textContent) : null,
      hidden: head?.getAttribute("aria-hidden") ?? null,
      bottom: Math.round(window.innerHeight - box.bottom),
      wide: Math.round(box.width) === document.documentElement.clientWidth,
    };
  });
const sheetOnPhone = {
  presentation: "sheet",
  head: ["Auftrag bearbeiten", "Einbauschrank Flur"],
  hidden: "true",
  bottom: 0,
  wide: true,
};

const contextMenuAt =
  (width: number, key: "Shift+F10" | "ContextMenu" = "Shift+F10") =>
  async () => {
    await withPage(
      async (page) => {
        const row = page.locator(".k2-list > .k2-row").first();
        const button = row.locator("button, a").first();
        const before = await rowBoxes(page);
        await button.focus();
        // On the phone the area answers the keys themselves, in every browser. Wider, core's context area answers the
        // browser's context menu event, which Safari (WebKit) does not fire for Shift+F10: there the event the key sends
        // elsewhere, without the secondary button, comes from the test.
        if (browserName === "webkit" && width >= 1024) await button.dispatchEvent("contextmenu", { button: 0 });
        else await page.keyboard.press(key);
        await page.locator(menu).waitFor();
        await settled(page);
        // one menu, though a browser may still send its context menu event after the key
        expect(await page.locator(menu).count()).toBe(1);
        const found = await shownMenu(page);
        expect(found.name).toBe("Auftrag bearbeiten: Einbauschrank Flur");
        if (width < 1024) expect(found).toMatchObject(sheetOnPhone);
        else expect(found).toMatchObject({ head: null });
        // the keys walk the entries from the first; nothing on the page moved for the menu
        expect(await focused(page)).toBe("Öffnen");
        await page.keyboard.press("ArrowDown");
        expect(await focused(page)).toBe("Duplizieren");
        await settled(page);
        expect(await rowBoxes(page)).toEqual(before);
        // Escape closes it and gives the focus back to the thing
        await page.keyboard.press("Escape");
        await closed(page, menu);
        expect(await button.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(await rowBoxes(page)).toEqual(before);
        expect(before.across).toBe(false);
      },
      { width },
    );
  };
test("context menu at 390 px: a sheet headed by what it does and its thing; keys, Escape and focus return", contextMenuAt(390));
test("context menu at 390 px: the context menu key opens the sheet too", contextMenuAt(390, "ContextMenu"));
test(
  "context menu at 1440 px: a popover at the thing, named by what it does and its thing; keys, Escape and focus return",
  contextMenuAt(1440),
);

/** A finger held on the row, as core's long press reads it: Playwright drives touch in WebKit only as a whole tap. */
const holdFinger = async (page: Page, row: Locator) => {
  const r = await box(row);
  const at = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  const send = (type: string) =>
    row.evaluate(
      (element, { type, at }) =>
        element.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 7,
            pointerType: "touch",
            isPrimary: true,
            button: 0,
            bubbles: true,
            cancelable: true,
            clientX: at.x,
            clientY: at.y,
          }),
        ),
      { type, at },
    );
  await send("pointerdown");
  await page.locator(menu).waitFor();
  await send("pointerup");
};

const longPressAt =
  (width: number, close: "choice" | "Escape" = "choice") =>
  async () => {
    await withPage(
      async (page) => {
        const row = page.locator(".k2-list > .k2-row").first();
        const button = row.locator("button, a").first();
        const before = await rowBoxes(page);
        // the finger comes while nothing on the page has the focus
        expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
        await holdFinger(page, row);
        await settled(page);
        // the lifted finger leaves the menu open
        expect(await page.locator(menu).count()).toBe(1);
        const found = await shownMenu(page);
        if (width < 1024) expect(found).toMatchObject(sheetOnPhone);
        else expect(found).toMatchObject({ presentation: "popover", head: null });
        expect(await rowBoxes(page)).toEqual(before);
        if (close === "choice") {
          // a choice runs the row's deed and closes it
          await page.getByRole("menuitem", { name: "Duplizieren" }).click();
          await closed(page, menu);
          expect(await deeds(page)).toEqual(["duplicate:A-1042"]);
        } else {
          await page.keyboard.press("Escape");
          await closed(page, menu);
          expect(await deeds(page)).toEqual([]);
        }
        // on the phone the focus lands on the row it came from, not before it or on the page
        if (width < 1024) expect(await button.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(await rowBoxes(page)).toEqual(before);
      },
      { width, touch: true },
    );
  };
test("context menu at 390 px: a long press opens the sheet, and a choice in it runs", longPressAt(390));
test("context menu at 390 px: Escape closes a sheet a long press opened, and the focus goes to the row", longPressAt(390, "Escape"));
test("context menu at 1440 px: a long press opens the popover, and a choice in it runs", longPressAt(1440));

// A real finger on a touch screen (hasTouch, isMobile): a tap still opens the row and brings no menu. Playwright drives
// touch in Safari (WebKit) only as a whole tap, so the held and the moved finger come over Chromium's own touch input.
const fingerOn = async (page: Page, row: Locator) => {
  const r = await box(row);
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
};
/** Every context menu event the page saw, and whether something kept the browser's own menu shut. */
const contextEvents = (page: Page) =>
  page.evaluate(() => {
    const seen: boolean[] = [];
    window.addEventListener("contextmenu", (event) => seen.push(event.defaultPrevented));
    (window as Window & { __contextSeen?: boolean[] }).__contextSeen = seen;
  });
const contextSeen = (page: Page) => page.evaluate(() => (window as Window & { __contextSeen?: boolean[] }).__contextSeen ?? []);
const scrolled = (page: Page) =>
  page.evaluate(() => window.scrollY + [...document.querySelectorAll("*")].reduce((sum, element) => sum + element.scrollTop, 0));

test("context menu at 390 px: a tap on a touch screen opens the row and no menu", async () => {
  await withPage(
    async (page) => {
      const row = page.locator(".k2-list > .k2-row").first();
      await contextEvents(page);
      const at = await fingerOn(page, row);
      await page.touchscreen.tap(at.x, at.y);
      await page.waitForFunction(() => (window.__deeds ?? []).length > 0);
      expect(await deeds(page)).toEqual(["row:A-1042"]);
      expect(await page.locator(menu).count()).toBe(0);
      expect(await contextSeen(page)).toEqual([]);
    },
    { width: 390, touch: true },
  );
});
test.skipIf(browserName === "webkit")(
  "context menu at 390 px: a finger held on a touch screen opens one sheet, and the browser's own menu stays shut",
  async () => {
    await withPage(
      async (page) => {
        const row = page.locator(".k2-list > .k2-row").first();
        await contextEvents(page);
        const at = await fingerOn(page, row);
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
        await page.locator(menu).waitFor();
        // held on past the browser's own long press, which may send its context menu event now
        await page.waitForTimeout(900); // settled: the browser's long press comes on its own clock, after the menu
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await settled(page);
        expect(await page.locator(menu).count()).toBe(1);
        expect(await shownMenu(page)).toMatchObject(sheetOnPhone);
        // whatever context menu event came was kept from the browser; the lifted finger opened no row
        expect((await contextSeen(page)).every(Boolean)).toBe(true);
        expect(await deeds(page)).toEqual([]);
      },
      { width: 390, touch: true },
    );
  },
);
test.skipIf(browserName === "webkit")("context menu at 390 px: a finger that moves scrolls the list and opens no menu", async () => {
  await withPage(
    async (page) => {
      // a list longer than the screen, as three rows are not
      await page.addStyleTag({ content: ".k2-list { margin-bottom: 150vh; }" });
      await settled(page);
      const row = page.locator(".k2-list > .k2-row").first();
      const at = await fingerOn(page, row);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
      for (let step = 1; step <= 8; step++)
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x, y: at.y - step * 15 }] });
      // held still past the long press after the move
      await page.waitForTimeout(700); // settled: a long press would open the menu only after its own delay
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await settled(page);
      expect(await page.locator(menu).count()).toBe(0);
      expect(await deeds(page)).toEqual([]);
      expect(await scrolled(page)).toBeGreaterThan(0);
    },
    { width: 390, height: 360, touch: true },
  );
});
test("tabs: 'Weitere +2' is the button of a menu of the views without a tab; keys open it, a choice runs, Escape returns", async () => {
  await withPage(async (page) => {
    const more = page.getByRole("navigation", { name: "Ansichten" }).getByRole("button", { name: /Weitere/ });
    expect(await more.getAttribute("aria-haspopup")).toBe("menu");
    expect(await more.getAttribute("aria-expanded")).toBe("false");
    // it looks like a tab: the tab's words and count, its chevron, the tab's height
    expect((await more.textContent())?.replace(/\s+/g, "")).toBe("Weitere+2");
    const tab = await box(page.getByRole("navigation", { name: "Ansichten" }).getByRole("button", { name: "Offen" }));
    expect((await box(more)).height).toBe(tab.height);
    await more.focus();
    await page.keyboard.press("Enter");
    await page.locator(menu).waitFor();
    expect(await more.getAttribute("aria-expanded")).toBe("true");
    expect(await page.getByRole("menuitem").allTextContents()).toEqual(["Archiv", "Vorlagen"]);
    expect(await focused(page)).toBe("Archiv");
    await page.keyboard.press("Escape");
    await closed(page, menu);
    expect(await focused(page)).toContain("Weitere");
    // the pointer: a click opens it under the tab, a choice runs and closes it
    await more.click();
    await page.locator(menu).waitFor();
    await settled(page);
    const [t, m] = [await box(more), await box(page.locator(menu))];
    expect(Math.abs(m.x - t.x)).toBeLessThanOrEqual(1);
    await page.getByRole("menuitem", { name: "Vorlagen" }).click();
    await closed(page, menu);
    expect(await deeds(page)).toEqual(["view:vorlagen"]);
  });
});

test("tabs: a new view under 'Weitere' while its menu is open keeps the menu and the focus; a choice returns the focus to the tab", async () => {
  await withPage(async (page) => {
    const more = page.getByRole("navigation", { name: "Ansichten" }).getByRole("button", { name: /Weitere/ });
    await more.focus();
    await page.keyboard.press("Enter");
    await page.locator(menu).waitFor();
    expect(await focused(page)).toBe("Archiv");
    await page.evaluate(() => window.__moreViews?.());
    await page.getByRole("menuitem", { name: "Ansicht 3" }).waitFor();
    expect(await focused(page)).toBe("Archiv");
    expect(await more.getAttribute("aria-expanded")).toBe("true");
    expect((await more.textContent())?.replace(/\s+/g, "")).toBe("Weitere+3");
    await page.keyboard.press("Enter");
    await closed(page, menu);
    expect(await deeds(page)).toEqual(["view:archiv"]);
    expect(await page.evaluate(() => document.activeElement?.textContent?.replace(/\s+/g, ""))).toBe("Weitere+3");
  });
});

// A tab is never cut: a tab without room hides whole and is an entry of the menu of further views; the menu tab
// stays whole. The pane's views have a menu tab ("Weitere"); the head's places have none, so "Mehr" holds them.
for (const width of [1440, 900, 700, 390])
  test(`tabs at ${width} px: every tab that shows is whole, the menu tab too, and the hidden ones are in its menu`, async () => {
    await withPage(
      async (page) => {
        const look = (name: string) =>
          page.evaluate((label) => {
            const nav = document.querySelector(`nav[aria-label="${label}"]`)!;
            const edge = nav.getBoundingClientRect();
            const row = nav.querySelector(".k2-tabs")!.getBoundingClientRect();
            const tabs = [...nav.querySelectorAll<HTMLElement>(".k2-tab")];
            const shown = tabs.filter(
              // a "Mehr" with nothing to hold stays in the page, hidden (`hidden`: no box)
              (tab) =>
                tab.getClientRects().length > 0 &&
                getComputedStyle(tab).visibility !== "hidden" &&
                tab.getBoundingClientRect().top < row.bottom,
            );
            return {
              whole: shown.every((tab) => {
                const box = tab.getBoundingClientRect();
                const inRow = !tab.closest(".k2-tabs") || box.right <= row.right + 0.5;
                return inRow && box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5 && tab.scrollWidth <= tab.clientWidth + 1;
              }),
              hidden: tabs.filter((tab) => tab.hasAttribute("data-overflow")).map((tab) => tab.textContent?.trim()),
              more: shown.filter((tab) => tab.hasAttribute("data-menu")).map((tab) => tab.textContent?.replace(/\s+/g, "")),
            };
          }, name);
        const views = await look("Ansichten");
        expect(views.whole).toBe(true);
        // the app counts its own two entries; the hidden views join the count
        expect(views.more).toEqual([`Weitere+${2 + views.hidden.length}`]);
        const areas = await look("Bereiche");
        expect(areas.whole).toBe(true);
        if (width === 1440) expect([views.hidden, areas.hidden, areas.more]).toEqual([[], [], []]);
        if (width === 390) {
          expect(views.hidden.length).toBeGreaterThan(0);
          expect(areas.hidden.length).toBeGreaterThan(0);
        }
        // the hidden views lead the menu of "Weitere", before its own entries; a hidden tab is no stop of the Tab key
        if (views.hidden.length > 0) {
          await page
            .getByRole("navigation", { name: "Ansichten" })
            .getByRole("button", { name: /Weitere/ })
            .click();
          await page.locator(menu).waitFor();
          const entries = (await page.getByRole("menuitem").allTextContents()).map((text) => text.replace(/\d+$/, "").trim());
          expect(entries).toEqual([...views.hidden.map((text) => text?.replace(/\d+$/, "").trim()), "Archiv", "Vorlagen"]);
          // the first hidden view runs as its tab does: a deed at once, or (with an address) its onNavigate, which
          // runs after the menu closed, in the page's view transition; the test waits for that deed
          const before = (await deeds(page)).length;
          await page.getByRole("menuitem").first().click();
          await closed(page, menu);
          await page.waitForFunction((count) => (window.__deeds?.length ?? 0) > count, before);
          expect((await deeds(page)).at(-1)).toMatch(/^view:/);
        }
        if (areas.hidden.length > 0) {
          expect(areas.more.length).toBe(1);
          expect(areas.more[0]).toBe(`Mehr+${areas.hidden.length}`);
          await page.getByRole("navigation", { name: "Bereiche" }).getByRole("button", { name: /Mehr/ }).click();
          await page.locator(menu).waitFor();
          expect((await page.getByRole("menuitem").allTextContents()).map((text) => text.trim())).toEqual(areas.hidden);
          await page.keyboard.press("Escape");
          await closed(page, menu);
        }
      },
      { width },
    );
  });

test("popover: a panel of 280 px under the start of its button with a title; Escape closes and returns focus", async () => {
  await withPage(async (page) => {
    const trigger = page.getByRole("button", { name: "Filter" });
    await trigger.click();
    const panel = page.locator(".k2-pop");
    await panel.waitFor();
    await settled(page);
    const [t, p] = [await box(trigger), await box(panel)];
    expect(p.width).toBe(280);
    // the button stands in the right half of the head, so the panel lines up with its end
    expect(Math.abs(p.x + p.width - (t.x + t.width))).toBeLessThanOrEqual(1);
    expect(Math.abs(p.y - (t.y + t.height + 4))).toBeLessThanOrEqual(1);
    expect(await panel.evaluate((el) => document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent)).toBe("Filter");
    await page.getByRole("checkbox", { name: "Nur eilige" }).click();
    await page.keyboard.press("Escape");
    await closed(page, ".k2-pop");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Filter");
  });
});

// A popover whose content is taller than the room below its button ends inside the window and scrolls in itself: it ran
// past the window's bottom (a group's members in the permission editor, 290 px at 1440 × 900) before it took the room
// its placement gives (`--available-height`).
for (const height of [220, 900])
  test(`popover in a window ${height} px high: it ends inside the window, and what does not fit scrolls inside it`, async () => {
    await withPage(
      async (page) => {
        await page.getByRole("button", { name: "Vorschau" }).click();
        const panel = page.locator(".k2-pop");
        await panel.waitFor();
        await settled(page);
        const place = await panel.evaluate((element) => ({
          bottom: element.getBoundingClientRect().bottom,
          window: window.innerHeight,
          scrolls: element.scrollHeight > element.clientHeight,
        }));
        expect(place.bottom).toBeLessThanOrEqual(place.window);
        // a low window has no room for the panel's words, so they scroll; a high one shows them whole
        expect(place.scrolls).toBe(height === 220);
      },
      { width: 1024, height },
    );
  });

// A person who asks for less motion sees a sheet appear where it rests: from the first frame it shows in, its top stays
// put (it may fade in, it never slides up). Every frame after the press is recorded, the menu's sheet and the popover's,
// with a mouse and on a touch screen (core moves a touch screen's sheet another way).
for (const [name, panel] of [
  ["Weitere Aktionen", ".k2-menu"],
  ["Vorschau", ".k2-pop"],
] as const)
  for (const touch of [false, true])
    test(`reduced motion: the sheet of "${name}"${touch ? " on a touch screen" : ""} stands where it rests from its first frame`, async () => {
      await withPage(
        async (page) => {
          await page.evaluate((selector) => {
            const tops: number[] = [];
            Object.assign(window, { __k2Tops: tops });
            const take = () => {
              const sheet = document.querySelector<HTMLElement>(selector);
              const box = sheet?.getBoundingClientRect();
              if (sheet && box && box.height > 0 && getComputedStyle(sheet).visibility !== "hidden") tops.push(Math.round(box.top));
              if (tops.length < 90) requestAnimationFrame(take);
            };
            requestAnimationFrame(take);
          }, panel);
          const trigger = page.getByRole("button", { name, exact: true });
          await (touch ? trigger.tap() : trigger.click());
          await page.waitForFunction(() => (window as unknown as { __k2Tops: number[] }).__k2Tops.length >= 90, undefined, {
            timeout: 5000,
          });
          const tops = await page.evaluate(() => (window as unknown as { __k2Tops: number[] }).__k2Tops);
          expect(await page.locator(panel).first().getAttribute("data-presentation")).toBe("sheet");
          // one top only: the place it rests at
          expect([...new Set(tops)]).toEqual([tops.at(-1)!]);
        },
        { width: 390, touch, reducedMotion: true },
      );
    });

// A panel behind a button without words in a head keeps the menu's phone contract: the button stays beside the "…",
// and its panel is a sheet from the bottom, the whole width (#4151). On a wide screen it is the floating panel.
for (const width of [1440, 390])
  test(`popover in a head at ${width}: ${width < 1024 ? "the button stays and the panel is a sheet" : "the floating panel"}`, async () => {
    await withPage(
      async (page) => {
        const trigger = page.getByRole("button", { name: "Vorschau" });
        expect(await trigger.isVisible()).toBe(true);
        expect(await headMenu(page).isVisible()).toBe(true);
        await (width < 1024 ? trigger.tap() : trigger.click());
        const panel = page.locator(".k2-pop");
        await panel.waitFor();
        await settled(page);
        const p = await box(panel);
        if (width < 1024) {
          expect(await panel.getAttribute("data-presentation")).toBe("sheet");
          expect([p.x, p.width, Math.round(p.y + p.height)]).toEqual([0, 390, 900]);
          // as high as its content (title, box and three lines), never squeezed to a sliver
          expect(p.height).toBeGreaterThan(120);
        } else {
          expect(await panel.getAttribute("data-presentation")).not.toBe("sheet");
          expect(p.width).toBe(280);
        }
        await page.getByRole("checkbox", { name: "Bilder zeigen" }).waitFor();
        await page.keyboard.press("Escape");
        await closed(page, ".k2-pop");
      },
      width < 1024 ? { width, touch: true } : { width },
    );
  });

// The popover's sheet stands on the bottom like a dialog's: when its content gets shorter it is lower in the very next
// frame, never a frame higher up (a tap there would hit the backdrop and close it, #4141), also when core's sheet
// module loads after the panel is open.
for (const [change, touch, slowSheet] of [
  ["shorter", false, false],
  ["shorter", true, false],
  ["shorter", false, true],
  ["taller", false, false],
  ["taller", true, false],
] as const)
  test(`popover sheet${touch ? " on a touch screen" : ""}${slowSheet ? " whose module loads late" : ""}: content that gets ${change} keeps its bottom`, async () => {
    await withPage(
      async (page) => {
        const trigger = page.getByRole("button", { name: "Vorschau" });
        await (touch ? trigger.tap() : trigger.click());
        const panel = page.locator(".k2-pop");
        if (slowSheet) {
          await panel.waitFor({ state: "attached" });
          // two frames with the panel in the page, then the module comes
          await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          expect(await page.evaluate(() => typeof window.__k2LoadSheet)).toBe("function");
          await page.evaluate(() => window.__k2LoadSheet?.());
        }
        await panel.waitFor();
        await settled(page);
        expect(await panel.getAttribute("data-presentation")).toBe("sheet");
        // taller: the box ticked first (the lines go), so unticking it brings them back
        if (change === "taller") {
          await page.locator('.k2-pop input[name="images"]').evaluate((box: HTMLInputElement) => box.click());
          await settled(page);
        }
        const before = await box(panel);
        expect(Math.round(before.y + before.height)).toBe(900);
        // as high as its content: title, box and three lines, never squeezed to a sliver
        if (change === "shorter") expect(before.height).toBeGreaterThan(120);
        const frames = await page.evaluate(async () => {
          const sheet = document.querySelector(".k2-pop") as HTMLElement;
          // the place each frame is drawn at: read after the frame (a task after its animation frame)
          const drawn = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
          document.querySelector<HTMLInputElement>('.k2-pop input[name="images"]')?.click();
          const places: number[] = [];
          for (let index = 0; index < 4; index++) {
            await drawn();
            const { top, bottom } = sheet.getBoundingClientRect();
            places.push(Math.round(top), Math.round(bottom));
          }
          return places;
        });
        await settled(page);
        const after = await box(panel);
        if (change === "taller") expect(after.height).toBeGreaterThan(before.height);
        else expect(after.height).toBeLessThan(before.height);
        expect(frames).toEqual([after.y, 900, after.y, 900, after.y, 900, after.y, 900].map(Math.round));
      },
      { width: 390, touch, slowSheet },
    );
  });

test("tip: hovering the button shows its hint above it after a moment; the button keeps its own name", async () => {
  await withPage(async (page) => {
    const button = page.getByRole("button", { name: "Aktualisieren" });
    expect(await page.locator(".k2-tip:not([hidden])").count()).toBe(0);
    await button.hover();
    const tip = page.locator(".k2-tip:not([hidden])");
    await tip.waitFor();
    await settled(page);
    expect(await tip.textContent()).toBe("Neu laden");
    expect(await tip.locator("strong").textContent()).toBe("laden");
    expect(await tip.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(255, 255, 255)");
    expect(await tip.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(27, 30, 36)");
    const [b, h] = [await box(button), await box(tip)];
    // above the button, or below it where the button stands at the top of the window; never on it
    expect(h.y + h.height <= b.y || h.y >= b.y + b.height).toBe(true);
    expect(await button.getAttribute("aria-describedby")).toBe(await tip.getAttribute("id"));
    // one hint: the browser's own (`title`) gives way while the tip is bound, and the tip is not in the head's bar
    expect(await button.getAttribute("title")).toBeNull();
    expect(await tip.evaluate((el) => el.closest(".k2-bar") === null)).toBe(true);
    // Let the pointer cross the gap to read the preview and move back without dismissing it.
    await page.mouse.move(b.x + b.width / 2, h.y > b.y ? b.y + b.height + 2 : b.y - 2);
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    // Keep the pointer over the hint beyond its 150 ms dismissal delay.
    await page.waitForTimeout(250);
    await tip.waitFor({ state: "visible" });
    await button.hover();
    await page.keyboard.press("Escape");
    await tip.waitFor({ state: "hidden" });
    await page.mouse.move(700, 600);
    await button.hover();
    await tip.waitFor();
    await page.mouse.move(700, 600);
    await page.waitForFunction(() => !document.querySelector(".k2-tip:not([hidden])"));
  });
});

test("toast: at the bottom right with Undo; Undo runs and closes it", async () => {
  await withPage(async (page) => {
    // the toaster loads with the first toast, so before it there is no region and no open popover: a page that lets an
    // open popover take Escape first still gets it
    expect(await page.evaluate(() => document.querySelector('[data-slot="toast-region"]'))).toBeNull();
    expect(await page.evaluate(() => document.querySelector(":popover-open"))).toBeNull();
    // and Escape reaches the page untouched (Mail closes its reader with it)
    await page.evaluate(() => {
      window.__escape = "none";
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") window.__escape = event.defaultPrevented ? "taken" : "page";
      });
    });
    await page.locator("body").focus();
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => window.__escape)).toBe("page");
    await page.getByRole("button", { name: "Speichern" }).click();
    const toast = page.locator(".k2-toast");
    await toast.waitFor();
    await settled(page);
    const t = await box(toast);
    expect(Math.round(t.x + t.width)).toBe(1440 - 16);
    expect(Math.round(900 - (t.y + t.height))).toBe(16);
    expect(t.height).toBe(80);
    expect(await toast.locator(".k2-toast-text").textContent()).toBe("Auftrag gespeichert");
    // the page's one region is the Workspace's, also for a toast asked for above the Workspace (no region of its own)
    expect(
      await page.evaluate(() => [...document.querySelectorAll('[data-slot="toast-region"]')].map((el) => el.closest(".k2-ws") !== null)),
    ).toEqual([true]);
    // a landmark while it holds toasts, named in the page's language
    expect(await page.getByRole("region", { name: "Benachrichtigungen" }).count()).toBe(1);
    // an open on-screen keyboard: core writes its height on the region, and the toast stays above it
    await page.locator(".k2-toasts").evaluate((el) => (el as HTMLElement).style.setProperty("--keyboard-inset", "300px"));
    await settled(page);
    expect(Math.round(900 - ((await box(toast)).y + t.height))).toBe(316);
    await page.getByRole("button", { name: "Rückgängig" }).click();
    await closed(page, ".k2-toast");
    expect(await deeds(page)).toEqual(["save", "undo"]);
    await page.waitForFunction(() => document.querySelectorAll(":popover-open").length === 0);
  });
});

/**
 * Waits until the menu's sheet rests: slid in all the way, its bottom on the bottom of the window, its top still for
 * five frames. A step changes the sheet's height and it glides to its new place; a tap while it moves scrolls the
 * sheet, which takes that for a swipe down and closes (seen on slow CI runners).
 */
const sheetAtRest = (page: Page) =>
  page.waitForFunction(
    () => {
      const state = window as unknown as { sheetTop?: number; sheetStill?: number };
      const sheet = document.querySelector<HTMLElement>('.k2-menu[data-presentation="sheet"]:not([data-nested])');
      const box = sheet?.getBoundingClientRect();
      const placed = !!box && sheet?.style.getPropertyValue("--drawer-progress") === "1" && Math.round(box.bottom) === window.innerHeight;
      state.sheetStill = placed && box?.top === state.sheetTop ? (state.sheetStill ?? 0) + 1 : 0;
      state.sheetTop = box?.top;
      return (state.sheetStill ?? 0) >= 5;
    },
    undefined,
    { polling: "raf", timeout: 5_000 },
  );

test("phone: Undo stays above the next menu and returns when it closes", async () => {
  await withPage(
    async (page) => {
      await page.getByRole("button", { name: "Speichern" }).tap();
      const toast = page.locator(".k2-toast");
      await toast.waitFor();
      await settled(page);
      const rest = await box(toast);
      await headMenu(page).tap();
      await sheetAtRest(page);
      const sheet = await box(page.locator(menu));
      const lifted = await box(toast);
      expect(lifted.y).toBeGreaterThanOrEqual(8);
      expect(lifted.y + lifted.height).toBeLessThanOrEqual(sheet.y - 8);
      await page.keyboard.press("Escape");
      await closed(page, menu);
      await settled(page);
      expect((await box(toast)).y).toBe(rest.y);
      await toast.getByRole("button", { name: "Rückgängig" }).tap();
      expect(await deeds(page)).toEqual(["save", "undo"]);
    },
    { width: 390, touch: true, reducedMotion: true },
  );
});

test("phone: the head keeps the '…', its menu is a sheet at the bottom; a submenu is its next step, with the way back", async () => {
  await withPage(
    async (page) => {
      const trigger = headMenu(page);
      expect(await trigger.isVisible()).toBe(true);
      await trigger.tap();
      await page.locator(menu).waitFor();
      await sheetAtRest(page);
      // the head's rule that hides other buttons must not hide the menu of its kept button
      expect(await page.locator(menu).isVisible()).toBe(true);
      expect(await page.locator(menu).getAttribute("data-presentation")).toBe("sheet");
      const m = await box(page.locator(menu));
      expect([m.x, m.width, Math.round(m.y + m.height)]).toEqual([0, 390, 900]);
      for (const height of await page.locator(`${menu} > .k2-mi`).evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height)))
        expect(height).toBe(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      // the submenu shows in the sheet's place under its entry, which leads back; the other entries give way
      await page.getByRole("menuitem", { name: "Verschieben nach" }).tap();
      await page.getByRole("menuitem", { name: "Werkstatt" }).waitFor();
      await sheetAtRest(page);
      const step = await box(page.locator(`${menu}[data-nested]`));
      expect(step.x).toBeGreaterThanOrEqual(0);
      expect(step.x + step.width).toBeLessThanOrEqual(390);
      expect(await page.getByRole("menuitem", { name: "Als Vorlage speichern" }).isVisible()).toBe(false);
      await page.getByRole("menuitem", { name: "Verschieben nach" }).tap();
      await page.waitForFunction(() => !document.querySelector(".k2-menu[data-nested]"));
      await sheetAtRest(page);
      expect(await page.getByRole("menuitem", { name: "Als Vorlage speichern" }).isVisible()).toBe(true);
      await page.getByRole("menuitem", { name: "Verschieben nach" }).tap();
      await page.getByRole("menuitem", { name: "Lager" }).waitFor();
      await sheetAtRest(page);
      await page.getByRole("menuitem", { name: "Lager" }).tap();
      await closed(page, menu);
      expect(await deeds(page)).toEqual(["move:lager"]);
      // the tab "Weitere" opens its menu as the same sheet
      await page
        .getByRole("navigation", { name: "Ansichten" })
        .getByRole("button", { name: /Weitere/ })
        .tap();
      await page.locator(menu).waitFor();
      await sheetAtRest(page);
      const views = await box(page.locator(menu));
      expect([views.x, views.width]).toEqual([0, 390]);
    },
    { width: 390, touch: true },
  );
});

test("dark: the menu is the dark surface with the dark hairline", async () => {
  await withPage(
    async (page) => {
      await headMenu(page).click();
      await page.locator(menu).waitFor();
      const look = await page.locator(menu).evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.backgroundColor, style.borderTopColor];
      });
      expect(look[0]).not.toBe("rgb(255, 255, 255)");
      expect(look[1]).not.toBe("rgb(232, 234, 237)");
    },
    { theme: "dark" },
  );
});

// A hidden view with an address opens from the menu the way its tab opens it: in place through its onNavigate, no
// new page (Mail at 1024 px: "Wartet auf Antwort" from "Weitere" loaded the whole page).
test("a hidden tab with an address opens in place from the menu of further views", async () => {
  await withPage(
    async (page) => {
      const nav = page.getByRole("navigation", { name: "Ansichten" });
      expect(await nav.locator('.k2-tab[data-overflow]:has-text("Wartet auf Material")').count()).toBe(1);
      await page.evaluate(() => document.documentElement.setAttribute("data-same-page", ""));
      await nav.getByRole("button", { name: /Weitere/ }).click();
      await page.locator(menu).waitFor();
      const entry = page.getByRole("menuitem", { name: /Wartet auf Material/ });
      expect(await entry.getAttribute("href")).toBe("#material");
      await entry.click();
      await closed(page, menu);
      await page.waitForFunction(() => location.hash === "#material");
      expect(await deeds(page)).toEqual(["view:material"]);
      expect(await page.evaluate(() => document.documentElement.hasAttribute("data-same-page"))).toBe(true);
      // the keyboard: Enter on the entry opens it the same way
      await page.evaluate(() => history.replaceState(null, "", "#"));
      await nav.getByRole("button", { name: /Weitere/ }).focus();
      await page.keyboard.press("Enter");
      await page.locator(menu).waitFor();
      await page.getByRole("menuitem", { name: /Wartet auf Material/ }).focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => location.hash === "#material");
      expect(await deeds(page)).toEqual(["view:material", "view:material"]);
      expect(await page.evaluate(() => document.documentElement.hasAttribute("data-same-page"))).toBe(true);
    },
    { width: 390 },
  );
});

// A tab that holds the focus and hides for lack of room hands the focus to the menu tab ("Mehr" or "Weitere"), so it
// never falls to the page; a "Mehr" that held it and goes, as every tab has room again, hands it to the last tab.
test("a tab that hides hands its focus to the menu tab, and a menu tab that goes to the last tab", async () => {
  await withPage(async (page) => {
    const focused = () => page.evaluate(() => document.activeElement?.textContent?.replace(/\s+/g, "") ?? "");
    const areas = page.getByRole("navigation", { name: "Bereiche" });
    await areas.getByRole("button", { name: "Reklamationen" }).focus();
    await settled(page);
    expect(await focused()).toBe("Reklamationen");
    await page.setViewportSize({ width: 390, height: 900 });
    await settled(page);
    expect(await focused()).toMatch(/^Mehr\+\d+$/);
    await page.setViewportSize({ width: 1440, height: 900 });
    await settled(page);
    expect(await areas.getByRole("button", { name: /Mehr/ }).count()).toBe(0);
    expect(await focused()).toBe("Reklamationen");
    // the views have a menu tab of their own that always stands
    const views = page.getByRole("navigation", { name: "Ansichten" });
    await views.getByRole("link", { name: /Wartet auf Material/ }).focus();
    await settled(page);
    expect(await focused()).toMatch(/^WartetaufMaterial/);
    await page.setViewportSize({ width: 390, height: 900 });
    await settled(page);
    expect(await focused()).toMatch(/^Weitere\+\d+$/);
  });
});

// The menu tab's count grows by the tabs that hide, and a count that gains a digit ("+8" to "+12") makes the tab
// wider, so fewer tabs fit. Tabs measure again in the next frame, never inside the observer's own turn: no
// "ResizeObserver loop" error (WebKit reported one at 390 px in Mail), and the hidden ones still lead the menu.
test("tabs at 390 px whose menu count gains a digit measure again without a resize loop", async () => {
  await withPage(
    async (page) => {
      // nine views of its own: "+9", and with a hidden tab "+1n"
      for (let view = 0; view < 7; view++) await page.evaluate(() => window.__moreViews?.());
      const more = page.getByRole("navigation", { name: "Ansichten" }).getByRole("button", { name: /Weitere/ });
      await page.waitForFunction(() => /\+1\d/.test(document.querySelector('nav[aria-label="Ansichten"] [data-menu]')?.textContent ?? ""));
      // wide, nothing hides ("+9"); narrow, the count grows to "+1n" inside the measurement of the new width
      for (const width of [1440, 390, 1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
      }
      const hidden = await page.locator('nav[aria-label="Ansichten"] .k2-tab[data-overflow]').count();
      expect(hidden).toBeGreaterThan(0);
      expect((await more.textContent())?.replace(/\s+/g, "")).toBe(`Weitere+${9 + hidden}`);
    },
    { width: 390 },
  );
});

// #5312: a narrow window with a mouse (a side panel's frame on a wide screen) shows a menu as a sheet; a click on an
// entry as soon as it shows chooses it, also while the sheet fades in under reduced motion
for (const reducedMotion of [true, false])
  for (const [trigger, role, item, deed] of [
    ["Weitere Aktionen", "menuitem", "Als Vorlage speichern", "template"],
    ["Antwort", "menuitemradio", "Allen antworten", "kind:all"],
  ] as const)
    test(`a mouse in a narrow window: a click on "${item}" as soon as its sheet shows chooses it${reducedMotion ? ", with reduced motion" : ""}`, async () => {
      await withPage(
        async (page) => {
          await page.getByRole("button", { name: trigger }).first().click();
          await page.locator(menu).waitFor();
          expect(await page.locator(menu).getAttribute("data-presentation")).toBe("sheet");
          await page.getByRole(role, { name: item, exact: true }).click();
          await closed(page, menu);
          expect(await deeds(page)).toEqual([deed]);
        },
        { width: 390, reducedMotion },
      );
    });

// #5321: the hold a mouse's press on an entry puts on the sheet ends with that press, however it ends
const held = (page: Page) => page.evaluate(() => document.querySelector(".k2-menu[data-drawer-no-drag]") !== null);
const pressEntry = async (page: Page, name: string) => {
  await page.getByRole("button", { name: "Weitere Aktionen" }).first().click();
  await page.locator(menu).waitFor();
  await sheetAtRest(page);
  const entry = await box(page.getByRole("menuitem", { name, exact: true }));
  await page.mouse.move(entry.x + entry.width / 2, entry.y + entry.height / 2);
  await page.mouse.down();
  expect(await held(page)).toBe(true);
};
for (const [end, how] of [
  ["its release on the entry", "up"],
  ["its release beside the sheet", "outside"],
  ["a cancel", "pointercancel"],
  ["a lost capture", "lostpointercapture"],
  ["the menu closing", "close"],
] as const)
  test(`a mouse's press on an entry holds the sheet still until ${end}`, async () => {
    await withPage(
      async (page) => {
        // an entry that opens its submenu keeps the menu open after the release
        await pressEntry(page, "Verschieben nach");
        if (how === "up") await page.mouse.up();
        if (how === "outside") {
          await page.mouse.move(195, 40);
          await page.mouse.up();
        }
        if (how === "pointercancel" || how === "lostpointercapture")
          await page.evaluate((type) => document.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" })), how);
        if (how === "close") await page.keyboard.press("Escape");
        expect(await held(page)).toBe(false);
        if (how !== "up" && how !== "outside") await page.mouse.up();
      },
      { width: 390 },
    );
  });
