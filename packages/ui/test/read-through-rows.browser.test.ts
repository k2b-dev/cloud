import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { browserName, launchBrowser, launchHookMs, readThroughRows } from "../test/browser";

// A table that draws only the rows in view, and draws them late, as a busy engine does.
const ROWS = 60;
const HEIGHT = 30;
const page = `<style>.view{height:240px;overflow:auto}table{border-collapse:collapse;width:100%}thead{position:sticky;top:0}
tr{height:${HEIGHT}px}td,th{padding:0;background:white}</style>
<div class="view"><table aria-rowcount="${ROWS + 1}"><thead><tr><th>Row</th></tr></thead><tbody></tbody></table></div>
<script>
  const view = document.querySelector(".view");
  const gap = (rows) => '<tr class="k2-virtual-gap" aria-hidden="true" style="height:' + rows * ${HEIGHT} + 'px"><td></td></tr>';
  const draw = () => {
    const first = Math.floor(view.scrollTop / ${HEIGHT});
    const last = Math.min(${ROWS}, first + 9);
    let rows = gap(first);
    for (let at = first; at < last; at++) rows += '<tr aria-rowindex="' + (at + 2) + '"><td>Note ' + (at + 1) + "</td></tr>";
    view.querySelector("tbody").innerHTML = rows + gap(${ROWS} - last);
  };
  view.addEventListener("scroll", () => setTimeout(draw, 200));
  draw();
</script>`;

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test(`${browserName}: reading through a table waits for the rows of each place, up to the last one`, async () => {
  const tab = await browser.newPage();
  try {
    await tab.setContent(page);
    const view = tab.locator(".view");
    await view.evaluate((element) => {
      element.scrollTop = 90;
    });
    const found = new Set<string>();
    await readThroughRows(view, async () => {
      for (const text of await view.locator("tbody tr[aria-rowindex]").allTextContents()) found.add(text);
    });
    expect([...found]).toEqual(Array.from({ length: ROWS }, (_, at) => `Note ${at + 1}`));
    expect(await view.evaluate((element) => element.scrollTop)).toBe(90);
  } finally {
    await tab.close();
  }
}, 30_000);
