import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";

// `Inline wrap` (a picker's chips and its add button) wraps wherever it stands, also in a box that is no v2 column,
// such as a field's control or a ported value (Grids' record on a 320 px phone ran "Hinzufügen" past the screen's edge);
// a plain `Inline` there stays one line, and a line that fits stays one line.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const line = (wrap: boolean) =>
  `<div class="k2-inline" data-k2-part="Inline"${wrap ? " data-wrap" : ""}>` +
  `<span class="thing" style="display:block;width:96px;height:28px"></span>` +
  `<span class="thing" style="display:block;width:110px;height:36px"></span></div>`;

test("an Inline with wrap wraps in a narrow box that is no column; one that fits stays one line", async () => {
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><style>${css}</style></head><body class="k2-ui">` +
        `<dl style="display:flex"><dd id="narrow" style="display:flex;width:180px;margin:0">${line(true)}</dd></dl>` +
        `<div id="wide" style="display:flex;width:300px">${line(true)}</div>` +
        `<div id="plain" style="display:flex;width:180px">${line(false)}</div></body></html>`,
    );
    await settled(page);
    const measure = (id: string) =>
      page.evaluate((box) => {
        const outer = document.getElementById(box)!.getBoundingClientRect();
        const things = [...document.querySelectorAll(`#${box} .thing`)].map((thing) => thing.getBoundingClientRect());
        return {
          // things of one line stand centred on it, so a line is told by its middle
          rows: new Set(things.map((thing) => Math.round(thing.top + thing.height / 2))).size,
          inside: things.every((thing) => thing.right <= outer.right + 0.5),
          gap: things.length === 2 ? Math.round(things[1]!.top - things[0]!.bottom) : 0,
        };
      }, id);
    // too narrow: two lines, 8 px apart, nothing past the edge
    expect(await measure("narrow")).toEqual({ rows: 2, inside: true, gap: 8 });
    // room enough: one line
    expect((await measure("wide")).rows).toBe(1);
    // a plain Inline outside a column stays one line (and cuts what does not fit)
    expect((await measure("plain")).rows).toBe(1);
  } finally {
    await page.close();
  }
});
