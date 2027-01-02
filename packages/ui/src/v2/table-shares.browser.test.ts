import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-shares.client";
import type { ShareHead, SharePart, Shares } from "../../test/v2-table-shares.fixture";
import { foldScript } from "./fold-prepaint";

// A large table under a record's head that shares its column with other content (#6903, pane-table-share.ts): a search
// field, a notice, a line below it. Nothing opens a gap or stands behind the head, the column head and the group's row
// stay in view, and the rows that were scrolled stay on the screen where they are as content above them comes and goes.
// The head stands in the column and the table flows under it, so the column alone scrolls (#7606): on a wide screen the
// head stays above the rows, on the phone only its tabs do. A low window leaves enough rows to read.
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

/** The head of the pane, above its column or first in it, with the rows it has on the phone and the white row under it. */
const headParts =
  ".k2-ohead, .k2-ohead-top, .k2-ohead-tabs, .k2-ohead-more, :scope > [data-slot] > *, :scope > .k2-scroll > [data-slot='status'] > *";

/** Where the head ends and what stands in the column, and whether the page or its column scrolls sideways. */
const place = (page: Page) =>
  page.evaluate(
    ([large, parts]) => {
      const pane = document.querySelector<HTMLElement>(".k2-pane")!;
      const column = pane.querySelector<HTMLElement>(":scope > .k2-scroll")!;
      const box = (selector: string) => {
        const found = pane.querySelector(selector)?.getBoundingClientRect();
        return found && found.height > 0 ? { top: found.top, bottom: found.bottom } : undefined;
      };
      return {
        // the head with its white row and the line of status: what ends above the content
        head: Math.max(0, ...[...pane.querySelectorAll(parts)].map((part) => part.getBoundingClientRect().bottom)),
        // what of it stays in view as the column scrolls
        over: Math.max(
          pane.getBoundingClientRect().top,
          ...[...pane.querySelectorAll(parts)]
            .filter((part) => getComputedStyle(part).position === "sticky" || !column.contains(part))
            .map((part) => part.getBoundingClientRect().bottom),
        ),
        search: box(":scope > .k2-scroll > .k2-input, :scope > .k2-scroll > :has(> input)"),
        notice: box(":scope > .k2-scroll > .k2-notice"),
        totals: box('.k2-table[aria-label="Totals"]'),
        table: box(`${large} thead`)?.top ?? 0,
        sideways: Math.max(document.documentElement.scrollWidth - innerWidth, column.scrollWidth - column.clientWidth),
      };
    },
    [large, headParts] as const,
  );

/** Whether two parts of the column touch: a search field keeps 1 px of air around it. */
const touch = (upper?: number, lower?: number) => Math.abs(lower! - upper!) <= 1;

/** What a person sees at the top of the rows: the column head, the group's row under it, and a row under that. */
const top = (page: Page) =>
  page.evaluate(
    ([large, parts]) => {
      const pane = document.querySelector<HTMLElement>(".k2-pane")!;
      const beside = [...pane.querySelectorAll(":scope > .k2-scroll > :is(.k2-notice, .k2-input, :has(> input))")];
      // what ends above the column head: what stays of the pane's own head with its status, and the content before the table
      const ends = [...pane.querySelectorAll(parts), ...beside].map((element) => element.getBoundingClientRect().bottom);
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
    },
    [large, headParts] as const,
  );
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

/** How far the rows that are on the screen both times moved. */
const farthest = (before: Record<string, number>, after: Record<string, number>) => {
  const ways = Object.entries(before).flatMap(([name, at]) => (name in after ? [Math.abs(after[name]! - at)] : []));
  return ways.length < 3 ? "other rows" : Math.max(...ways);
};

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
  const first = farthest(before, await rows(page));
  await frames(page);
  await settled(page);
  return { first, settled: farthest(before, await rows(page)) };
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
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<script>${foldScript}</script><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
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
  test(`sticky under ${tall ? "a tall" : "an ordinary"} head: in a low window every row can be read`, async () => {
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
            // the content goes up with the head's white row, and the column head stops under what stays in view
            const whole = touch(now.notice?.bottom, now.search?.top) && touch(Math.max(now.search?.bottom ?? 0, now.over), now.table);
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
      expect({ width, totals: height(now.totals) }).toEqual({ width, totals: height(server.totals) });
      // it scrolls away with the column, and the column head stays below what stays above it
      expect({ width, ...(await top(page)) }).toEqual({ width, ...inView });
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

test("a hidden element and one without a height take no room, until they show something", async () => {
  await withPage({ width: 1440, table: "virtual", rows: 300, group: true, quiet: true }, async (page) => {
    const start = await place(page);
    expect({ start, table: touch(start.head, start.table) }).toEqual({ start, table: true });
    await scrollTo(page, 2000);
    const { over } = await place(page);
    expect(await top(page)).toEqual(inView);
    for (const part of ["hidden", "empty"] as const)
      for (const shown of [true, false]) {
        expect({ part, shown, ...(await change(page, { part, shown })) }).toEqual({ part, shown, first: 0, settled: 0 });
        expect({ part, there: shown, over: (await place(page)).over, ...(await top(page)) }).toEqual({
          part,
          there: shown,
          over,
          ...inView,
        });
      }
    await scrollTo(page, 0);
    expect(await place(page)).toEqual(start);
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
  test(`${table}: a head that comes later than the table, or gives way to another record's, makes room for the rows as one from the start, and leaves scrolled rows where they are`, async () => {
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
      for (const from of [0, 320])
        await withPage({ ...column, rows: from, head: "bar" }, async (page) => {
          await turnHead(page, "record", 320);
          await scrollTo(page, 700);
          expect({ size, from, ...(await seen(page)) }).toEqual({ size, from, ...record! });
        });
      const other = await expected({ head: "other" }, 250);
      const filtered = await expected({ head: "other", parts: ["filters"] }, 250);
      for (const parts of [[], ["filters"]] as const)
        await withPage({ ...column, rows: 300 }, async (page) => {
          await turnHead(page, "other", 250);
          for (const part of parts) await change(page, { part, shown: true });
          await scrollTo(page, 700);
          expect({ size, parts, ...(await seen(page)) }).toEqual({ size, parts, ...(parts.length ? filtered! : other!) });
        });
      for (const [from, to, count] of [
        ["bar", "record", 320],
        ["record", "other", 250],
      ] as const)
        await withPage({ ...column, rows: 300, head: from }, async (page) => {
          // in the middle of a group under either head, so a row and not the next group follows the group's row
          await scrollTo(page, 1700);
          const before = await rows(page);
          await turnHead(page, to, count);
          expect({ size, from, moved: farthest(before, await rows(page)), ...(await top(page)) }).toEqual({
            size,
            from,
            moved: 0,
            ...inView,
          });
          // a line of status that comes under the head while the rows are scrolled
          const status = await change(page, { part: "filters", shown: true });
          expect({ size, from, ...status, ...(await top(page)) }).toEqual({ size, from, first: 0, settled: 0, ...inView });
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

/** Scrolls one of two tables so far that this height of it stands at the top of the column, or at the bottom of the pane. */
const scrollOne = async (page: Page, which: 0 | 1, to: number, edge: "top" | "bottom") => {
  await page.evaluate(
    ([which, to, edge]) => {
      const column = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
      const table = column.querySelectorAll<HTMLElement>(":scope > .k2-table-scroll")[which]!;
      const box = table.getBoundingClientRect();
      const at = box.top + Math.min(to, box.height);
      // the pane's end is what a person sees, wherever the column ends; WebKit scrolls by whole pixels, so not one too few
      column.scrollTop += Math.ceil(at - column.parentElement!.getBoundingClientRect()[edge]);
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
            const enough = most >= 4;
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

test("two large tables on the phone: the head goes with the column, and its tabs stay", async () => {
  for (const table of ["virtual", "sticky"] as const)
    await withPage({ width: 667, height: 375, table, rows: 60, group: true, parts: ["second"] }, async (page) => {
      await page.evaluate(() => {
        document.querySelector(".k2-pane > .k2-scroll")!.scrollTop = 4000;
      });
      await frames(page);
      const now = await place(page);
      const name = await page.locator(".k2-ohead-top").evaluate((top) => top.getBoundingClientRect().bottom <= 0);
      expect({ table, name, head: now.head, over: now.over }).toEqual({ table, name: true, head: 41, over: 41 });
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
