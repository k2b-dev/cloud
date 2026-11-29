import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-section-tone.client";
import { measureV2Layout } from "./testing";

// A head that says something is late (test/v2-section-tone.client.tsx): `Section tone="bad"` sets its title in the
// colour of wrong, as the My work mockup draws "Overdue" (XP #4711); the count stays quiet and a plain head keeps the
// ink of the text, at every width, in light and dark.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-section-tone.client.tsx", "dom"), launchBrowser()]);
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

const heads = (page: Page) =>
  page.evaluate(() => {
    const ink = (name: string) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.querySelector(".k2-pane")!.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    };
    const [late, today] = [...document.querySelectorAll<HTMLElement>('[data-k2-part="Section"]')].map((section) => ({
      title: getComputedStyle(section.querySelector(".k2-sh > h3")!).color,
      weight: getComputedStyle(section.querySelector(".k2-sh > h3")!).fontWeight,
      count: getComputedStyle(section.querySelector(".k2-sh-count")!).color,
    }));
    return { late: late!, today: today!, bad: ink("--k2-bad"), text: ink("--k2-text") };
  });

for (const width of [390, 1024, 1440])
  for (const dark of [false, true])
    test(`at ${width}${dark ? " in dark" : ""} a bad head's title is in the colour of wrong, its count quiet, a plain head in ink`, async () => {
      await withPage(width, dark, async (page) => {
        const { late, today, bad, text } = await heads(page);
        expect(bad).not.toBe(text);
        expect(late.title).toBe(bad);
        expect(today.title).toBe(text);
        expect(late.weight).toBe(today.weight);
        expect(late.count).toBe(today.count);
        expect((await measureV2Layout(page)).problems).toEqual([]);
      });
    });
