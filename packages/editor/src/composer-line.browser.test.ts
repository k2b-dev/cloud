import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../ui/test/browser";
import { solidTestPlugin } from "../../ui/test/solid-test-plugin";

// A band that rests as one line (`rest="line"`, composer-line.browser-fixture.tsx): one line with the symbol, the
// placeholder and the ways at its end, no foot; the placeholder takes the line's free room; a click or Enter on it
// starts writing, and the open band stands where the line stood. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = [resolve(import.meta.dir, "../../ui/src/v2/v2.css"), resolve(import.meta.dir, "composer.css")]
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "composer-line.browser-fixture.tsx")],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [solidTestPlugin()],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the composer line fixture.");
  bundle = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page) => {
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.addScriptTag({ content: bundle });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
};

const measure = (page: Page) =>
  page.evaluate(() => {
    const composer = document.querySelector<HTMLElement>(".k2-composer")!;
    const start = document.querySelector<HTMLElement>(".k2-composer-start");
    const end = document.querySelector<HTMLElement>(".k2-composer-head-end");
    const box = composer.getBoundingClientRect();
    return {
      rest: composer.dataset.rest ?? null,
      top: Math.round(box.top),
      height: Math.round(box.height),
      foot: document.querySelector(".k2-composer-foot") !== null,
      write: document.querySelector(".k2-composer-write") !== null,
      startWidth: start ? Math.round(start.getBoundingClientRect().width) : 0,
      startFont: start ? getComputedStyle(start).fontSize : null,
      startToEnd: start && end ? Math.round(end.getBoundingClientRect().left - start.getBoundingClientRect().right) : null,
      next: Math.round(document.getElementById("next")!.getBoundingClientRect().top),
    };
  });

test("the resting line is one line of 54 px without a foot; the placeholder fills the room up to the ways", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await open(page);
    const line = await measure(page);
    // 13 px, the 28 px of the ways (the placeholder's 26 px line beside them), 13 px, and the band's line under it
    expect(line).toMatchObject({ rest: "line", top: 0, height: 55, foot: false, write: false, startFont: "15.5px", startToEnd: 10 });
    expect(line.startWidth).toBeGreaterThan(600);
    expect(line.next).toBeGreaterThanOrEqual(55);
    // the ways at its end keep their own click
    await page.getByRole("button", { name: "Weiterleiten" }).click();
    expect(await page.evaluate(() => window.__k2Forwards)).toBe(1);
    await settled(page);
    expect((await measure(page)).rest).toBe("line");
    // a click in the free room after the words starts writing; the band opens in the line's place
    const start = page.getByRole("button", { name: "Antwort an Holzwerk Brandt schreiben …" });
    const box = (await start.boundingBox())!;
    await page.mouse.click(box.x + box.width - 20, box.y + box.height / 2);
    await settled(page);
    const opened = await measure(page);
    expect(opened).toMatchObject({ rest: null, top: 0, foot: true, write: true });
    expect(opened.height).toBeGreaterThan(line.height);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("keyboard: Tab reaches the placeholder, then the ways; Enter on the placeholder starts writing", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await open(page);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Antwort an Holzwerk Brandt schreiben …");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Weiterleiten");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await measure(page)).toMatchObject({ rest: null, foot: true });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
