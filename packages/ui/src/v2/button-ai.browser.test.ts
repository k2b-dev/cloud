import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-button-ai.client";
import { describeV2Page } from "./testing";

// `Button variant="ai"` (test/v2-button-ai.client.tsx): the assistant's deed uses a plum tint in light and
// dark, readable, also when its toggle is on and in an app's floating toolbar, and it is no primary action, so it
// stands beside the page's one primary without a finding. Its words are the verb alone: "Assistent" is its description.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-button-ai.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** A button's fill, edge, words and sign, and the contrast of its words on its fill. */
const look = (button: Locator) =>
  button.evaluate((element) => {
    const style = getComputedStyle(element);
    const luminance = (color: string) => {
      const [r, g, b] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map((value) => {
        const c = Number(value) / (color.startsWith("color(srgb") ? 1 : 255);
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const [a, b] = [luminance(style.backgroundColor), luminance(style.color)];
    return {
      fill: style.backgroundColor,
      edge: style.borderTopColor,
      words: style.color,
      sign: getComputedStyle(element.querySelector(".k2-icon")!).color,
      contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
    };
  });
const solid = "rgb(119, 41, 188)";
const white = "rgb(255, 255, 255)";

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390])
    test(`${theme} at ${width} px: the assistant's deed is plum and readable, on, in a floating bar, and no second primary`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de"${theme === "dark" ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await settled(page);
        const ai = page.getByRole("button", { name: "Untersuchen", exact: true });
        expect(await ai.getAttribute("data-variant")).toBe("ai");
        // its words are the verb alone; assistive technology hears whose deed it is as its description
        expect(await ai.getAttribute("aria-description")).toBe("Assistent");
        // words in an element of their own are not read: the button keeps its description (its words never name the
        // assistant, which the ai-button-words check enforces)
        expect(await page.locator(`.k2-btn:has-text("Einrichten")`).getAttribute("aria-description")).toBe("Assistent");
        expect(await page.locator(`.k2-btn:not([data-variant="ai"])`).first().getAttribute("aria-description")).toBeNull();
        // The secondary next to the assistant stays neutral, with a matching edge and a stronger fill on hover.
        const secondary = page.getByRole("button", { name: "Herunterladen", exact: true });
        const fill = theme === "dark" ? "rgb(48, 51, 58)" : "rgb(240, 242, 245)";
        expect(await look(secondary)).toMatchObject({ fill, edge: fill });
        expect((await look(secondary)).contrast).toBeGreaterThanOrEqual(4.5);
        await secondary.hover();
        const hover = theme === "dark" ? "rgb(62, 66, 75)" : "rgb(230, 234, 240)";
        await settled(page);
        expect(await look(secondary)).toMatchObject({ fill: hover, edge: hover });
        const plain = await look(ai);
        const tone = theme === "dark" ? "rgb(220, 173, 255)" : "rgb(113, 36, 184)";
        expect(plain.words).toBe(tone);
        expect(plain.sign).toBe(tone);
        expect(plain.fill).not.toBe(plain.edge);
        expect(plain.contrast).toBeGreaterThanOrEqual(4.5);
        // A pressed assistant action uses the solid colour.
        const on = await look(page.getByRole("button", { name: "Vorschläge", exact: true }));
        expect(on).toEqual({ fill: solid, edge: solid, words: white, sign: white, contrast: expect.any(Number) });
        expect(on.contrast).toBeGreaterThanOrEqual(4.5);
        // in an app's floating toolbar it keeps its look, also under the pointer
        const floating = page.locator(".k2-floatbar").getByRole("button", { name: "Fragen", exact: true });
        const resting = await look(floating);
        expect(resting).toEqual(plain);
        await floating.hover();
        await settled(page);
        expect(await look(floating)).toEqual(on);
        // the head's primary stays the page's one primary action: the plum deeds beside it are no second
        expect(await describeV2Page(page, "#root")).not.toContain("primary buttons");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);

test("in English the assistant's deed is described as the Assistant's, once", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    const ai = page.getByRole("button", { name: "Untersuchen", exact: true });
    expect(await ai.getAttribute("aria-description")).toBe("Assistant");
    // words in an element of their own are not read, in English too
    expect(await page.locator(`.k2-btn:has-text("Einrichten")`).getAttribute("aria-description")).toBe("Assistant");
    expect(await page.locator('.k2-btn[data-variant="primary"]').getAttribute("aria-description")).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);
