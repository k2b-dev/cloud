import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-expand.client";

// A row of a long virtual table unfolds in place (`Table expand`): one at a time, the row and the rows above it stay
// where they are, Escape closes and hands the focus back, and the table still makes only the rows in view.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-expand.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => browser?.close());

type Config = Partial<typeof window.__expandTableConfig>;
const withPage = async (width: number, config: Config, run: (page: Page) => Promise<void>) => {
  const grows = !config.paging && !config.plain && config.rows === undefined;
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><style>${css}${config.plain ? "html,body{margin:0}" : "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}"}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate(
      (config) => {
        window.__expandTableConfig = config;
        window.__observedInDelivery = [];
        let delivering = false;
        window.ResizeObserver = class extends window.ResizeObserver {
          constructor(callback: ResizeObserverCallback) {
            super((entries, observer) => {
              delivering = true;
              callback(entries, observer);
              delivering = false;
            });
          }
          override observe(target: Element, options?: ResizeObserverOptions) {
            if (delivering) window.__observedInDelivery.push(target.className || target.tagName);
            super.observe(target, options);
          }
        };
      },
      { linked: false, ...config },
    );
    await page.addScriptTag({ content: client });
    await settled(page);
    if (grows) {
      await page.evaluate(() => window.__expandTable.grow(10_000));
      await settled(page);
    }
    await run(page);
    // A box first observed inside a delivery can stay undelivered, which WebKit reports now and then as a loop error.
    expect(await page.evaluate(() => window.__observedInDelivery)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const width of [1440, 390]) {
  const phone = width === 390;
  const root = phone ? ".k2-table-phone" : "tbody";
  const rowSelector = phone ? ".k2-row" : "tr:not([data-detail])";
  const scroller = phone ? ".k2-pane > .k2-scroll" : ".k2-table-scroll";
  const chevron = (page: Page, id: string) => page.locator(`${root} .k2-row-expand[data-expand-key="${id}"]`);
  const scrollTo = async (page: Page, top: number) => {
    await page.locator(scroller).evaluate((element, top) => {
      element.scrollTop = top;
    }, top);
    await settled(page);
  };
  /** Where the given rows stand on the screen, by their chevron's key. */
  const tops = (page: Page, ids: string[]) =>
    page.evaluate(
      ({ root, ids }) =>
        ids.map((id) => {
          const row = document.querySelector(`${root} .k2-row-expand[data-expand-key="${id}"]`)?.closest("tr, .k2-row");
          return row ? Math.round(row.getBoundingClientRect().top * 10) / 10 : null;
        }),
      { root, ids },
    );
  /** The keys of the rows in the middle of the view, from top to bottom. */
  const inView = (page: Page) =>
    page.evaluate(
      ({ root, scroller }) => {
        const view = document.querySelector(scroller)!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>(`${root} .k2-row-expand`)]
          .filter((button) => {
            const box = button.getBoundingClientRect();
            return box.height > 0 && box.top > view.top + 120 && box.bottom < view.bottom - 240;
          })
          .map((button) => button.dataset.expandKey!);
      },
      { root, scroller },
    );
  const made = (page: Page) => page.locator(`${root} ${rowSelector}`).count();
  /** The open details of this form: their region, and how they sit between their row and the next. */
  const detail = (page: Page) =>
    page.evaluate(
      ({ root }) => {
        const regions = [...document.querySelectorAll<HTMLElement>(`${root} .k2-row-detail`)];
        const region = regions[0];
        if (!region) return { count: 0 };
        const item = region.closest("tr, .k2-row-detail-item")!;
        // the row right before the details (on the phone in a virtual list, the row's item)
        const row = item.previousElementSibling;
        const chevron = row?.querySelector<HTMLElement>(".k2-row-expand");
        const next = item.nextElementSibling;
        return {
          count: regions.length,
          key: chevron?.dataset.expandKey,
          labelledBy: document.getElementById(region.getAttribute("aria-labelledby")?.split(" ")[0] ?? "") === chevron,
          controls: chevron?.getAttribute("aria-controls") === region.id,
          expanded: chevron?.getAttribute("aria-expanded"),
          role: region.getAttribute("role"),
          text: region.textContent,
          // the details stand on the text edge of the row: its first cell's words, or the phone row's title
          edge: (() => {
            const title = row?.querySelector(".k2-row-title");
            const cell = row?.querySelector("td");
            const text = title
              ? title.getBoundingClientRect().left
              : cell
                ? cell.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(cell).paddingLeft)
                : Number.NaN;
            return Math.round(region.querySelector("dt")!.getBoundingClientRect().left) === Math.round(text);
          })(),
          underRow: Math.abs(item.getBoundingClientRect().top - (row?.getBoundingClientRect().bottom ?? Number.NaN)) < 1,
          nextUnder:
            next === null || !next.matches("tr, .k2-row, .k2-virtual-item")
              ? true
              : Math.abs(next.getBoundingClientRect().top - item.getBoundingClientRect().bottom) < 1,
        };
      },
      { root },
    );

  test(`expandable Table at ${width}: opening a row keeps it and the rows above in place, its details stand under it`, async () => {
    await withPage(width, {}, async (page) => {
      await scrollTo(page, 56 * 500);
      const keys = await inView(page);
      expect(keys.length).toBeGreaterThan(3);
      const anchor = keys[3]!;
      const watched = keys.slice(0, 4);
      const before = await tops(page, watched);
      expect(await chevron(page, anchor).getAttribute("aria-expanded")).toBe("false");
      expect(await chevron(page, anchor).getAttribute("aria-controls")).toBeNull();
      await chevron(page, anchor).click();
      await settled(page);
      expect(await tops(page, watched)).toEqual(before);
      const open = await detail(page);
      expect(open).toMatchObject({
        count: 1,
        key: anchor,
        labelledBy: true,
        controls: true,
        expanded: "true",
        role: "region",
        edge: true,
        underRow: true,
        nextUnder: true,
      });
      expect(open.text).toContain("Warehouse 1");
      // the details grow: the row stays, the rows after them move down with them
      await page.evaluate((id) => window.__expandTable.places(id, 9), anchor);
      await settled(page);
      expect(await tops(page, watched)).toEqual(before);
      expect(await detail(page)).toMatchObject({ count: 1, key: anchor, underRow: true, nextUnder: true });
      await chevron(page, anchor).click();
      await settled(page);
      expect(await tops(page, watched)).toEqual(before);
      expect(await detail(page)).toEqual({ count: 0 });
      expect(await chevron(page, anchor).getAttribute("aria-expanded")).toBe("false");
      expect(await page.evaluate(() => window.__expandTable.opened)).toEqual([anchor, undefined]);
    });
  });

  test(`expandable Table at ${width}: one row is open at a time, a press on a row unfolds it, rows without details have no chevron`, async () => {
    await withPage(width, {}, async (page) => {
      await chevron(page, "a2").click();
      await settled(page);
      // a press anywhere else on a row that opens nothing else unfolds it, and the other row folds
      const row = page.locator(`${root} ${rowSelector}`).filter({ has: page.locator('.k2-row-expand[data-expand-key="a5"]') });
      const box = await row.boundingBox();
      if (!box) throw new Error("row a5 is missing");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await settled(page);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a5", underRow: true, nextUnder: true });
      expect(await chevron(page, "a2").getAttribute("aria-expanded")).toBe("false");
      // a press in the details is theirs
      await page.locator(`${root} .k2-row-detail button`).click();
      await settled(page);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a5" });
      expect(await page.evaluate(() => window.__expandTable.opened)).toEqual(["a2", "a5"]);
      expect(await chevron(page, "a9").count()).toBe(0);
      expect(await chevron(page, "a8").count()).toBe(1);
    });
  });

  test(`expandable Table at ${width}: Escape closes the details and hands the focus back to the row's chevron`, async () => {
    await withPage(width, {}, async (page) => {
      await chevron(page, "a1").focus();
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a1" });
      await page.locator(`${root} .k2-row-detail button`).focus();
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await detail(page)).toEqual({ count: 0 });
      expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.expandKey)).toBe("a1");
      // from the chevron itself as well
      await page.keyboard.press("Space");
      await settled(page);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a1" });
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await detail(page)).toEqual({ count: 0 });
      expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.expandKey)).toBe("a1");
    });
  });

  test(`expandable Table at ${width}: 10,000 rows stay bounded, also open near the end`, async () => {
    await withPage(width, {}, async (page) => {
      const first = await made(page);
      expect(first).toBeLessThan(60);
      await scrollTo(page, 10_000_000);
      // the last row has no details; the one before it opens under it, in view, and the list end follows
      expect(await chevron(page, "a9999").count()).toBe(0);
      const before = await tops(page, ["a9998"]);
      await chevron(page, "a9998").click();
      await settled(page);
      expect(await tops(page, ["a9998"])).toEqual(before);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a9998", underRow: true, nextUnder: true });
      await scrollTo(page, 10_000_000);
      const shown = await page.evaluate(
        ({ root, scroller }) => {
          const view = document.querySelector(scroller)!.getBoundingClientRect();
          const item = document.querySelector(`${root} .k2-row-detail`)!.closest("tr, .k2-row-detail-item")!.getBoundingClientRect();
          return item.top >= view.top && item.bottom <= view.bottom + 1;
        },
        { root, scroller },
      );
      expect(shown).toBe(true);
      expect(await made(page)).toBeLessThan(60);
    });
  });

  test(`expandable Table at ${width}: in a row that opens a page the chevron unfolds and does not follow the link`, async () => {
    await withPage(width, { linked: true }, async (page) => {
      await chevron(page, "a3").click();
      await settled(page);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a3" });
      expect(await page.evaluate(() => location.hash)).toBe("");
      await chevron(page, "a3").click();
      await settled(page);
      expect(await detail(page)).toEqual({ count: 0 });
      // a press elsewhere on the row still opens its page
      const row = page.locator(`${root} ${rowSelector}`).filter({ has: page.locator('.k2-row-expand[data-expand-key="a3"]') });
      const box = await row.boundingBox();
      if (!box) throw new Error("row a3 is missing");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForFunction(() => location.hash === "#a3");
      expect(await detail(page)).toEqual({ count: 0 });
    });
  });
  for (const virtual of [false, true])
    test(`expandable Table at ${width} with paging${virtual ? " and virtual" : ""}: the open row stays open while pages load, and opens at the end`, async () => {
      await withPage(width, { paging: true, virtual }, async (page) => {
        const watched = ["a0", "a1", "a2", "a3"];
        const before = await tops(page, watched);
        await chevron(page, "a3").click();
        await settled(page);
        expect(await tops(page, watched)).toEqual(before);
        expect(await detail(page)).toMatchObject({ count: 1, key: "a3", underRow: true, nextUnder: true, edge: true });
        // the pages load as the end comes near; the details of the first page stay open
        for (let turn = 0; turn < 40 && (await chevron(page, "a198").count()) === 0; turn++) await scrollTo(page, 10_000_000);
        expect(await chevron(page, "a198").count()).toBe(1);
        expect(await page.evaluate(() => window.__expandTable.loads())).toBe(3);
        expect(await made(page)).toBeLessThan(60);
        expect(await page.evaluate(() => window.__expandTable.opened)).toEqual(["a3"]);
        await scrollTo(page, 0);
        expect(await detail(page)).toMatchObject({ count: 1, key: "a3", underRow: true, nextUnder: true });
        // the row before the last one opens under it at the end of the last page
        await scrollTo(page, 10_000_000);
        const end = await tops(page, ["a198"]);
        await chevron(page, "a198").click();
        await settled(page);
        expect(await tops(page, ["a198"])).toEqual(end);
        expect(await detail(page)).toMatchObject({ count: 1, key: "a198", underRow: true, nextUnder: true });
        await scrollTo(page, 10_000_000);
        const shown = await page.evaluate(
          ({ root, scroller }) => {
            const view = document.querySelector(scroller)!.getBoundingClientRect();
            const item = document.querySelector(`${root} .k2-row-detail`)!.closest("tr, .k2-row-detail-item")!.getBoundingClientRect();
            return item.top >= view.top && item.bottom <= view.bottom + 1;
          },
          { root, scroller },
        );
        expect(shown).toBe(true);
      });
    });

  /** The key of the focused chevron. */
  const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.expandKey);
  const endRows = ["a9993", "a9994", "a9995", "a9996", "a9997", "a9998"];

  test(`expandable Table at ${width}: details that close or shrink at the list end leave every row where it was`, async () => {
    await withPage(width, {}, async (page) => {
      await scrollTo(page, 10_000_000);
      await chevron(page, "a9998").click();
      await settled(page);
      await page.evaluate(() => window.__expandTable.places("a9998", 9));
      await settled(page);
      await scrollTo(page, 10_000_000);
      // shrinking at the end
      let before = await tops(page, endRows);
      await page.evaluate(() => window.__expandTable.places("a9998", 2));
      await settled(page);
      expect(await tops(page, endRows)).toEqual(before);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a9998", underRow: true, nextUnder: true });
      // closing at the end
      await scrollTo(page, 10_000_000);
      before = await tops(page, endRows);
      await chevron(page, "a9998").click();
      await settled(page);
      expect(await tops(page, endRows)).toEqual(before);
      expect(await detail(page)).toEqual({ count: 0 });
      // the room that held the place goes as the person scrolls up, and the end comes back without it
      const top = await page.locator(scroller).evaluate((element) => element.scrollTop);
      await scrollTo(page, top - 1200);
      expect(await page.locator(".k2-table-room").count()).toBe(0);
      await scrollTo(page, 10_000_000);
      const last = await page.evaluate(
        ({ root, scroller }) => {
          const view = document.querySelector(scroller)!.getBoundingClientRect();
          const rows = document.querySelectorAll(`${root} .k2-row-expand`);
          const row = rows[rows.length - 1]!.closest("tr, .k2-row")!.getBoundingClientRect();
          return view.bottom - row.bottom;
        },
        { root, scroller },
      );
      // only the last row (without details) stands under the last chevron's row
      expect(last).toBeLessThan(80);
    });
  });

  // A short table does not overflow its pane when the details open; they grow, the pane begins to scroll, and they
  // shrink again at its end.
  test(`expandable Table at ${width}: in a short table, details that grow and shrink at the end leave every row where it was`, async () => {
    await withPage(width, { rows: 3 }, async (page) => {
      const rows = ["a0", "a1", "a2"];
      await chevron(page, "a2").click();
      await settled(page);
      await page.evaluate(() => window.__expandTable.places("a2", 200));
      await settled(page);
      await scrollTo(page, 10_000_000);
      expect(await page.locator(scroller).evaluate((element) => element.scrollTop)).toBeGreaterThan(1000);
      const before = await tops(page, rows);
      await page.evaluate(() => window.__expandTable.places("a2", 2));
      await settled(page);
      expect(await tops(page, rows)).toEqual(before);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a2", underRow: true });
    });
  });

  test(`expandable Table at ${width}: a chevron and its details are named by the row's rendered name, also when it is markup`, async () => {
    await withPage(width, { jsx: true }, async (page) => {
      const button = page.getByRole("button", { name: "Details of Article 5", exact: true });
      expect(await button.count()).toBe(1);
      await button.click();
      await settled(page);
      expect(await page.getByRole("region", { name: "Details of Article 5", exact: true }).count()).toBe(1);
      expect(await page.getByRole("button", { name: "Details of Article 6", exact: true }).count()).toBe(1);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a5", labelledBy: true, controls: true });
    });
  });

  test(`expandable Table at ${width}: Escape deep in tall details hands the focus to the row's chevron`, async () => {
    await withPage(width, {}, async (page) => {
      await chevron(page, "a5").click();
      await settled(page);
      await page.evaluate(() => window.__expandTable.places("a5", 200));
      await settled(page);
      // the last control of the details, far below the row
      await page.locator(`${root} .k2-row-detail button`).focus();
      await settled(page);
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await detail(page)).toEqual({ count: 0 });
      expect(await focused(page)).toBe("a5");
      await chevron(page, "a5").waitFor({ state: "visible" });
    });
  });

  // A row that goes hands its focus on by the rule for rows that go (the same deed of the next row); a row that stays
  // keeps it.
  test(`expandable Table at ${width}: when the open row stays without details, the focus in them goes to the row`, async () => {
    await withPage(width, {}, async (page) => {
      await chevron(page, "a6").click();
      await settled(page);
      await page.locator(`${root} .k2-row-detail button`).focus();
      await page.evaluate(() => window.__expandTable.hide("a6"));
      await settled(page);
      expect(await detail(page)).toEqual({ count: 0 });
      expect(await chevron(page, "a6").count()).toBe(0);
      expect(
        await page.evaluate((root) => {
          const active = document.activeElement;
          const row = active?.closest(`${root} tr, ${root} .k2-row`);
          return { onRow: active === row || active?.matches(".k2-row-open"), name: row?.textContent?.includes("Article 6") };
        }, root),
      ).toEqual({ onRow: true, name: true });
    });
  });

  // The window keeps the focused details but not their row once both are far out of view: the row is brought back
  // into the window for the focus.
  for (const change of ["hide", "unexpand"] as const)
    test(`expandable Table at ${width}: when the open row, far out of view, loses its details (${change}), the focus goes to it`, async () => {
      await withPage(width, {}, async (page) => {
        await chevron(page, "a5").click();
        await settled(page);
        await page.locator(`${root} .k2-row-detail button`).focus();
        await scrollTo(page, 200_000);
        // the focused details stay made, their row does not
        expect(await page.locator(`${root} .k2-row-detail`).count()).toBe(1);
        expect(await chevron(page, "a5").count()).toBe(0);
        await page.evaluate((change) => (change === "hide" ? window.__expandTable.hide("a5") : window.__expandTable.unexpand()), change);
        await settled(page);
        expect(await page.locator(`${root} .k2-row-detail`).count()).toBe(0);
        expect(
          await page.evaluate((root) => {
            const active = document.activeElement;
            const row = active?.closest(`${root} tr, ${root} .k2-row`);
            return {
              onRow: active === row || active?.matches(".k2-row-open"),
              name: row?.querySelector(".k2-row-title, td .k2-cell-line")?.textContent,
            };
          }, root),
        ).toEqual({ onRow: true, name: "Article 5" });
      });
    });

  // A row that leaves the table takes its details with it: their focus follows the shared rule of rows that go
  // (`keepRowFocus`), to the next row.
  test(`expandable Table at ${width}: when the open row leaves the table, the focus in its details goes to the next row`, async () => {
    await withPage(width, {}, async (page) => {
      await chevron(page, "a5").click();
      await settled(page);
      await page.locator(`${root} .k2-row-detail button`).focus();
      await page.evaluate(() => window.__expandTable.remove("a5"));
      await settled(page);
      expect(await page.locator(`${root} .k2-row-detail`).count()).toBe(0);
      expect(
        await page.evaluate((root) => {
          const active = document.activeElement;
          const row = active?.closest(`${root} tr, ${root} .k2-row`);
          return row?.querySelector(".k2-row-title, td .k2-cell-line")?.textContent;
        }, root),
      ).toBe("Article 6");
    });
  });

  test(`expandable Table at ${width}: when the table loses expand, the focus in the details goes to their row`, async () => {
    await withPage(width, {}, async (page) => {
      await chevron(page, "a6").click();
      await settled(page);
      await page.locator(`${root} .k2-row-detail button`).focus();
      await page.evaluate(() => window.__expandTable.unexpand());
      await settled(page);
      expect(await detail(page)).toEqual({ count: 0 });
      expect(await page.locator(`${root} .k2-row-expand`).count()).toBe(0);
      expect(
        await page.evaluate((root) => {
          const active = document.activeElement;
          const row = active?.closest(`${root} tr, ${root} .k2-row`);
          return { onRow: active === row || active?.matches(".k2-row-open"), name: row?.textContent?.includes("Article 6") };
        }, root),
      ).toEqual({ onRow: true, name: true });
    });
  });

  // A new object for the open row makes its details again; a focus in them goes to the row's chevron, never to a
  // control of the new details that only looks like the old one.
  test(`expandable Table at ${width}: after a refetch the focus that was in the details goes to the row's chevron`, async () => {
    await withPage(width, { removes: true }, async (page) => {
      await chevron(page, "a5").click();
      await settled(page);
      // the third of three buttons of one name
      await page.locator(`${root} .k2-row-detail button`).nth(2).focus();
      await page.evaluate(() => window.__expandTable.refetch());
      await settled(page);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a5" });
      expect(await focused(page)).toBe("a5");
    });
  });

  test(`expandable Table at ${width}: after a refetch that disables the focused control, the focus goes to the row's chevron`, async () => {
    await withPage(width, {}, async (page) => {
      await chevron(page, "a5").click();
      await settled(page);
      await page.locator(`${root} .k2-row-detail button`).focus();
      await page.evaluate(() => window.__expandTable.lock());
      await settled(page);
      expect(await page.locator(`${root} .k2-row-detail button`).isDisabled()).toBe(true);
      expect(await focused(page)).toBe("a5");
    });
  });

  // `tree` turns `expand` off and makes the rows again with the same keys: the focus goes to the new row of that key.
  test(`expandable Table at ${width}: when the table becomes a tree, the focus in the details goes to the row of the same key`, async () => {
    await withPage(width, {}, async (page) => {
      await chevron(page, "a5").click();
      await settled(page);
      await page.locator(`${root} .k2-row-detail button`).focus();
      await page.evaluate(() => window.__expandTable.treeify());
      await settled(page);
      expect(await page.locator(`${root} .k2-row-detail`).count()).toBe(0);
      expect(
        await page.evaluate((root) => {
          const active = document.activeElement;
          const row = active?.closest(`${root} tr, ${root} .k2-row`);
          // the row's name, in its first cell (a tree row's own line) or its phone title
          const name = row?.querySelector(".k2-row-title, td .k2-cell-line")?.textContent;
          return { onRow: active === row || active?.matches(".k2-row-open"), name };
        }, root),
      ).toEqual({ onRow: true, name: "Article 5" });
    });
  });

  // The window counts its spare rows in entries, so the row right before details in view is always made, and the
  // details' name (on that row) stays.
  test(`expandable Table at ${width}: tall details keep their name while their row is far out of view`, async () => {
    await withPage(width, {}, async (page) => {
      await chevron(page, "a5").click();
      await settled(page);
      await page.evaluate(() => window.__expandTable.places("a5", 200));
      await settled(page);
      // the end of the details in view, their row far above
      const box = await page.locator(`${root} .k2-row-detail`).evaluate((region) => region.getBoundingClientRect());
      const at = await page.locator(scroller).evaluate((element) => element.scrollTop);
      expect(box.height).toBeGreaterThan(3000);
      await scrollTo(page, at + box.bottom - 400);
      expect(await page.getByRole("region", { name: "Details of Article 5", exact: true }).count()).toBe(1);
      expect(await chevron(page, "a5").count()).toBe(1);
    });
  });

  test(`expandable Table at ${width}: a press that ends a selection of the row's words, or that was taken, unfolds nothing`, async () => {
    await withPage(width, {}, async (page) => {
      const row = page.locator(`${root} ${rowSelector}`).filter({ has: page.locator('.k2-row-expand[data-expand-key="a4"]') });
      const box = await row.boundingBox();
      if (!box) throw new Error("row a4 is missing");
      // the person drags across the row's name: the words are chosen, the row stays closed
      const name = row.getByText("Article 4", { exact: true });
      const words = await name.boundingBox();
      if (!words) throw new Error("the name of row a4 is missing");
      await page.mouse.move(words.x + 1, words.y + words.height / 2);
      await page.mouse.down();
      await page.mouse.move(words.x + words.width - 1, words.y + words.height / 2, { steps: 5 });
      await page.mouse.up();
      await settled(page);
      expect(await page.evaluate(() => getSelection()?.toString())).toContain("Article");
      expect(await detail(page)).toEqual({ count: 0 });
      // a press that something else took
      await page.evaluate(() => getSelection()?.removeAllRanges());
      await row.evaluate((element) => element.addEventListener("click", (event) => event.preventDefault(), { capture: true, once: true }));
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await settled(page);
      expect(await detail(page)).toEqual({ count: 0 });
      // a plain press unfolds it
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await settled(page);
      expect(await detail(page)).toMatchObject({ count: 1, key: "a4" });
      expect(await page.evaluate(() => window.__expandTable.opened)).toEqual(["a4"]);
    });
  });
}

// A table that is neither virtual nor paged, in a page the document scrolls: the room at the end follows the
// document's scrolls, which the window hears, not the document's element.
test("expandable Table in a page the document scrolls: details that close or shrink at the end leave every row where it was", async () => {
  await withPage(1440, { plain: true }, async (page) => {
    const rows = ["a43", "a44", "a45", "a46", "a47", "a48"];
    const end = async () => {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await settled(page);
    };
    const tops = () =>
      page.evaluate(
        (ids) =>
          ids.map((id) => {
            const row = document.querySelector(`tbody .k2-row-expand[data-expand-key="${id}"]`)?.closest("tr");
            return row ? Math.round(row.getBoundingClientRect().top * 10) / 10 : null;
          }),
        rows,
      );
    await end();
    await page.locator('tbody .k2-row-expand[data-expand-key="a48"]').click();
    await settled(page);
    await page.evaluate(() => window.__expandTable.places("a48", 9));
    await settled(page);
    await end();
    let before = await tops();
    await page.evaluate(() => window.__expandTable.places("a48", 2));
    await settled(page);
    expect(await tops()).toEqual(before);
    await end();
    before = await tops();
    await page.locator('tbody .k2-row-expand[data-expand-key="a48"]').click();
    await settled(page);
    expect(await tops()).toEqual(before);
    expect(await page.locator(".k2-row-detail").count()).toBe(0);
    // the room goes as the document scrolls up
    await page.evaluate(() => window.scrollBy(0, -1200));
    await settled(page);
    expect(await page.locator(".k2-table-room").count()).toBe(0);
  });
});
