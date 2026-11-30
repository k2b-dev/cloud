import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import * as watcher from "../_internal/runtime-watcher";

// The Empfang frame (`MinimalLayout ui="v2" reception`, cloud-dev/core-besucherseiten-v2): the plate of who runs the
// door, one column centred in the window in one of four widths, a faint wash at the top, the quiet footer. A place
// brings its own plate (mark, name, line, one action); the operator then stands in the footer.
const root = mkdtempSync(resolve(tmpdir(), "cloud-minimal-reception-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: MinimalLayout } = await import("./MinimalLayout");
type Props = Parameters<typeof MinimalLayout>[0];
type Reception = NonNullable<Props["reception"]>;

const coreRoutes = spyOn(watcher, "registeredCoreRoutes").mockReturnValue(["/public/global.css", "/public/v2.css"]);
const legalApp = { id: "legal-probe", routes: [], legalLinks: [{ label: "Impressum", href: "/impressum" }] };

const render = (reception: Reception, operator = "Kulturhaus Cloud") => {
  const page: Record<string, unknown> = {};
  const context = {
    get: (key: string) =>
      key === "page" ? page : key === "runtime" ? { apps: [legalApp] } : key === "settings" ? { app: { name: operator } } : undefined,
    req: { raw: { headers: new Headers({ "Accept-Language": "de" }), url: "https://cloud.test/auth/login" } },
  } as unknown as Props["c"];
  return renderToString(() =>
    createComponent(MinimalLayout, {
      c: context,
      ui: "v2",
      reception,
      get children() {
        return "<h1>Anmelden</h1>";
      },
    }),
  );
};

// `CLOUD_RECEPTION_SHOTS=<dir>` also saves the pictures of each width, light.
const shots = process.env.CLOUD_RECEPTION_SHOTS;
let browser: Browser;
let css = "";
beforeAll(async () => {
  const v2 = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../styles/v2-page.css")] });
  if (!v2.success) throw new AggregateError(v2.logs, "Could not build v2.css.");
  css = await v2.outputs[0]!.text();
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  coreRoutes.mockRestore();
});

describe("MinimalLayout reception", () => {
  test("the server's markup holds the operator's plate and the column; a place's plate puts the operator in the footer", () => {
    const own = render({});
    expect(own).toContain('data-reception="form"');
    expect(own).toMatch(/<img class="minimal-reception-logo" src="\/branding\/logo" alt[ =>]/);
    // without a place's colour the column writes no style of its own
    expect(own).toMatch(/<main class="minimal-layout-main ?" data-reception="form">/);
    expect(own).toContain('<p class="minimal-reception-house">Kulturhaus Cloud</p>');
    expect(own).not.toContain("minimal-reception-operator");
    // without a name the installation is "Cloud"
    expect(render({}, "")).toContain('<p class="minimal-reception-house">Cloud</p>');
    const place = render({
      width: "wide",
      plate: {
        name: "Theater am Markt",
        meta: "Lindau",
        mark: { icon: "masks-theater", color: "#ea580c" },
        action: { label: "Bewerten", href: "/v/theater/feedback", icon: "star" },
      },
    });
    expect(place).toContain('data-reception="wide"');
    expect(place).toContain("data-k2-accent");
    expect(place).toContain("--k2-primary:");
    expect(place).toContain('<p class="minimal-reception-house">Theater am Markt</p>');
    expect(place).toContain('<p class="minimal-reception-meta">Lindau</p>');
    expect(place).toMatch(
      /<a[^>]*href="\/v\/theater\/feedback"[^>]*data-variant="primary"|<a[^>]*data-variant="primary"[^>]*href="\/v\/theater\/feedback"/,
    );
    expect(place).not.toContain("minimal-reception-logo");
    expect(place).toContain('<span class="minimal-reception-operator">Kulturhaus Cloud</span>');
  });

  for (const [width, column] of [
    ["form", 360],
    ["share", 480],
    ["document", 640],
    ["wide", 960],
  ] as const)
    for (const view of [390, 1024, 1440, 1920])
      test(`${width} at ${view}: one column of at most ${column} px, centred in the window, the footer under it, no sideways scroll`, async () => {
        const tab = await browser.newPage({ viewport: { width: view, height: 900 } });
        try {
          await tab.setContent(
            `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
              `<body class="k2b-ui k2-ui">${render({ width })}</body></html>`,
          );
          await settled(tab);
          const found = await tab.evaluate(() => {
            const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
            const main = box("main");
            const col = box(".minimal-reception-col");
            return {
              main: { top: main.top, bottom: main.bottom, left: main.left, right: main.right },
              col: { top: col.top, bottom: col.bottom, left: col.left, right: col.right, width: col.width },
              footer: box("footer").top,
              house: getComputedStyle(document.querySelector(".minimal-reception-house")!).fontSize,
              wash: getComputedStyle(document.querySelector("main")!).backgroundImage,
              scroll: document.documentElement.scrollWidth,
            };
          });
          expect(found.col.width).toBeLessThanOrEqual(column);
          // the phone keeps 16 px on each side; a wider window gives the column its full width
          expect(found.col.width).toBe(Math.min(column, view - 32));
          expect(Math.abs(found.col.left - found.main.left - (found.main.right - found.col.right))).toBeLessThanOrEqual(1);
          // centred in the height too: the column stands inside the window's room, above its middle by the 7vh below
          expect(found.col.top).toBeGreaterThan(found.main.top);
          expect(found.col.bottom).toBeLessThan(found.main.bottom);
          expect(found.footer).toBeGreaterThanOrEqual(found.main.bottom - 0.5);
          expect(found.house).toBe("30px");
          expect(found.wash).toContain("linear-gradient");
          expect(found.scroll).toBeLessThanOrEqual(view);
          if (shots) await tab.screenshot({ path: join(shots, `reception-${width}-${view}.png`) });
        } finally {
          await tab.close();
        }
      }, 30_000);

  test("the dark theme keeps the column in its place and washes the top more strongly", async () => {
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const look = async (theme: "light" | "dark") => {
        await tab.setContent(
          `<!doctype html><html lang="de" class="${theme === "dark" ? "dark" : ""}"><head><style>${css}</style></head>` +
            `<body class="k2b-ui k2-ui">${render({ width: "share" })}</body></html>`,
        );
        await settled(tab);
        return tab.evaluate(() => {
          const col = document.querySelector(".minimal-reception-col")!.getBoundingClientRect();
          return { top: col.top, left: col.left, wash: getComputedStyle(document.querySelector("main")!).backgroundImage };
        });
      };
      const light = await look("light");
      const dark = await look("dark");
      expect({ top: dark.top, left: dark.left }).toEqual({ top: light.top, left: light.left });
      expect(dark.wash).not.toBe(light.wash);
    } finally {
      await tab.close();
    }
  }, 30_000);
});
