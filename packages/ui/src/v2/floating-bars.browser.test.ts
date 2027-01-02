import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import postcss from "postcss";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type { BarRoomScene } from "../../test/v2-bar-room.client";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-floating-bars.client";
import { bottomBars } from "./selection-pin";
import { readFloatingBars } from "./testing";

// The floating bars share one look: a small white pill (the surface, a fine edge and the float shadow) with round ends,
// in every app and both themes. The only blue area is the number; the main action has blue words and no fill; every
// word and symbol reads; and each bar is concentric, its radius that of the control in its corner plus the room around
// it. 48 px with 36 px controls, 52 with 44 to touch. A toolbar may choose `k2-floatbar-plain`: the same pill around
// controls of its own size. Read from computed styles and painted colours.
// And the page goes on behind each of them to the bottom edge of its column (last test).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
let longClient: string;
beforeAll(async () => {
  [client, longClient, browser] = await Promise.all([
    bundleV2Entry("v2-floating-bars.client.tsx", "dom"),
    bundleV2Entry("v2-bar-room.client.tsx", "dom"),
    launchBrowser(),
  ]);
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

// a token as this page computes it
const token = (page: Page, property: "color" | "backgroundColor", value: string) =>
  page.evaluate(
    ([property, value]) => {
      const probe = document.createElement("span");
      probe.style[property as "color"] = value!;
      document.querySelector(".k2-ui")!.append(probe);
      const computed = getComputedStyle(probe)[property as "color"];
      probe.remove();
      return computed;
    },
    [property, value],
  );

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const)
    test(`${width} ${theme}: the floating bars share one white pill in every app colour, read, and are concentric`, async () => {
      await openColours(width, theme, apps, async (page, app) => {
        const found = await read(page);
        // an app's toolbar twice: on the page and in a dialog
        expect(found.map((one) => one.bar.split(" ")[0])).toEqual([
          "k2-selbar",
          "k2-unsaved",
          "k2-floatbar",
          "k2-floatbar",
          "k2-actionbar",
        ]);
        // one look: the same surface, ink and shadow, and the surface is the page's whatever the app's colour
        expect(new Set(found.map((one) => one.look.join(" | "))).size).toBe(1);
        expect({ app, surface: found[0]!.look[0] }).toEqual({ app, surface: await token(page, "backgroundColor", "var(--k2-surface)") });
        const [height, control] = width === 390 ? [52, 44] : [48, 36];
        for (const one of found) {
          // the same room above, below, at the end and, where the bar leads with a control, at the start; concentric
          const room = (height - control) / 2;
          expect({ app, bar: one.bar, room: [one.top, one.bottom, one.right, one.left ?? one.right].map(Math.round) }).toEqual({
            app,
            bar: one.bar,
            room: [room, room, room, room],
          });
          expect({ app, bar: one.bar, radius: one.radius }).toEqual({ app, bar: one.bar, radius: one.cornerRadius + room });
          expect({ app, bar: one.bar, words: one.words >= 4.5, marks: one.marks >= 3, main: (one.filled ?? 9) >= 4.5 }).toEqual({
            app,
            bar: one.bar,
            words: true,
            marks: true,
            main: true,
          });
        }
      });
    }, 60_000);

// The action bar's key ("↵" on the main action) is the quiet chip of `Kbd`: one edge drawn inside, the row's font at
// the meta size and 400, one meta line high, on the words' baseline.
for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: a bar's key is the shortcut's quiet chip on the words' baseline`, async () => {
    await open(1440, theme, apps[0]!, async (page) => {
      const found = await page.evaluate(() => {
        const baseline = (host: Element) => {
          const probe = document.createElement("span");
          probe.style.cssText = "display: inline-block; width: 0; height: 0";
          host.append(probe);
          const at = probe.getBoundingClientRect().bottom;
          probe.remove();
          return at;
        };
        const key = document.querySelector<HTMLElement>(".k2-actionbar-keys")!;
        const words = key.parentElement!.querySelector<HTMLElement>(":scope > span:not(:empty)")!;
        const style = getComputedStyle(key);
        return {
          height: key.getBoundingClientRect().height,
          edges: [style.borderTopWidth, style.borderBottomWidth],
          edge: /^(rgba?|color)\(.+\) 0px 0px 0px 1px inset$/.test(style.boxShadow),
          type: [style.fontSize, style.fontWeight, style.fontFamily === getComputedStyle(words).fontFamily],
          level: Math.abs(baseline(key) - baseline(words)) <= 1,
        };
      });
      expect(found).toEqual({ height: 16, edges: ["0px", "0px"], edge: true, type: ["12px", "400", true], level: true });
    });
  });

for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: the number is the only blue area, and the main action is blue words without a fill`, async () => {
    await open(1440, theme, "#0f766e", async (page) => {
      const blue = await token(page, "backgroundColor", "var(--k2-primary)");
      const clear = "rgba(0, 0, 0, 0)";
      const words = await token(page, "color", "var(--k2-bars-words)");
      for (const bar of [".k2-selbar", ".k2-scroll > .k2-unsaved", ".k2-actionbar"]) {
        const found = await page.locator(bar).evaluate(
          (element, [blue]) => ({
            blue: [...element.querySelectorAll<HTMLElement>("*")]
              .filter((part) => getComputedStyle(part).backgroundColor === blue)
              .map((part) => part.className),
            main: [...element.querySelectorAll<HTMLElement>(".k2-btn[data-variant='primary']")].map((button) => {
              const style = getComputedStyle(button);
              const sign = button.querySelector(":scope > .k2-icon");
              return [style.backgroundColor, style.color, sign ? getComputedStyle(sign).color : style.color];
            }),
          }),
          [blue],
        );
        expect({ theme, bar, ...found }).toEqual({
          theme,
          bar,
          blue: bar === ".k2-actionbar" ? [] : ["k2-bars-count"],
          main: [[clear, words, words]],
        });
      }
      const count = await page.locator(".k2-selbar .k2-bars-count").evaluate((element) => getComputedStyle(element).color);
      expect(count).toBe("rgb(255, 255, 255)");
    });
  });

// The plain toolbar an app may choose (`k2-floatbar-plain`, Notebooks): the same pill around controls of its own, which
// keep their size.
for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: a plain floating toolbar is the same pill around controls of its own size`, async () => {
    await open(1440, theme, "#0f766e", async (page) => {
      const before = await read(page);
      await page.evaluate(() => document.querySelector('[aria-label="Werkzeuge"]')!.classList.add("k2-floatbar-plain"));
      await settled(page);
      const after = await read(page);
      const plain = after.find((one) => one.bar.includes("k2-floatbar-plain"))!;
      expect(plain.look).toEqual(before[0]!.look);
      const height = await page
        .locator('[aria-label="Werkzeuge"] .k2-btn')
        .first()
        .evaluate((button) => button.getBoundingClientRect().height);
      expect(height).toBe(32);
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
  test(`1440 ${theme}: a floating bar inside a popover of a floating bar is a bar again, with round controls in its size`, async () => {
    await open(1440, theme, "#0f766e", async (page) => {
      await page.getByRole("button", { name: "Werkzeugleiste", exact: true }).first().click();
      const inner = page.locator('.k2-pop [aria-label="Innere Werkzeuge"] .k2-btn', { hasText: "Innen" });
      await inner.waitFor();
      await settled(page);
      const found = await inner.evaluate((button) => ({
        round: Number.parseFloat(getComputedStyle(button).borderTopLeftRadius) >= button.getBoundingClientRect().height / 2,
        height: Math.round(button.getBoundingClientRect().height),
      }));
      expect({ theme, ...found }).toEqual({ theme, round: true, height: 36 });
    });
  }, 60_000);

// The scope's boundary at any depth: a popover of a bar inside a popover of a bar is the popover's again, so its button
// looks as one in a popover of the page does.
for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: a popover two bars deep keeps the popover's look`, async () => {
    await open(1440, theme, "#0f766e", async (page) => {
      await page.evaluate(() => {
        document.querySelector<HTMLElement>('[aria-label="Werkzeuge"]')!.insertAdjacentHTML(
          "afterbegin",
          `<div class="k2-pop" popover="manual" data-probe="one"><div class="k2-floatbar" role="toolbar" aria-label="Zweite">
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
          return [style.color, style.backgroundColor, style.borderColor, style.borderRadius, style.height];
        });
      expect({ theme, deep: await look("Tief") }).toEqual({ theme, deep: await look("Seite") });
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
// the pill is no scoped rule, only its controls' sizes are, so without it each word still reads; a bar whose root
// crosses an island wrapper still starts its scope.
const shipped = shippedV2Css(css);
const unscoped = (() => {
  const root = postcss.parse(shipped);
  root.walkAtRules("scope", (scope) => void scope.remove());
  return root.toString();
})();

for (const theme of ["light", "dark"] as const)
  test(`1440 ${theme}: without @scope every floating bar is the same pill, its words and symbols readable`, async () => {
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

test("1440: a save bar behind an island wrapper keeps the bar's controls, in the shipped sheet", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 700 } });
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${shipped}</style><style>body{margin:0} solid-island{display:contents}</style></head><body class="k2-ui"><div class="k2-scroll"><solid-island><div class="k2-unsaved"><span class="k2-unsaved-text">Änderung offen</span><button type="button" class="k2-btn" data-variant="primary"><span class="k2-btn-label">Speichern</span></button></div></solid-island></div></body></html>`,
    );
    await settled(page);
    const found = await page.locator(".k2-btn").evaluate((button) => ({
      height: button.getBoundingClientRect().height,
      fill: getComputedStyle(button).backgroundColor,
    }));
    expect(found).toEqual({ height: 36, fill: "rgba(0, 0, 0, 0)" });
  } finally {
    await page.close();
  }
});

// The background goes on behind a floating bar, always (product lead, 2026-12-30): the page reaches the bottom edge of
// its column, and its rows lie behind and beside the bar, however far it is scrolled. The bars are those `bottomBars`
// names, which v2-css.test.ts keeps complete: a new one has no scene here and fails until it has one.
const scenes: Record<string, BarRoomScene["bar"] | { not: string }> = {
  ".k2-selbar[data-on]": "selection",
  ".k2-scroll > .k2-unsaved": "unsaved",
  ".k2-actionbar": "action",
  ".k2-floatbar": "float",
  ".k2-scroll > [data-foot-fixed]": { not: "a foot across the whole width of the phone, with a ground of its own" },
};
test("every bar at the bottom has a scene that shows the page behind it", () => {
  expect(Object.keys(scenes)).toEqual(bottomBars.split(", "));
});

for (const width of [1440, 390])
  for (const [selector, bar] of Object.entries(scenes))
    if (typeof bar === "string")
      // (only a form fills its pane and scrolls by itself, with the bar of unsaved changes)
      for (const place of ["pane", "split", "canvas", ...(bar === "unsaved" ? (["fill"] as const) : [])] as const)
        test(`${width}: the page goes on behind the ${bar} bar in a ${place} to the bottom of its column`, async () => {
          const page = await browser.newPage({ viewport: { width, height: 700 } });
          page.setDefaultTimeout(3000);
          const errors = pageErrors(page);
          try {
            await page.setContent(
              `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
            );
            await page.evaluate(
              (scene) => {
                window.__barRoom = scene;
              },
              { bar, place } satisfies BarRoomScene,
            );
            await page.addScriptTag({ content: longClient });
            await page.waitForFunction(() => window.__k2Mounted === true);
            await page.locator(selector).waitFor();
            // `back`: from the end up again as with a wheel, which moves the innermost part that scrolls
            for (const theme of ["light", "dark"])
              for (const at of ["top", "middle", "end", "back"] as const) {
                await page.evaluate(
                  ([theme, at]) => {
                    document.body.dataset.theme = theme;
                    const all = [document.scrollingElement!, ...document.querySelectorAll("*")];
                    if (at === "back") {
                      const last = document.querySelector(".k2-list[aria-label='Einträge']")!;
                      all.findLast((element) => element.scrollTop > 0 && element.contains(last))?.scrollBy(0, -320);
                      return;
                    }
                    for (const element of all)
                      element.scrollTop = { top: 0, middle: (element.scrollHeight - element.clientHeight) / 2, end: element.scrollHeight }[
                        at!
                      ]!;
                  },
                  [theme, at] as const,
                );
                await settled(page);
                const found = await page.evaluate((selector) => {
                  const floating = document.querySelector<HTMLElement>(selector)!;
                  const box = floating.getBoundingClientRect();
                  const list = document.querySelector<HTMLElement>(".k2-list[aria-label='Einträge']")!;
                  const pane = list.closest(".k2-pane")!.getBoundingClientRect();
                  const bottom = Math.min(pane.bottom, innerHeight);
                  // what is painted at a point of the page when the bar is looked through
                  const behind = (x: number, y: number) =>
                    list.contains(document.elementsFromPoint(x, y).find((element) => !floating.contains(element)) ?? null);
                  const under: [number, boolean][] = [];
                  for (let y = Math.ceil(box.top) - 12; y < bottom - 1; y += 4)
                    under.push([y, behind(list.getBoundingClientRect().left + 24, y) && behind(box.left + box.width / 2, y)]);
                  // the column fades nothing out while a bar stands over it
                  let faded = false;
                  for (let element = floating.parentElement; element; element = element.parentElement)
                    faded ||= !["none", ""].includes(getComputedStyle(element).maskImage);
                  return {
                    empty: under.filter(([, page]) => !page).map(([y]) => Math.round(bottom - y)),
                    probes: under.length,
                    over: bottom - box.bottom,
                    faded,
                    above: box.top - list.lastElementChild!.getBoundingClientRect().bottom,
                  };
                }, selector);
                if (at === "end") expect(found.above).toBeGreaterThanOrEqual(0);
                else
                  expect({
                    theme,
                    at,
                    empty: found.empty,
                    probes: found.probes > 12,
                    floats: found.over >= 12,
                    faded: found.faded,
                  }).toEqual({
                    theme,
                    at,
                    empty: [],
                    probes: true,
                    // something of the page shows under it
                    floats: true,
                    faded: false,
                  });
              }
            expect(errors).toEqual([]);
          } finally {
            await page.close();
          }
        }, 30_000);
