import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-color-wheel.client";

// The drawn pixels of a colour's picker, light and dark, at one and two pixels per CSS pixel: the ends of its bars, and the
// line that means "no colour". Page: test/v2-color-wheel.client.tsx.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "body { margin: 0; height: 100vh; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-color-wheel.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (dark: boolean, scale: number, run: (page: Page) => Promise<void>) => {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: scale,
    reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    await page.setContent(
      `<!doctype html><html lang="en" class="${dark ? "dark" : ""}"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

type Area = { x: number; y: number; width: number; height: number };
type Rgb = readonly [number, number, number];
/** The pixels of a part of the page; `at` takes a pixel of the screen. */
const pixelsOf = async (page: Page, clip: Area) => {
  const png = (await page.screenshot({ clip })).toString("base64");
  const { width, height, data } = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = `data:image/png;base64,${source}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const bytes = context.getImageData(0, 0, canvas.width, canvas.height).data;
    return { width: canvas.width, height: canvas.height, data: Array.from(bytes) };
  }, png);
  const at = (x: number, y: number): Rgb => {
    const from = (y * width + x) * 4;
    return [data[from] ?? 0, data[from + 1] ?? 0, data[from + 2] ?? 0];
  };
  return { width, height, at };
};
const apart = (a: Rgb, b: Rgb) => Math.max(...a.map((value, channel) => Math.abs(value - (b[channel] ?? 0))));

/**
 * Draws the whole panel again. After a small change a browser draws only a piece of it, and smooths the edge of that piece in
 * another way, which would count as a difference.
 */
const drawAnew = (page: Page) =>
  page.locator(".k2-color-pop").evaluate(async (panel: HTMLElement) => {
    const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    panel.style.background = "#888888";
    await frames();
    panel.style.background = "";
    await frames();
  });

const boxOf = async (target: Locator) => (await target.boundingBox())!;

/**
 * Where a bar shows beyond the middle of a handle at its end and outside that handle: the pixels that differ between a
 * picture with the bar and one without it. What is left of a bar differs each time; how a browser smooths does not.
 */
const beyond = async (page: Page, selector: string, track: Area, thumb: number, scale: number, ends: readonly ("left" | "right")[]) => {
  const clip = { x: Math.floor(track.x) - 10, y: Math.floor(track.y), width: Math.ceil(track.width) + 20, height: Math.ceil(track.height) };
  const middle = track.y + track.height / 2 - clip.y;
  const left = track.x - clip.x + thumb / 2;
  const right = left + track.width - thumb;
  const once = async () => {
    await drawAnew(page);
    const shown = await pixelsOf(page, clip);
    const style = await page.addStyleTag({ content: `${selector}::before { visibility: hidden !important; }` });
    await drawAnew(page);
    const hidden = await pixelsOf(page, clip);
    await style.evaluate((element) => element.parentNode?.removeChild(element));
    const found = new Set<string>();
    let inside = 0;
    for (let y = 0; y < shown.height; y++)
      for (let x = 0; x < shown.width; x++) {
        if (!apart(shown.at(x, y), hidden.at(x, y))) continue;
        const [cssX, cssY] = [(x + 0.5) / scale, (y + 0.5) / scale];
        const end = cssX <= left ? "left" : cssX >= right ? "right" : undefined;
        if (!end) inside++;
        else if (ends.includes(end) && Math.hypot(cssX - (end === "left" ? left : right), cssY - middle) >= thumb / 2 - 0.75 / scale)
          found.add(`${x},${y}`);
      }
    return { found, inside, shown };
  };
  let { found, inside, shown } = await once();
  // the comparison sees the bar at all
  expect(inside).toBeGreaterThan(track.width);
  for (let again = 0; found.size && again < 3; again++) {
    const next = (await once()).found;
    found = new Set([...found].filter((place) => next.has(place)));
  }
  return { left: [...found], colourAt: (x: number) => shown.at(Math.floor((left + x) * scale), Math.floor(middle * scale)) };
};

for (const dark of [false, true])
  for (const scale of [1, 2]) {
    const view = `${dark ? "dark" : "light"}, ${scale}x`;
    test(`${view}: at the end of a bar the handle's middle is the end of the colours, and nothing of the bar shows beyond it`, async () => {
      await withPage(dark, scale, async (page) => {
        await page.locator(".k2-field", { hasText: "Fill" }).getByRole("button", { name: "Custom colour" }).click();
        const panel = page.locator(".k2-color-pop");
        await panel.locator(".k2-color-wheel").waitFor();
        await settled(page);
        const thumbOf = (target: Locator) =>
          target.evaluate((element) => Number.parseFloat(getComputedStyle(element).getPropertyValue("--k2-color-thumb")));
        const code = await boxOf(panel.locator(".k2-color-values"));
        const wheel = await boxOf(panel.locator(".k2-color-wheel"));

        // a gradient: both handles stand at the ends of its bar
        const ends = panel.locator(".k2-color-ends");
        const track = await boxOf(ends);
        const thumb = await thumbOf(ends);
        expect(track.x).toBeCloseTo(wheel.x, 1);
        const bar = await beyond(page, ".k2-color-ends", track, thumb, scale, ["left", "right"]);
        expect(bar.left).toEqual([]);
        // the colour beside each handle and in the middle, counted from middle to middle
        const [from, to]: Rgb[] = [
          [0xc2, 0x41, 0x0c],
          [0xe0, 0xb1, 0x00],
        ];
        const length = track.width - thumb;
        for (const x of [thumb / 2 + 6, length / 2, length - thumb / 2 - 6]) {
          const share = (Math.floor(x * scale) + 0.5) / scale / length;
          const wanted = from!.map((value, channel) => value + (to![channel]! - value) * share) as unknown as Rgb;
          expect(apart(wanted, bar.colourAt(x))).toBeLessThanOrEqual(4);
        }

        // the opacity: one handle that goes from end to end, and the number's right edge is that of the fields
        const alpha = panel.locator(".k2-color-alpha");
        const handle = alpha.locator(".k2-color-thumb");
        const number = panel.getByRole("textbox", { name: "Opacity" });
        const numberBox = await boxOf(panel.locator(".k2-color-opacity .k2-color-number"));
        expect(numberBox.x + numberBox.width).toBeCloseTo(code.x + code.width, 1);
        for (const [value, end] of [
          [0, "left"],
          [100, "right"],
          [50, undefined],
        ] as const) {
          await number.fill(`${value}`);
          await number.press("Enter");
          await number.blur();
          await settled(page);
          const whole = await boxOf(alpha);
          const size = await thumbOf(alpha);
          expect(whole.x).toBeCloseTo(wheel.x, 1);
          const grip = await boxOf(handle);
          expect(grip.width).toBeCloseTo(size, 1);
          expect(grip.x + grip.width / 2).toBeCloseTo(whole.x + size / 2 + ((whole.width - size) * value) / 100, 1);
          if (end) expect((await beyond(page, ".k2-color-alpha", whole, size, scale, [end])).left).toEqual([]);
        }
      });
    });

    test(`${view}: "no colour" is the same thin, smooth line in a swatch, in both round buttons and before the code`, async () => {
      await withPage(dark, scale, async (page) => {
        await page.evaluate(() => window.__k2Set?.("line", ""));
        await settled(page);
        const line = page.getByRole("button", { name: "Line of the box" });
        const cell = page.getByRole("button", { name: "Colour of the cell" });
        await cell.click();
        await page.locator(".k2-color-chip").waitFor();
        await page.mouse.move(0, 0);
        await settled(page);
        const inks: number[] = [];
        for (const place of [
          page.locator(".k2-color-preset[data-none]").first(),
          line.locator(".k2-color-dot"),
          cell.locator(".k2-color-dot"),
          page.locator(".k2-color-chip"),
        ]) {
          await place.scrollIntoViewIfNeeded();
          const box = await boxOf(place);
          const style = await place.evaluate((element) => {
            const drawn = getComputedStyle(element, "::before");
            return { colour: drawn.backgroundColor, image: getComputedStyle(element).backgroundImage };
          });
          // no layer of a gradient draws it, which would have steps
          expect(style.image).toBe("none");
          const ink = style.colour
            .match(/[\d.]+/g)!
            .slice(0, 3)
            .map(Number) as unknown as Rgb;
          const shot = await pixelsOf(page, box);
          const size = shot.width;
          const ground = shot.at(Math.round(size * 0.3), Math.round(size * 0.3));
          const whole = apart(ink, ground);
          expect(whole).toBeGreaterThan(60);
          // how much of the line stands in each row of pixels: a smooth line has the same in every one
          for (let y = Math.ceil(size * 0.4); y < size * 0.6; y++) {
            let row = 0;
            for (let x = 0; x < size; x++) if (Math.abs(x - (size - 1 - y)) <= 3 * scale) row += apart(shot.at(x, y), ground) / whole;
            inks.push(row / scale);
          }
        }
        // 1.3 px across are 1.8 px along a row
        expect(Math.min(...inks)).toBeGreaterThan(1.5);
        expect(Math.max(...inks)).toBeLessThan(2.2);
      });
    });
  }
