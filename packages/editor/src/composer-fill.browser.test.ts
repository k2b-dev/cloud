import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../ui/test/browser";
import { solidTestPlugin } from "../../ui/test/solid-test-plugin";

// The composer as a new message's window (composer-fill.browser-fixture.tsx): the labels of the rows stand on one
// column, the rows and the foot keep their place while a long text scrolls between them, and the room around the text
// starts writing. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = [resolve(import.meta.dir, "../../ui/src/v2/v2.css"), resolve(import.meta.dir, "composer.css")]
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "composer-fill.browser-fixture.tsx")],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [solidTestPlugin()],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the composer fill fixture.");
  bundle = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("a fill keeps its rows and foot in the window while the text scrolls, with the labels on one column", async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 700 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    const measure = () =>
      page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const rows = [...document.querySelectorAll<HTMLElement>(".k2-composer-field")];
        const write = document.querySelector<HTMLElement>(".k2-composer-write")!;
        return {
          labels: rows.map((row) => row.querySelector(".k2-composer-field-label")!.textContent),
          labelLeft: new Set(rows.map((row) => Math.round(row.querySelector(".k2-composer-field-label")!.getBoundingClientRect().left)))
            .size,
          valueLeft: new Set(rows.map((row) => Math.round(row.querySelector(".k2-composer-field-value")!.getBoundingClientRect().left)))
            .size,
          rowHeights: rows.map((row) => Math.round(row.getBoundingClientRect().height)),
          endRight: Math.round(box(".k2-composer-field-end").right),
          windowRight: Math.round(box("#window").right),
          firstRowTop: Math.round(rows[0]!.getBoundingClientRect().top),
          footBottom: Math.round(box(".k2-composer-foot").bottom),
          windowTop: Math.round(box("#window").top),
          windowBottom: Math.round(box("#window").bottom),
          scrolls: write.scrollHeight > write.clientHeight,
          // Send as a split button: its chevron is a symbol alone, yet no small muted tool
          send: [...document.querySelectorAll<HTMLElement>(".k2-split-btn > .k2-btn")]
            .filter((button) => button.getClientRects().length > 0)
            .map((button) => ({
              height: Math.round(button.getBoundingClientRect().height),
              ink: getComputedStyle(button.querySelector(".k2-icon")!).color,
            })),
        };
      });
    const before = await measure();
    expect(before.labels).toEqual(["Von", "An", "Betreff"]);
    expect(before.labelLeft).toBe(1);
    expect(before.valueLeft).toBe(1);
    expect(before.rowHeights).toEqual([40, 40, 40]);
    expect(before.firstRowTop).toBe(before.windowTop);
    expect(before.footBottom).toBe(before.windowBottom);
    expect(before.windowRight - before.endRight).toBeLessThanOrEqual(16);
    expect(before.scrolls).toBe(true);
    expect(before.send).toHaveLength(2);
    expect(before.send[1]).toEqual(before.send[0]);
    expect(before.send[0]!.height).toBeGreaterThan(28);
    await page.locator(".k2-composer-write").evaluate((write) => {
      write.scrollTop = write.scrollHeight;
    });
    const after = await measure();
    expect(after.firstRowTop).toBe(before.firstRowTop);
    expect(after.footBottom).toBe(before.footBottom);
    // The room around the text starts writing; the text itself takes its own click.
    const write = await page.locator(".k2-composer-write").boundingBox();
    await page.mouse.click(write!.x + 4, write!.y + 4);
    expect(await page.evaluate(() => window.__k2Writes)).toBe(1);
    await page.locator(".k2-composer-write").evaluate((write) => {
      write.scrollTop = 0;
    });
    await page.locator("#text p").first().click();
    expect(await page.evaluate(() => window.__k2Writes)).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
