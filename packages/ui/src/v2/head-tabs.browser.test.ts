import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-tabs.client";
import { accentStyle } from "./accent";

// The tabs of a record stand on the ground of its head, also while they stay in view: once they stood on a white strip
// below the tinted head.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

/** The colour of every application, as its configuration declares it. */
const services = resolve(import.meta.dir, "../../../../apps/cloud/services");
const accents = [
  ...new Set(
    readdirSync(services).flatMap((service) => {
      try {
        return readFileSync(resolve(services, service, "src/config.ts"), "utf8").match(/(?<=accent: ")#[0-9a-f]{6}/g) ?? [];
      } catch {
        return [];
      }
    }),
  ),
];

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-head-tabs.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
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

/** The colour behind the name and behind the tabs: the first element up from each that paints one. */
const grounds = (page: Page) =>
  page.evaluate(() => {
    const ground = (selector: string) => {
      let element = document.querySelector(selector);
      while (element && getComputedStyle(element).backgroundColor === "rgba(0, 0, 0, 0)") element = element.parentElement;
      return element && getComputedStyle(element).backgroundColor;
    };
    return { head: ground(".k2-ohead-top"), tabs: ground(".k2-ohead-tabs"), page: ground("body") };
  });

for (const width of [1440, 390])
  test(`the tabs take the ground of the head at ${width} px, also while they stick`, async () => {
    await withPage(width, async (page) => {
      for (const theme of ["light", "dark"]) {
        await page.evaluate((theme) => document.body.setAttribute("data-theme", theme), theme);
        await settled(page);
        const { head, tabs, page: paper } = await grounds(page);
        expect(tabs).toBe(head);
        expect(tabs).not.toBe(paper);
      }
      for (const zoom of [1, 1.1, 2]) {
        await page.evaluate((zoom) => (document.body.style.zoom = String(zoom)), zoom);
        for (const top of [0, 40, 80, 120, 133, 600]) {
          await page.locator(".k2-pane > .k2-scroll").evaluate((scroll, top) => (scroll.scrollTop = top), top);
          await settled(page);
          // no content shows between the head, its line and the tabs
          const holes = await page.locator(".k2-ohead-tabs").evaluate((tabs) => {
            const box = tabs.getBoundingClientRect();
            const found: string[] = [];
            for (let y = box.top - 3; y < box.top + 3; y += 0.5)
              if (document.elementFromPoint(box.left + box.width / 2, y)?.closest(".k2-list")) found.push(`${y - box.top}`);
            return found;
          });
          expect({ zoom, top, holes }).toEqual({ zoom, top, holes: [] });
        }
      }
    });
  }, 30_000);

test("the words of the tabs keep a contrast of 4.5 on every application's ground", async () => {
  expect(accents.length).toBeGreaterThan(10);
  await withPage(1440, async (page) => {
    for (const accent of accents)
      for (const theme of ["light", "dark"]) {
        await page.evaluate(
          ([theme, style]) => {
            document.body.setAttribute("data-theme", theme);
            // as a page of this application stands: its colour, and its readable tone as text
            for (const [name, value] of Object.entries(style)) document.body.style.setProperty(name, value);
            document.body.style.setProperty("--k2-app-ink", style[`--k2-accent-ink-${theme}`]!);
          },
          [theme, accentStyle(accent)!] as const,
        );
        await settled(page);
        const ratios = await page.locator(".k2-ohead-tabs").evaluate((tabs) => {
          const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
          const light = (color: string) => {
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((channel) => {
              const value = channel / 255;
              return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          let behind: Element = tabs;
          while (getComputedStyle(behind).backgroundColor === "rgba(0, 0, 0, 0)") behind = behind.parentElement!;
          const ground = light(getComputedStyle(behind).backgroundColor);
          return [...tabs.querySelectorAll(".k2-tab, .k2-tab-count")].map((words) => {
            const ink = light(getComputedStyle(words).color);
            return (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05);
          });
        });
        expect({ accent, theme, least: Math.min(...ratios) >= 4.5 }).toEqual({ accent, theme, least: true });
      }
  });
}, 30_000);
