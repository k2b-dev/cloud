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
    // the logo comes with its size, so its load moves nothing
    expect(own).toMatch(/<img class="minimal-reception-logo" src="\/branding\/logo"[^>]* width="44" height="44"/);
    // without a place's colour the column writes no style of its own
    expect(own).toMatch(/<main class="minimal-layout-main ?" data-reception="form" ?>/);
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
    expect(place).toMatch(
      /<span class="minimal-reception-operator"><img src="\/branding\/logo" [^>]* width="14" height="14"[^>]*>Kulturhaus Cloud<\/span>/,
    );
  });

  test("beside an older Core, whose sheet lacks the frame, a place still names itself and keeps its action", () => {
    coreRoutes.mockReturnValue(["/public/global.css"]);
    try {
      const older = render({
        width: "wide",
        plate: { name: "Theater am Markt", meta: "Lindau", mark: {}, action: { label: "Bewerten", href: "/v/t/feedback" } },
      });
      expect(older).not.toContain("data-reception");
      expect(older).toContain(">Theater am Markt</p>");
      expect(older).toContain(">Lindau</p>");
      expect(older).toContain('<a href="/v/t/feedback">Bewerten</a>');
    } finally {
      coreRoutes.mockReturnValue(["/public/global.css", "/public/v2.css"]);
    }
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
              logo: [box(".minimal-reception-logo").width, box(".minimal-reception-logo").height],
              wash: getComputedStyle(document.querySelector("main")!).backgroundImage,
              scroll: document.documentElement.scrollWidth,
            };
          });
          expect(found.col.width).toBeLessThanOrEqual(column);
          // the phone keeps 16 px on each side; a wider window gives the column its full width
          expect(found.col.width).toBe(Math.min(column, view - 32));
          expect(Math.abs(found.col.left - found.main.left - (found.main.right - found.col.right))).toBeLessThanOrEqual(1);
          // centred in the height too, above its middle by the 7vh below; on the phone it starts 40 px under the top
          if (view < 768) expect(Math.round(found.col.top - found.main.top)).toBe(40);
          else expect(found.col.top).toBeGreaterThan(found.main.top + 40);
          expect(found.col.bottom).toBeLessThan(found.main.bottom);
          expect(found.footer).toBeGreaterThanOrEqual(found.main.bottom - 0.5);
          expect(found.house).toBe(view < 768 ? "26px" : "30px");
          // the logo's box stands before it loads (here it never does): its load moves nothing
          expect(found.logo).toEqual([44, 44]);
          expect(found.wash).toContain("linear-gradient");
          expect(found.scroll).toBeLessThanOrEqual(view);
          if (shots) await tab.screenshot({ path: join(shots, `reception-${width}-${view}.png`) });
        } finally {
          await tab.close();
        }
      }, 30_000);

  for (const view of [390, 1440])
    test(`a place's action at ${view}: beside the name on a wide screen, the full width under it on the phone`, async () => {
      const tab = await browser.newPage({ viewport: { width: view, height: 900 } });
      try {
        const plate = {
          name: "Theater am Markt",
          mark: { icon: "masks-theater", color: "#ea580c" },
          action: { label: "Bewerten", href: "/v/t/feedback" },
        };
        await tab.setContent(
          `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
            `<body class="k2b-ui k2-ui">${render({ width: "wide", plate })}</body></html>`,
        );
        await settled(tab);
        const found = await tab.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          const mark = document.querySelector(".minimal-reception-mark")!;
          return {
            col: box(".minimal-reception-col"),
            who: box(".minimal-reception-who"),
            action: box(".minimal-reception-plate > a"),
            mark: {
              size: [mark.getBoundingClientRect().width, mark.getBoundingClientRect().height],
              fill: getComputedStyle(mark).backgroundColor,
            },
            primary: getComputedStyle(document.querySelector(".minimal-reception-plate > a")!).backgroundColor,
            operator: box(".minimal-reception-operator"),
            menus: Array.from(document.querySelectorAll("footer [data-footer-preferences] button"), (menu) => [
              Math.round(menu.getBoundingClientRect().height),
              getComputedStyle(menu).fontSize,
            ]),
            legal: box("footer nav"),
          };
        });
        // the house that runs the door stands in the footer's line, before the legal links (under each other on the phone)
        const middle = (box: { top: number; bottom: number }) => Math.round((box.top + box.bottom) / 2);
        if (view >= 768) expect(Math.abs(middle(found.operator) - middle(found.legal))).toBeLessThanOrEqual(1);
        else expect(found.operator.bottom).toBeLessThanOrEqual(found.legal.top + 0.5);
        // the language and theme menus are as quiet as the links: 12 px type, 28 px high where a pointer aims
        expect(found.menus).toHaveLength(2);
        if (view >= 768) for (const menu of found.menus) expect(menu).toEqual([28, "12px"]);
        // the place's sign is a strong tile in its colour, as large as the house's logo
        expect(found.mark.size).toEqual([44, 44]);
        expect(found.mark.fill).toBe(found.primary);
        if (view < 768) {
          expect(found.action.width).toBe(found.col.width);
          expect(Math.round(found.action.top - found.who.bottom)).toBeGreaterThanOrEqual(8);
        } else {
          expect(Math.round(found.action.right)).toBe(Math.round(found.col.right));
          expect(found.action.top).toBeLessThan(found.who.bottom);
        }
      } finally {
        await tab.close();
      }
    }, 30_000);

  for (const view of [390, 1440])
    test(`align top at ${view}: the plate stands at one height whatever the task holds`, async () => {
      const tab = await browser.newPage({ viewport: { width: view, height: 900 } });
      try {
        const plateTop = async (task: string) => {
          const page = render({ align: "top" }).replace(/&lt;h1(?:&gt;|>)Anmelden&lt;\/h1(?:&gt;|>)/, task);
          await tab.setContent(
            `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
              `<body class="k2b-ui k2-ui">${page}</body></html>`,
          );
          await settled(tab);
          return tab.evaluate(() => document.querySelector(".minimal-reception-plate")!.getBoundingClientRect().top);
        };
        const short = await plateTop('<div style="height:120px"></div>');
        const long = await plateTop('<div style="height:420px"></div>');
        expect(long).toBe(short);
        expect(await tab.evaluate(() => document.querySelector(".minimal-reception-task > div")?.getBoundingClientRect().height)).toBe(420);
        // where the default sign-in form stands when centred: 21 % of the window's height, 48 to 220 px; 40 px on the phone
        expect(Math.round(short)).toBe(view < 768 ? 40 : 189);
      } finally {
        await tab.close();
      }
    }, 30_000);

  for (const view of [390, 1440])
    test(`align start at ${view}: the plate stands right under the frame's top edge whatever the task holds`, async () => {
      const tab = await browser.newPage({ viewport: { width: view, height: 900 } });
      try {
        const plateTop = async (task: string) => {
          const page = render({ width: "document", align: "start" }).replace(/&lt;h1(?:&gt;|>)Anmelden&lt;\/h1(?:&gt;|>)/, task);
          await tab.setContent(
            `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
              `<body class="k2b-ui k2-ui">${page}</body></html>`,
          );
          await settled(tab);
          return tab.evaluate(() => ({
            plate: document.querySelector(".minimal-reception-plate")!.getBoundingClientRect().top,
            footer: document.querySelector("footer")!.getBoundingClientRect().bottom,
          }));
        };
        const short = await plateTop('<div style="height:120px"></div>');
        const long = await plateTop('<div style="height:560px"></div>');
        expect(long.plate).toBe(short.plate);
        // the frame's own top edge: 48 px, 40 px on the phone
        expect(Math.round(short.plate)).toBe(view < 768 ? 40 : 48);
        // a tall task still ends in the first window, its footer too
        if (view >= 768) expect(long.footer).toBeLessThanOrEqual(900);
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
