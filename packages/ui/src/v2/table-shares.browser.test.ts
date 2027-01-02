import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-shares.client";
import type { ShareHead, SharePart, Shares } from "../../test/v2-table-shares.fixture";

// A large table under a record's head that shares its column with other content (#6903, pane-table-share.ts): a search
// field, a notice, a line below it. Nothing opens a gap or stands behind the head, the column head and the group's row
// stay in view, and the rows that were scrolled stay on the screen where they are as content above them comes and goes.
// A table that scrolls itself leaves enough rows to read in a low window too, as the head gives way to them.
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

/** The large table, as another one can stand above it. */
const large = ".k2-table-scroll:is([data-virtual], [data-grid])";

/** Where the head ends and what stands in the column, and whether the page or its column scrolls sideways. */
const place = (page: Page) =>
  page.evaluate((large) => {
    const pane = document.querySelector<HTMLElement>(".k2-pane")!;
    const column = pane.querySelector<HTMLElement>(":scope > .k2-scroll")!;
    const box = (selector: string) => {
      const found = pane.querySelector(selector)?.getBoundingClientRect();
      return found && found.height > 0 ? { top: found.top, bottom: found.bottom } : undefined;
    };
    return {
      head: box(':scope > [data-slot="head"] > .k2-ohead')?.bottom ?? 0,
      over: Math.max(
        pane.getBoundingClientRect().top,
        ...[...pane.querySelectorAll(":scope > [data-slot] > *")].map((part) => part.getBoundingClientRect().bottom),
      ),
      search: box(":scope > .k2-scroll > .k2-input, :scope > .k2-scroll > :has(> input)"),
      notice: box(":scope > .k2-scroll > .k2-notice"),
      totals: box('.k2-table[aria-label="Totals"]'),
      table: box(`${large} thead`)?.top ?? 0,
      sideways: Math.max(document.documentElement.scrollWidth - innerWidth, column.scrollWidth - column.clientWidth),
    };
  }, large);

/** Whether two parts of the column touch: a search field keeps 1 px of air around it. */
const touch = (upper?: number, lower?: number) => Math.abs(lower! - upper!) <= 1;

/** What a person sees at the top of the rows: the column head, the group's row under it, and a row under that. */
const top = (page: Page) =>
  page.evaluate((large) => {
    const pane = document.querySelector<HTMLElement>(".k2-pane")!;
    const beside = [...pane.querySelectorAll(":scope > .k2-scroll > :is(.k2-notice, .k2-input, :has(> input))")];
    // what ends above the column head: the pane's own head with its status, and the content that stays as the table scrolls itself
    const ends = [...pane.querySelectorAll(":scope > [data-slot] > *"), ...beside].map((element) => element.getBoundingClientRect().bottom);
    const at = (y: number) => document.elementFromPoint(60, y);
    const heads = pane.querySelector(`${large} thead`)!.getBoundingClientRect();
    const away = heads.top - Math.max(pane.getBoundingClientRect().top, ...ends);
    const group = at(heads.bottom + 6)
      ?.closest("tr[data-group] > td")
      ?.getBoundingClientRect();
    return {
      // under the head of the pane and the content, not behind them (a search field keeps 1 px of air)
      heads: Math.abs(away) <= 1 ? 0 : away,
      shown: [1, 18, heads.height - 2].every((y) => at(heads.top + y)?.closest("thead") != null),
      group: group && group.top - heads.bottom,
      row: group && at(group.bottom + 24)?.closest("tbody tr:not([data-group])") != null,
    };
  }, large);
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
      // under a tall head in a low window the column has a little to scroll too, which a person's swipe reaches last
      if (own) column.scrollTop = to === "end" ? column.scrollHeight : 0;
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
        const name = row.textContent?.match(/(Item|Good) \d+/)?.[0];
        return name && box.height > 0 && box.bottom > 0 && box.top < innerHeight ? [[name, Math.round(box.top)]] : [];
      }),
    ),
  );

/** The rows a person can read: each one whole on the screen, with nothing over it. */
const readable = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-table tbody tr")].flatMap((row) => {
      const box = row.getBoundingClientRect();
      const name = row.textContent?.match(/(Item|Good) \d+/)?.[0];
      const open = [3, box.height - 3].every((y) => row.contains(document.elementFromPoint(60, box.top + y)));
      return name && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight && open ? [name] : [];
    }),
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
            expect({ width, parts, ...(await top(page)) }).toEqual({ width, parts, ...inView });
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

test("a phone turned on its side, and one whose keyboard opens, keep the column head, the group's row and the rows a person reads", async () => {
  for (const table of ["virtual", "sticky", "both"] as const)
    await withPage({ width: 390, table, rows: 300, group: true, parts: ["notice", "search"] }, async (page) => {
      await scrollTo(page, 2000);
      for (const [width, height] of [
        [844, 390],
        [390, 844],
        [390, 440],
        [390, 844],
      ] as const) {
        const [read] = await readable(page);
        await page.setViewportSize({ width, height });
        await frames(page);
        await settled(page);
        const now = await readable(page);
        expect({ table, width, height, ...(await top(page)), rows: now.length >= 3 }).toEqual({
          table,
          width,
          height,
          ...inView,
          rows: true,
        });
        // the rows of a windowed table are as high as their texts, so another width moves them
        if (table === "sticky") expect({ width, height, read, now: now.includes(read!) }).toEqual({ width, height, read, now: true });
      }
    });
}, 30_000);

for (const tall of [false, true])
  test(`sticky under ${tall ? "a tall" : "an ordinary"} head: in a low window the head gives way, so every row can be read`, async () => {
    for (const [width, height] of [
      [667, 375],
      [844, 390],
      [932, 430],
      [720, 450],
      [390, 844],
      [1280, 500],
    ] as const)
      await withPage(
        { width, height, tall, table: "sticky", rows: 300, group: true, parts: ["notice", "search"] },
        async (page, server) => {
          expect({ width, height, ...(await place(page)) }).toEqual({ width, height, ...server });
          for (const to of [60, 700, "end"] as const) {
            await scrollTo(page, to);
            const now = await place(page);
            // the content goes up with the lower edge of what stands over it, and the column head with the content
            const under = to === "end" || touch(now.over, now.notice?.top);
            const whole = under && touch(now.notice?.bottom, now.search?.top) && touch(now.search?.bottom, now.table);
            expect({ width, height, to, whole }).toEqual({ width, height, to, whole: true });
            if (to === 60) continue;
            const open = await readable(page);
            expect({ width, height, to, open, enough: open.length >= 3 }).toEqual({ width, height, to, open, enough: true });
            if (to === "end") expect(open.at(-1)).toBe("Item 300");
          }
          await scrollTo(page, 0);
          expect({ width, height, ...(await place(page)) }).toEqual({ width, height, ...server });
        },
      );
  }, 60_000);

test("a small table above the large one keeps its place and its height", async () => {
  for (const width of [1440, 390])
    await withPage({ width, table: "sticky", rows: 300, group: true, parts: ["totals", "search"] }, async (page, server) => {
      expect(await place(page)).toEqual(server);
      await scrollTo(page, 700);
      const now = await place(page);
      const height = (box?: { top: number; bottom: number }) => box && box.bottom - box.top;
      expect({ width, totals: height(now.totals), table: touch(now.search?.bottom, now.table) }).toEqual({
        width,
        totals: height(server.totals),
        table: true,
      });
    });
}, 30_000);

for (const table of ["virtual", "sticky", "both"] as const)
  test(`${table}: another number of rows leaves the rows where they are, also beside a hidden element`, async () => {
    for (const width of [1440, 390])
      for (const beside of [{ quiet: true }, { quiet: false }, { parts: ["search"] }] as const)
        await withPage({ width, table, rows: 300, group: true, ...beside }, async (page) => {
          const count = async (rows: number) => {
            await page.evaluate((rows) => window.__sharesRows!(rows), rows);
            await frames(page);
            await settled(page);
          };
          const start = await rows(page);
          await scrollTo(page, 3000);
          const before = await rows(page);
          for (const next of [200, 300]) {
            await count(next);
            expect({ width, beside, next, rows: await rows(page) }).toEqual({ width, beside, next, rows: before });
          }
          // the empty state takes the table's place, and the table that comes back stands at its start
          await count(0);
          await count(300);
          expect({ width, beside, rows: await rows(page) }).toEqual({ width, beside, rows: start });
          await scrollTo(page, 700);
          expect({ width, beside, ...(await top(page)) }).toEqual({ width, beside, ...inView });
        });
  }, 60_000);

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

/** Shows another head, in one step with another number of rows. */
const turnHead = async (page: Page, head: ShareHead, count: number) => {
  await page.evaluate(([head, count]) => window.__sharesHead!(head, count), [head, count] as const);
  await frames(page);
  await settled(page);
};
/** What a person sees: where the head ends, the column head, and the rows with their places. */
const seen = async (page: Page) => ({ ...(await place(page)), ...(await top(page)), rows: await rows(page) });
const sizes = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
  { width: 667, height: 375 },
] as const;

for (const table of ["virtual", "sticky", "both"] as const)
  test(`${table}: a head that comes later than the table, or gives way to another record's, makes room for the rows as one from the start`, async () => {
    for (const size of sizes) {
      const column = { ...size, table, group: true } as const;
      /** The page with this record from the start, scrolled. */
      const expected = async (props: Partial<Shares>, count: number) => {
        let found: Awaited<ReturnType<typeof seen>> | undefined;
        await withPage({ ...column, rows: count, ...props }, async (page) => {
          await scrollTo(page, 700);
          found = await seen(page);
          expect({ size, ...(await top(page)) }).toEqual({ size, ...inView });
        });
        return found;
      };
      const record = await expected({}, 320);
      for (const [from, at] of [
        [0, 0],
        [320, 0],
        [300, 700],
      ] as const)
        await withPage({ ...column, rows: from, head: "bar" }, async (page) => {
          await scrollTo(page, at);
          await turnHead(page, "record", 320);
          if (at === 0) await scrollTo(page, 700);
          expect({ size, from, at, ...(await seen(page)) }).toEqual({ size, from, at, ...record! });
        });
      const other = await expected({ head: "other" }, 250);
      const filtered = await expected({ head: "other", parts: ["filters"] }, 250);
      for (const at of [0, 700])
        await withPage({ ...column, rows: 300 }, async (page) => {
          await scrollTo(page, at);
          await turnHead(page, "other", 250);
          if (at === 0) await scrollTo(page, 700);
          expect({ size, at, ...(await seen(page)) }).toEqual({ size, at, ...other! });
          // a line of status that comes under the head while it gives way
          await change(page, { part: "filters", shown: true });
          expect({ size, at, filters: true, ...(await seen(page)) }).toEqual({ size, at, filters: true, ...filtered! });
        });
    }
  }, 60_000);

test("a head that goes for a while, as a page that loads again shows it, leaves the rows where they are scrolled", async () => {
  for (const size of [...sizes, { width: 390, height: 844, phone: true }])
    for (const table of ["virtual", "sticky"] as const)
      await withPage({ ...size, table, rows: 300, group: true, quiet: true }, async (page) => {
        await scrollTo(page, 3000);
        const { rows: before, ...around } = await seen(page);
        await turnHead(page, "bar", 300);
        await turnHead(page, "record", 300);
        const { rows: after, ...now } = await seen(page);
        expect({ size, kind: table, ...now }).toEqual({ size, kind: table, ...around });
        // a windowed table measures more rows meanwhile, whose heights have parts of a pixel, and the browser scrolls by whole ones
        const most = table === "virtual" ? 1 : 0;
        const ways = Object.entries(before).flatMap(([name, at]) => (name in after ? [Math.abs(after[name]! - at)] : []));
        expect({ size, kind: table, ways, still: ways.length >= 3 && Math.max(...ways) <= most }).toEqual({
          size,
          kind: table,
          ways,
          still: true,
        });
      });
}, 30_000);

/** Scrolls the rows of one of two tables, and the column so far that this table stands at its top, or ends at its bottom. */
const scrollOne = async (page: Page, which: 0 | 1, to: number, edge: "top" | "bottom") => {
  await page.evaluate(
    ([which, to, edge]) => {
      const column = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
      const table = column.querySelectorAll<HTMLElement>(":scope > .k2-table-scroll")[which]!;
      table.scrollTop = to;
      if (edge === "top") column.scrollTop += table.getBoundingClientRect().top - column.getBoundingClientRect().top;
      // the pane's end is what a person sees, wherever the column ends; WebKit scrolls by whole pixels, so not one too few
      else column.scrollTop += Math.ceil(table.getBoundingClientRect().bottom - column.parentElement!.getBoundingClientRect().bottom);
    },
    [which, to, edge] as const,
  );
  await frames(page);
};

for (const tall of [false, true])
  test(`two sticky tables under ${tall ? "a tall" : "an ordinary"} head: every row of both can be read in a low window`, async () => {
    for (const [width, height] of [
      [667, 375],
      [932, 430],
      [390, 440],
      [1280, 500],
    ] as const)
      for (const parts of tall ? ([["search", "second"]] as const) : ([["second"], ["search", "second"]] as const))
        await withPage({ width, height, tall, table: "sticky", rows: 60, group: true, parts }, async (page, server) => {
          expect({ width, height, ...(await place(page)) }).toEqual({ width, height, ...server });
          for (const which of [0, 1] as const) {
            const word = ["Item", "Good"][which]!;
            const read = new Set<string>();
            let most = 0;
            for (let to = 0; to <= 2700; to += 110)
              for (const edge of ["top", "bottom"] as const) {
                await scrollOne(page, which, to, edge);
                const open = (await readable(page)).filter((name) => name.startsWith(word));
                for (const name of open) read.add(name);
                most = Math.max(most, open.length);
              }
            // a tall head stays whole on a wide screen, so a low one shows less than the table's part
            const enough = most >= (width < 1024 ? 4 : 1);
            expect({ width, height, parts, word, most, read: read.size, enough }).toEqual({
              width,
              height,
              parts,
              word,
              most,
              read: 60,
              enough: true,
            });
          }
        });
  }, 120_000);

test("two large tables on the phone: the head goes with the column", async () => {
  for (const table of ["virtual", "sticky"] as const)
    await withPage({ width: 667, height: 375, table, rows: 60, group: true, parts: ["second"] }, async (page) => {
      await page.evaluate(() => {
        document.querySelector(".k2-pane > .k2-scroll")!.scrollTop = 4000;
      });
      await frames(page);
      expect({ table, head: (await place(page)).over }).toEqual({ table, head: 0 });
    });
}, 30_000);

/** Scrolls everything to its end, as far as a person can, and names the last row if it can be read there. */
const last = async (page: Page) => {
  for (let step = 0; step < 3; step++) {
    await page.evaluate(() => {
      const column = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
      for (const scroller of [...column.querySelectorAll(":scope > .k2-table-scroll"), column]) scroller.scrollTop = scroller.scrollHeight;
    });
    await frames(page);
  }
  await settled(page);
  return page.evaluate(() => {
    const row = [...document.querySelectorAll(".k2-table tbody tr, .k2-table-phone .k2-row")]
      .filter((row) => row.getBoundingClientRect().height > 0)
      .at(-1)!;
    const box = row.getBoundingClientRect();
    const open = [3, box.height - 3].every((y) => row.contains(document.elementFromPoint(60, box.top + y)));
    return open ? row.textContent?.match(/(Item|Good) \d+/)?.[0] : `${Math.round(box.bottom - innerHeight)} px below the window`;
  });
};

const low = [
  { width: 667, height: 331 },
  { width: 390, height: 440 },
] as const;

test("under a head taller than the phone's window the last row of every table can be read", async () => {
  for (const size of low)
    for (const bar of [[], ["filters"]] as const)
      for (const [table, parts, phone] of [
        ["sticky", ["second"], false],
        ["virtual", ["second"], false],
        ["virtual", ["search"], false],
        ["virtual", [], true],
      ] as const)
        await withPage({ ...size, table, phone, rows: 60, group: true, head: "long", parts: [...parts, ...bar] }, async (page) => {
          const at = { ...size, table, parts, bar };
          expect({ ...at, tall: (await place(page)).head > size.height }).toEqual({ ...at, tall: true });
          const two = (parts as readonly SharePart[]).includes("second");
          expect({ ...at, last: await last(page) }).toEqual({ ...at, last: two ? "Good 60" : "Item 60" });
          if (!two) return;
          // a windowed table measures the rows it draws, so its end can lie a little further once they stand
          for (let step = 0; step < 3; step++) await scrollOne(page, 0, 1e6, "bottom");
          expect({ ...at, first: (await readable(page)).includes("Item 60") }).toEqual({ ...at, first: true });
        });
}, 60_000);

test("two sticky tables under a tall head: a phone that turns, a keyboard that opens and a bar that comes later keep the last row in reach", async () => {
  for (const size of low)
    await withPage({ width: 390, height: 844, table: "sticky", rows: 60, group: true, head: "long", parts: ["second"] }, async (page) => {
      const start = await place(page);
      const reached = [await last(page)];
      await page.setViewportSize(size);
      await frames(page);
      reached.push(await last(page));
      for (const shown of [true, false]) {
        await change(page, { part: "filters", shown });
        reached.push(await last(page));
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await frames(page);
      reached.push(await last(page));
      expect({ size, reached }).toEqual({ size, reached: reached.map(() => "Good 60") });
      // back in the tall window everything stands where it stood
      await page.evaluate(() => {
        for (const scroller of document.querySelectorAll(".k2-pane > .k2-scroll, .k2-pane > .k2-scroll > .k2-table-scroll"))
          scroller.scrollTop = 0;
      });
      await frames(page);
      expect({ size, ...(await place(page)) }).toEqual({ size, ...start });
    });
}, 60_000);

test("a table takes back only its own hold on the column: what another module wrote there stays", async () => {
  for (const head of ["record", "bar"] as const)
    for (const parts of [[], ["second"]] as const)
      for (const table of ["virtual", "sticky"] as const)
        await withPage({ width: 1440, table, rows: 300, group: true, head, parts }, async (page) => {
          const column = page.locator(".k2-pane > .k2-scroll");
          const state = () => column.evaluate((column) => [column.style.overflowAnchor, column.hasAttribute("data-k2-holds")]);
          // as the search of a list does it (filter-hold.ts)
          await column.evaluate((column) => {
            column.style.overflowAnchor = "none";
          });
          const seen = [];
          // the rows go and come back, and go again while they are scrolled
          for (const count of [0, 300, 0]) {
            await page.evaluate((count) => window.__sharesRows!(count), count);
            await frames(page);
            await settled(page);
            seen.push(await state());
            if (count > 0) await scrollTo(page, 3000);
          }
          expect({ head, parts, table, seen }).toEqual({ head, parts, table, seen: seen.map(() => ["none", false]) });
        });
}, 60_000);
