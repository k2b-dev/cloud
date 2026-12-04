import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import * as watcher from "../_internal/runtime-watcher";
import { buildOlderGlobal } from "../styles/older-core-global.test-fixture";

// A visitor page without the Cloud shell on v2: the k2b-ui "public page" recipe inside `MinimalLayout ui="v2"`. The
// page and its footer share the window; a kiosk page without the footer takes the whole window and scrolls inside.
const root = mkdtempSync(resolve(tmpdir(), "cloud-minimal-layout-v2-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: MinimalLayout } = await import("./MinimalLayout");
const recipe = await import("../../../ui/skills/k2b-ui/recipes/public-page");
const { Pane, Workspace } = await import("@k2b/ui/v2");
type Context = Parameters<typeof MinimalLayout>[0]["c"];

/** What the registered Core serves: from the v2 sheet on it declares `/public/v2.css`; an older Core does not. */
const coreRoutes = spyOn(watcher, "registeredCoreRoutes");
type Core = "with v2.css" | "older";
const declare = (core: Core) =>
  coreRoutes.mockReturnValue(core === "with v2.css" ? ["/public/global.css", "/public/v2.css"] : ["/public/global.css"]);

const legalApp = { id: "legal-probe", routes: [], legalLinks: [{ label: "Imprint", href: "/impressum" }] };
const render = (kiosk: boolean, core: Core = "with v2.css") => {
  declare(core);
  const page: { appUi?: "v2"; stylesheets?: "v2" } = {};
  const context = {
    get: (key: string) => (key === "page" ? page : key === "runtime" ? { apps: [legalApp] } : undefined),
    req: { raw: { headers: new Headers({ "Accept-Language": "en" }), url: "https://cloud.test/public/kulturhaus" } },
  } as unknown as Context;
  const html = renderToString(() =>
    createComponent(MinimalLayout, {
      c: context,
      ui: "v2",
      preferences: !kiosk,
      get children() {
        return createComponent(recipe.default, { kiosk });
      },
    }),
  );
  return { html, page };
};

/** A visitor page of a few lines (a dead link, a password), far shorter than the window. */
const renderShort = () => {
  declare("with v2.css");
  const context = {
    get: (key: string) => (key === "page" ? {} : key === "runtime" ? { apps: [legalApp] } : undefined),
    req: { raw: { headers: new Headers({ "Accept-Language": "en" }), url: "https://cloud.test/share/probe" } },
  } as unknown as Context;
  return renderToString(() =>
    createComponent(MinimalLayout, {
      c: context,
      ui: "v2",
      get children() {
        return createComponent(Workspace, {
          get children() {
            return createComponent(Pane, { label: "Link", children: "This link no longer works." });
          },
        });
      },
    }),
  );
};

let browser: Browser;
// The page loads Core's v2.css alone, as `MinimalLayout ui="v2"` links it (its body then is the v2 scope). Beside an
// older Core it keeps that Core's global.css and the v1 footer.
const sheets: Record<Core, { css: string; body: string }> = {
  "with v2.css": { css: "", body: "k2b-ui k2-ui" },
  older: { css: "", body: "k2b-ui" },
};
beforeAll(async () => {
  const v2 = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../styles/v2-page.css")] });
  if (!v2.success) throw new AggregateError(v2.logs, "Could not build v2.css.");
  sheets["with v2.css"].css = await v2.outputs[0]!.text();
  // the visitor frame and its v2 footer (`minimal-layout.css`) came with the v2 sheet; an older Core has neither
  sheets.older.css = await buildOlderGlobal(["./minimal-layout.css"]);
  if (sheets.older.css.includes("minimal-layout-main")) throw new Error("The older sheet still holds the v2 visitor frame.");
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  coreRoutes.mockRestore();
});

describe("MinimalLayout ui v2", () => {
  test("a page without ui keeps global.css, its v1 footer and its page options", () => {
    declare("with v2.css");
    const page: Record<string, unknown> = {};
    const context = {
      get: (key: string) => (key === "page" ? page : key === "runtime" ? { apps: [legalApp] } : undefined),
      req: { raw: { headers: new Headers({ "Accept-Language": "en" }), url: "https://cloud.test/share/probe" } },
    } as unknown as Context;
    const html = renderToString(() => createComponent(MinimalLayout, { c: context, children: "Share" }));
    expect(page).toEqual({});
    expect(html).toContain('<footer class="minimal-layout-footer">');
    expect(html).not.toContain("k2-ui");
  });

  test("the page is the v2 scope in the app's colours, without the Cloud shell", () => {
    const { html, page } = render(false);
    expect(page.appUi).toBe("v2");
    // The page links Core's v2.css alone, and its footer is a v2 scope with v2 menus (no v1 markup).
    expect(page.stylesheets).toBe("v2");
    expect(html).toContain('<footer class="minimal-layout-footer" data-ui="v2"');
    expect(html).not.toMatch(/k2b-button|k2b-dropdown/);
    // The appearance menu names the current choice, not what a press would switch to.
    expect(html).toMatch(/>(Automatic|Automatisch)</);
    expect(html).not.toMatch(/Switches to|Wechselt zu/);
    expect(html).toContain('<div class="k2-ui minimal-layout" data-ui="v2"');
    expect(html).toContain('<main class="minimal-layout-main"');
    expect(html).toContain('data-k2-part="Workspace"');
    for (const shell of ["rail-item", "cloud-app-canvas", "layout-header"]) expect(html).not.toContain(shell);
    expect(html).toContain("Imprint");
  });

  test("beside an older Core, whose global.css has no v2 footer, the page keeps the v1 footer and its content stays v2", () => {
    for (const kiosk of [false, true]) {
      const { html, page } = render(kiosk, "older");
      // The app's v2 inks, but no v2.css: such a Core does not serve it.
      expect(page).toEqual({ appUi: "v2" });
      expect(html).not.toContain('data-ui="v2"');
      expect(html).toMatch(/<main class="k2-ui minimal-layout-main" style="[^"]*flex/);
      expect(html).toContain('data-k2-part="Workspace"');
      if (kiosk) expect(html).not.toContain("<footer");
      else {
        expect(html).toMatch(/<div class="minimal-layout" style="[^"]*min-height/);
        expect(html).toContain('<footer class="minimal-layout-footer">');
        expect(html).toContain("Imprint");
      }
    }
  });

  for (const core of ["with v2.css", "older"] as const)
    for (const kiosk of [false, true])
      for (const width of [1440, 390])
        test(`Core ${core}: ${kiosk ? "kiosk" : "visitor page"} at ${width} px: clean, inside the window, the footer after it`, async () => {
          const tab = await browser.newPage({ viewport: { width, height: 900 } });
          try {
            await tab.setContent(
              `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${sheets[core].css}</style></head>` +
                `<body class="${sheets[core].body}">${render(kiosk, core).html}</body></html>`,
            );
            await settled(tab);
            const outline = await describeV2Page(tab, "main");
            expect(outline.includes("Problems (") ? outline : "").toBe("");
            const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
            expect(layout.problems).toEqual([]);
            const boxes = await tab.evaluate(() => {
              const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().toJSON() as DOMRect | undefined;
              return {
                main: box("main"),
                footer: box("footer"),
                scrollWidth: document.documentElement.scrollWidth,
                scrollHeight: document.documentElement.scrollHeight,
              };
            });
            expect(boxes.scrollWidth).toBeLessThanOrEqual(width);
            if (kiosk) {
              // A wall screen takes the whole window and scrolls inside; no footer.
              expect(boxes.footer).toBeUndefined();
              expect(Math.round(boxes.main!.height)).toBe(900);
              expect(boxes.scrollHeight).toBeLessThanOrEqual(900);
            } else {
              expect(boxes.footer!.top).toBeGreaterThanOrEqual(boxes.main!.bottom - 0.5);
              // The content fills the window above the footer.
              expect(boxes.main!.height).toBeGreaterThan(400);
            }
          } finally {
            await tab.close();
          }
        }, 30_000);

  // QA round 30 (Files visitor pages): the content's own height of 100% kept a short page's Workspace from stretching,
  // so its frame ended in the middle of the window. It reaches the footer now, on the desktop and on the phone.
  for (const width of [1440, 390])
    test(`a short visitor page at ${width} px fills the window down to its footer`, async () => {
      const tab = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await tab.setContent(
          `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${sheets["with v2.css"].css}</style></head>` +
            `<body class="${sheets["with v2.css"].body}">${renderShort()}</body></html>`,
        );
        await settled(tab);
        const boxes = await tab.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON() as DOMRect;
          return { main: box("main"), workspace: box("[data-k2-workspace]"), footer: box("footer") };
        });
        expect(Math.round(boxes.workspace.bottom)).toBe(Math.round(boxes.main.bottom));
        expect(boxes.footer.top).toBeGreaterThanOrEqual(boxes.main.bottom - 0.5);
        expect(boxes.footer.bottom).toBeGreaterThan(890);
      } finally {
        await tab.close();
      }
    }, 30_000);

  // review of #4231: the page paints its surface from the v2 token, also in the dark theme (`class="dark"` on <html>).
  // Beside an older Core the body keeps that Core's v1 surface around its v1 footer; the v2 content paints its own.
  for (const core of ["with v2.css", "older"] as const)
    test(`Core ${core}: in the dark theme the v2 content shows the dark v2 surface`, async () => {
      const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      try {
        const surfaces = async (theme: "light" | "dark") => {
          await tab.setContent(
            `<!doctype html><html lang="de" class="${theme === "dark" ? "dark" : ""}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${sheets[core].css}</style></head>` +
              `<body class="${sheets[core].body}">${render(false, core).html}</body></html>`,
          );
          await settled(tab);
          return tab.evaluate(() => {
            // the token as a colour: a probe inside the v2 scope paints with it
            const probe = document.createElement("i");
            probe.style.background = "var(--k2-surface)";
            document.querySelector("main")!.append(probe);
            const surface = getComputedStyle(probe).backgroundColor;
            probe.remove();
            // what shows behind an element: its own background, else the first ancestor's that paints one
            const shown = (element: Element | null): string => {
              for (let at = element; at; at = at.parentElement) {
                const colour = getComputedStyle(at).backgroundColor;
                if (colour !== "rgba(0, 0, 0, 0)" && colour !== "transparent") return colour;
              }
              return "transparent";
            };
            return { surface, body: shown(document.body), main: shown(document.querySelector("main")) };
          });
        };
        const light = await surfaces("light");
        const dark = await surfaces("dark");
        expect(dark.surface).not.toBe(light.surface);
        expect(dark.main).toBe(dark.surface);
        if (core === "with v2.css") expect(dark.body).toBe(dark.surface);
      } finally {
        await tab.close();
      }
    }, 30_000);
});
