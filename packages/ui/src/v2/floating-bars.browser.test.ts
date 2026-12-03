import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import postcss from "postcss";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-floating-bars.client";
import { readFloatingBars } from "./testing";

// The floating bars share one look (approved mockup cloud-dev/selection-bar v8, decision of 02.12.): light in the
// app's colour, dark in n600 with n50; every word, symbol and key reads on the surface for any app colour; and each
// bar is concentric, its radius that of the button in its corner plus the room around it. Read from computed styles
// and painted colours, never from numbers in this test, so the rule cannot break quietly when a height or room changes.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-floating-bars.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const read = (page: Page) => readFloatingBars(page);

const open = async (width: number, theme: "light" | "dark", app: string, run: (page: Page) => Promise<void>, sheet = css) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${sheet}</style><style>${testCss} .k2-ui { --k2-app: ${app}; }</style></head><body class="k2-ui"${theme === "dark" ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.locator(".k2-unsaved").waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

// a blue, Mail's teal, Notebooks' yellow, the warm amber the maintainer named, a green, a violet, a red, a cyan, and
// colours near the turn between white and black ink: a lightness instead of the luminance chose wrong (#009900), and a
// mix of both inks stood grey right at the turn (#0079c9 and its neighbours)
const apps = [
  "#2563eb",
  "#0f766e",
  "#eab308",
  "#ca8a04",
  "#16a34a",
  "#7c3aed",
  "#dc2626",
  "#0891b2",
  "#009900",
  "#d6336c",
  "#1c7ed6",
  "#e8590c",
  "#868e96",
  "#0079c9",
  "#007acb",
  "#0078c7",
];

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const)
    test(`${width} ${theme}: the floating bars share one look, read in every app colour, and are concentric`, async () => {
      for (const app of theme === "dark" ? apps.slice(0, 3) : apps)
        await open(width, theme, app, async (page) => {
          const found = await read(page);
          // an app's toolbar twice: on the page and in a dialog, where its own buttons keep the bar's colours too
          expect(found.map((one) => one.bar.split(" ")[0])).toEqual([
            "k2-selbar",
            "k2-unsaved",
            "k2-floatbar",
            "k2-floatbar",
            "k2-actionbar",
          ]);
          // one look: the same surface, ink and shadow
          expect(new Set(found.map((one) => one.look.join(" | "))).size).toBe(1);
          for (const one of found) {
            // concentric: the corner's room the same on the right and at the top, and the radius the button's plus it
            expect({ app, bar: one.bar, top: Math.round(one.top) }).toEqual({ app, bar: one.bar, top: Math.round(one.right) });
            expect({ app, bar: one.bar, radius: one.radius }).toEqual({
              app,
              bar: one.bar,
              radius: one.cornerRadius + Math.round(one.right),
            });
            // words 4.5:1, symbols and keys 3:1, the filled action's words 4.5:1
            expect({ app, bar: one.bar, words: one.words >= 4.5, marks: one.marks >= 3, filled: (one.filled ?? 9) >= 4.5 }).toEqual({
              app,
              bar: one.bar,
              words: true,
              marks: true,
              filled: true,
            });
          }
        });
    }, 60_000);

for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: a button in a popover from an app's floating toolbar keeps the popover's colours, also hovered`, async () => {
    for (const [app, more, words] of [
      ...(theme === "dark" ? apps.slice(0, 3) : ["#0f766e", "#eab308", "#0079c9"]).map((app) => [app, "Mehr", "Im Popover"] as const),
      // the same in a toolbar that stands in a dialog
      ["#0f766e", "Mehr im Dialog", "Im Dialog-Popover"] as const,
    ])
      await open(1440, theme, app, async (page) => {
        await page.getByRole("button", { name: more, exact: true }).click();
        const inner = page.locator(".k2-pop .k2-btn", { hasText: words });
        await inner.waitFor();
        await settled(page);
        const read = () =>
          inner.evaluate((button) => {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 1;
            const context = canvas.getContext("2d", { willReadFrequently: true })!;
            const paint = (...layers: string[]) => {
              context.clearRect(0, 0, 1, 1);
              for (const layer of ["#ffffff", ...layers]) {
                context.fillStyle = layer;
                context.fillRect(0, 0, 1, 1);
              }
              return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
            };
            const luminance = ([r, g, b]: number[]) => {
              const [x, y, z] = [r!, g!, b!].map((value) => {
                const c = value / 255;
                return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * x! + 0.7152 * y! + 0.0722 * z!;
            };
            const pop = getComputedStyle(button.closest(".k2-pop")!).backgroundColor;
            const ground = paint(pop, getComputedStyle(button).backgroundColor);
            const words = paint(pop, getComputedStyle(button).backgroundColor, getComputedStyle(button).color);
            const [a, b] = [luminance(ground), luminance(words)].sort((x, y) => y - x);
            return Math.round(((a! + 0.05) / (b! + 0.05)) * 100) / 100;
          });
        expect({ app, theme, words: (await read()) >= 4.5 }).toEqual({ app, theme, words: true });
        await inner.hover();
        await settled(page);
        expect({ app, theme, hovered: (await read()) >= 4.5 }).toEqual({ app, theme, hovered: true });
      });
  }, 60_000);

for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: a floating bar inside a popover of a floating bar keeps the bar's colours and size on its button`, async () => {
    for (const app of theme === "dark" ? apps.slice(0, 3) : ["#0f766e", "#eab308", "#0079c9"])
      await open(1440, theme, app, async (page) => {
        await page.getByRole("button", { name: "Werkzeugleiste", exact: true }).first().click();
        const inner = page.locator('.k2-pop [aria-label="Innere Werkzeuge"] .k2-btn', { hasText: "Innen" });
        await inner.waitFor();
        await settled(page);
        const found = await inner.evaluate((button) => {
          const bar = button.closest<HTMLElement>(".k2-floatbar")!;
          const probe = document.createElement("span");
          probe.style.color = "var(--k2-bar-ink)";
          bar.append(probe);
          const ink = getComputedStyle(probe).color;
          probe.remove();
          return { ink: getComputedStyle(button).color === ink, height: Math.round(button.getBoundingClientRect().height) };
        });
        expect({ app, theme, ...found }).toEqual({ app, theme, ink: true, height: 32 });
      });
  }, 60_000);

// The shipped sheet (island wrappers, scripts/v2-island-css.ts) and a browser without `@scope` (Firefox before 146):
// the bars' colours stand in their scopes, so without it every bar is the page's surface with the page's words, and
// each word on it still reads; a bar whose root crosses an island wrapper still starts its scope.
const shipped = shippedV2Css(css);
const unscoped = (() => {
  const root = postcss.parse(shipped);
  root.walkAtRules("scope", (scope) => void scope.remove());
  return root.toString();
})();

for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: without @scope every floating bar is the page's surface, its words and symbols readable`, async () => {
    for (const app of ["#0f766e", "#eab308"])
      await open(
        1440,
        theme,
        app,
        async (page) => {
          for (const one of await read(page)) {
            const surface = await page.evaluate(() => {
              const probe = document.createElement("span");
              probe.style.background = "var(--k2-surface)";
              document.querySelector(".k2-ui")!.append(probe);
              const value = getComputedStyle(probe).backgroundColor;
              probe.remove();
              return value;
            });
            expect({ app, theme, bar: one.bar, ground: one.look[0] }).toEqual({ app, theme, bar: one.bar, ground: surface });
            expect({ app, theme, bar: one.bar, words: one.words >= 4.5, marks: one.marks >= 3, filled: (one.filled ?? 9) >= 4.5 }).toEqual({
              app,
              theme,
              bar: one.bar,
              words: true,
              marks: true,
              filled: true,
            });
          }
        },
        unscoped,
      );
  }, 60_000);

test("1440: a save bar behind an island wrapper keeps its colours on its own buttons, in the shipped sheet", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 700 } });
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${shipped}</style><style>body{margin:0} solid-island{display:contents}</style></head><body class="k2-ui" style="--k2-app: #0f766e"><div class="k2-scroll"><solid-island><div class="k2-unsaved"><span class="k2-unsaved-text">1 Änderung</span><button type="button" class="k2-btn" data-variant="ghost"><span class="k2-btn-label">Verwerfen</span></button><button type="button" class="k2-btn" data-variant="primary"><span class="k2-btn-label">Speichern</span></button></div></solid-island></div></body></html>`,
    );
    await settled(page);
    const found = await page.evaluate(() => {
      const bar = document.querySelector<HTMLElement>(".k2-unsaved")!;
      const probe = (value: string, property: "color" | "backgroundColor") => {
        const span = document.createElement("span");
        span.style[property] = value;
        bar.append(span);
        const computed = getComputedStyle(span)[property];
        span.remove();
        return computed;
      };
      const [ghost, primary] = [...bar.querySelectorAll<HTMLElement>(".k2-btn")];
      return {
        app: getComputedStyle(bar).backgroundColor === probe("#0f766e", "backgroundColor"),
        ghost: getComputedStyle(ghost!).color === probe("var(--k2-bar-ink)", "color"),
        primary: getComputedStyle(primary!).backgroundColor === probe("var(--k2-bar-ink)", "backgroundColor"),
      };
    });
    expect(found).toEqual({ app: true, ghost: true, primary: true });
  } finally {
    await page.close();
  }
});
