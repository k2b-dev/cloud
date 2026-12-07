import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-shrinks.client";
import type { Shrinks } from "../../test/v2-head-shrinks.fixture";

// A windowed table (`Table virtual`) whose rows stand taller than their estimate, as on the phone where their cells
// wrap: a row the view holds moves by exactly what the view scrolls, down and back up, also while rows leave and come
// into the window above it. The window places a row it drew by its drawn height, not by its estimate.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}";

let browser: Browser;
let client: string;
let render: (props: Shrinks) => { html: string; script: string };
beforeAll(async () => {
  const serverFile = resolve(mkdtempSync(resolve(tmpdir(), "k2-table-virtual-wrap-")), "server.js");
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

/** The rows' scroller: the table where it shows and scrolls, else the column with the phone's list. */
const scroller = `(() => {
  const table = document.querySelector(".k2-scroll > .k2-table-scroll");
  const style = table && getComputedStyle(table);
  return style && style.display !== "none" && /^(auto|scroll)$/.test(style.overflowY) ? table : document.querySelector(".k2-pane > .k2-scroll");
})()`;

/** The rows drawn in the view, by their name, with where each stands; and how tall they are. */
const rows = (page: Page) =>
  page.evaluate(`(() => {
    const view = ${scroller}.getBoundingClientRect();
    const out = {};
    for (const row of document.querySelectorAll(".k2-table tbody tr[data-virtual-index], .k2-table-phone .k2-row")) {
      const box = row.getBoundingClientRect();
      const name = row.textContent.match(/Posten \\d+ ·/)?.[0];
      if (name && box.height > 0 && box.top >= view.top - 0.5 && box.bottom <= view.bottom + 0.5) out[name] = { top: box.top, height: box.height };
    }
    return out;
  })()`) as Promise<Record<string, { top: number; height: number }>>;

for (const phone of [false, true])
  test(`${phone ? "the phone's list" : "the table"} at 390 px: a row in view moves by what the view scrolls, down and back`, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      const props: Shrinks = { table: "virtual", phone };
      const { html, script } = render(props);
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8">${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
      );
      await page.evaluate((props) => {
        window.__headShrinks = props;
      }, props);
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Hydrated === true);
      await settled(page);
      // the rows stand taller than the table's estimate of 40 px, as their cells wrap
      const first = await rows(page);
      if (!phone) expect(Math.max(...Object.values(first).map((row) => row.height))).toBeGreaterThan(40);
      const moves: string[] = [];
      let at = 0;
      for (const to of [150, 400, 700, 1000, 1400, 1800, 1500, 1100, 800, 500, 200, 0]) {
        const before = await rows(page);
        await page.evaluate(`${scroller}.scrollTop = ${to}`);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        await settled(page);
        const by = ((await page.evaluate(`${scroller}.scrollTop`)) as number) - at;
        at += by;
        const after = await rows(page);
        // every row in view before and after the step moved by exactly the step
        for (const [name, row] of Object.entries(after)) {
          const was = before[name];
          if (was && Math.abs(was.top - by - row.top) > 0.5) moves.push(`${name} at ${to}: ${was.top - by} -> ${row.top}`);
        }
      }
      expect(moves).toEqual([]);
      // a jump to the end draws the last rows there, the last one at the view's foot
      await page.evaluate(`${scroller}.scrollTop = ${scroller}.scrollHeight`);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await settled(page);
      const end = await page.evaluate(`(() => {
        const view = ${scroller}.getBoundingClientRect();
        const rows = [...document.querySelectorAll(".k2-table tbody tr[data-virtual-index], .k2-table-phone .k2-row")];
        const last = rows.find((row) => row.textContent.includes("Posten 214 ·"))?.getBoundingClientRect();
        return last ? Math.abs(Math.round(view.bottom - last.bottom)) : null;
      })()`);
      expect(end).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
