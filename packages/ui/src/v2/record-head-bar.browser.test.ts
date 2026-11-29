import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-bar.client";
import { measureV2Layout } from "./testing";

// A record head's bar (RecordHead bar, test/v2-record-head-bar.client.tsx, spaces-v2-mockup v7 item head): a Bar on the
// tint above the name, 52 px, with no line under it and its controls (28 px) on the head's text edge, 4 px above the
// name's row; and a Bar's main action marked `floats` leaves it on the phone wherever the bar stands, as in a head.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-head-bar.client.tsx", "dom"), launchBrowser()]);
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

const geometry = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>(".k2-ohead")!;
    const bar = head.querySelector<HTMLElement>(".k2-ohead-bar > .k2-bar")!;
    const top = head.querySelector<HTMLElement>(".k2-ohead-top")!.getBoundingClientRect();
    const sign = head.querySelector<HTMLElement>(".k2-ohead-top > .k2-mk")!.getBoundingClientRect();
    const first = bar.querySelector<HTMLElement>(".k2-btn")!.getBoundingClientRect();
    const box = bar.getBoundingClientRect();
    const visible = (element: Element | null) => !!element && element.getClientRects().length > 0;
    const floats = [...document.querySelectorAll<HTMLElement>(".k2-bar [data-floats]")];
    return {
      line: getComputedStyle(bar).borderBottomWidth,
      height: Math.round(box.height),
      atHeadTop: Math.round(box.top - head.getBoundingClientRect().top),
      edge: Math.round(first.left - sign.left),
      button: Math.round(first.height),
      gap: Math.round(top.top - box.bottom),
      floats: floats.map(visible),
      deeds: visible(bar.querySelector('[aria-label="Weitere Aktionen"]')),
    };
  });

for (const width of [1440, 1024])
  for (const dark of [false, true])
    test(`at ${width}${dark ? " in dark" : ""} a record head's bar stands on the tint without a line, on the head's edge, above the name`, async () => {
      await withPage(width, dark, async (page) => {
        expect(await geometry(page)).toEqual({
          line: "0px",
          height: 52,
          atHeadTop: 0,
          edge: 0,
          button: 28,
          gap: 4,
          floats: [true, true],
          deeds: true,
        });
        expect((await measureV2Layout(page)).problems).toEqual([]);
      });
    });

test("at 390 a bar's twin of the floating main action leaves it wherever the bar stands; the other deeds stay", async () => {
  await withPage(390, false, async (page) => {
    const found = await geometry(page);
    expect(found.floats).toEqual([false, false]);
    expect(found.deeds).toBe(true);
    expect(found.line).toBe("0px");
  });
});
