import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-port-row-edge.client";
import { measureV2Layout } from "./testing";

// A v2 Row in markup ported from a mockup (test/v2-port-row-edge.client.tsx): where it stands directly in the port's
// own column it starts at that column's edge (its text and its line), as spaces-v2-mockup v7 draws the Workflow tab's
// status rows; a row at a level keeps its steps; a Row in a v2 List or Section keeps the text edge of its primitive.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-port-row-edge.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, dark: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const edges = (page: Page) =>
  page.evaluate(() => {
    const col = document.querySelector<HTMLElement>('[data-probe="col"]')!.getBoundingClientRect();
    const rowOf = (text: string) => [...document.querySelectorAll<HTMLElement>(".k2-row")].find((row) => row.textContent?.includes(text))!;
    const at = (text: string) => {
      const row = rowOf(text);
      const box = row.getBoundingClientRect();
      const lead = row.querySelector(".k2-row-lead")!.getBoundingClientRect();
      return { lead: Math.round(lead.left - box.left), left: Math.round(box.left - col.left), right: Math.round(col.right - box.right) };
    };
    const pane = document.querySelector(".k2-pane")!.getBoundingClientRect();
    const blocked = rowOf("Blocked").querySelector(".k2-row-lead")!.getBoundingClientRect();
    return {
      backlog: at("Backlog"),
      level: at("Planned · Review"),
      list: at("In a v2 list"),
      section: Math.round(blocked.left - pane.left),
    };
  });

for (const width of [1440, 1024, 390])
  for (const dark of [false, true])
    test(`at ${width}${dark ? " in dark" : ""} a Row in ported markup starts at the port's column; in a v2 List or Section it keeps its edge`, async () => {
      await withPage(width, dark, async (page) => {
        const { backlog, level, list, section } = await edges(page);
        // the row spans the column, its symbol on the column's edge
        expect(backlog).toEqual({ lead: 0, left: 0, right: 0 });
        // a row at a level keeps its one step
        expect(level.lead).toBeGreaterThan(0);
        // a row in a v2 List keeps the list's text edge, and so does one in a Section on the pane
        expect(list.lead).toBeGreaterThan(0);
        expect(section).toBe(width < 768 ? 16 : 20);
        expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
      });
    });
