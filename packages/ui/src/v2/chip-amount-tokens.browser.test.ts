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
const { Table } = await import("./content");
const { LocaleProvider } = await import("../intl/locale");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const markup = (locale: string, variant?: "mark" | "mixed") =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(Table<string>, {
          label: "Payments",
          rows: ["Order 2026-42"],
          columns: [
            { title: "Order", cell: (name) => ({ lines: [name, "Oak dining table"] }) },
            {
              title: "Received",
              align: "end",
              cell: () =>
                createComponent(Chip, { amount: "in", variant: variant === "mark" ? "mark" : undefined, children: "+ 1.250,00 €" }),
            },
            {
              title: "Paid",
              align: "end",
              cell: () => createComponent(Chip, { amount: "out", variant: variant ? "mark" : undefined, children: "− 532,30 €" }),
            },
          ],
        });
      },
    }),
  );

const open = async (theme: string, tones: boolean, variant?: "mark" | "mixed", locale = "en") => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const inks = theme === "dark" ? ["#5eead4", "#c4b5fd"] : ["#0f766e", "#6d28d9"];
  await page.route("http://amount-tokens.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="${locale}" data-theme="${theme}"><head><meta charset="utf-8"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;min-height:100%}body{background:var(--k2-surface)}</style></head><body class="k2-ui" data-theme="${theme}" ${tones ? `style="--k2-amount-in:${inks[0]};--k2-amount-out:${inks[1]}"` : ""}>${markup(locale, variant)}</body></html>`,
    });
  });
  await page.goto("http://amount-tokens.test/");
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await settled(page);
  return page;
};

for (const theme of ["light", "dark"])
  for (const tones of [false, true])
    for (const variant of [undefined, "mark"] as const)
      test(`${theme}, ${tones ? "teal and violet inks" : "neutral fallback"}, ${variant ?? "badge"}: readable direction and row typography`, async () => {
        const page = await open(theme, tones, variant);
        try {
          for (const direction of ["in", "out"]) {
            const chip = page.locator(`.k2-chip[data-direction="${direction}"]`);
            const found = await chip.evaluate((element, direction) => {
              const style = getComputedStyle(element);
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = 1;
              const context = canvas.getContext("2d");
              if (!context) throw new Error("Missing canvas context");
              const luminance = (color: string) => {
                context.fillStyle = color;
                context.fillRect(0, 0, 1, 1);
                const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
                  const channel = value / 255;
                  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
              };
              const probe = document.createElement("span");
              probe.style.color = `var(--k2-amount-${direction},var(${direction === "in" ? "--k2-text" : "--k2-text-2"}))`;
              element.append(probe);
              const expected = getComputedStyle(probe).color;
              probe.style.color = "var(--k2-surface)";
              const surface = getComputedStyle(probe).color;
              probe.remove();
              const ratio = (ground: string) => {
                const text = luminance(style.color);
                const background = luminance(ground);
                return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
              };
              const mark = element.getAttribute("data-variant") === "mark";
              const arrow = getComputedStyle(element.querySelector(".k2-icon")!);
              return {
                color: style.color,
                expected,
                background: style.backgroundColor,
                weight: style.fontWeight,
                rowWeight: getComputedStyle(element.closest("tr")!).fontWeight,
                contrast: ratio(mark ? surface : style.backgroundColor),
                arrowContrast: ratio(mark ? surface : arrow.backgroundColor),
                circle: arrow.borderRadius,
              };
            }, direction);
            expect(found.color).toBe(found.expected);
            expect(found.contrast).toBeGreaterThanOrEqual(4.5);
            expect(found.arrowContrast).toBeGreaterThanOrEqual(4.5);
            expect(found.weight).toBe(found.rowWeight);
            expect(found.weight).toBe("400");
            if (variant === "mark") {
              expect(found.background).toBe("rgba(0, 0, 0, 0)");
              expect(Number.parseFloat(found.circle)).toBeGreaterThanOrEqual(10);
            }
            expect(await chip.ariaSnapshot()).toContain(direction === "in" ? 'img "incoming"' : 'img "outgoing"');
          }
          const styles = await page.locator("tbody tr").evaluate((row) => {
            const pairs = new Set<string>();
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const parent = walker.currentNode.parentElement;
              if (!walker.currentNode.textContent?.trim() || !parent || parent.closest(".ti")) continue;
              const style = getComputedStyle(parent);
              pairs.add(`${style.fontSize}/${style.fontWeight}`);
            }
            return [...pairs];
          });
          expect(styles.length).toBeLessThanOrEqual(2);
        } finally {
          await page.close();
        }
      });

test("the direction names follow the inherited German locale", async () => {
  const page = await open("light", true, "mixed", "de");
  try {
    expect(await page.locator('.k2-chip[data-direction="in"]').ariaSnapshot()).toContain('img "eingehend"');
    expect(await page.locator('.k2-chip[data-direction="out"]').ariaSnapshot()).toContain('img "ausgehend"');
  } finally {
    await page.close();
  }
});
