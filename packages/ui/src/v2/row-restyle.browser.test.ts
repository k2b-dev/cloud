import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { browserName, launchBrowser, launchHookMs, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-restyle.client";

// One row comes or goes: the browser works out the styles of that row, and not the lines, the time, the marks and the end
// of the other rows (#7758). Counted in Chromium, which names the elements; no time is measured, so a slow machine changes
// nothing. Left over from #7758: buttons, links, icons and boxes in the rows, which questions of the page around the list
// name, and the rows themselves, which the line under the last one counts.

const source = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const sheets = { "v2.css": source, "the shipped sheet": shippedV2Css(source) };
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-restyle.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Trace = { name: string; args?: { data?: { nodeId?: number; nodeName?: string } } };

/** The first class of each element that the browser styles again while `change` runs, and how often. */
const styledAgain = async (page: Page, change: () => void | Promise<void>): Promise<Map<string, number>> => {
  const cdp = await page.context().newCDPSession(page);
  const events: Trace[] = [];
  cdp.on("Tracing.dataCollected", ({ value }) => events.push(...(value as unknown as Trace[])));
  await cdp.send("Tracing.start", {
    transferMode: "ReportEvents",
    traceConfig: { includedCategories: ["disabled-by-default-devtools.timeline.invalidationTracking"] },
  });
  await change();
  await settled(page);
  const complete = new Promise((done) => cdp.once("Tracing.tracingComplete", done));
  await cdp.send("Tracing.end");
  await complete;
  await cdp.detach();
  const nodes = new Map<number, string>();
  for (const { name, args } of events) {
    if (name !== "StyleRecalcInvalidationTracking" || args?.data?.nodeId === undefined) continue;
    nodes.set(args.data.nodeId, /class='([^' ]*)/.exec(args.data.nodeName ?? "")?.[1] ?? args.data.nodeName ?? "");
  }
  const counts = new Map<string, number>();
  for (const name of nodes.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
};

const ROWS = 30;
if (browserName === "chromium")
  for (const [sheet, css] of Object.entries(sheets))
    for (const [list, width] of [
      ["choice", 1440],
      ["choice", 390],
      ["no-choice", 1440],
      ["section", 1440],
      ["section-rows", 1440],
      ["group", 1440],
      ["table", 390],
    ] as const)
      test(`${sheet}, ${list} at ${width} px: one row that comes or goes leaves the parts of the other rows alone`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 800 } });
        try {
          await page.route("http://row-restyle.test/**", (route) =>
            route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en"><meta charset="utf-8"><style>${css}</style><body class="k2-ui"><div id="root"></div></body></html>`,
            }),
          );
          await page.goto(`http://row-restyle.test/?list=${list}&rows=${ROWS}`);
          await page.addScriptTag({ content: client });
          await page.waitForFunction(() => window.__k2Mounted === true);
          await settled(page);
          const again: string[] = [];
          for (const at of [0, ROWS / 2, ROWS - 1]) {
            const gone = await styledAgain(page, () => page.evaluate((row) => window.__k2TakeRow!(row), at));
            const back = await styledAgain(page, () => page.evaluate(() => window.__k2PutRowsBack!()));
            // a row has one of each part; as many as half of the rows means every row
            for (const [change, counts] of [
              ["goes", gone],
              ["comes back", back],
            ] as const)
              for (const [name, count] of counts)
                if (name.startsWith("k2-row-") && count >= ROWS / 2 - 1) again.push(`row ${at + 1} ${change}: ${count} × ${name}`);
          }
          // Something asks with `:has()` and then names these parts. End the selector with the `:has()`, set a custom
          // property there and read it in the part with `var()`, as `--k2-list-box` and `--k2-press-l1` in v2.css.
          expect(again).toEqual([]);
        } finally {
          await page.close();
        }
      }, 30_000);
