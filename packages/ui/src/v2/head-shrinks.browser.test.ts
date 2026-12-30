import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-shrinks.client";
import type { Shrinks } from "../../test/v2-head-shrinks.fixture";

// A record's head over a large table that scrolls itself (pane-head-shrink.ts; a consuming app's mockup, 06.12.): on a
// wide screen the head gives way to the rows pixel for pixel as they scroll, down to its line of 60 px above its tabs;
// the tabs, the filter bar and the column head stand under it. The server's page and the live page draw the same first
// frame, nothing jumps on the way, and the way back gives the same page. With less motion, and in a narrow pane that
// shows the phone's list, nothing changes (the phone: head-away.browser.test.ts). A windowed table and a large table
// alike.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}";

let browser: Browser;
let client: string;
let render: (props: Shrinks) => { html: string; script: string };
beforeAll(async () => {
  const serverFile = resolve(mkdtempSync(resolve(tmpdir(), "k2-head-shrinks-")), "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-head-shrinks.server.tsx", "ssr"));
  const [server, bundled, launched] = await Promise.all([
    import(serverFile) as Promise<{ render: typeof render }>,
    bundleV2Entry("v2-head-shrinks.client.tsx", "dom"),
    launchBrowser(),
  ]);
  [render, client, browser] = [server.render, bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Place = { head: number; line: number; tabs: number; status: number; th: number; row: number; shrinks: boolean; shrunk: boolean };

/** Where the head, its line (to its tabs), its tabs, the filter bar, the column head and the 9th row stand. */
const place = (page: Page): Promise<Place> =>
  page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>(".k2-pane")!;
    const box = (selector: string) => pane.querySelector(selector)!.getBoundingClientRect();
    const head = box(':scope > [data-slot="head"] > .k2-ohead');
    const tabs = box(".k2-ohead-tabs");
    // a hidden table (a narrow pane's phone list) has no row in sight
    const row = [...pane.querySelectorAll(".k2-table tbody tr")].find(
      (tr) => tr.getBoundingClientRect().height > 0 && tr.textContent?.includes("Posten 9 ·"),
    );
    return {
      head: head.height,
      line: tabs.top - head.top,
      tabs: tabs.top,
      // the slots are no boxes: what they hold is
      status: box(':scope > [data-slot="status"] > .k2-fbar').bottom,
      th: box(".k2-table th").top,
      row: row ? row.getBoundingClientRect().top : Number.NaN,
      shrinks: pane.hasAttribute("data-head-shrinks"),
      shrunk: pane.hasAttribute("data-head-shrunk"),
    };
  });

const scrollTo = async (page: Page, top: number) => {
  await page.evaluate((top) => {
    document.querySelector(".k2-scroll > .k2-table-scroll")!.scrollTop = top;
  }, top);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};

type Open = Shrinks & { width: number; motion?: "reduce" | "no-preference"; theme?: "light" | "dark"; narrow?: boolean };
/** The server's page, then hydrated; `run` gets where the server's page stood. */
const withPage = async (
  { width, motion = "no-preference", theme = "light", narrow = false, ...props }: Open,
  run: (page: Page, server: Place) => Promise<void>,
) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: motion, colorScheme: theme });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  const { html, script } = render(props);
  // a narrow pane on a wide screen, as beside another one
  const room = narrow ? "#root{right:auto;width:420px}" : "";
  try {
    await page.setContent(
      `<!doctype html><html lang="de" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${css}</style><style>${testCss}${room}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
    );
    await settled(page);
    const server = await place(page);
    await page.evaluate((props) => {
      window.__headShrinks = props;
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

for (const table of ["virtual", "grid"] as const) {
  test(`${table}, 1440 px: the head gives way to the rows pixel for pixel, down to its line of 60 px, and back`, async () => {
    await withPage({ width: 1440, table }, async (page, server) => {
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-shrinks]") !== null);
      // the first frame: the live page stands where the server's page stood
      const start = await place(page);
      expect({ ...start, shrinks: false }).toEqual({ ...server, shrinks: false });
      expect(start.shrunk).toBe(false);
      const range = start.line - 60;
      expect(range).toBeGreaterThan(40);
      // on the way: the head is lower by as much as the rows scrolled, and every row, the tabs, the filter bar and
      // the column head go up by that, nothing more
      for (const by of [1, 17, Math.round(range / 2), range - 1, range]) {
        await scrollTo(page, by);
        const now = await place(page);
        expect({ by, head: now.head, tabs: now.tabs, status: now.status, th: now.th, row: now.row, shrunk: now.shrunk }).toEqual({
          by,
          head: start.head - by,
          tabs: start.tabs - by,
          status: start.status - by,
          th: start.th - by,
          row: start.row - by,
          shrunk: true,
        });
      }
      // given way: the line is 60 px, the tabs, the filter bar and the column head stay, the rows go on
      for (const by of [range + 40, range + 400]) {
        await scrollTo(page, by);
        const now = await place(page);
        expect({ line: now.line, tabs: now.tabs, status: now.status, th: now.th, row: now.row }).toEqual({
          line: 60,
          tabs: start.tabs - range,
          status: start.status - range,
          th: start.th - range,
          row: start.row - by,
        });
      }
      // far down: the column head stands right under the filter bar, on the grey ground of every table's head (#7367), and
      // rows fill the view from it to its foot (a windowed table draws the rows the view shows, the table's room above
      // them included)
      await scrollTo(page, 5000);
      expect(
        await page.evaluate(() => {
          const color = (selector: string) => getComputedStyle(document.querySelector(selector)!).backgroundColor;
          return { tabs: color(".k2-ohead-tabs"), head: color(".k2-table thead"), name: color(".k2-table thead th") };
        }),
      ).toEqual({ tabs: "rgb(255, 255, 255)", head: "rgb(248, 249, 250)", name: "rgb(248, 249, 250)" });
      const far = await page.evaluate(() => {
        const th = document.querySelector(".k2-table th")!.getBoundingClientRect();
        const row = (y: number) => document.elementFromPoint(300, y)?.closest(".k2-table tbody tr") != null;
        return { th: th.top, under: row(th.bottom + 2), foot: row(innerHeight - 4) };
      });
      expect(far).toEqual({ th: start.status - range, under: true, foot: true });
      // back at the top: the page as it started
      await scrollTo(page, 0);
      expect(await place(page)).toEqual(start);
    });
  }, 30_000);

  test(`${table}, 1440 px: the Tab key passes what faded out, and reaches it again once the head stands whole`, async () => {
    await withPage({ width: 1440, table }, async (page) => {
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-shrinks]") !== null);
      const next = async () => {
        await page.getByRole("button", { name: "Darf weg (214)" }).focus();
        await page.keyboard.press("Tab");
        return page.evaluate(() => document.activeElement?.closest(".k2-ohead-facts, .k2-ohead-tabs")?.className ?? "elsewhere");
      };
      expect(await next()).toBe("k2-ohead-facts");
      await settled(page);
      const range = (await place(page)).line - 60;
      await scrollTo(page, range);
      expect(await next()).toBe("k2-ohead-tabs");
      await scrollTo(page, 0);
      expect(await next()).toBe("k2-ohead-facts");
    });
  }, 30_000);

  test(`${table}, 1440 px: filtered down to its empty state, the head stands whole; with its rows back it gives way again`, async () => {
    await withPage({ width: 1440, table }, async (page) => {
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-shrinks]") !== null);
      const start = await place(page);
      await scrollTo(page, 300);
      expect((await place(page)).shrunk).toBe(true);
      await page.evaluate(() => window.__headShrinksEmpty!(true));
      await page.waitForFunction(() => document.querySelector(".k2-pane [data-k2-part='Empty']") !== null);
      await settled(page);
      const head = await page.evaluate(() => ({
        height: document.querySelector(".k2-ohead")!.getBoundingClientRect().height,
        shrinks: document.querySelector(".k2-pane")!.hasAttribute("data-head-shrinks"),
        margin: getComputedStyle(document.querySelector(".k2-pane > .k2-scroll")!).marginTop,
      }));
      expect(head).toEqual({ height: start.head, shrinks: false, margin: "0px" });
      await page.evaluate(() => window.__headShrinksEmpty!(false));
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-shrinks]") !== null);
      await settled(page);
      expect(await place(page)).toEqual(start);
      await scrollTo(page, 30);
      expect((await place(page)).head).toBe(start.head - 30);
    });
  }, 30_000);

  test(`${table}, 1440 px: a head that grows after it was measured (a font, a fact) is measured again`, async () => {
    await withPage({ width: 1440, table }, async (page) => {
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-shrinks]") !== null);
      const start = await place(page);
      await page.addStyleTag({ content: ".k2-ui .k2-ohead > .k2-ohead-facts { margin-top: 40px !important; }" });
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const grown = await place(page);
      // the rows start under the filter bar, as without the module
      expect({ head: grown.head, th: grown.th - grown.status }).toEqual({ head: start.head + 24, th: 0 });
      await scrollTo(page, 600);
      const given = await place(page);
      expect({ line: given.line, th: given.th - given.status, status: given.status }).toEqual({
        line: 60,
        th: 0,
        status: start.status - (start.line - 60),
      });
    });
  }, 30_000);

  for (const open of [
    { width: 1440, table, motion: "reduce" },
    { width: 1440, table, phone: true, narrow: true },
  ] as const)
    test(`${table}, 1440 px, ${"narrow" in open ? "a narrow pane with the phone's list" : "less motion"}: the head gives nothing away`, async () => {
      await withPage(open, async (page, server) => {
        const start = await place(page);
        expect(start).toEqual(server);
        if ("narrow" in open) {
          // the list starts under the filter bar
          const first = await page.evaluate(() => document.querySelector(".k2-table-phone .k2-row")!.getBoundingClientRect().top);
          expect(first).toBeGreaterThanOrEqual(start.status);
          // the column scrolls the list; the head stays whole above it
          await page.evaluate(() => {
            document.querySelector(".k2-pane > .k2-scroll")!.scrollTop = 200;
          });
          await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          const now = await place(page);
          expect({ head: now.head, tabs: now.tabs, status: now.status, shrinks: now.shrinks }).toEqual({
            head: start.head,
            tabs: start.tabs,
            status: start.status,
            shrinks: false,
          });
          return;
        }
        await scrollTo(page, 200);
        const now = await place(page);
        expect({ head: now.head, tabs: now.tabs, status: now.status, shrinks: now.shrinks }).toEqual({
          head: start.head,
          tabs: start.tabs,
          status: start.status,
          shrinks: false,
        });
      });
    }, 30_000);
}
