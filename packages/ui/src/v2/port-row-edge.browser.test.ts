import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-port-row-edge.client";
import { measureV2Layout } from "./testing";

// A v2 Row, Facts, Empty or Section in markup ported from a mockup (test/v2-port-row-edge.client.tsx), and a Notice's
// band: where it stands directly in the port's own column it starts at that column's edge (its text and its line), as
// spaces-v2-mockup v7 draws the Workflow tab's status rows; a row at a level keeps its steps; what stands in a v2 List,
// and a Row in a Section of the pane, keeps the text edge of its primitive, and a dialog keeps its own.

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
        expect(section).toBe(width < 1024 ? 16 : 20);
        expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
      });
    });

for (const width of [1440, 390])
  test(`at ${width} a flush List in ported markup starts and ends at the port's edge, its faces and marks at 22 px`, async () => {
    await withPage(width, false, async (page) => {
      const rows = await page.locator(".k2-list[data-flush] > .k2-row").evaluateAll((rows) => {
        const col = document.querySelector<HTMLElement>('[data-probe="own"]')!.getBoundingClientRect();
        return rows.map((row) => {
          const sign = row.querySelector(".k2-row-lead > :is(.k2-av, .k2-mk)")!.getBoundingClientRect();
          const end = row.querySelector(".k2-row-end")!.getBoundingClientRect();
          return {
            sign: [Math.round(sign.width), Math.round(sign.height)],
            left: Math.round(sign.left - col.left),
            end: Math.round(col.right - end.right),
          };
        });
      });
      console.info("flush list", width, JSON.stringify(rows));
      expect(rows).toEqual(Array(3).fill({ sign: [22, 22], left: 0, end: 0 }));
      expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
    });
  });

for (const width of [1440, 1024, 390])
  test(`at ${width} Facts, an Empty, a Notice's band and a Section in ported markup start at the port's column`, async () => {
    await withPage(width, false, async (page) => {
      await page.getByRole("button", { name: "Scopes", exact: true }).click();
      await page.locator(".k2-group-body .k2-notice").waitFor();
      await settled(page);
      const found = await page.evaluate(() => {
        const col = document.querySelector<HTMLElement>('[data-probe="col"]')!;
        const own = document.querySelector<HTMLElement>('[data-probe="own"]')!;
        const left = (root: HTMLElement, selector: string) =>
          Math.round(root.querySelector(selector)!.getBoundingClientRect().left - root.getBoundingClientRect().left);
        // a state has its motif and words in the middle of the column: how far off it they stand
        const middle = (root: HTMLElement, selector: string) => {
          const column = root.getBoundingClientRect();
          const motif = root.querySelector(`${selector} > .k2-ill`)!.getBoundingClientRect();
          return Math.abs(Math.round(motif.left + motif.width / 2 - column.left - column.width / 2));
        };
        const notice = col.querySelector(".k2-notice")!.getBoundingClientRect();
        return {
          facts: left(col, ":scope > .k2-facts dt"),
          empty: middle(col, ":scope > .k2-state"),
          notice: left(col, ":scope > .k2-notice"),
          noticeEnd: Math.round(col.getBoundingClientRect().right - notice.right),
          title: left(col, ":scope > .k2-sec .k2-sh > h2"),
          summary: Math.round(
            col.querySelector(".k2-sec-summary")!.getBoundingClientRect().left +
              Number.parseFloat(getComputedStyle(col.querySelector(".k2-sec-summary")!).paddingLeft) -
              col.getBoundingClientRect().left,
          ),
          row: left(col, ":scope > .k2-sec .k2-row-lead"),
          sectionFacts: left(col, ":scope > .k2-sec .k2-facts dt"),
          // at the root of a port, and in a v2 List
          own: middle(own, ":scope > .k2-state"),
          // in a folded Group of the Section: on the Group's own text edge inside its frame
          // (a notice is a band across the Group's body: its sign stands on that edge)
          group: [".k2-row-lead", ".k2-facts dt", ".k2-notice > .k2-icon"].map((selector) => {
            const frame = col.querySelector<HTMLElement>(".k2-group")!;
            const part = frame.querySelector(`.k2-group-body ${selector}`)!.getBoundingClientRect();
            return Math.round(part.left - frame.getBoundingClientRect().left - frame.clientLeft);
          }),
          list: left(col, ".k2-list .k2-facts dt"),
        };
      });
      console.info("port edges", width, JSON.stringify(found));
      expect(found).toEqual({
        facts: 0,
        empty: 0,
        notice: 0,
        noticeEnd: 0,
        title: 0,
        summary: 0,
        row: 0,
        sectionFacts: 0,
        own: 0,
        group: Array(3).fill(width < 1024 ? 12 : 16),
        list: width < 1024 ? 16 : 20,
      });
      // a dialog opened from that Section keeps the edge of a dialog
      await page.getByRole("button", { name: "New key", exact: true }).click();
      await page.getByRole("dialog").waitFor();
      await settled(page);
      const edges = await page.getByRole("dialog").evaluate((element) => {
        const box = element.getBoundingClientRect();
        return [element.querySelector(".k2-dialog-title")!, element.querySelector(".k2-facts dt")!].map((part) =>
          Math.round(part.getBoundingClientRect().left - box.left - element.clientLeft),
        );
      });
      const edge = width < 1024 ? 16 : 20;
      expect(edges).toEqual([edge, edge]);
    });
  });
