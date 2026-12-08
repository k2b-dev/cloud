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

// The floating bars share one look (approved mockup cloud-dev/selection-bar v8, rule bar-primary-blue of 06.12.): the
// page's primary under white ink in every app and both themes; every word, symbol and key reads on the surface; and
// each bar is concentric, its radius that of the button in its corner plus the room around it. An app's toolbar may
// choose the plain bar (`k2-floatbar-plain`): the page's surface, line and words. Read from computed styles and
// painted colours, never from numbers in this test, so the rule cannot break quietly when a height or room changes.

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

// App colours are CSS inputs, not fixture state. Keep a page per viewport/theme and settle
// each colour change; rebuilding its context, CSS and island per colour hid this suite's cost.
const openColours = async (
  width: number,
  theme: "light" | "dark",
  colours: readonly string[],
  run: (page: Page, app: string) => Promise<void>,
) => {
  await open(width, theme, colours[0]!, async (page) => {
    for (const app of colours) {
      await page.evaluate((colour) => document.body.style.setProperty("--k2-app", colour), app);
      await settled(page);
      await run(page, app);
    }
  });
};

// a blue, Mail's teal, Notebooks' yellow, a red and a brown: the app's colour never reaches a floating bar
const apps = ["#2563eb", "#0f766e", "#eab308", "#dc2626", "#8b5e34"];

// the page's primary as painted, read from a probe in the page
const primary = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--k2-primary)";
    document.querySelector(".k2-ui")!.append(probe);
    const value = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return value;
  });

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const)
    test(`${width} ${theme}: the floating bars share one look, the primary in every app colour, read, and are concentric`, async () => {
      await openColours(width, theme, apps, async (page, app) => {
        const found = await read(page);
        // an app's toolbar twice: on the page and in a dialog, where its own buttons keep the bar's colours too
        expect(found.map((one) => one.bar.split(" ")[0])).toEqual([
          "k2-selbar",
          "k2-unsaved",
          "k2-floatbar",
          "k2-floatbar",
          "k2-actionbar",
        ]);
        // one look: the same surface, ink and shadow, and the surface is the page's primary whatever the app's colour
        expect(new Set(found.map((one) => one.look.join(" | "))).size).toBe(1);
        expect({ app, surface: found[0]!.look[0] }).toEqual({ app, surface: await primary(page) });
        for (const one of found) {
          // even room: from the bar's edge to the controls' surface the same above, below, at the end and, where the bar
          // leads with a control, at the start (rule of 06.12.); concentric: the radius the button's plus that room
          const room = Math.round(one.right);
          expect({ app, bar: one.bar, room: [one.top, one.bottom, one.right, one.left ?? one.right].map(Math.round) }).toEqual({
            app,
            bar: one.bar,
            room: [room, room, room, room],
          });
          expect({ app, bar: one.bar, radius: one.radius }).toEqual({
            app,
            bar: one.bar,
            radius: one.cornerRadius + Math.round(one.right),
          });
          // words and the words of keys 4.5:1, symbols 3:1, the filled action's words 4.5:1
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

// Review 08.12.: a key on a floating bar ("Esc" beside "Leeren", "↵" on the filled action) is the quiet chip of `Kbd`:
// one edge drawn inside in the bar's own line, the row's font at the meta size and 400 (no mono at 500), one meta line
// high, on the words' baseline, never taller than the words' line.
for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: a bar's key is the shortcut's quiet chip on the words' baseline`, async () => {
    await open(1440, theme, apps[0]!, async (page) => {
      // the fixture's selection bar sits in a pane below 600 px, where the clear button keeps only its symbol
      await page.addStyleTag({ content: ".k2-ui .k2-selbar-clear .k2-btn-label { display: inline-flex !important; }" });
      const found = await page.evaluate(() => {
        const baseline = (host: Element) => {
          const probe = document.createElement("span");
          probe.style.cssText = "display: inline-block; width: 0; height: 0";
          host.append(probe);
          const at = probe.getBoundingClientRect().bottom;
          probe.remove();
          return at;
        };
        return [".k2-selbar-clear kbd", ".k2-actionbar-keys"].map((selector) => {
          const key = document.querySelector<HTMLElement>(selector)!;
          const words = key.parentElement!.querySelector<HTMLElement>(":scope > span:not(:empty)")!;
          const style = getComputedStyle(key);
          const line = Number.parseFloat(getComputedStyle(words).lineHeight);
          return {
            selector,
            height: key.getBoundingClientRect().height,
            edges: [style.borderTopWidth, style.borderBottomWidth],
            edge: /^(rgba?|color)\(.+\) 0px 0px 0px 1px inset$/.test(style.boxShadow),
            type: [style.fontSize, style.fontWeight, style.fontFamily === getComputedStyle(words).fontFamily],
            drift: Math.abs(baseline(key) - baseline(words)),
            taller: key.getBoundingClientRect().height - (Number.isNaN(line) ? words.getBoundingClientRect().height : line),
          };
        });
      });
      for (const one of found) {
        expect(one).toMatchObject({ selector: one.selector, height: 16, edges: ["0px", "0px"], edge: true, type: ["12px", "400", true] });
        expect([one.selector, one.drift <= 1, one.taller <= 0]).toEqual([one.selector, true, true]);
      }
    });
  });

for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: the bars' words, count, dot and text buttons are white on the primary at 4.5:1, the filled action inverted`, async () => {
    await open(1440, theme, "#0f766e", async (page) => {
      const painted = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const context = canvas.getContext("2d", { willReadFrequently: true })!;
        const rgb = (color: string) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        };
        const luminance = (color: string) => {
          const [r, g, b] = rgb(color).map((value) => {
            const c = value / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const bar = document.querySelector<HTMLElement>(".k2-scroll > .k2-unsaved")!;
        const surface = getComputedStyle(bar).backgroundColor;
        const filled = document.querySelector<HTMLElement>(
          ".k2-selbar .k2-btn[data-variant='primary'], .k2-actionbar .k2-btn[data-variant='primary']",
        )!;
        const whites = [
          getComputedStyle(bar.querySelector(".k2-unsaved-text")!).color,
          getComputedStyle(bar.querySelector(".k2-dot")!).backgroundColor,
          getComputedStyle(document.querySelector(".k2-selbar-count")!).color,
          getComputedStyle(document.querySelector(".k2-selbar .k2-btn:not([data-variant='primary']) .k2-btn-label")!).color,
          getComputedStyle(filled).backgroundColor,
        ].map((color) => rgb(color).join(","));
        return {
          whites: [...new Set(whites)],
          surface: rgb(surface).join(","),
          filledWords: rgb(getComputedStyle(filled).color).join(","),
          white: Math.round((1.05 / (luminance(surface) + 0.05)) * 100) / 100,
          // the line between the count and the deeds: reckoned from the bar, never the page's line
          sep: rgb(getComputedStyle(document.querySelector(".k2-selbar-sep")!).backgroundColor).join(","),
          line: (() => {
            const probe = document.createElement("span");
            probe.style.color = "var(--k2-line)";
            document.body.append(probe);
            const value = rgb(getComputedStyle(probe).color).join(",");
            probe.remove();
            return value;
          })(),
        };
      });
      expect({ theme, whites: painted.whites }).toEqual({ theme, whites: ["255,255,255"] });
      expect({ theme, white: painted.white >= 4.5, filled: painted.filledWords }).toEqual({ theme, white: true, filled: painted.surface });
      expect({ theme, sep: painted.sep === painted.line || painted.sep === painted.surface }).toEqual({ theme, sep: false });
    });
  }, 60_000);

// The plain bar an app may choose for a toolbar that is always part of its page (`k2-floatbar-plain`, Notebooks): the
// page's surface with its line as the edge and the float shadow, the page's words, and the page's own primary button.
for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: a plain floating toolbar is the page's surface with its line, shadow and words`, async () => {
    await open(1440, theme, "#0f766e", async (page) => {
      const blue = await read(page);
      await page.evaluate(() => document.querySelector('[aria-label="Werkzeuge"]')!.classList.add("k2-floatbar-plain"));
      await settled(page);
      const found = await page.evaluate(() => {
        const probe = (property: "color" | "backgroundColor", value: string) => {
          const span = document.createElement("span");
          span.style[property] = value;
          document.querySelector(".k2-ui")!.append(span);
          const computed = getComputedStyle(span)[property];
          span.remove();
          return computed;
        };
        const bar = document.querySelector<HTMLElement>('[aria-label="Werkzeuge"]')!;
        const style = getComputedStyle(bar);
        return {
          ground: style.backgroundColor === probe("backgroundColor", "var(--k2-surface)"),
          ink: style.color === probe("color", "var(--k2-text)"),
          edge: style.boxShadow.startsWith(`${probe("color", "var(--k2-line)")} 0px 0px 0px 1px`),
          // a second shadow after the edge: the float shadow
          shadow: /px, /.test(style.boxShadow),
        };
      });
      expect({ theme, ...found }).toEqual({ theme, ground: true, ink: true, edge: true, shadow: true });
      // its words and symbols still read; the other bars keep the blue
      const after = await read(page);
      const plain = after.find((one) => one.bar.includes("k2-floatbar-plain"))!;
      expect({ theme, words: plain.words >= 4.5, marks: plain.marks >= 3 }).toEqual({ theme, words: true, marks: true });
      expect([...new Set(after.filter((one) => one !== plain).map((one) => one.look[0]))]).toEqual([blue[0]!.look[0]]);
    });
  }, 60_000);

for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: a button in a popover from an app's floating toolbar keeps the popover's colours, also hovered`, async () => {
    for (const [app, more, words] of [
      ...apps.slice(0, 2).map((app) => [app, "Mehr", "Im Popover"] as const),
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
    for (const app of apps.slice(0, 2))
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

// The scope's boundary at any depth: a popover of a bar inside a popover of a bar is the popover's again, so its button
// looks as one in a popover of the page does. And a control rule of the same weight later in the sheet (FilterBar's
// "+", hovered) loses to the bar's, as the scope's proximity decides.
for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: a popover two bars deep keeps the popover's colours, and a FilterBar "+" hovered on a bar takes the bar's`, async () => {
    await open(1440, theme, "#0f766e", async (page) => {
      await page.evaluate(() => {
        const outer = document.querySelector<HTMLElement>('[aria-label="Werkzeuge"]')!;
        outer.insertAdjacentHTML(
          "afterbegin",
          `<span class="k2-fbar-add"><button type="button" class="k2-btn" data-menu>Filter</button></span>
           <div class="k2-pop" popover="manual" data-probe="one"><div class="k2-floatbar" role="toolbar" aria-label="Zweite">
             <div class="k2-pop" popover="manual" data-probe="two"><button type="button" class="k2-btn">Tief</button></div>
           </div></div>`,
        );
        document.body.insertAdjacentHTML(
          "beforeend",
          `<div class="k2-pop" popover="manual" data-probe="page"><button type="button" class="k2-btn">Seite</button></div>`,
        );
        for (const pop of document.querySelectorAll<HTMLElement>("[data-probe]")) pop.showPopover();
      });
      await settled(page);
      const look = (name: string) =>
        page.getByRole("button", { name, exact: true }).evaluate((button) => {
          const style = getComputedStyle(button);
          return [style.color, style.backgroundColor, style.borderColor, style.height];
        });
      expect({ theme, deep: await look("Tief") }).toEqual({ theme, deep: await look("Seite") });
      const add = page.getByRole("button", { name: "Filter", exact: true });
      await add.hover();
      await settled(page);
      const hovered = await add.evaluate((button) => {
        const probe = document.createElement("span");
        probe.style.backgroundColor = "var(--k2-bar-hover)";
        button.closest(".k2-floatbar")!.append(probe);
        const bar = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return { ground: getComputedStyle(button).backgroundColor === bar, words: getComputedStyle(button).color };
      });
      const ink = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--k2-bar-ink)";
        document.querySelector('[aria-label="Werkzeuge"]')!.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      });
      expect({ theme, ...hovered }).toEqual({ theme, ground: true, words: ink });
    });
  }, 60_000);

// The even room is read to the controls' surface, through any group they stand in: a group at a bar's end or start
// with room of its own toward the outside (the drift of 06.12.) shows as more room on that side, so the rule above
// catches it. Hidden parts a bar keeps to measure itself are not read as its controls.
test("1440: a group with room of its own at a bar's end or start shows as more room on that side", async () => {
  await open(1440, "light", "#0f766e", async (page) => {
    await page.evaluate(() => {
      const bar = document.querySelector<HTMLElement>('[aria-label="Werkzeuge"]')!;
      bar.insertAdjacentHTML(
        "beforeend",
        '<span style="display:flex;padding-right:8px"><button type="button" class="k2-btn" data-icon-only>X</button></span>',
      );
      bar.insertAdjacentHTML(
        "afterbegin",
        '<span style="display:flex;padding-left:4px"><button type="button" class="k2-btn" data-icon-only>Y</button></span>' +
          '<button type="button" class="k2-btn" style="position:absolute;left:0;visibility:hidden">Z</button>',
      );
    });
    await settled(page);
    const one = (await read(page)).find((reading) => reading.bar === "k2-floatbar" && reading.right > reading.top)!;
    expect({
      end: Math.round(one.right - one.top),
      start: Math.round(one.left! - one.top),
      bottom: Math.round(one.bottom - one.top),
    }).toEqual({
      end: 8,
      start: 4,
      bottom: 0,
    });
  });
});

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
      // as painted: the page's primary blue, never the app's teal
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const rgb = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const blue = rgb("#2563eb");
      return {
        surface: rgb(getComputedStyle(bar).backgroundColor).every((value, index) => Math.abs(value - blue[index]!) <= 1),
        ghost: getComputedStyle(ghost!).color === probe("var(--k2-bar-ink)", "color"),
        filled: getComputedStyle(primary!).backgroundColor === probe("var(--k2-bar-ink)", "backgroundColor"),
      };
    });
    expect(found).toEqual({ surface: true, ghost: true, filled: true });
  } finally {
    await page.close();
  }
});
