import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-selection-side.client";
import { measureV2Layout } from "./testing";

// The bar of what is chosen beside a long list (test/v2-selection-side.client.tsx, #7016): the words of its main action
// at every width, and its place where the list does not scroll by itself.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-selection-side.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Settings = NonNullable<Window["__side"]>;
const withPage = async (width: number, settings: Settings, run: (page: Page) => Promise<void>, height = 800) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="${settings.locale ?? "de"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((values) => Object.assign(window, { __side: values }), settings);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const pick = async (page: Page, count: number) => {
  await page.evaluate((count) => window.__pick(count), count);
  await settled(page);
  await settled(page);
};

/** What the bar shows: its box, the main action's words and whether they are cut, and what has given way. */
const look = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".k2-selbar")!;
    const main = bar.querySelector<HTMLElement>(".k2-selbar-item[data-primary] > .k2-btn")!;
    const words = main.querySelector<HTMLElement>(".k2-btn-label")!;
    const box = bar.getBoundingClientRect();
    const inside = [...bar.querySelectorAll<HTMLElement>("button")].filter((button) => button.getClientRects().length > 0);
    return {
      inside: box.left >= 0 && box.right <= innerWidth,
      name: main.getAttribute("aria-label") ?? words.textContent,
      words: words.getBoundingClientRect().width,
      cut: words.scrollWidth > words.clientWidth,
      count: bar.querySelector("[aria-live] .k2-hidden-text")!.textContent,
      folded: [...bar.querySelectorAll(".k2-selbar-item:not([data-primary])")].map((item) => item.hasAttribute("data-folded")),
      all: bar.querySelector(".k2-selbar-all")?.hasAttribute("data-folded"),
      /** Every control of the bar in it and beside the next, none over another. */
      apart: inside.every((button, index) => {
        const own = button.getBoundingClientRect();
        const next = inside[index + 1]?.getBoundingClientRect();
        return own.left >= box.left && own.right <= box.right && (!next || own.right <= next.left + 0.5);
      }),
      clear: inside.at(-1)!.getAttribute("aria-label"),
    };
  });

const words = {
  de: {
    short: "Verbuchen",
    long: "12.345 ausgewählte Belege endgültig verbuchen",
    others: ["Verschieben", "Herunterladen"],
    clear: "Auswahl aufheben",
    said: "12.345 ausgewählt",
  },
  en: {
    short: "Settle",
    long: "Settle the 12,345 selected receipts for good",
    others: ["Move", "Download"],
    clear: "Clear selection",
    said: "12,345 selected",
  },
} as const;

for (const width of [320, 390, 599, 601, 1024, 1100, 1254, 1440])
  test(`${width}: the main action keeps its words, German and English, short and long`, async () => {
    for (const locale of ["de", "en"] as const)
      for (const length of ["short", "long"] as const) {
        const text = words[locale];
        await withPage(width, { locale, main: text[length], others: text.others, total: 45_000 }, async (page) => {
          await pick(page, 12_345);
          const found = await look(page);
          const at = { width, locale, length };
          expect({ ...at, inside: found.inside, apart: found.apart, name: found.name, count: found.count, clear: found.clear }).toEqual({
            ...at,
            inside: true,
            apart: true,
            name: text[length],
            count: text.said,
            clear: text.clear,
          });
          expect(found.words).toBeGreaterThan(20);
          // words are cut only when everything else has given way, and short ones never
          if (found.cut) expect({ ...at, folded: found.folded, all: found.all }).toEqual({ ...at, folded: [true, true], all: true });
          if (length === "short") expect({ ...at, cut: found.cut }).toEqual({ ...at, cut: false });
          expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
        });
      }
  }, 60_000);

test("320: running, not possible and failed keep the main action's place", async () => {
  await withPage(320, {}, async (page) => {
    await pick(page, 3);
    const places = () =>
      page.locator(".k2-selbar").evaluate((bar) => {
        const rect = (element: Element) => [element.getBoundingClientRect().left, element.getBoundingClientRect().width].map(Math.round);
        return [rect(bar), rect(bar.querySelector(".k2-selbar-item[data-primary]")!)];
      });
    const before = await places();
    for (const state of [{ busy: true }, { disabled: true }, {}]) {
      await page.evaluate((state) => window.__state(state), state);
      await settled(page);
      expect({ state, places: await places() }).toEqual({ state, places: before });
    }
    await page.evaluate(() => window.__state({ failed: true }));
    await settled(page);
    await page.getByRole("button", { name: "Erneut versuchen" }).waitFor();
    expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
  });
}, 30_000);

/** The bar, what of it lies over, and where the last rows of the list and of the context column stand. */
const view = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".k2-selbar")!;
    const box = bar.getBoundingClientRect();
    const rows = [...document.querySelectorAll(".k2-row")].filter((row) => row.getClientRects().length > 0);
    const named = (name: string) => rows.find((row) => row.textContent?.startsWith(name))?.getBoundingClientRect();
    const others = [...document.querySelectorAll<HTMLElement>(".k2-selbar[data-on], .k2-unsaved, .k2-actionbar, .k2-touch-nav")].filter(
      (other) => other !== bar && other.getClientRects().length > 0,
    );
    return {
      /** How far from the window's bottom beyond `rest`: the workspace's own line takes a pixel. */
      under: Math.floor((innerHeight - box.bottom) / 2) * 2,
      top: box.top,
      inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0,
      lies: others
        .filter((other) => {
          const near = other.getBoundingClientRect();
          return near.left < box.right && near.right > box.left && near.top < box.bottom && near.bottom > box.top;
        })
        .map((other) => other.className),
      list: named("Beleg 60")?.bottom,
      context: named("Zahlung 20")?.bottom,
      pressable: bar.contains(document.elementFromPoint(box.right - 24, box.top + box.height / 2)),
    };
  });
/** Scrolls whatever scrolls the list to this share of its way. */
const scroll = async (page: Page, share: number) => {
  await page.evaluate((share) => {
    for (const element of document.querySelectorAll(".k2-ws-main, .k2-split, .k2-scroll")) {
      if (/auto|scroll/.test(getComputedStyle(element).overflowY))
        element.scrollTop = (element.scrollHeight - element.clientHeight) * share;
    }
  }, share);
  await settled(page);
  await settled(page);
};
/** Scrolls the row of this name to the bar's upper side. */
const above = async (page: Page, name: string) => {
  await page.evaluate((name) => {
    const row = [...document.querySelectorAll(".k2-row")].find((row) => row.textContent?.startsWith(name))!;
    row.scrollIntoView({ block: "center" });
  }, name);
  await settled(page);
  await settled(page);
};

for (const width of [320, 390, 599, 601, 1024, 1100, 1254])
  test(`${width}: with the context column below a long list the bar stays at the bottom of what is visible`, async () => {
    await withPage(width, {}, async (page) => {
      await pick(page, 3);
      const rest = width < 1024 ? 16 : 22;
      for (const share of [0, 0.3, 0.75, 1]) {
        await scroll(page, share);
        const found = await view(page);
        expect({ share, under: found.under, inside: found.inside, lies: found.lies, pressable: found.pressable }).toEqual({
          share,
          under: rest,
          inside: true,
          lies: [],
          pressable: true,
        });
      }
      // the last rows of both columns can be scrolled above it
      await above(page, "Beleg 60");
      let found = await view(page);
      expect(found.list!).toBeLessThanOrEqual(found.top);
      await scroll(page, 1);
      found = await view(page);
      expect(found.context!).toBeLessThanOrEqual(found.top);
      // the list is out of view, and the selection is cleared from here
      await page.getByRole("button", { name: "Auswahl aufheben" }).click();
      await page.locator(".k2-selbar[data-on]").waitFor({ state: "detached" });
    });
  }, 60_000);

test("1440: beside its context column the bar keeps its place in the list's pane", async () => {
  await withPage(1440, {}, async (page) => {
    await pick(page, 3);
    expect(await page.locator(".k2-selbar[data-k2-pinned], [data-k2-selbar-end]").count()).toBe(0);
    const found = await view(page);
    expect({ under: found.under, lies: found.lies }).toEqual({ under: 22, lies: [] });
  });
}, 30_000);

test("1254 to 1440 and back: the bar follows the layout", async () => {
  await withPage(1254, {}, async (page) => {
    await pick(page, 3);
    for (const [width, pinned] of [
      [1440, 0],
      [1254, 1],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
      await settled(page);
      expect(await page.locator(".k2-selbar[data-k2-pinned]").count()).toBe(pinned);
      expect((await view(page)).under).toBe(22);
    }
  });
}, 30_000);

for (const own of ["unsaved", "actions", "selection"] as const)
  for (const width of [390, 1100])
    test(`${width}: the bar never lies on the context column's ${own} bar`, async () => {
      await withPage(width, { own }, async (page) => {
        await pick(page, 3);
        for (const share of [0, 0.9, 1]) {
          await scroll(page, share);
          const found = await view(page);
          expect({ share, lies: found.lies, inside: found.inside }).toEqual({ share, lies: [], inside: true });
        }
      });
    }, 30_000);

for (const width of [390, 1100])
  test(`${width}: a list of three entries, shorter than the window`, async () => {
    await withPage(width, { rows: 3, sideRows: 2 }, async (page) => {
      await pick(page, 3);
      const found = await view(page);
      expect({ under: found.under, inside: found.inside, pressable: found.pressable }).toEqual({
        under: width < 1024 ? 16 : 22,
        inside: true,
        pressable: true,
      });
      // nothing is under the bar that cannot be scrolled above it
      expect((await page.locator(".k2-row").last().boundingBox())!.y).toBeLessThan(found.top);
    });
  }, 30_000);

test("390: on a touch workspace the bar stands beside the phone's navigation", async () => {
  await withPage(390, { touch: true }, async (page) => {
    await pick(page, 3);
    await page.locator(".k2-touch-nav").waitFor();
    for (const share of [0, 0.75, 1]) {
      await scroll(page, share);
      const found = await view(page);
      expect({ share, lies: found.lies, inside: found.inside, pressable: found.pressable }).toEqual({
        share,
        lies: [],
        inside: true,
        pressable: true,
      });
    }
  });
}, 30_000);

test("390: a list in a dialog keeps its bar in the dialog", async () => {
  await withPage(390, { dialog: true }, async (page) => {
    await pick(page, 3);
    expect(await page.locator(".k2-selbar[data-k2-pinned]").count()).toBe(0);
  });
}, 30_000);

/** What an older browser does to a `fixed` box inside a size container: the pane holds it (Chrome < 129, Safari < 18). */
const holdFixed = (page: Page) => page.addStyleTag({ content: ".k2-ui .k2-pane { contain: layout; }" });

for (const width of [320, 390, 1024, 1100, 1254])
  test(`${width}: a pane that holds fixed boxes, as in an older browser, has its bar at the same place`, async () => {
    await withPage(width, {}, async (page) => {
      await holdFixed(page);
      await pick(page, 3);
      for (const share of [0, 0.5, 1]) {
        await scroll(page, share);
        const found = await view(page);
        expect({ share, under: found.under, inside: found.inside, pressable: found.pressable }).toEqual({
          share,
          under: width < 1024 ? 16 : 22,
          inside: true,
          pressable: true,
        });
        // in the middle of its column, as in every browser
        const [bar, pane] = [await page.locator(".k2-selbar").boundingBox(), await page.locator(".k2-pane").first().boundingBox()];
        expect(Math.abs(bar!.x + bar!.width / 2 - (pane!.x + pane!.width / 2))).toBeLessThanOrEqual(1);
      }
      await page.getByRole("button", { name: "Auswahl aufheben" }).click();
      await page.locator(".k2-selbar[data-on]").waitFor({ state: "detached" });
    });
  }, 60_000);

/** Counts what a page reads of its layout and writes into styles from now on. */
const count = (page: Page) =>
  page.evaluate(() => {
    const seen = { reads: 0, writes: 0 };
    Object.assign(window, { __seen: seen });
    const read = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      seen.reads += 1;
      return read.call(this);
    };
    const write = CSSStyleDeclaration.prototype.setProperty;
    CSSStyleDeclaration.prototype.setProperty = function (...args) {
      seen.writes += 1;
      write.apply(this, args);
    };
  });
const seen = (page: Page) => page.evaluate(() => (window as unknown as { __seen: { reads: number; writes: number } }).__seen);

/** What twenty steps down a long list read and write, on the page with this setting. */
const scrolling = async (width: number, settings: Settings, steps: number, way: number) => {
  let found = { reads: 0, writes: 0, under: 0 };
  await withPage(width, { rows: 400, ...settings }, async (page) => {
    if (!settings.bare) await pick(page, 3);
    await count(page);
    for (let step = 1; step <= steps; step++) await scroll(page, (way * step) / steps);
    found = { ...(await seen(page)), under: settings.bare ? 0 : (await view(page)).under };
  });
  return found;
};

// the split's grips read and write on a scroll without the bar too: the bar adds nothing to that
for (const width of [390, 1100])
  test(`${width}: a scroll that leaves the pinned bar where it is reads and writes nothing of its own`, async () => {
    const without = await scrolling(width, { bare: true }, 20, 1);
    const found = await scrolling(width, {}, 20, 1);
    expect({ reads: found.reads, writes: found.writes }).toEqual({ reads: without.reads, writes: without.writes });
    // and still stands where it stood
    expect(found.under).toBe(width < 1024 ? 16 : 22);
  }, 60_000);

test("1100: beside a bar that moves with the scroll, a scroll writes only when the bar's place changes", async () => {
  // far above the column below: its bar is out of sight and the pinned one stays
  const without = await scrolling(1100, { own: "actions", bare: true }, 10, 0.25);
  const found = await scrolling(1100, { own: "actions" }, 10, 0.25);
  expect(found.writes).toBe(without.writes);
}, 60_000);

for (const width of [320, 390, 599])
  test(`${width}: the bar stands above the fixed foot of the context column`, async () => {
    await withPage(width, { own: "foot" }, async (page) => {
      await pick(page, 3);
      for (const share of [0, 0.9, 1]) {
        await scroll(page, share);
        const found = await view(page);
        const foot = (await page.locator("[data-foot-fixed] > .k2-bar").boundingBox())!;
        expect({ share, pressable: found.pressable, inside: found.inside }).toEqual({ share, pressable: true, inside: true });
        expect((await page.locator(".k2-selbar").boundingBox())!.y + 52).toBeLessThanOrEqual(foot.y);
      }
      await above(page, "Beleg 60");
      let found = await view(page);
      expect(found.list!).toBeLessThanOrEqual(found.top);
      await scroll(page, 1);
      found = await view(page);
      expect(found.context!).toBeLessThanOrEqual(found.top);
      await page.getByRole("button", { name: "Auswahl aufheben" }).click();
      await page.locator(".k2-selbar[data-on]").waitFor({ state: "detached" });
    });
  }, 60_000);

test("390: in one column, the bar stands above the fixed foot of its own pane", async () => {
  await withPage(390, { single: true }, async (page) => {
    await pick(page, 3);
    expect((await view(page)).pressable).toBe(true);
    const [bar, foot] = [await page.locator(".k2-selbar").boundingBox(), await page.locator("[data-foot-fixed] > .k2-bar").boundingBox()];
    expect(bar!.y + bar!.height).toBeLessThanOrEqual(foot!.y);
  });
}, 30_000);

for (const settings of [{ own: "foot" }, { single: true }] as const)
  test(`390: a toast stands above the bar on a fixed foot, ${"single" in settings ? "one column" : "two columns"}`, async () => {
    await withPage(390, settings, async (page) => {
      await pick(page, 3);
      await page.evaluate(() => window.__say());
      const toast = page.getByText("Lieferant angelegt").first();
      await toast.waitFor();
      await settled(page);
      await settled(page);
      const box = (await toast.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual((await page.locator(".k2-selbar").boundingBox())!.y);
    });
  }, 30_000);
