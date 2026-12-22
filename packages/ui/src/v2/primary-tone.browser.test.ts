import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";

// The primary action takes the main colour of its app: blue by default, plum for an app whose appearance.primary is
// "ai" (the assistant never shows blue). The platform marks the page with `data-k2b-primary`; one token follows it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The fill and words of a primary button, and the contrast between them. */
const primary = async (theme: "light" | "dark", tone?: "ai", inner?: "blue") => {
  const page = await browser.newPage();
  try {
    await page.setContent(
      `<!doctype html><html lang="de"${theme === "dark" ? ' class="dark"' : ""}><head><style>${css}</style></head>` +
        `<body class="k2b-ui"${tone ? ` data-k2b-primary="${tone}"` : ""}><div class="k2-ui"${inner ? ` data-k2b-primary="${inner}"` : ""}><button class="k2-btn" data-k2-part="Button" data-variant="primary"><span class="k2-btn-label">Senden</span></button></div></body></html>`,
    );
    await settled(page);
    return await page.locator(".k2-btn").evaluate((button) => {
      const style = getComputedStyle(button);
      const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
      const luminance = (color: string) => {
        const [r, g, b] = channels(color).map((value) => {
          const c = value / (color.startsWith("color(srgb") ? 1 : 255);
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const [a, b] = [luminance(style.backgroundColor), luminance(style.color)];
      return { fill: style.backgroundColor, words: style.color, contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
    });
  } finally {
    await page.close();
  }
};

for (const theme of ["light", "dark"] as const)
  test(`${theme}: an app with the assistant's main colour has a plum primary action, readable; others keep blue`, async () => {
    const ai = await primary(theme, "ai");
    expect(ai.words).toBe(theme === "dark" ? "rgb(220, 173, 255)" : "rgb(113, 36, 184)");
    expect(ai.contrast).toBeGreaterThanOrEqual(4.5);
    // a part that keeps blue on purpose, inside such an app
    const plain = await primary(theme);
    expect(plain.words).toBe(theme === "dark" ? "rgb(152, 197, 255)" : "rgb(3, 75, 203)");
    expect(await primary(theme, "ai", "blue")).toEqual(plain);
    expect(plain.fill).not.toBe(ai.fill);
    expect(plain.contrast).toBeGreaterThanOrEqual(4.5);
  });

for (const dark of [false, true])
  test(`${dark ? "dark" : "light"}: the tint and edge follow the ink and the final delete stays solid`, async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<!doctype html><html class="${dark ? "dark" : ""}"><style>${css}</style><body class="k2-ui">
        <button class="k2-btn" data-variant="primary">Save</button>
        <button class="k2-btn" data-variant="primary" data-danger>Remove</button>
        <button class="k2-btn" data-variant="primary" aria-disabled="true">Disabled</button>
        <dialog class="k2-dialog" open><button class="k2-btn" data-variant="primary" data-danger>Delete</button></dialog>`);
      const paint = (name: string) =>
        page.getByRole("button", { name }).evaluate((button) => {
          const style = getComputedStyle(button);
          const probe = document.createElement("span");
          button.append(probe);
          const mix = (percent: number) => {
            probe.style.background = `color-mix(in srgb, currentColor ${percent}%, var(--k2-surface))`;
            return getComputedStyle(probe).backgroundColor;
          };
          const result = {
            ink: style.color,
            fill: style.backgroundColor,
            tint: style.backgroundColor === mix(8),
            edge: style.borderTopColor === mix(23),
          };
          probe.remove();
          return result;
        });
      await settled(page);
      const save = await paint("Save");
      expect(save).toMatchObject({ tint: true, edge: true });
      expect(await paint("Remove")).toMatchObject({ ink: dark ? "rgb(255, 170, 169)" : "rgb(184, 8, 32)", tint: true, edge: true });
      const solid = { ink: "rgb(255, 255, 255)", fill: "rgb(205, 17, 40)" };
      expect(await paint("Delete")).toMatchObject(solid);
      await page.getByRole("button", { name: "Remove" }).hover();
      await settled(page);
      expect(await paint("Remove")).toMatchObject(solid);
      await page.getByRole("button", { name: "Save" }).hover();
      await settled(page);
      expect(await paint("Save")).toMatchObject({ ink: solid.ink, fill: "rgb(7, 79, 206)" });
      await page.getByRole("button", { name: "Disabled" }).hover();
      await settled(page);
      expect(await paint("Disabled")).toEqual(save);
    } finally {
      await page.close();
    }
  });
