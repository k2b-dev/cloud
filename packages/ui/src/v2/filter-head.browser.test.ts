import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-filter-head.client";
import { measureV2Layout } from "./testing";

// "+ Filter" stands in the head until a filter is set (Valentin 28.11.): a list without a filter gives its bar no row of
// its own, its scope (a quiet required field at its value) shows no statement and its `results` say it; the first
// filter brings the bar under the head and pushes the list down once, and nothing in the head moves.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-filter-head.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (search: string, width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  await page.route("http://filter-head.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    }),
  );
  try {
    await page.goto(`http://filter-head.test/karten${search}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Where the head's parts and the list stand, and what the bar shows. */
const look = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>('[data-slot="head"]')!;
    const bar = head.querySelector<HTMLElement>(":scope > .k2-bar")!;
    const box = (element: Element | null) => {
      const rect = element?.getBoundingClientRect();
      return rect
        ? { left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), height: Math.round(rect.height) }
        : null;
    };
    const add = document.querySelector<HTMLElement>(".k2-fbar-add .k2-btn, .k2-fbar[data-quiet] > .k2-btn");
    const shown = (element: HTMLElement | null) => element !== null && element.getClientRects().length > 0;
    const visibleAdd = [...document.querySelectorAll<HTMLElement>(".k2-fbar-add .k2-btn, .k2-fbar > .k2-btn")].find(shown) ?? add;
    return {
      block: head.getAttribute("data-block"),
      head: box(bar),
      start: box(bar.querySelector(":scope > .k2-bar-start")),
      end: box(bar.querySelector(":scope > .k2-bar-end")),
      filter: box(visibleAdd),
      statements: [...document.querySelectorAll(".k2-fbar-item")].map((item) => item.textContent?.replace(/\s+/g, " ").trim()),
      results: document.querySelector(".k2-fbar-results")?.textContent ?? null,
      quick: shown(document.querySelector<HTMLElement>(".k2-fbar-quick")),
      list: box(document.querySelector(".k2-list")),
    };
  });

/** The phone's filter button as it shows: its words, whether they stand whole, its symbol, and how often the line shows
    the sliders of "Ansicht". */
const phoneFilter = (page: Page) =>
  page.evaluate(() => {
    const shown = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
    const button = [...document.querySelectorAll<HTMLElement>(".k2-fbar > .k2-btn")].find(shown)!;
    const symbols = [...document.querySelectorAll<HTMLElement>(".k2-fbar .k2-icon[data-name]")].filter(shown);
    return {
      words: button.textContent?.replace(/\s+/g, " ").trim(),
      whole: button.scrollHeight <= button.clientHeight + 1 && button.scrollWidth <= button.clientWidth + 1,
      icon: button.querySelector<HTMLElement>(".k2-icon")?.dataset.name,
      sliders: symbols.filter((symbol) => symbol.dataset.name === "adjustments-horizontal").length,
    };
  });

test("at 390 px a filter set stands as its statement with '+ Filter'; without room its count opens them, with the funnel", async () => {
  await withPage("?tag=a", 390, async (page) => {
    expect(await page.locator(".k2-fbar > .k2-btn").filter({ visible: true }).count()).toBe(0);
    expect(await page.locator(".k2-fbar-add .k2-icon").first().getAttribute("data-name")).toBe("plus");
  });
  await withPage("?status=done&tag=a&prio=high", 320, async (page) => {
    const phone = await phoneFilter(page);
    expect([phone.words, phone.icon]).toEqual(["Filter3", "filter"]);
    expect(phone.sliders).toBeLessThanOrEqual(1);
  });
});

for (const width of [1440, 390])
  test(`at ${width} px a bar with nothing to filter keeps the head's place, unseen and out of reach, also with a filter set`, async () => {
    // the head's area without its line, and where its path stands
    const head = (page: Page) =>
      page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>('[data-slot="head"] > .k2-bar')!;
        return {
          bottom: bar.getBoundingClientRect().top + bar.clientHeight,
          path: bar.querySelector(".k2-path")?.getBoundingClientRect().top,
        };
      });
    // the same address with and without `off`: the head stands the same
    for (const search of ["", "?tag=a"]) {
      let shown: Awaited<ReturnType<typeof head>> | undefined;
      await withPage(search, width, async (page) => {
        shown = await head(page);
      });
      const off = search ? `${search}&_off` : "?_off";
      await withPage(off, width, async (page) => {
        expect(`${off} ${JSON.stringify(await head(page))}`).toBe(`${off} ${JSON.stringify(shown)}`);
        // unseen and out of reach: no control shows, and none takes the focus
        expect(await page.locator(".k2-fbar :is(button, a, input)").filter({ visible: true }).count()).toBe(0);
        expect(
          await page
            .locator(".k2-fbar")
            .evaluate((bar) => bar instanceof HTMLElement && bar.inert && getComputedStyle(bar).visibility === "hidden"),
        ).toBe(true);
        expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      });
    }
  });

test("at 390 px a full filter tail hides overflow in its first frame and keeps the head still", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const errors = pageErrors(page);
  await page.route("http://filter-head.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    }),
  );
  try {
    await page.goto("http://filter-head.test/karten?full&link&crowded");
    // settled: the first five frames after mount are the subject; waiting here would skip the frame this guards.
    const frames = await page.evaluate(
      (script) =>
        new Promise<{ height: number; list: number; overflow: number; visible: string[] }[]>((done) => {
          const frames: { height: number; list: number; overflow: number; visible: string[] }[] = [];
          const take = () => {
            const head = document.querySelector<HTMLElement>('.k2-pane > [data-slot="head"]')!;
            const tail = head.querySelector<HTMLElement>(".k2-fbar-tail")!;
            const bottom = tail.getBoundingClientRect().bottom;
            const overflow = [...tail.querySelectorAll<HTMLElement>(".k2-fbar-results, .k2-fbar-quick, .k2-order > .k2-btn")].filter(
              (part) => part.getClientRects().length > 0 && part.getBoundingClientRect().bottom > bottom + 1,
            );
            frames.push({
              height: head.getBoundingClientRect().height,
              list: document.querySelector(".k2-list")!.getBoundingClientRect().top,
              overflow: overflow.length,
              visible: overflow.filter((part) => getComputedStyle(part).visibility !== "hidden").map((part) => part.textContent!.trim()),
            });
            if (frames.length < 5) requestAnimationFrame(take);
            else done(frames);
          };
          const entry = document.createElement("script");
          entry.textContent = script;
          document.body.append(entry);
          // Registered in the mounting task: no settled(), timer or Playwright round trip before the first frame.
          requestAnimationFrame(take);
        }),
      client,
    );
    expect(frames).toHaveLength(5);
    for (const frame of frames) {
      expect(frame.overflow).toBeGreaterThan(0);
      expect(frame.visible).toEqual([]);
      expect(frame.height).toBe(frames[0]!.height);
      expect(frame.list).toBe(frames[0]!.list);
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const width of [1440, 390])
  test(`at ${width} px a list without a filter keeps "+ Filter", its scope and its order in the head's ${width >= 1024 ? "one row" : "line under its start"}`, async () => {
    await withPage("", width, async (page) => {
      const found = await look(page);
      expect(found.block).toBe("line");
      expect(found.statements).toEqual([]);
      expect(found.results).toBe("41 offen");
      // the quick filter stands beside the count, on the phone in the bar's own line
      expect(found.quick).toBe(true);
      if (width >= 1024) {
        // the filter button stands in the head's row, beside its start and its end
        expect(Math.abs(found.filter!.top + found.filter!.height / 2 - (found.end!.top + found.end!.height / 2))).toBeLessThan(2);
        // one row (48 or 52 px and its line), never the two rows of a set filter
        expect(found.head!.height).toBeLessThan(60);
      } else {
        // the phone's row has no room beside the start: "41 offen · …" takes the line under it, and the filter's symbol
        // stands at that line's end (Valentin 03.12.)
        expect(found.filter!.top).toBeGreaterThanOrEqual(found.end!.top + found.end!.height);
        expect(found.head!.right - found.filter!.right).toBe(16);
        // the head's 56 px and the quiet line under it
        expect(found.head!.height).toBeLessThan(110);
        // there it is the funnel's symbol (named "Filter"), and the sliders of "Ansicht" stand at most once (03.12.)
        const phone = await phoneFilter(page);
        expect(phone).toEqual({ words: "", whole: true, icon: "filter", sliders: phone.sliders });
        expect(phone.sliders).toBeLessThanOrEqual(1);
      }
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
    });
  });

// A quiet bar that is only "Filter" adds no line on the phone: its symbol stands in the head's row beside the start and
// the end, and the head keeps one row (coordinator 29.11.: room on the phone is dear)
test('at 390 px a list whose quiet bar is only "Filter" keeps its symbol in the head\'s one row', async () => {
  await withPage("?_bare", 390, async (page) => {
    const found = await look(page);
    expect([found.block, found.results, found.statements]).toEqual(["line", null, []]);
    expect(Math.abs(found.filter!.top + found.filter!.height / 2 - (found.end!.top + found.end!.height / 2))).toBeLessThan(2);
    expect(found.head!.height).toBeLessThan(60);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
});

for (const width of [1440, 1024, 390])
  test(`at ${width} px the first filter brings the bar in a row of its own under the head, and nothing in the head moves`, async () => {
    let before: Awaited<ReturnType<typeof look>> | undefined;
    await withPage("", width, async (page) => {
      before = await look(page);
    });
    await withPage("?tag=a", width, async (page) => {
      const found = await look(page);
      expect(found.block).toBe("");
      expect(found.statements.length).toBe(1);
      // the public hooks apps' tests read: the statements and the end of the bar
      expect(
        await page.evaluate(() => {
          const bar = document.querySelector('[data-k2-part="FilterBar"]')!;
          return [
            bar.querySelectorAll('[data-slot="statements"] [data-k2-part="Statement"]').length,
            bar.querySelector('[data-slot="end"]')?.textContent?.includes("2 fehlgeschlagen"),
          ];
        }),
      ).toEqual([1, true]);
      expect([found.start!.left, found.start!.top]).toEqual([before!.start!.left, before!.start!.top]);
      expect(found.end).toEqual(before!.end);
      // the set filters take their row under the head on every width (Valentin 28.11.): the list moves down once, by that
      // row, and the head's start and end stay where they were
      if (width >= 1024) expect(found.list!.top).toBeGreaterThan(before!.list!.top);
      // on the phone the quiet bar has that row already, at the same height: the list does not move at all
      else expect(found.list!.top).toBe(before!.list!.top);
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
    });
  });

test("a scope left for another value is a filter: removing it returns to the scope, and the focus goes to the filter button", async () => {
  await withPage("?status=done", 1440, async (page) => {
    const found = await look(page);
    expect(found.block).toBe("");
    expect(found.statements).toEqual([expect.stringContaining("Erledigt")]);
    await page.locator(".k2-stmt-x").click();
    await settled(page);
    const after = await look(page);
    expect(after.block).toBe("line");
    expect(after.statements).toEqual([]);
    expect(await page.evaluate(() => document.activeElement?.closest(".k2-fbar-add") !== null)).toBe(true);
  });
});

// W3 (Spaces): a pane under 1200 px beside a sidebar has a head row of 48 px (49 with its line); the quiet bar takes
// that row's height, not one of its own, and on the phone "+ Filter" and the count stay in the head
for (const width of [1440, 1024, 390])
  test(`at ${width} px beside a sidebar and a full head the quiet bar stands inside the head's row`, async () => {
    await withPage("?full", width, async (page) => {
      const found = await page.evaluate(() => {
        const bar = document.querySelector('.k2-pane > [data-slot="head"] > .k2-bar')!.getBoundingClientRect();
        const quiet = document.querySelector<HTMLElement>(".k2-fbar[data-quiet]")!.getBoundingClientRect();
        const seen = (element: HTMLElement) =>
          element.checkVisibility({ visibilityProperty: true }) &&
          element.getBoundingClientRect().width > 0 &&
          element.getBoundingClientRect().top >= bar.top - 0.5 &&
          element.getBoundingClientRect().bottom <= bar.bottom + 0.5;
        const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].some(seen);
        return {
          inside: quiet.top >= bar.top - 0.5 && quiet.bottom <= bar.bottom + 0.5,
          filter: shown(".k2-fbar-add .k2-btn") || shown(".k2-fbar > .k2-btn"),
          count: shown(".k2-fbar-results"),
          // the order and the grouping stand as their own controls in the row while it has room (Spaces mockup v6 at
          // 1440: "41 offen | Fällig ↑ | Nach Tag"); once they have none, one menu "Ansicht" holds them
          order: shown('.k2-fbar[data-quiet] [data-slot="end"] .k2-order > .k2-btn'),
          // a part of the order or the grouping that left the end's line
          away: [...document.querySelectorAll<HTMLElement>('.k2-fbar[data-quiet] [data-slot="end"] .k2-order > .k2-btn')].some(
            (button) => !seen(button),
          ),
          more: shown(".k2-fbar-more"),
          folded: document.querySelectorAll('.k2-pane > [data-slot="head"] [data-k2-folded]').length,
        };
      });
      expect([found.inside, found.filter, found.count]).toEqual([true, true, true]);
      // the menu "Ansicht" stands exactly while a part of the order or the grouping has left; at 1440 nothing folds
      // (in Chromium both have room there; WebKit leaves the bar less and the grouping goes). On the phone the sheet holds them.
      if (width >= 1024) expect([found.order || found.more, found.more]).toEqual([true, found.away]);
      if (width === 1440) expect(found.folded).toBe(0);
      const block = await page.evaluate(() => document.querySelector('.k2-pane > [data-slot="head"]')!.getAttribute("data-block"));
      expect(block).toBe("line");
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
    });
  });

// W3 (#4671): Spaces' grouping of its own, now in `ListOrder`: its parameter `groupBy`, by day without one, its head
// words "Nach Tag"; none is `groupBy=none`, and Back and a reload read the same grouping
test("a grouping of the app's own keeps its parameter, its default and its words, and Back returns to it", async () => {
  await withPage("?_own", 1440, async (page) => {
    const group = page.locator('.k2-fbar[data-quiet] [data-slot="end"] .k2-order > .k2-btn').nth(1);
    expect((await group.textContent())?.trim()).toBe("Nach Tag");
    // Open the list a second time. Changing its order replaces this visit.
    const visits = await page.evaluate(() => {
      history.pushState(history.state, "", location.href);
      return history.length;
    });
    await group.click();
    // the menu names each grouping by its label
    expect((await page.getByRole("menuitemradio").allTextContents()).map((entry) => entry.trim())).toEqual([
      "Keine Gruppen",
      "Termin",
      "Tag",
    ]);
    await page.getByRole("menuitemradio", { name: "Keine Gruppen" }).click();
    await page.waitForURL((url) => url.searchParams.get("groupBy") === "none");
    await page.getByText("ohne Gruppen").waitFor();
    expect((await group.textContent())?.trim()).toBe("Keine Gruppen");
    expect(await page.evaluate(() => history.length)).toBe(visits);
    await page.goBack();
    await page.waitForURL((url) => !url.searchParams.has("groupBy"));
    await page.getByText("nach day").waitFor();
    expect((await group.textContent())?.trim()).toBe("Nach Tag");
  });
  // a saved link: the address alone says none
  await withPage("?_own&groupBy=none", 1440, async (page) => {
    await page.getByText("ohne Gruppen").waitFor();
  });
});

// The order and the grouping are choices of how the list shows, no filter (coordinator 29.11., W3): another grouping or
// order alone keeps the bar quiet and brings no "Zurücksetzen"; with a filter, "Zurücksetzen" takes only the filter
test("a grouping or an order of its own is no filter: no 'Zurücksetzen', and 'Zurücksetzen' keeps them", async () => {
  for (const search of ["?_own&groupBy=tag", "?_own&groupBy=none", "?sort=title.asc", "?group=tag"])
    await withPage(search, 1440, async (page) => {
      const found = await page.evaluate(() => ({
        quiet: document.querySelector(".k2-fbar")?.hasAttribute("data-quiet"),
        block: document.querySelector('.k2-pane > [data-slot="head"]')?.getAttribute("data-block"),
        reset: document.querySelectorAll(".k2-fbar-reset").length,
      }));
      expect([search, found]).toEqual([search, { quiet: true, block: "line", reset: 0 }]);
    });
  await withPage("?_own&groupBy=tag&tag=a", 1440, async (page) => {
    await page.getByRole("button", { name: "Zurücksetzen", exact: true }).click();
    await page.waitForURL((url) => !url.searchParams.has("tag"));
    expect(new URL(page.url()).searchParams.get("groupBy")).toBe("tag");
    await page.locator(".k2-fbar[data-quiet]").waitFor();
  });
});

// W3 (#4671): a menu in the quiet bar's end (the order, an app's own grouping) opens with its entries, and they can
// be chosen: what the end's line marks out of sight is its parts, never the panel a menu opens
for (const width of [1440, 1024])
  test(`at ${width} px a menu in the quiet bar's end opens with its entries`, async () => {
    await withPage("?full", width, async (page) => {
      const sort = page.locator('.k2-fbar[data-quiet] [data-slot="end"] .k2-order > .k2-btn').first();
      if (await sort.evaluate((button) => button.closest("[data-k2-wrapped]") !== null)) {
        // where the order has no room, "Ansicht" holds it
        await page.locator(".k2-fbar-more .k2-btn").click();
      } else await sort.click();
      const entries = page.getByRole("menuitemradio");
      await entries.first().waitFor({ state: "visible" });
      expect(await entries.count()).toBeGreaterThan(1);
      expect(await page.evaluate(() => document.querySelector('[role="menu"]')?.closest("[inert], [data-k2-wrapped]") ?? null)).toBe(null);
      await page.getByRole("menuitemradio", { name: /Titel/ }).first().click();
      await page.waitForURL(/sort=title/);
    });
  });

// W3: with an item open the list pane is 400 px, its head full. Under 480 px of pane the quiet bar is a status row under
// the head's line, where a selection would take its place (#5898): "+ Filter" whole in it, the head's row keeps the
// tabs and the primary, and no control is cut or squeezed to nothing.
test("in a list pane of 400 px with a full head the quiet bar stands under the head's line, and nothing is cut", async () => {
  await withPage("?full", 1024, async (page) => {
    // the pane 400 px wide: the root narrows by what the pane has over that
    await page.evaluate(() => {
      const root = document.getElementById("root")!;
      const pane = document.querySelector('[data-k2-part="Pane"][aria-label="Karten"]')!.getBoundingClientRect().width;
      const whole = root.getBoundingClientRect().width;
      root.style.right = "auto";
      root.style.width = `${whole - (pane - 400)}px`;
    });
    await settled(page);
    const found = await page.evaluate(() => {
      const pane = Math.round(document.querySelector('[data-k2-part="Pane"][aria-label="Karten"]')!.getBoundingClientRect().width);
      const bar = document.querySelector(".k2-pane > [data-slot='head'] > .k2-bar")!.getBoundingClientRect();
      const add = document.querySelector<HTMLElement>(".k2-fbar-add .k2-btn")!;
      const box = add.getBoundingClientRect();
      const primary = document
        .querySelector<HTMLElement>('.k2-pane > [data-slot="head"] .k2-btn[data-variant="primary"]')!
        .getBoundingClientRect();
      return {
        pane,
        // "+ Filter" in sight in the status row under the head's line
        filter: !add.hasAttribute("data-k2-folded") && box.width >= 28 && box.top >= bar.bottom - 0.5,
        primary: primary.width > 0 && primary.right <= bar.right + 0.5,
      };
    });
    expect(found).toEqual({ pane: 400, filter: true, primary: true });
    const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
    expect(layout.problems).toEqual([]);
  });
});

// A line about the list that is no filter (W4, a documents screen: where its numbers come from) follows the filters:
// in the head's row while nothing is set, after the statement once one is; not on the phone. Its words may be cut, a
// control never: the link to the template stands whole in the bar's end, which folds it into "…".
const note = (page: Page) =>
  page.evaluate(() => {
    const words = document.querySelector<HTMLElement>(".k2-fbar-note");
    const end = document.querySelector('[data-slot="head"] > .k2-bar > .k2-bar-end')!.getBoundingClientRect();
    const rect = words?.getBoundingClientRect();
    const inner = words?.querySelector<HTMLElement>(".k2-fbar-note-words");
    return {
      shown: inner !== null && inner !== undefined && inner.getClientRects().length > 0 && getComputedStyle(inner).visibility !== "hidden",
      text: words?.textContent?.replace(/\s+/g, " ").trim() ?? null,
      // in the head's row: its middle at the end's middle
      inHeadRow: rect ? Math.abs(rect.top + rect.height / 2 - (end.top + end.height / 2)) < 4 : false,
    };
  });

test("a note about the list stands in the head's row while nothing is set, and after the filter once one is", async () => {
  await withPage("?note&link", 1440, async (page) => {
    expect(await note(page)).toEqual({
      shown: true,
      text: "Aus Aufträge · nächste Nr. A-1043 · geändert von Mira",
      inHeadRow: true,
    });
    expect((await look(page)).block).toBe("line");
    const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
    expect(layout.problems).toEqual([]);
  });
  await withPage("?note&tag=a", 1024, async (page) => {
    const found = await note(page);
    expect([found.shown, found.inHeadRow]).toEqual([true, false]);
    // it follows the statement in the bar's row
    const order = await page.evaluate(() => {
      const statement = document.querySelector(".k2-fbar-item")!.getBoundingClientRect();
      const words = document.querySelector(".k2-fbar-note")!.getBoundingClientRect();
      return words.left > statement.right;
    });
    expect(order).toBe(true);
  });
  await withPage("?note", 390, async (page) => {
    expect((await note(page)).shown).toBe(false);
  });
});

// W4: with a filter set and the detail open the list is about 480 px wide; a note with less than ten signs of room
// says nothing ("A…"), so its words go, and nothing beside it moves
test("in a list of 480 px and narrower with a filter the note gives up its words where under ten signs are left", async () => {
  await withPage("?note&tag=a", 1440, async (page) => {
    expect((await note(page)).shown).toBe(true);
    // the room a list of 480 px leaves depends on the engine's words beside it, so each width asks the rule itself: the
    // words stand exactly where ten signs of the note's font have room
    const seen: boolean[] = [];
    for (const width of [480, 440, 400]) {
      await page.evaluate((px) => {
        const root = document.getElementById("root")!;
        root.style.right = "auto";
        root.style.width = `${px}px`;
      }, width);
      await settled(page);
      const room = await page.evaluate(() => {
        const box = document.querySelector<HTMLElement>(".k2-fbar-note")!;
        const probe = document.createElement("span");
        probe.style.cssText = "position:absolute;width:10ch";
        box.append(probe);
        const ten = probe.getBoundingClientRect().width;
        probe.remove();
        return { width: box.getBoundingClientRect().width, ten };
      });
      const shown = (await note(page)).shown;
      expect({ width, shown }).toEqual({ width, shown: room.width >= room.ten });
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      seen.push(shown);
    }
    // and somewhere in this narrowing list the room is under ten signs in every engine: the rule is not idle
    expect(seen).toContain(false);
  });
});

for (const width of [1024, 768])
  test(`at ${width} px a filter under the head's tabs touches no tab, and setting it moves nothing in the head`, async () => {
    const places = (page: Page) =>
      page.evaluate(() => {
        const box = (selector: string) => {
          const rect = document.querySelector(selector)!.getBoundingClientRect();
          return [rect.left, rect.top, rect.width, rect.height].map(Math.round);
        };
        return {
          tabs: box('[data-slot="head"] .k2-tabs'),
          current: box('[data-slot="head"] .k2-tab[aria-current]'),
          end: box('[data-slot="head"] > .k2-bar > .k2-bar-end > .k2-btn[data-variant="primary"]'),
        };
      });
    let plain: Awaited<ReturnType<typeof places>> | undefined;
    await withPage("?_bare&tabs", width, async (page) => {
      plain = await places(page);
    });
    await withPage("?_bare&tabs&tag=a", width, async (page) => {
      expect(await places(page)).toEqual(plain!);
      const gap = await page.evaluate(
        () =>
          document.querySelector(".k2-fbar-item")!.getBoundingClientRect().top -
          document.querySelector('[data-slot="head"] .k2-tab[aria-current]')!.getBoundingClientRect().bottom,
      );
      console.info("tabs to filter", width, gap);
      expect(gap).toBeGreaterThanOrEqual(6);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  });
