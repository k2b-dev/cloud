import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { Chip } = await import("./marks");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const theme of ["light", "dark"])
  for (const direction of ["in", "out"] as const)
    test(`${theme}: amount ${direction} carries its direction with neutral readable colours, sign and arrow`, async () => {
      const page = await browser.newPage();
      try {
        const label = direction === "in" ? "+ 1.250,00 €" : "− 532,30 €";
        const markup = renderToString(() => createComponent(Chip, { amount: direction, children: label }));
        await page.setContent(
          `<!doctype html><html data-theme="${theme}"><head><style>${css}</style></head><body class="k2-ui" data-theme="${theme}">${markup}</body></html>`,
        );
        await settled(page);
        const chip = page.locator('[data-k2-part="Chip"]');
        expect(await chip.getAttribute("data-direction")).toBe(direction);
        expect(await chip.textContent()).toBe(label);
        expect(await chip.locator(direction === "in" ? ".ti-arrow-down-left" : ".ti-arrow-up-right").count()).toBe(1);
        const look = await chip.evaluate((element, direction) => {
          const style = getComputedStyle(element);
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Missing canvas context");
          const channels = (color: string) => {
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
          };
          const token = (name: string) => {
            const probe = document.createElement("span");
            probe.style.color = `var(${name})`;
            element.append(probe);
            const value = getComputedStyle(probe).color;
            probe.remove();
            return value;
          };
          const luminance = (color: string) => {
            const [r, g, b] = channels(color).map((value) => {
              const c = value / 255;
              return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          const contrast = (background: string) => {
            const a = luminance(style.color);
            const b = luminance(background);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          };
          const arrow = getComputedStyle(element.querySelector(".k2-icon")!);
          return {
            ink: style.color,
            fill: channels(style.backgroundColor),
            border: style.borderTopColor,
            expectedInk: token(direction === "in" ? "--k2-text" : "--k2-text-2"),
            expectedFill: channels(token(direction === "in" ? "--k2-surface" : "--k2-n100")),
            expectedBorder: token("--k2-line-control"),
            ai: token("--k2-ai"),
            aiFill: channels(token("--k2-ai-tint")),
            contrast: contrast(style.backgroundColor),
            arrowInk: arrow.color,
            arrowContrast: contrast(arrow.backgroundColor),
          };
        }, direction);
        expect(look.ink).toBe(look.expectedInk);
        expect(look.fill).toEqual(look.expectedFill);
        expect(look.border).toBe(look.expectedBorder);
        expect(look.ink).not.toBe(look.ai);
        expect(look.fill).not.toEqual(look.aiFill);
        expect(look.contrast).toBeGreaterThanOrEqual(4.5);
        expect(look.arrowInk).toBe(look.ink);
        expect(look.arrowContrast).toBeGreaterThanOrEqual(4.5);
      } finally {
        await page.close();
      }
    });
