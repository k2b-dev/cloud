import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-shares.client";
import type { SharePart, Shares } from "../../test/v2-table-shares.fixture";

// A large table under a record's head that shares its column with other content (#6903, pane-table-share.ts): a search
// field, a notice, a line below it. Nothing opens a gap or stands behind the head, the column head and the group's row
// stay in view, and the rows that were scrolled stay on the screen where they are as content above them comes and goes.
// The head gives way only without `prefers-reduced-motion`, and many helpers ask for less: every page here says what it
// wants. The table alone in its column: head-shrinks.browser.test.ts and head-away.browser.test.ts.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}";

let browser: Browser;
let client: string;
let render: (props: Shares) => { html: string; script: string };
beforeAll(async () => {
  const serverFile = resolve(mkdtempSync(resolve(tmpdir(), "k2-table-shares-")), "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-table-shares.server.tsx", "ssr"));
  const [server, bundled, launched] = await Promise.all([
    import(serverFile) as Promise<{ render: typeof render }>,
    bundleV2Entry("v2-table-shares.client.tsx", "dom"),
    launchBrowser(),
  ]);
  [render, client, browser] = [server.render, bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Where the head ends and what stands in the column, and whether the page or its column scrolls sideways. */
const place = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>(".k2-pane")!;
    const column = pane.querySelector<HTMLElement>(":scope > .k2-scroll")!;
    const box = (selector: string) => {
      const found = pane.querySelector(selector)?.getBoundingClientRect();
      return found && found.height > 0 ? { top: found.top, bottom: found.bottom } : undefined;
    };
    return {
      head: box(':scope > [data-slot="head"] > .k2-ohead')!.bottom,
      search: box(":scope > .k2-scroll > .k2-input, :scope > .k2-scroll > :has(> input)"),
      notice: box(":scope > .k2-scroll > .k2-notice"),
      table: box(".k2-table thead")!.top,
      sideways: Math.max(document.documentElement.scrollWidth - innerWidth, column.scrollWidth - column.clientWidth),
    };
  });

/** Whether two parts of the column touch: a search field keeps 1 px of air around it. */
const touch = (upper?: number, lower?: number) => Math.abs(lower! - upper!) <= 1;

/** What a person sees at the top of the rows: the column head, the group's row under it, and a row under that. */
const top = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>(".k2-pane")!;
    const edge = Math.max(pane.getBoundingClientRect().top, pane.querySelector(".k2-ohead")!.getBoundingClientRect().bottom);
    const at = (y: number) => document.elementFromPoint(60, y);
    const heads = pane.querySelector(".k2-table thead")!.getBoundingClientRect();
    const group = at(heads.bottom + 6)
      ?.closest("tr[data-group] > td")
      ?.getBoundingClientRect();
    return {
      // under the head of the pane, not behind it
      heads: heads.top - edge,
      shown: [1, 18, heads.height - 2].every((y) => at(heads.top + y)?.closest("thead") != null),
      group: group && group.top - heads.bottom,
      row: group && at(group.bottom + 24)?.closest("tbody tr:not([data-group])") != null,
    };
  });
const inView = { heads: 0, shown: true, group: 0, row: true };

const frames = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

/** Scrolls the rows, in the box that scrolls them now; "end" goes to the last one. */
const scrollTo = async (page: Page, to: number | "end") => {
  // a windowed table measures the rows it draws, so its end can lie a little further once they stand
  for (let step = 0; step < (to === "end" ? 3 : 1); step++) {
    await page.evaluate((to) => {
      const column = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
      const table = column.querySelector<HTMLElement>(":scope > .k2-table-scroll");
      const own = table && table.clientHeight > 0 && /^(auto|scroll)$/.test(getComputedStyle(table).overflowY);
      const scroller = own ? table : column;
      scroller.scrollTop = to === "end" ? scroller.scrollHeight : to;
    }, to);
    await frames(page);
  }
  await settled(page);
};

/** Every row on the screen with its place, by its name. */
const rows = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll(".k2-table tbody tr, .k2-table-phone .k2-row")].flatMap((row) => {
        const box = row.getBoundingClientRect();
        const name = row.textContent?.match(/Item \d+/)?.[0];
        return name && box.height > 0 && box.bottom > 0 && box.top < innerHeight ? [[name, Math.round(box.top)]] : [];
      }),
    ),
  );

type Change = { part: SharePart; shown: boolean };
/** Changes the column, and says how far the rows that stay on the screen moved, in the first frame and once it settled. */
const change = async (page: Page, { part, shown }: Change) => {
  const before = await rows(page);
  // asked in the frame of the change, before it is painted
  await page.evaluate(
    ([part, shown]) =>
      new Promise<void>((done) => {
        window.__shares!(part, shown);
        requestAnimationFrame(() => done());
      }),
    [part, shown] as const,
  );
  const moved = (after: Record<string, number>) => {
    const ways = Object.entries(before).flatMap(([name, at]) => (name in after ? [Math.abs(after[name]! - at)] : []));
    return ways.length < 3 ? "other rows" : Math.max(...ways);
  };
  const first = moved(await rows(page));
  await frames(page);
  await settled(page);
  return { first, settled: moved(await rows(page)) };
};

type Open = Shares & { width: number; height?: number; motion?: "reduce" | "no-preference"; zoom?: number };
/** The server's page, then hydrated; `run` gets where the server's page stood, which is the page without any module. */
const withPage = async (
  { width, height = width < 1024 ? 844 : 900, motion = "no-preference", ...props }: Open,
  run: (page: Page, server: Awaited<ReturnType<typeof place>>) => Promise<void>,
) => {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: motion });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  const { html, script } = render(props);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
    );
    await settled(page);
    const server = await place(page);
    await page.evaluate((props) => {
      window.__sharesProps = props;
    }, props);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    await run(page, server);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const width of [1440, 390])
  test(`${width} px: under a search field the table leaves no gap, and its column head and the group's row stay in view`, async () => {
    await withPage({ width, table: "virtual", rows: 300, group: true, parts: ["search"] }, async (page, server) => {
      const start = await place(page);
      expect(start).toEqual(server);
      expect({ start, search: touch(start.head, start.search?.top), table: touch(start.search?.bottom, start.table) }).toEqual({
        start,
        search: true,
        table: true,
      });
      for (const to of [700, 3000, "end"] as const) {
        await scrollTo(page, to);
        expect({ to, ...(await top(page)), sideways: (await place(page)).sideways }).toEqual({ to, ...inView, sideways: 0 });
      }
      await scrollTo(page, 0);
      expect(await place(page)).toEqual(server);
    });
  }, 30_000);

for (const table of ["virtual", "sticky", "both"] as const)
  for (const motion of ["no-preference", "reduce"] as const)
    test(`${table}${motion === "reduce" ? ", less motion" : ""}: content above and below the table stands where the page without a script has it`, async () => {
      for (const width of [1440, 1024, 390])
        for (const parts of [["notice", "search"], ["footer"]] as const)
          await withPage({ width, motion, table, rows: 300, group: true, parts }, async (page, server) => {
            const start = await place(page);
            expect({ width, parts, ...start }).toEqual({ width, parts, ...server });
            expect({ start, table: touch(start.search?.bottom ?? start.head, start.table) }).toEqual({ start, table: true });
            await scrollTo(page, 700);
            expect({ width, parts, ...(await top(page)) }).toMatchObject({ width, parts, shown: true, group: 0, row: true });
          });
    }, 60_000);

for (const table of ["virtual", "sticky", "both"] as const)
  for (const width of [1440, 390])
    test(`${table}, ${width} px: content that comes and goes above scrolled rows moves none of them`, async () => {
      for (const parts of [[], ["search"]] as const)
        await withPage({ width, table, rows: 300, group: true, parts }, async (page) => {
          for (const to of [2000, "end"] as const) {
            await scrollTo(page, to);
            for (const shown of [true, false])
              expect({ parts, to, shown, ...(await change(page, { part: "notice", shown })) }).toEqual({
                parts,
                to,
                shown,
                first: 0,
                settled: 0,
              });
          }
          // a line below the rows takes the windowed table's own scrolling away and gives it back
          await scrollTo(page, 2000);
          for (const shown of [true, false])
            expect({ parts, shown, ...(await change(page, { part: "footer", shown })) }).toEqual({ parts, shown, first: 0, settled: 0 });
          // at their start the rows make room, so the notice is seen
          await scrollTo(page, 0);
          await change(page, { part: "notice", shown: true });
          const start = await place(page);
          const table = touch((start.search ?? start.notice)?.bottom, start.table);
          expect({ start, notice: touch(start.head, start.notice?.top), table }).toEqual({ start, notice: true, table: true });
        });
    }, 60_000);

test("back at the start after the notice came, the rows stand at their start once it goes", async () => {
  await withPage({ width: 1440, table: "virtual", rows: 300, group: true }, async (page) => {
    const start = await rows(page);
    await scrollTo(page, 2000);
    await change(page, { part: "notice", shown: true });
    await scrollTo(page, 0);
    await change(page, { part: "notice", shown: false });
    expect(await rows(page)).toEqual(start);
  });
}, 30_000);

test("a phone turned on its side while the rows are scrolled keeps the column head and the group's row in view", async () => {
  for (const table of ["virtual", "both"] as const)
    await withPage({ width: 390, table, rows: 300, group: true, parts: ["search"] }, async (page) => {
      await scrollTo(page, 2000);
      for (const [width, height] of [
        [844, 390],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width, height });
        await frames(page);
        await settled(page);
        expect({ table, width, ...(await top(page)) }).toEqual({ table, width, ...inView });
      }
    });
}, 30_000);

test("a hidden element and one without a height take no room: the head gives way, until they show something", async () => {
  await withPage({ width: 1440, table: "virtual", rows: 300, group: true, quiet: true }, async (page) => {
    const pane = page.locator(".k2-pane");
    await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-shrinks]") !== null);
    const whole = (await place(page)).head;
    await scrollTo(page, 2000);
    expect((await place(page)).head).toBeLessThan(whole - 40);
    expect(await top(page)).toEqual(inView);
    for (const part of ["hidden", "empty"] as const) {
      expect({ part, ...(await change(page, { part, shown: true })) }).toEqual({ part, first: 0, settled: 0 });
      expect(await pane.getAttribute("data-head-shrinks")).toBeNull();
      expect((await place(page)).head).toBe(whole);
      expect(await top(page)).toMatchObject({ heads: 0, shown: true });
      expect({ part, ...(await change(page, { part, shown: false })) }).toEqual({ part, first: 0, settled: 0 });
      expect((await place(page)).head).toBeLessThan(whole - 40);
    }
  });
}, 30_000);
