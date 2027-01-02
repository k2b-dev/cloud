import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { serverMarkup } from "../../test/v2-behavior/harness";

const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
let browser: Browser;
let markup: string;
beforeAll(async () => {
  [browser, markup] = await Promise.all([launchBrowser(), serverMarkup("../v2-record-content")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [390, 1024, 1440])
  test(`standalone links and section actions reserve separate touch targets at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1100 }, hasTouch: true });
    try {
      await page.setContent(`<!doctype html><style>${css}</style>${markup}`);
      await settled(page);
      const hits = await page.locator('.k2-sh-end .k2-btn, a.k2-text:not([href="#terms"])').evaluateAll((targets) =>
        targets.map((target) => {
          const own = target.getBoundingClientRect();
          // a link in the quiet line of a record's head has its area around it: 22 px above, 6 px below, 44 px wide
          const quiet = target.closest(".k2-ohead-meta") !== null;
          const box = quiet ? new DOMRect(own.x, own.y - 22, Math.max(44, own.width), own.height + 28) : own;
          // Probe all four edges, including those facing the next target. Buttons have rounded corners.
          const owns = (x: number, y: number) =>
            target.contains(document.elementFromPoint(box.x + box.width / 2 + x, box.y + box.height / 2 + y));
          return box.height >= 44 && box.width >= 44 && [-21, 21].every((offset) => owns(offset, 0) && owns(0, offset));
        }),
      );
      expect(hits).toEqual(Array(8).fill(true));
      await settled(page);
      const prose = page.locator('[href="#terms"]');
      expect(await prose.evaluate((link) => getComputedStyle(link).display)).toBe("inline");
      expect((await prose.boundingBox())!.height).toBeLessThan(30);
      const pair = page.locator(".k2-fact-pair").first();
      const centres = await pair.locator("dt, a, button").evaluateAll((parts) =>
        parts.map((part) => {
          const box = part.getBoundingClientRect();
          return box.y + box.height / 2;
        }),
      );
      expect(Math.max(...centres) - Math.min(...centres)).toBeLessThan(1);
      await settled(page);
      const copy = page.locator(".k2-fact-main .k2-btn");
      expect(
        await copy.evaluate((button) => {
          const box = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        }),
      ).toBe(true);
    } finally {
      await page.close();
    }
  });

test("a name over a quiet line keeps one line and only the chosen note changes its count, including in the server markup", async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 1400 } });
  try {
    await page.setContent(`<!doctype html><style>${css}</style>${markup}`);
    const titles = page.locator(".k2-record-title");
    await settled(page);
    const count = await titles.evaluateAll((elements) =>
      elements.map((title) => title.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(title).lineHeight)),
    );
    expect(count).toEqual([1, 1]);
    expect(await titles.first().getAttribute("title")).toBe(await titles.last().textContent());
    expect(await page.locator(".k2-ohead-meta").last().textContent()).toBe("Lager");
    expect((await page.locator(".k2-sh-end .k2-btn").first().boundingBox())!.height).toBe(28);
    const notes = await page.locator(".k2-row-l2").evaluateAll((elements) =>
      elements.map((line) => ({
        height: line.getBoundingClientRect().height,
        row: line.parentElement!.getBoundingClientRect().height,
        colour: getComputedStyle(line).color,
        cut: line.scrollWidth > line.clientWidth,
      })),
    );
    expect(notes).toHaveLength(5);
    expect(notes[0]!.height).toBeGreaterThan(20);
    expect(notes[0]!.colour).toBe(notes[1]!.colour);
    expect(notes[0]!.cut).toBe(false);
    for (const note of notes.slice(1)) expect(note).toMatchObject({ height: 20, cut: true });
    // VirtualList reserves the three lines plus their hairline.
    expect(notes.slice(-2).map((note) => note.row)).toEqual([73, 73]);
  } finally {
    await page.close();
  }
});
