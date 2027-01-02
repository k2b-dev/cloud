import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { SearchAboveScene } from "../../test/v2-search-above.fixture";
import { foldScript } from "./fold-prepaint";

// The search of a list stands right above its table and scrolls away with the tiles while it is empty. With a word or a
// filter in it, or while somebody uses it, it stays in view. No row moves when it begins or ends to stay, and it never
// moves while somebody types in it. The list holds 5,000 orders and draws only the rows in view.

const css = await Bun.file(join(import.meta.dir, "v2.css")).text();
const root = mkdtempSync(join(tmpdir(), "search-above-"));
let browser: Browser;
let bundle: string;
let render: typeof import("../../test/v2-search-above.server").render;

beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-search-above.server.tsx", "ssr"));
  ({ render } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-search-above.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const html = (scene: SearchAboveScene, hydrated = true) => {
  const server = render(scene);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${server.script}<style>${css}html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}.app-heads{height:30px}@media(max-width:599px){.app-heads{display:none}}</style><script>${foldScript}</script></head><body class="k2-ui"><div id="root">${server.html}</div>${hydrated ? `<script>window.__searchAboveScene=${JSON.stringify(scene)}</script><script>${bundle.replaceAll("</script", "<\\/script")}</script>` : ""}</body></html>`;
};

const withPage = async (scene: SearchAboveScene, width: number, run: (page: Page) => Promise<void>, zoom = 1) => {
  const page = await browser.newPage({
    viewport: { width: width / zoom, height: 800 / zoom },
    deviceScaleFactor: zoom,
    hasTouch: width < 1024,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  await page.route("https://search.test/**", (route) => {
    const url = new URL(route.request().url());
    const body = url.pathname === "/orders" ? html({ ...scene, address: url.pathname + url.search }) : "<!doctype html><h1>One order</h1>";
    return route.fulfill({ contentType: "text/html; charset=utf-8", body });
  });
  try {
    await page.goto(`https://search.test${scene.address}`);
    await ready(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const ready = async (page: Page) => {
  await page.locator("#root[data-hydrated]").waitFor();
  await settled(page);
};

/** What a person sees of the list: the place of its parts, and the first ten rows that nothing covers. */
const look = (page: Page) =>
  page.evaluate(() => {
    const scroll = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
    const view = scroll.getBoundingClientRect();
    const place = (selector: string) => {
      const part = [...scroll.querySelectorAll(selector)].find((element) => element.getClientRects().length > 0);
      if (!part) return undefined;
      const box = part.getBoundingClientRect();
      return { top: Math.round(box.top - view.top), bottom: Math.round(box.bottom - view.top) };
    };
    const bar = place(":scope > .k2-filters")!;
    const heads = place("thead");
    const rows = [...scroll.querySelectorAll<HTMLElement>("[data-virtual-index]")]
      .map((row) => ({ row, box: row.getBoundingClientRect(), name: /A-\d{4}/.exec(row.textContent ?? "")?.[0] }))
      .filter(({ box, name }) => name && box.height > 0)
      // a row that something covers at its upper edge is not in view: the search, the headings, the head of its group
      .filter(({ row, box }) => row.contains(document.elementFromPoint(box.left + 40, box.top + 3)))
      .map(({ box, name }) => ({ name: name!, top: Math.round(box.top - view.top), bottom: Math.round(box.bottom - view.top) }));
    return {
      offset: Math.round(scroll.scrollTop),
      held: scroll.dataset.filters === "held",
      tiles: place(".k2-pending-tile"),
      bar,
      search: (place(".k2-fbar-search input") ?? bar).top,
      /** The bar stands in view, at the top of the column or on its own place. */
      searchInView: bar.top >= 0 && bar.bottom > 20 && bar.top < view.height,
      heads,
      rows: rows.slice(0, 10),
    };
  });
type Look = Awaited<ReturnType<typeof look>>;

/** The rows right under what stays above them: no row hides there, and no gap opens. */
const expectRowsUnderHeads = (seen: Look, group = 0) => {
  const top = seen.held && seen.bar.top === 0 ? seen.bar.bottom : 0;
  if (seen.heads) expect(seen.heads.top).toBe(top);
  const free = (seen.heads?.bottom ?? top) + group;
  const first = seen.rows[0]!;
  expect(first.top).toBeGreaterThanOrEqual(free - 4);
  expect(first.top - free).toBeLessThan(first.bottom - first.top);
};
/** The same rows on the same pixels, as far as both pictures show them. */
const expectSameRows = (before: Look, after: Look) => {
  const kept = after.rows.filter((row) => before.rows.some((other) => other.name === row.name));
  expect(kept.length).toBeGreaterThan(5);
  for (const row of kept) {
    const was = before.rows.find((other) => other.name === row.name)!.top;
    expect(Math.abs(row.top - was), `${row.name} moved from ${was} to ${row.top}`).toBeLessThanOrEqual(1);
  }
};

const wheel = async (page: Page, by: number) => {
  const { width, height } = page.viewportSize()!;
  await page.mouse.move(width / 2, height - 60);
  await settled(page);
  const before = (await look(page)).offset;
  await page.mouse.wheel(0, by);
  // WebKit rolls on over many frames after one turn of the wheel: the list has to move, and then to stand for ten frames
  await page.evaluate(
    (from) =>
      new Promise<void>((done) => {
        const scroll = document.querySelector(".k2-pane > .k2-scroll")!;
        let last = scroll.scrollTop;
        let still = 0;
        const frame = () => {
          const at = scroll.scrollTop;
          still = at === last && Math.round(at) !== from ? still + 1 : 0;
          last = at;
          if (still >= 10) done();
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
    before,
  );
  await settled(page);
};
const press = async (page: Page, name: string | RegExp, how: "mouse" | "finger" | "keyboard" = "mouse") => {
  const button = page.locator(".k2-filters").getByRole("button", { name }).first();
  if (how === "finger") await button.tap();
  else if (how === "keyboard") {
    await button.focus();
    await page.keyboard.press("Enter");
  } else await button.click();
  await settled(page);
};
const leave = async (page: Page) => {
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await settled(page);
};
const set = async (page: Page, key: "year" | "owner" | "status", value?: string) => {
  await page.evaluate(([name, next]) => window.__searchAbove.set(name, next), [key, value] as const);
  await settled(page);
};
const search = (page: Page) => page.getByRole("searchbox", { name: "Search orders" });

for (const width of [1440, 390]) {
  const wide = width === 1440;

  test(`${width}: tiles, search and headings stand in this order, and the empty search scrolls away with the tiles`, async () => {
    await withPage({ address: "/orders", tiles: 3 }, width, async (page) => {
      const top = await look(page);
      expect(top.held).toBe(false);
      expect(top.tiles!.top).toBeGreaterThanOrEqual(0);
      expect(top.bar.top).toBeGreaterThanOrEqual(top.tiles!.bottom);
      expect(wide ? top.heads!.top : top.rows[0]!.top).toBeGreaterThanOrEqual(top.bar.bottom);
      for (const by of [700, 900, 40000, 90000]) {
        await wheel(page, by);
        const seen = await look(page);
        expect(seen.held).toBe(false);
        expect(seen.bar.bottom).toBeLessThanOrEqual(0);
        expectRowsUnderHeads(seen);
      }
      await wheel(page, -200000);
      expect(await look(page)).toEqual(top);
    });
  }, 30_000);

  test(`${width}: a word or a filter in the address keeps the search in view from the first picture on`, async () => {
    for (const [address, preset, held] of [
      ["/orders", false, false],
      ["/orders?q=1", false, true],
      ["/orders?owner=mira", false, true],
      ["/orders?year=2026&owner=mira", true, true],
      // the preset of the page, as a person finds it, is no filter of theirs
      ["/orders", true, false],
    ] as const) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      try {
        await page.setContent(html({ address, preset, tiles: 2 }, false));
        await settled(page);
        expect((await look(page)).held, `${address} ${preset}`).toBe(held);
      } finally {
        await page.close();
      }
    }
  }, 30_000);

  test(`${width}: with a filter the search stays and the rows scroll under it and the headings`, async () => {
    await withPage({ address: "/orders?owner=mira&year=2026&place=north", tiles: 3 }, width, async (page) => {
      for (const by of [700, 900, 40000, 90000]) {
        await wheel(page, by);
        const seen = await look(page);
        expect(seen).toMatchObject({ held: true, searchInView: true });
        expect(seen.bar.top).toBe(0);
        expectRowsUnderHeads(seen);
      }
      // a row far away comes whole into view, and the keys lead through the rows without hiding one
      for (const number of ["A-3000", "A-0400"]) {
        expect(await page.evaluate((row) => window.__searchAbove.reveal(row), number)).toBe(true);
        await settled(page);
        expect((await look(page)).rows.map((row) => row.name)).toContain(number);
      }
      for (let step = 0; step < 12; step++) await page.keyboard.press("Shift+Tab");
      await settled(page);
      const covered = await page.evaluate(() => {
        const link = document.activeElement!;
        const box = link.getBoundingClientRect();
        if (!link.closest("[data-virtual-index]")) return "no row has the focus";
        return [box.top + 1, box.bottom - 1].some((y) => !link.contains(document.elementFromPoint(box.left + 4, y)));
      });
      expect(covered).toBe(false);
    });
  }, 30_000);

  for (const list of ["table", "table-groups", "rows", "groups"] as const)
    test(`${width}, ${list}: the arrow keys and a list that opens at a row bring no row under the search`, async () => {
      /** The order at the upper edge of a row that something covers there. */
      const covered = (page: Page, number?: string) =>
        page.evaluate((number) => {
          const rows = [...document.querySelectorAll<HTMLElement>("[data-virtual-index]:not([data-group])")];
          const row = number
            ? rows.find((row) => row.getClientRects().length > 0 && row.textContent?.includes(number))
            : document.activeElement?.closest<HTMLElement>("[data-virtual-index]");
          if (!row) return `no row ${number ?? "has the focus"}`;
          const box = row.getBoundingClientRect();
          return row.contains(document.elementFromPoint(box.left + 40, box.top + 2)) ? undefined : row.textContent;
        }, number);
      await withPage({ address: "/orders?owner=mira&year=2026&place=north", tiles: 1, list }, width, async (page) => {
        await page.locator("[data-virtual-index] a").filter({ visible: true }).first().focus();
        for (let step = 0; step < 30; step++) await page.keyboard.press("ArrowDown");
        const hidden: unknown[] = [];
        for (let step = 0; step < 24; step++) {
          await page.keyboard.press("ArrowUp");
          await settled(page);
          const row = await covered(page);
          if (row) hidden.push(row);
        }
        expect(hidden).toEqual([]);
      });
      await withPage({ address: "/orders?owner=mira", tiles: 1, list, initialKey: "A-0300" }, width, async (page) => {
        expect(await covered(page, "A-0300")).toBeUndefined();
        // right under what stays above it, not somewhere further down
        const seen = await look(page);
        expect(seen.rows[0]!.name).toBe("A-0300");
      });
    }, 30_000);

  test(`${width}: the Tab key brings back the head of a group with its first row under it, not behind the search`, async () => {
    await withPage({ address: "/orders?owner=mira", list: "table-groups", perGroup: 3 }, width, async (page) => {
      await wheel(page, 1500);
      // the last head that a later one covers; a key was the last thing pressed, as with the Tab key
      await page.keyboard.press("Shift");
      await settled(page);
      const group = await page.evaluate(() => {
        const toggles = [...document.querySelectorAll<HTMLElement>("[data-group] .k2-group-toggle")].filter(
          (toggle) => toggle.getClientRects().length > 0,
        );
        const covered = toggles.filter((toggle) => {
          const box = toggle.getBoundingClientRect();
          return !toggle.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        });
        const toggle = covered.filter((each) => each.getBoundingClientRect().top < innerHeight / 2).at(-1);
        toggle?.focus();
        return toggle?.textContent;
      });
      expect(group).toStartWith("Group ");
      await settled(page);
      const seen = await page.evaluate(() => {
        const toggle = document.activeElement!;
        const free = (element: Element) => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(box.left + 40, box.top + 3));
        };
        const head = toggle.closest<HTMLElement>("[data-group]")!;
        const next = head.parentElement!.querySelector(`[data-virtual-index="${Number(head.dataset.virtualIndex) + 1}"]`);
        return { head: free(head), row: next ? free(next) : "no row" };
      });
      expect(seen).toEqual({ head: true, row: true });
    });
  }, 30_000);

  test(`${width}: the heads of groups stand under the search that stays`, async () => {
    await withPage({ address: "/orders?owner=mira", tiles: 2, list: "groups" }, width, async (page) => {
      await wheel(page, 9000);
      const seen = await look(page);
      const group = await page.evaluate(() => {
        const view = document.querySelector(".k2-pane > .k2-scroll")!.getBoundingClientRect().top;
        return [...document.querySelectorAll("[data-group]")].map((head) => Math.round(head.getBoundingClientRect().top - view));
      });
      expect(group).toContain(seen.bar.bottom);
      expectRowsUnderHeads(seen, 44);
      expect(await page.evaluate(() => window.__searchAbove.reveal("A-0150"))).toBe(true);
      await settled(page);
      expect((await look(page)).rows.map((row) => row.name)).toContain("A-0150");
    });
  }, 30_000);

  test(`${width}: the headings of a table in a section, and of one that an application draws, stay under the search`, async () => {
    for (const list of ["section", "drawing"] as const)
      for (const address of ["/orders", "/orders?owner=mira"])
        await withPage({ address, tiles: 1, list }, width, async (page) => {
          await wheel(page, 900);
          const heads = await page.evaluate(() => {
            const view = document.querySelector(".k2-pane > .k2-scroll")!.getBoundingClientRect().top;
            const all = [...document.querySelectorAll(".k2-sec thead, #drawing th")];
            return Math.round(all.find((head) => head.getClientRects().length > 0)!.getBoundingClientRect().top - view);
          });
          const seen = await look(page);
          expect(heads, `${list} ${address}`).toBe(seen.searchInView ? seen.bar.bottom : 0);
        });
  }, 30_000);

  test(`${width}: the heads of groups and a revealed row stand below the headings that an application draws`, async () => {
    for (const zoom of wide ? [1, 2] : [1])
      for (const address of ["/orders", "/orders?owner=mira"])
        await withPage(
          { address, tiles: 2, list: "heads" },
          width,
          async (page) => {
            /** Where the headings stand, where the head of the group in view stands, and whether the focused row hides. */
            const places = () =>
              page.evaluate(() => {
                const scroll = document.querySelector(".k2-pane > .k2-scroll")!;
                const view = scroll.getBoundingClientRect().top;
                const heads = document.querySelector(".k2-virtual-head")!.getBoundingClientRect();
                const bar = scroll.querySelector(":scope > .k2-filters")!.getBoundingClientRect();
                const groups = [...scroll.querySelectorAll(".k2-virtual-item[data-group]")].map((head) => head.getBoundingClientRect());
                const row = document.activeElement?.closest("[data-virtual-index]")?.getBoundingClientRect();
                return {
                  heads: Math.round(heads.top - view),
                  height: heads.height,
                  under: Math.max(0, Math.round(bar.bottom - view)),
                  group: Math.round(Math.min(...groups.map((group) => group.top)) - heads.bottom),
                  row: row && Math.round(row.top - heads.bottom),
                  focus: document.activeElement?.outerHTML.slice(0, 120),
                };
              });
            const stand = async (what: string) => {
              const seen = await places();
              expect(seen.heads, what).toBe(seen.under);
              expect(seen.group, what).toBe(0);
              return seen;
            };
            await wheel(page, 9000);
            expect((await stand("scrolled")).height).toBe(wide ? 30 : 0);
            // a jump, the arrows and the Tab key: the row stands below the headings and the head of its group
            for (const number of ["A-3000", "A-0950"]) {
              expect(await page.evaluate((row) => window.__searchAbove.reveal(row), number)).toBe(true);
              await settled(page);
              const seen = await stand(number);
              expect(seen.row ?? "no row", `${number}, the focus is on ${seen.focus}`).toBeGreaterThanOrEqual(44);
            }
            for (const key of ["ArrowUp", "Shift+Tab"]) {
              // The list draws six rows ahead. The Tab key goes to what is drawn, so the list follows before it runs out of them;
              // typed faster than the page draws, it would leave the list for the page's tabs.
              for (let step = 1; step <= 30; step++) {
                await page.keyboard.press(key);
                if (key === "Shift+Tab" && step % 3 === 0) await settled(page);
              }
              await settled(page);
              const seen = await stand(key);
              expect(seen.row ?? "no row", `${key}, the focus is on ${seen.focus}`).toBeGreaterThanOrEqual(44);
            }
            // the search begins and ends to stay, and the headings take another height
            await page.keyboard.press("/");
            await settled(page);
            await stand("with the search in use");
            await page.addStyleTag({ content: ".app-heads { height: 52px !important; }" });
            await settled(page);
            expect((await stand("higher headings")).height).toBe(wide ? 52 : 0);
          },
          zoom,
        );
  }, 60_000);

  test(`${width}: after a reload further down no head of a group stands under the headings, from the first picture on`, async () => {
    for (const address of ["/orders", "/orders?owner=mira"])
      await withPage({ address, tiles: 2, list: "heads" }, width, async (page) => {
        await wheel(page, 9000);
        const before = await look(page);
        // every frame from the first one says how far the head of the group in view stands from the headings
        await page.addInitScript(() => {
          const seen = new Set<number>();
          Object.assign(window, { groupsFromHeads: seen });
          const frame = () => {
            const scroll = document.querySelector(".k2-pane > .k2-scroll");
            const heads = document.querySelector(".k2-virtual-head");
            const groups = [...document.querySelectorAll(".k2-virtual-item[data-group]")];
            if (scroll && heads && groups.length > 0 && scroll.scrollTop > 2000)
              seen.add(
                Math.round(Math.min(...groups.map((group) => group.getBoundingClientRect().top)) - heads.getBoundingClientRect().bottom),
              );
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        });
        await page.reload();
        await ready(page);
        expect(await look(page)).toEqual(before);
        expect(await page.evaluate(() => [...Reflect.get(window, "groupsFromHeads")])).toEqual([0]);
      });
  }, 30_000);

  test(`${width}: a filter that takes rows away further down keeps the place, and so does its removal`, async () => {
    await withPage({ address: "/orders", tiles: 3 }, width, async (page) => {
      await wheel(page, 30000);
      const first = async () => Number((await look(page)).rows[0]!.name.slice(2));
      const before = await first();
      expect(before).toBeGreaterThan(400);
      await set(page, "status", "open");
      const filtered = await first();
      expect(filtered % 2).toBe(1);
      // the search now covers up to three rows, and with every second order gone each row counts for two
      expect(Math.abs(filtered - before)).toBeLessThanOrEqual(8);
      await press(page, /Remove.*Status/);
      expect(Math.abs((await first()) - filtered)).toBeLessThanOrEqual(8);
    });
  }, 30_000);

  test(`${width}: a filter set in the middle of the list, and its removal, move no row`, async () => {
    for (const how of ["mouse", "keyboard", ...(wide ? [] : ["finger"])] as ("mouse" | "keyboard" | "finger")[])
      await withPage({ address: "/orders", tiles: 3, placePerQuery: how === "keyboard" }, width, async (page) => {
        await wheel(page, 6000);
        const before = await look(page);
        expect(before.searchInView).toBe(false);
        // from elsewhere, as a tile, a heading or Back does it
        await set(page, "owner", "mira");
        const on = await look(page);
        expect(on).toMatchObject({ held: true, searchInView: true, bar: { top: 0 } });
        expectSameRows(before, on);
        expectRowsUnderHeads(on);
        await wheel(page, 300);
        const filtered = await look(page);
        await press(page, /Remove.*Person responsible/, how);
        const off = await look(page);
        expectSameRows(filtered, off);
        // the search does not leave under the pointer, the finger or the focus that took the filter away
        expect(off).toMatchObject({ searchInView: true, search: filtered.search });
        await leave(page);
        const left = await look(page);
        expect(left).toMatchObject({ searchInView: true, search: filtered.search });
        expectSameRows(off, left);
        await wheel(page, 300);
        const gone = await look(page);
        expect(gone).toMatchObject({ held: false, searchInView: false });
        expectRowsUnderHeads(gone);
      });
  }, 60_000);

  test(`${width}: "/" shows the search over the rows, and it stays while it or a menu is in use`, async () => {
    await withPage({ address: "/orders", tiles: 3 }, width, async (page) => {
      await wheel(page, 6000);
      const before = await look(page);
      await page.keyboard.press("/");
      await settled(page);
      const focused = await look(page);
      expect(await search(page).evaluate((input) => input === document.activeElement)).toBe(true);
      expect(focused).toMatchObject({ offset: before.offset, held: true, searchInView: true });
      expectSameRows(before, focused);
      await wheel(page, 500);
      const scrolled = await look(page);
      expect(scrolled).toMatchObject({ searchInView: true, search: focused.search });
      // the menu of the filters, or their sheet on the phone, is drawn outside the bar
      await press(page, /Filter/);
      const open = await look(page);
      expect(open).toMatchObject({ searchInView: true, search: focused.search });
      await page.keyboard.press("Escape");
      await settled(page);
      await leave(page);
      const closed = await look(page);
      expect(closed).toMatchObject({ searchInView: true, search: focused.search });
      expectSameRows(scrolled, closed);
      await wheel(page, 500);
      expect(await look(page)).toMatchObject({ held: false, searchInView: false });
    });
  }, 30_000);

  test(`${width}: the search keeps its place while a person types and while tiles come, change and go`, async () => {
    for (const tiles of [0, 3])
      await withPage({ address: "/orders", tiles, placePerQuery: tiles > 0 }, width, async (page) => {
        const start = await look(page);
        await search(page).click();
        const still = async (what: string) => {
          await settled(page);
          expect((await look(page)).search, what).toBe(start.search);
        };
        const change = (count: number) => page.evaluate((next) => window.__searchAbove.tiles(next), count);
        await still("with the focus");
        await page.keyboard.type("A-1");
        await still("with a word");
        for (const count of [4, 1, 0, 2]) {
          await change(count);
          await still(`${count} tiles with a word`);
        }
        await page.evaluate(() => window.__searchAbove.problem(true));
        await still("a notice");
        await page.keyboard.type("zz");
        await still("no order matches");
        for (let sign = 0; sign < 5; sign++) await page.keyboard.press("Backspace");
        await still("empty again");
        await change(5);
        await still("5 tiles without a word");
        await leave(page);
        // nobody uses it any more: what came above it comes into view
        const seen = await look(page);
        expect(seen.offset).toBe(0);
        expect(seen.tiles!.top).toBeGreaterThanOrEqual(0);
        expect(seen.bar.top).toBeGreaterThanOrEqual(seen.tiles!.bottom);
      });
  }, 60_000);

  test(`${width}: the browser never holds the rows itself, also once the list was empty`, async () => {
    for (const list of ["table", "heads"] as const)
      await withPage({ address: "/orders", tiles: 3, list }, width, async (page) => {
        const anchor = () => page.evaluate(() => getComputedStyle(document.querySelector(".k2-pane > .k2-scroll")!).overflowAnchor);
        const seen = [await anchor()];
        for (const word of ["A-1zz", "A-1", "zz", ""]) {
          await search(page).fill(word);
          await settled(page);
          seen.push(await anchor());
        }
        expect({ list, seen }).toEqual({ list, seen: ["none", "none", "none", "none", "none"] });
      });
  }, 30_000);

  test(`${width}: the first word typed further down leads to the first result, with the search where it was`, async () => {
    await withPage({ address: "/orders", tiles: 3, placePerQuery: true }, width, async (page) => {
      await wheel(page, 30000);
      await page.keyboard.press("/");
      await settled(page);
      const { search: place } = await look(page);
      await page.keyboard.type("A-4");
      await settled(page);
      const found = await look(page);
      expect(found).toMatchObject({ search: place, held: true, searchInView: true });
      expect(found.rows[0]!.name).toBe("A-4000");
      await page.keyboard.type("999");
      await settled(page);
      const one = await look(page);
      expect(one.search).toBe(place);
      expect(one.rows.map((row) => row.name)).toEqual(["A-4999"]);
      // without a word again: the whole list from its first order, not the place at which it stood before the search
      for (let sign = 0; sign < 6; sign++) await page.keyboard.press("Backspace");
      await settled(page);
      const all = await look(page);
      expect(all.search).toBe(place);
      expect(all.rows[0]!.name).toBe("A-0001");
    });
  }, 30_000);

  test(`${width}: a word that comes at once with the focus leads to the first result, and so does its removal`, async () => {
    // "A-" is in every order, so the rows that stood in view are in the result too
    for (const word of ["A-", "A-4"])
      for (const tiles of [0, 3])
        for (const list of ["table", "heads"] as const)
          await withPage({ address: "/orders", tiles, list, placePerQuery: tiles > 0 }, width, async (page) => {
            const what = `${word}, ${tiles} tiles, ${list}`;
            await wheel(page, 30000);
            await search(page).fill(word);
            await settled(page);
            const found = await look(page);
            expect(found, what).toMatchObject({ held: true, searchInView: true, bar: { top: 0 } });
            expect(found.rows[0]!.name, what).toBe(word === "A-" ? "A-0001" : "A-4000");
            await wheel(page, 9000);
            await search(page).fill("");
            await settled(page);
            const all = await look(page);
            expect(all, what).toMatchObject({ searchInView: true, bar: { top: 0 } });
            expect(all.rows[0]!.name, what).toBe("A-0001");
          });
  }, 90_000);

  test(`${width}: tiles that come and go above the rows a person reads move none of them`, async () => {
    for (const address of ["/orders", "/orders?owner=mira"])
      await withPage({ address, tiles: 1 }, width, async (page) => {
        await wheel(page, 6000);
        const before = await look(page);
        for (const count of [5, 0, 3]) {
          await page.evaluate((next) => window.__searchAbove.tiles(next), count);
          await settled(page);
          const after = await look(page);
          expect(after.rows).toEqual(before.rows);
          expect(after.searchInView).toBe(before.searchInView);
        }
      });
  }, 30_000);

  test(`${width}: the preset of a page counts as empty until a person changes it`, async () => {
    await withPage({ address: "/orders", tiles: 2, preset: true }, width, async (page) => {
      await wheel(page, 6000);
      const before = await look(page);
      expect(before).toMatchObject({ held: false, searchInView: false });
      await set(page, "year");
      const cleared = await look(page);
      expect(cleared).toMatchObject({ held: true, searchInView: true });
      expectSameRows(before, cleared);
      await set(page, "year", "2026");
      const back = await look(page);
      expect(back.searchInView).toBe(true);
      expectSameRows(cleared, back);
      await wheel(page, 200);
      expect(await look(page)).toMatchObject({ held: false, searchInView: false });
    });
  }, 30_000);

  test(`${width}: after a reload, Back and Forward the page stands where it was`, async () => {
    for (const address of ["/orders", "/orders?owner=mira&q=A-2"])
      await withPage({ address, tiles: 3 }, width, async (page) => {
        await wheel(page, 7000);
        const before = await look(page);
        await page.reload();
        await ready(page);
        expect(await look(page)).toEqual(before);
        await page.locator(`a[href="/orders/${before.rows[3]!.name}"]:visible`).first().click();
        await page.getByRole("heading", { name: "One order" }).waitFor();
        await page.goBack();
        await ready(page);
        const back = await look(page);
        expect({ ...back, rows: [] }).toEqual({ ...before, rows: [] });
        expectSameRows(before, back);
        await page.goForward();
        await page.getByRole("heading", { name: "One order" }).waitFor();
        await page.goBack();
        await ready(page);
        expectSameRows(before, await look(page));
      });
  }, 60_000);

  test(`${width}: Back takes a filter away and moves no row`, async () => {
    await withPage({ address: "/orders", tiles: 3 }, width, async (page) => {
      // the first tile sets the filter
      await page.locator(".k2-pending-tile button").first().click();
      await settled(page);
      expect((await look(page)).held).toBe(true);
      await wheel(page, 6000);
      const filtered = await look(page);
      expect(filtered.searchInView).toBe(true);
      await page.goBack();
      await page.locator('.k2-scroll:not([data-filters="held"]), .k2-filters:not(:has([aria-label^="Remove filter"]))').first().waitFor();
      await settled(page);
      const off = await look(page);
      expectSameRows(filtered, off);
      expect(off.searchInView).toBe(true);
    });
  }, 30_000);

  test(`${width}: the server's picture has the bar where the browser draws it, with and without a search`, async () => {
    for (const noSearch of [false, true]) {
      const scene = { address: "/orders", tiles: 2, figures: true, noSearch };
      const places = (page: Page) =>
        page.evaluate(() =>
          [".k2-figures", ".k2-pending-tile", ".k2-filters", ".k2-table-scroll, .k2-table-phone"].map((selector) => {
            const part = [...document.querySelectorAll(selector)].find((each) => each.getClientRects().length > 0);
            return part && Math.round(part.getBoundingClientRect().top);
          }),
        );
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      let server: Awaited<ReturnType<typeof places>>;
      try {
        await page.setContent(html(scene, false));
        await settled(page);
        server = await places(page);
      } finally {
        await page.close();
      }
      await withPage(scene, width, async (live) => {
        const seen = await places(live);
        expect(seen).toEqual(server);
        expect(seen).toEqual([...seen].sort((a, b) => a! - b!));
      });
    }
  }, 30_000);

  test(`${width}: a bar without a search stands above the headings, stays with a filter, and moves no row`, async () => {
    await withPage({ address: "/orders", tiles: 3, noSearch: true }, width, async (page) => {
      const places = () =>
        page.evaluate(() => {
          const scroll = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
          const view = scroll.getBoundingClientRect().top;
          const at = (selector: string) => {
            const box = [...scroll.querySelectorAll(selector)].find((part) => part.getClientRects().length > 0)!.getBoundingClientRect();
            return { top: Math.round(box.top - view), bottom: Math.round(box.bottom - view) };
          };
          const row = document.elementFromPoint(60, innerHeight - 100)?.closest("[data-virtual-index]");
          return {
            held: scroll.dataset.filters === "held",
            tiles: at(".k2-pending-tile"),
            bar: at(":scope > .k2-filters"),
            list: at(".k2-table-scroll, .k2-table-phone"),
            row: row && { name: /A-\d{4}/.exec(row.textContent ?? "")?.[0], top: Math.round(row.getBoundingClientRect().top) },
          };
        });
      const top = await places();
      expect(top.held).toBe(false);
      expect(top.bar.top).toBeGreaterThanOrEqual(top.tiles.bottom);
      expect(Math.abs(top.list.top - top.bar.bottom)).toBeLessThanOrEqual(1);
      await wheel(page, 6000);
      const before = await places();
      expect(before).toMatchObject({ held: false });
      expect(before.bar.bottom).toBeLessThanOrEqual(0);
      await set(page, "owner", "mira");
      const filtered = await places();
      expect(filtered).toMatchObject({ held: true, row: before.row });
      expect(filtered.bar.top).toBe(0);
      await press(page, /Remove.*Person responsible/);
      await leave(page);
      const off = await places();
      expect(off.bar.top).toBe(0);
      expect(off.row).toEqual(before.row);
      await wheel(page, 300);
      expect((await places()).bar.bottom).toBeLessThanOrEqual(0);
    });
  }, 30_000);

  test(`${width}: figures that load slowly or fail above the bar move neither it nor the first row, in any frame`, async () => {
    for (const noSearch of [false, true])
      await withPage({ address: "/orders", figures: true, noSearch }, width, async (page) => {
        await page.evaluate(() => {
          const seen: string[] = [];
          Object.assign(window, { seenPlaces: seen });
          const frame = () => {
            const top = (selector: string) => {
              const part = [...document.querySelectorAll(selector)].find((each) => each.getClientRects().length > 0);
              return part ? Math.round(part.getBoundingClientRect().top) : "none";
            };
            const state = document.querySelector(".k2-figures")?.textContent;
            const line = `bar ${top(".k2-filters")}, first row ${top('[data-virtual-index="0"]')}, ${state}`;
            if (seen.at(-1) !== line) seen.push(line);
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        });
        const frames = (): Promise<string[]> => page.evaluate(() => (Reflect.get(window, "seenPlaces") as string[]).splice(0));
        await settled(page);
        const places = (lines: string[]) => [...new Set(lines.map((line) => line.split(",").slice(0, 2).join(",")))];
        const start = places(await frames());
        expect(start).toHaveLength(1);
        for (const result of ["ready", "failed", "ready"] as const) {
          // the filter takes half of the orders, and the first one stays
          await press(page, /Filter/);
          // a menu, or the phone's sheet of all filters
          await page
            .getByRole("menuitem", { name: "Status" })
            .or(page.locator(".k2-fsheet-row", { hasText: "Status" }))
            .click();
          await settled(page);
          await page
            .getByRole("option", { name: "Open" })
            .or(page.getByRole("radio", { name: "Open" }))
            .or(page.getByRole("menuitemradio", { name: "Open" }))
            .first()
            .click();
          await settled(page);
          await page.keyboard.press("Escape");
          await settled(page);
          const loading = await frames();
          // the list answers while the figures still load
          expect(await page.locator("[data-virtual-index]").filter({ visible: true }).first().textContent()).toContain("A-0001");
          await page.evaluate((next) => window.__searchAbove.figures(next), result);
          await settled(page);
          const after = await frames();
          // only the line of the set filter, which the person just asked for, may take room between the bar and the rows
          expect(places([...loading, ...after]).every((line) => line.startsWith(start[0]!.split(",")[0]!))).toBe(true);
          expect(places(after)).toHaveLength(1);
          await set(page, "status");
          await page.evaluate(() => window.__searchAbove.figures("ready"));
          await leave(page);
          await frames();
        }
      });
  }, 60_000);

  test(`${width}: what gets shorter, goes or comes above the bar with a filter moves neither it nor the first row`, async () => {
    for (const noSearch of [false, true])
      await withPage({ address: "/orders", drawn: true, noSearch }, width, async (page) => {
        const seen = async () => {
          const { bar, rows, held, tiles, offset } = await look(page);
          return { bar: bar.top, first: rows[0]!.top - (bar.bottom - bar.top), held, tiles, offset };
        };
        const start = await seen();
        const same = async (what: string) => {
          const now = await seen();
          expect({ bar: now.bar, first: now.first }, what).toEqual({ bar: start.bar, first: start.first });
        };
        await page
          .locator(".k2-filters")
          .getByRole("button", { name: /Filter/ })
          .filter({ visible: true })
          .first()
          .focus();
        for (const [key, value, what] of [
          ["status", "open", "a line less"],
          ["year", "2026", "no chart any more"],
          ["owner", "mira", "goals that come"],
        ] as const) {
          await set(page, key, value);
          await same(`${what}, with the bar in use`);
          await leave(page);
          await same(`${what}, after the bar was used`);
        }
        // nobody uses the bar as the next answer comes, as when it took a while
        for (const key of ["owner", "year", "status"] as const) {
          await set(page, key);
          await same(`without ${key}`);
        }
      });
  }, 60_000);

  for (const swaps of ["at once", "with the answer"] as const)
    test(`${width}: a new page from the server that lacks what stood above the bar moves neither it nor the first row, and the filter shows ${swaps}`, async () => {
      for (const noSearch of [false, true])
        await withPage({ address: "/orders", drawn: true, counted: true, noSearch, swaps }, width, async (page) => {
          const seen = async () => {
            const { bar, rows } = await look(page);
            return { bar: bar.top, first: rows[0]!.top - (bar.bottom - bar.top) };
          };
          const start = await seen();
          const answer = async () => {
            await page.evaluate(() => window.__searchAbove.answer());
            await settled(page);
          };
          // in a menu, or in the phone's sheet of all filters
          await press(page, /Filter/);
          await page
            .getByRole("menuitem", { name: "Year of the invoice" })
            .or(page.locator(".k2-fsheet-row", { hasText: "Year of the invoice" }))
            .click();
          await settled(page);
          await page
            .getByRole("option", { name: "2026" })
            .or(page.getByRole("radio", { name: "2026" }))
            .or(page.getByRole("menuitemradio", { name: "2026" }))
            .first()
            .click();
          await settled(page);
          await page.keyboard.press("Escape");
          await settled(page);
          // the answer comes late: nobody uses the bar any more
          await leave(page);
          expect(await seen(), "before the answer").toEqual(start);
          expect(await page.getByText("Chart").count()).toBe(1);
          await answer();
          expect(await page.getByText("Chart").count()).toBe(0);
          expect(await seen(), "after the answer").toEqual(start);
          // a filter that the page sets itself, such as a number above the bar that a person presses
          if (swaps === "at once") {
            await set(page, "status", "open");
            await answer();
            expect(await seen(), "after a filter beside the bar").toEqual(start);
            // a failed answer, without the line between the head and the column: that is measured on the screen
            const onScreen = () =>
              page.evaluate(() => Math.round(document.querySelector(".k2-pane .k2-filters")!.getBoundingClientRect().top));
            const top = await onScreen();
            await set(page, "status", "done");
            await page.evaluate(() => window.__searchAbove.answer(true));
            await settled(page);
            expect(await page.getByText("The orders did not load.").count()).toBe(1);
            expect(await onScreen(), "after a failed answer").toBe(top);
          }
        });
    }, 60_000);

  test(`${width}: the empty room above the bar goes once nobody sees it, and no row moves`, async () => {
    await withPage({ address: "/orders", drawn: true }, width, async (page) => {
      const { bar } = await look(page);
      await set(page, "status", "open");
      await set(page, "year", "2026");
      expect((await look(page)).bar.top).toBe(bar.top);
      if (!(await page.evaluate(() => "onscrollend" in window))) return;
      await wheel(page, 6000);
      const down = await look(page);
      expect(down.rows[0]!.top).toBeGreaterThan(0);
      expect(await page.evaluate(() => document.querySelector<HTMLElement>(".k2-above")!.style.minHeight)).toBe("");
      await wheel(page, -30000);
      expect((await look(page)).bar.top).toBe(bar.top - 90 - 160);
    });
  }, 30_000);

  /** The room between what stands above the bar and the bar: nothing may stand empty there. */
  const gapAbove = (page: Page) =>
    page.evaluate(() => {
      const bar = document.querySelector(".k2-filters")!.getBoundingClientRect();
      const parts = [...document.querySelectorAll(".k2-above > *")].map((part) => part.getBoundingClientRect().bottom);
      return Math.round(bar.top - Math.max(...parts));
    });
  /** What a person sees of the page: the place of the bar and the first row, the offset, and the room above the bar. */
  const standing = async (page: Page) => {
    const { bar, rows, offset } = await look(page);
    return { bar: bar.top, row: rows[0]!, offset, gap: await gapAbove(page) };
  };
  /** With a filter only its own line may come between the bar and the rows, and only the offset makes room for the rest. */
  const inPlace = async (page: Page, start: Awaited<ReturnType<typeof standing>>, lines: number, what: string) => {
    const now = await look(page);
    expect(now.bar.top, `${what}: the bar`).toBe(start.bar);
    expect(now.rows[0]!.top - (now.bar.bottom - now.bar.top) + lines, `${what}: the first row`).toBe(start.row.top);
  };

  for (const from of [0, 50])
    for (const end of ["in the bar", "after a click elsewhere"] as const)
      test(`${width}, scrolled by ${from}: what grows above the bar with a filter, in two steps, and goes with it leaves the page as it was, ${end}`, async () => {
        for (const noSearch of [false, true])
          await withPage({ address: "/orders", drawn: true, noSearch }, width, async (page) => {
            if (from > 0) await wheel(page, from);
            const lines = (await look(page)).bar;
            const height = lines.bottom - lines.top;
            const start = await standing(page);
            expect(start.offset > 0).toBe(from > 0);
            const use = async () => {
              if (end === "in the bar")
                await page
                  .locator(".k2-filters")
                  .getByRole("button", { name: /Filter/ })
                  .filter({ visible: true })
                  .first()
                  .focus();
            };
            // twice: nothing is left over from the first time
            for (const round of [1, 2]) {
              await use();
              // the goals take more room than the chart, and then the tiles come, as figures that load one after the other
              await set(page, "owner", "mira");
              await inPlace(page, start, height, `${round}, the goals came`);
              await page.evaluate(() => window.__searchAbove.tiles(3));
              await settled(page);
              await inPlace(page, start, height, `${round}, the tiles came`);
              expect((await look(page)).offset).toBeGreaterThan(start.offset + 80);
              if (end === "after a click elsewhere") await leave(page);
              // both go in one step, and the bar stands still in every frame of it
              const places = await page.evaluate(
                () =>
                  new Promise<number[]>((done) => {
                    const seen: number[] = [];
                    const frame = () => {
                      seen.push(Math.round(document.querySelector(".k2-filters")!.getBoundingClientRect().top));
                      if (seen.length < 12) requestAnimationFrame(frame);
                      else done([...new Set(seen)]);
                    };
                    frame();
                    window.__searchAbove.set("owner");
                    window.__searchAbove.tiles(0);
                  }),
              );
              expect(places, `${round}, every frame`).toHaveLength(1);
              await settled(page);
              expect(await standing(page), `${round}, without the filter`).toEqual(start);
              await leave(page);
              expect(await standing(page), `${round}, after a click elsewhere`).toEqual(start);
            }
          });
      }, 60_000);

  test(`${width}: what gets shorter above the bar takes the offset first, and it comes back to the place a person scrolled to`, async () => {
    await withPage({ address: "/orders", drawn: true }, width, async (page) => {
      await wheel(page, 50);
      const start = await standing(page);
      expect(start.offset).toBeGreaterThan(0);
      expect(start.offset).toBeLessThan(90);
      await search(page).focus();
      // a line of 90 px less: a part as high was out of view, so only the rest has to stand empty
      await set(page, "status", "open");
      expect((await look(page)).bar.top).toBe(start.bar);
      expect(await standing(page)).toMatchObject({ offset: 0, gap: start.gap + 90 - start.offset });
      await leave(page);
      expect(await standing(page)).toMatchObject({ bar: start.bar, offset: 0, gap: start.gap + 90 - start.offset });
      await search(page).focus();
      await set(page, "status");
      expect(await standing(page)).toEqual(start);
      await leave(page);
      expect(await standing(page)).toEqual(start);
    });
  }, 30_000);

  test(`${width}: another change above the bar takes nothing back of what a person scrolls while room stands empty`, async () => {
    await withPage({ address: "/orders", drawn: true }, width, async (page) => {
      await set(page, "status", "open");
      await wheel(page, 30);
      const scrolled = await standing(page);
      expect(scrolled.offset).toBeGreaterThan(0);
      // such as a mark under the pointer
      await page.evaluate(() => document.querySelector(".k2-above > *")!.setAttribute("data-mark", ""));
      await settled(page);
      expect(await standing(page)).toEqual(scrolled);
    });
  }, 30_000);

  test(`${width}: what grows and goes above the bar moves no row further down, and nothing is left of it at the top`, async () => {
    await withPage({ address: "/orders", drawn: true }, width, async (page) => {
      const start = await standing(page);
      await wheel(page, 6000);
      // with the bar in use, and after it
      for (const use of [true, false]) {
        if (use) await search(page).focus();
        await settled(page);
        const before = await look(page);
        await set(page, "owner", "mira");
        await page.evaluate(() => window.__searchAbove.tiles(3));
        await settled(page);
        expectSameRows(before, await look(page));
        if (!use) await leave(page);
        await page.evaluate(() => {
          window.__searchAbove.set("owner");
          window.__searchAbove.tiles(0);
        });
        await settled(page);
        expectSameRows(before, await look(page));
        await leave(page);
      }
      await wheel(page, -30000);
      expect(await standing(page)).toEqual(start);
    });
  }, 30_000);

  for (const answer of ["slow", "failed"] as const)
    test(`${width}: a filter goes and the ${answer} answer comes when nobody uses the bar: no gap stays above it`, async () => {
      // on a page that stays, what stands above goes later than the filter
      await withPage({ address: "/orders", tiles: 1 }, width, async (page) => {
        const start = await standing(page);
        await set(page, "owner", "mira");
        await page.evaluate(() => window.__searchAbove.tiles(5));
        await settled(page);
        expect((await look(page)).bar.top).toBe(start.bar);
        await set(page, "owner");
        await leave(page);
        expect((await look(page)).bar.top, "while it loads").toBe(start.bar);
        await page.evaluate((failed) => {
          window.__searchAbove.tiles(failed ? 0 : 1);
          window.__searchAbove.problem(failed);
        }, answer === "failed");
        await settled(page);
        const now = await standing(page);
        expect(now.bar).toBe(start.bar);
        expect(now.offset).toBe(0);
        if (answer === "slow") expect(now).toEqual(start);
        else {
          // the notice is in view, and when the figures come after all, the page is as it was
          const notice = await page.getByText("The totals could not be loaded.").boundingBox();
          expect(notice!.y).toBeGreaterThan(0);
          await page.evaluate(() => {
            window.__searchAbove.tiles(1);
            window.__searchAbove.problem(false);
          });
          await settled(page);
          expect(await standing(page)).toEqual(start);
        }
      });
      // on a page that the server draws anew
      await withPage({ address: "/orders", drawn: true, swaps: "at once" }, width, async (page) => {
        const start = await standing(page);
        const respond = async (failed: boolean) => {
          await page.evaluate((next) => window.__searchAbove.answer(next), failed);
          await settled(page);
        };
        await search(page).focus();
        await set(page, "owner", "mira");
        await respond(false);
        expect((await look(page)).bar.top).toBe(start.bar);
        await set(page, "owner");
        await leave(page);
        expect((await look(page)).bar.top, "while it loads").toBe(start.bar);
        await respond(answer === "failed");
        const now = await look(page);
        expect(now.bar.top).toBe(start.bar);
        expect(now.offset).toBe(0);
        expect(await gapAbove(page)).toBe(start.gap);
      });
    }, 60_000);
}

test("a bar that an application hands to `Pane status`, as before, keeps its place above the list", async () => {
  await withPage({ address: "/orders", tiles: 3, place: "status" }, 1440, async (page) => {
    const top = await look(page);
    expect(top.bar.top).toBeGreaterThanOrEqual(top.tiles!.bottom);
    expect(top.heads!.top).toBeGreaterThanOrEqual(top.bar.bottom);
    await wheel(page, 6000);
    const before = await look(page);
    await set(page, "owner", "mira");
    const on = await look(page);
    expect(on).toMatchObject({ held: true, searchInView: true, bar: { top: 0 } });
    expectSameRows(before, on);
  });
  // without a search it ends the head's row, as before
  await withPage({ address: "/orders", place: "status", noSearch: true }, 1440, async (page) => {
    expect(await page.locator('[data-slot="head"] .k2-fbar').count()).toBe(1);
    expect(await page.locator(".k2-filters").count()).toBe(0);
  });
}, 30_000);
