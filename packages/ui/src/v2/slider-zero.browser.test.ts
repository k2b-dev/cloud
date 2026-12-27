import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import { cases } from "../../test/v2-slider-zero.cases";
import type {} from "../../test/v2-slider-zero.client";

// A `Slider` whose range lies on both sides of 0 fills its track from 0 to the thumb; every other one fills from its
// start. Measured in the server's markup before the browser's script runs, and again once the page is live.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "body { margin: 0; padding: 16px; } #root { width: 320px; }";

let browser: Browser;
let client: string;
let server: { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-slider-zero-"));
beforeAll(async () => {
  const file = resolve(temp, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-slider-zero.server.tsx", "ssr"));
  const { render }: { render: () => typeof server } = await import(file);
  server = render();
  [client, browser] = await Promise.all([bundleV2Entry("v2-slider-zero.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

const withPage = async (run: (page: Page, hydrate: () => Promise<void>) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 1100 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8">${server.script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await settled(page);
    await run(page, async () => {
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
    });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The blue part and the thumb's middle of each named slider, as percent of the track from the side it starts on. */
const read = (page: Page, names: string[]) =>
  page.evaluate(
    (names) =>
      names.map((name) => {
        const host = document.querySelector(`[data-case="${name}"]`)!;
        const track = host.querySelector(".k2-slider-track")!.getBoundingClientRect();
        const fill = host.querySelector(".k2-slider-fill")!.getBoundingClientRect();
        const thumb = host.querySelector(".k2-slider-thumb")!.getBoundingClientRect();
        const rtl = host.getAttribute("dir") === "rtl";
        const at = (x: number) => ((rtl ? track.right - x : x - track.left) / track.width) * 100;
        const ends = [at(fill.left), at(fill.right)].sort((a, b) => a - b);
        return { from: ends[0]!, to: ends[1]!, width: fill.width, thumb: at(thumb.left + thumb.width / 2), track: track.width };
      }),
    names,
  );

/** Where the fill must lie for a value on a range. */
const expected = (min: number, max: number, value: number) => {
  const percent = (number: number) => ((Math.min(max, Math.max(min, number)) - min) / (max - min)) * 100;
  const start = min < 0 && max > 0 ? percent(0) : 0;
  return { from: Math.min(start, percent(value)), to: Math.max(start, percent(value)) };
};

type Want = { name: string; min: number; max: number; value: number };

/** Each fill within a quarter of a pixel of its place, under the middle of the thumb; at 0 nothing blue at all. */
const check = async (page: Page, ...wanted: Want[]) => {
  await settled(page);
  const measured = await read(
    page,
    wanted.map((one) => one.name),
  );
  wanted.forEach(({ name, min, max, value }, index) => {
    const found = measured[index]!;
    const want = expected(min, max, value);
    const near = (100 / found.track) * 0.25;
    const placed = Math.abs(found.from - want.from) < near && Math.abs(found.to - want.to) < near;
    expect({ name, placed, found: [found.from, found.to], want }).toEqual({ name, placed: true, found: [found.from, found.to], want });
    if (want.from === want.to) return void expect({ name, width: found.width }).toEqual({ name, width: 0 });
    const offThumb = Math.min(Math.abs(found.thumb - found.from), Math.abs(found.thumb - found.to));
    expect({ name, underThumb: offThumb < (100 / found.track) * 1.5 }).toEqual({ name, underThumb: true });
  });
};

const all = (page: Page) =>
  check(page, ...cases.map(({ name, min = 0, max = 100, value }) => ({ name, min, max, value })), {
    name: "live",
    min: -100,
    max: 100,
    value: 40,
  });

test("the server's first paint fills every slider from the right place, and nothing moves when the page is live", async () => {
  await withPage(async (page, hydrate) => {
    await all(page);
    const boxes = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".k2-slider-fill, .k2-slider-thumb")].map((part) => {
          const box = part.getBoundingClientRect();
          return [box.x, box.y, box.width, box.height].map((number) => Math.round(number * 100) / 100);
        }),
      );
    const before = await boxes();
    await hydrate();
    expect(await boxes()).toEqual(before);
    await all(page);
  });
});

test("the fill follows the keyboard across 0 and a range changed while it is open; the spoken value is the number", async () => {
  await withPage(async (page, hydrate) => {
    await hydrate();
    const at = (value: number) => ({ name: "full-zero", min: -100, max: 100, value });
    const thumb = page.locator('[data-case="full-zero"]').getByRole("slider");
    await thumb.press("ArrowLeft");
    await check(page, at(-1));
    expect(await thumb.getAttribute("aria-valuetext")).toBe("-1");
    await thumb.press("ArrowRight");
    await check(page, at(0));
    await thumb.press("PageUp");
    await check(page, at(10));
    await thumb.press("Home");
    await check(page, at(-100));
    await thumb.press("End");
    await check(page, at(100));
    expect(await thumb.inputValue()).toBe("100");
    for (const [min, max] of [
      [0, 100],
      [-100, 50],
      [20, 80],
      [-50, 200],
    ] as const) {
      await page.evaluate(([min, max]) => window.__k2SliderRange!(min, max), [min, max] as const);
      await check(page, { name: "live", min, max, value: 40 });
    }
  });
});
