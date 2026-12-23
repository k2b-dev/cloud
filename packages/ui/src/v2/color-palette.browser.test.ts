import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-color-palette.client";
import { dataColors, dataColorTones } from "./palette";
import { measureV2Layout } from "./testing";

// The named data palette in a picker (test/v2-color-palette.client.tsx): each swatch is named by its colour in the
// page's language and shows that name as its tip; on a dark page swatches and chips take the light step, and the tip
// takes the theme of the section it stands for, also a dark section of a light page.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }" +
  " .palette-chips { display: flex; flex-wrap: wrap; gap: 6px; }";
const names = ["Blau", "Smaragd", "Violett", "Orange", "Rot", "Bernstein", "Grau", "Cyan", "Rosa"];

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-color-palette.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** `section`: a light page with one section of its own that is dark (`.k2-ui.dark`), where the swatches stand. */
const withPage = async (theme: "light" | "dark" | "section", run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    const body =
      theme === "section"
        ? '<body class="k2-ui"><div id="root" class="k2-ui dark"></div></body>'
        : `<body class="k2-ui" data-theme="${theme}"><div id="root"></div></body>`;
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head>${body}</html>`,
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

const rgb = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
};

for (const theme of ["light", "dark"] as const)
  test(`${theme}: each swatch is named by its colour, shows the name as its tip, and is drawn in its step`, async () => {
    await withPage(theme, async (page) => {
      const list = page.getByRole("listbox", { name: "Farbe" });
      const swatches = list.getByRole("option");
      expect(await swatches.evaluateAll((options) => options.map((option) => option.getAttribute("aria-label")))).toEqual(names);
      // a swatch and a chip of a colour show the same step: the tone on a light page, the light step on a dark one
      const fills = await swatches.evaluateAll((options) => options.map((option) => getComputedStyle(option).backgroundColor));
      expect(fills).toEqual(dataColors.map((name) => rgb(dataColorTones[name][theme])));
      const chips = page.locator(".palette-chips .k2-chip");
      const tints = await chips.evaluateAll((all) => all.map((chip) => getComputedStyle(chip).getPropertyValue("--k2-c").trim()));
      expect(tints).toEqual(dataColors.map((name) => dataColorTones[name][theme]));
      // the name as a tip on the pointer; the swatch says it in its own label, so the tip keeps out of assistive technology
      await swatches.nth(6).hover();
      const tip = page.locator('[role="tooltip"]');
      await tip.waitFor();
      expect(await tip.innerText()).toBe("Grau");
      expect(await tip.getAttribute("aria-hidden")).toBe("true");
      // a press picks the tone, as a hex code, as before
      await swatches.nth(0).click();
      await settled(page);
      expect(await page.evaluate(() => window.__k2Colour)).toBe(dataColorTones.blue.light);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("a dark section of a light page: its tip is dark too, though it stands at the end of the page", async () => {
  await withPage("section", async (page) => {
    const swatch = page.getByRole("listbox", { name: "Farbe" }).getByRole("option").nth(1);
    expect(await swatch.evaluate((option) => getComputedStyle(option).backgroundColor)).toBe(rgb(dataColorTones.emerald.dark));
    await swatch.hover();
    const tip = page.locator('[role="tooltip"]');
    await tip.waitFor();
    expect(await tip.innerText()).toBe("Smaragd");
    // the tip's scope stands under body, outside the section: it names the section's theme
    expect(await tip.evaluate((element) => element.closest(".k2-ui")?.getAttribute("data-theme"))).toBe("dark");
    expect(await tip.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(rgb("#11151b"));
    expect(await tip.evaluate((element) => getComputedStyle(element).color)).toBe(rgb("#fafafa"));
  });
}, 20_000);
