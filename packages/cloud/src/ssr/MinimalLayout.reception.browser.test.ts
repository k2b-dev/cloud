import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { Dynamic, renderToString } from "solid-js/web";
import { buildIslands } from "../../../ssr/src/build";
import { islandIdFromFile } from "../../../ssr/src/island-id";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../ui/test/browser";
import { plexPreloads } from "../../../ui/test/plex-preloads";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import * as watcher from "../_internal/runtime-watcher";

// The Empfang frame (`MinimalLayout ui="v2" reception`, cloud-dev/core-besucherseiten-v2): the plate of who runs the
// door, one column centred in the window in one of four widths, a fixed wash, the quiet footer. A place
// brings its own plate (mark, name, line, one action); the operator then stands in the footer.
const root = mkdtempSync(resolve(tmpdir(), "cloud-minimal-reception-"));
const cloud = resolve(import.meta.dir, "../..");
registerSsrTestPlugin({ dev: true, rootDir: cloud, componentRoots: [] });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: MinimalLayout } = await import("./MinimalLayout");
const { Button, Field, Input, Text } = await import("@k2b/ui/v2");
type Props = Parameters<typeof MinimalLayout>[0];
type Reception = NonNullable<Props["reception"]>;

const coreRoutes = spyOn(watcher, "registeredCoreRoutes").mockReturnValue(["/public/global.css", "/public/v2.css"]);
const legalApp = {
  id: "legal-probe",
  routes: [],
  legalLinks: [
    { label: "Impressum", href: "/impressum" },
    { label: "Datenschutz", href: "/datenschutz" },
    { label: "Nutzungsbedingungen", href: "/nutzungsbedingungen" },
  ],
};

const render = (reception: Reception, operator = "Kulturhaus Cloud", preferences = true) => {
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
      preferences,
      get children() {
        return createComponent(Dynamic, { component: "h1", style: "margin:0;font:var(--k2-t-lead)", children: "Anmelden" });
      },
    }),
  );
};

// `CLOUD_RECEPTION_SHOTS=<dir>` saves each width in light and 390/1440 in dark, including centred messages.
const shots = process.env.CLOUD_RECEPTION_SHOTS;
let browser: Browser;
let css = "";
let fontCss = "";
let logo = "";
const html = (content: string, dark = false) =>
  `<!doctype html><html lang="de" class="${dark ? "dark" : "light"}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
  `<body class="k2b-ui k2-ui">${content.replaceAll('src="/branding/logo"', `src="${logo}"`)}</body></html>`;
const task = (reception: Reception, content: string, preferences = true) =>
  render(reception, "Kulturhaus Cloud", preferences).replace(/<h1\b[^>]*>Anmelden<\/h1>/, content);

/** Read the browser's painted pixels, including compositing and stacking, rather than only the CSS declaration. */
const pixels = async (tab: Page, points: number[][]) => {
  const png = await tab.screenshot();
  return tab.evaluate(
    async ({ bytes, points }) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      return points.map(([x, y]) => [...context.getImageData(x!, y!, 1, 1).data].slice(0, 3));
    },
    { bytes: [...png], points },
  );
};

const near = (actual: number[], expected: number[]) => {
  for (let channel = 0; channel < 3; channel++) expect(Math.abs(actual[channel]! - expected[channel]!)).toBeLessThanOrEqual(1);
};
beforeAll(async () => {
  const v2 = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../styles/v2-page.css")] });
  if (!v2.success) throw new AggregateError(v2.logs, "Could not build v2.css.");
  css = await v2.outputs[0]!.text();
  fontCss = (await Bun.file(resolve(import.meta.dir, "../../../ui/dist/onest.css")).text())
    .replaceAll("./fonts/", "/fonts/")
    .replace(/font-display:\s*swap/g, "font-display:optional");
  let embeddedFonts = fontCss;
  for (const [, path] of fontCss.matchAll(/url\((\/fonts\/[^)]+)\)/g)) {
    const bytes = await Bun.file(resolve(import.meta.dir, "../../../ui/dist", path!.slice(1))).arrayBuffer();
    embeddedFonts = embeddedFonts.replaceAll(path!, `data:font/woff2;base64,${Buffer.from(bytes).toString("base64")}`);
  }
  let icons = await Bun.file(resolve(import.meta.dir, "../../../ui/dist/tabler.css")).text();
  for (const [, path] of icons.matchAll(/url\(\.\/([^)]+)\)/g)) {
    const bytes = await Bun.file(resolve(import.meta.dir, "../../../ui/dist", path!)).arrayBuffer();
    icons = icons.replaceAll(`./${path}`, `data:font/woff2;base64,${Buffer.from(bytes).toString("base64")}`);
  }
  css = `${embeddedFonts}\n${icons}\n${css}`;
  logo = `data:image/svg+xml;base64,${Buffer.from(await Bun.file(resolve(cloud, "public/logo.svg")).arrayBuffer()).toString("base64")}`;
  // Other SSR suites may compile this shared island first with a temporary root. Match that root's absolute ID
  // as well as this suite's package-relative ID so the real module mounts when suites share a Bun process.
  const packageIslandId = islandIdFromFile(resolve(import.meta.dir, "MinimalLayoutPreferencesV2.island.tsx"), cloud);
  const islandRoot = render({}).includes(`data-id="${packageIslandId}"`) ? cloud : root;
  await buildIslands({
    pattern: "MinimalLayoutPreferencesV2.island.tsx",
    cwd: islandRoot,
    componentRoots: [import.meta.dir],
    outdir: join(root, "islands"),
    // Solid's development build, which warns about a computation without an owner (the launcher's guard, #5338)
    dev: true,
    verbose: false,
  });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  coreRoutes.mockRestore();
});

describe("MinimalLayout reception", () => {
  for (const [width, dark, touch] of [
    [1440, false, false],
    [1440, true, false],
    [390, false, true],
  ] as const)
    test(`reception follow-up: footer ${dark ? "dark" : "light"} at ${width}`, async () => {
      const tab = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch });
      try {
        // Box comparisons use the same loaded Plex face in both engines, rather than an optional first-frame fallback.
        await tab.setContent(html(render({}), dark).replaceAll("font-display:optional", "font-display:block"));
        await tab.evaluate(() => Promise.all([document.fonts.load('400 12px "Onest"'), document.fonts.load('500 12px "Onest"')]));
        await tab.evaluate(() => document.fonts.ready);
        await settled(tab);
        const boxes = await tab.locator("footer").evaluate((footer) => ({
          gap: getComputedStyle(footer).columnGap,
          nav: footer.querySelector("nav")!.getBoundingClientRect().toJSON(),
          preferences: footer.querySelector("[data-footer-preferences]")!.getBoundingClientRect().toJSON(),
          preferencesGap: getComputedStyle(footer.querySelector("[data-footer-preferences]")!).columnGap,
          buttons: [...footer.querySelectorAll("button")].map((button) => ({
            box: button.getBoundingClientRect().toJSON(),
            gap: getComputedStyle(button).gap,
            padding: getComputedStyle(button).padding,
            icons: [...button.querySelectorAll(".k2-icon")].map((icon) => ({
              size: getComputedStyle(icon).fontSize,
              box: icon.getBoundingClientRect().toJSON(),
            })),
          })),
        }));
        console.info("RECEPTION_FOOTER", width, dark, JSON.stringify(boxes));
        if (shots) await tab.locator("footer").screenshot({ path: join(shots, `footer-${dark ? "dark" : "light"}-${width}.png`) });
        expect(boxes.gap).toBe(width === 1440 ? "20px" : "8px");
        expect(boxes.preferencesGap).toBe("4px");
        if (!touch) {
          // measured: 235, 104 and 127 in Chromium, 234.5, 103.4 and 127.1 in WebKit
          expect(boxes.preferences.width).toBeCloseTo(234.8, 0);
          expect(boxes.buttons[0]!.box.width).toBeCloseTo(103.7, 0);
          expect(boxes.buttons[1]!.box.width).toBeCloseTo(127, 0);
        }
        for (const button of boxes.buttons) {
          expect(button.box.height).toBe(touch ? 44 : 28);
          if (!touch) {
            expect(button.gap).toBe("6px");
            expect(button.padding).toBe("0px 8px");
            expect(button.icons.map((icon) => icon.size)).toEqual(["14px", "14px"]);
          }
        }
        expect(await tab.locator('[data-footer-preferences] [data-name="device-desktop"]').count()).toBe(1);
      } finally {
        await tab.close();
      }
    }, 30_000);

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
          await tab.setContent(html(render({ width })));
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
              wash: getComputedStyle(document.querySelector("main")!, "::before").backgroundImage,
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
          // the logo's intrinsic box stays fixed when its image loads
          expect(found.logo).toEqual([44, 44]);
          expect(found.wash).toContain("linear-gradient");
          expect(found.scroll).toBeLessThanOrEqual(view);
          if (shots) {
            await tab.screenshot({ path: join(shots, `reception-${width}-light-${view}.png`) });
            if (view === 390 || view === 1440) {
              await tab.evaluate(() => (document.documentElement.className = "dark"));
              await tab.screenshot({ path: join(shots, `reception-${width}-dark-${view}.png`) });
            }
          }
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
        await tab.setContent(html(render({ width: "wide", plate })));
        await settled(tab);
        const found = await tab.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          const mark = document.querySelector(".minimal-reception-mark")!;
          const swatch = (value: string) => {
            const probe = document.createElement("i");
            probe.style.backgroundColor = value;
            mark.append(probe);
            const fill = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return fill;
          };
          return {
            col: box(".minimal-reception-col"),
            who: box(".minimal-reception-who"),
            action: box(".minimal-reception-plate > a"),
            mark: {
              size: [mark.getBoundingClientRect().width, mark.getBoundingClientRect().height],
              fill: getComputedStyle(mark).backgroundColor,
            },
            primary: swatch("var(--k2-primary)"),
            tint: swatch("var(--k2-app-tint)"),
            actionFill: getComputedStyle(document.querySelector(".minimal-reception-plate > a")!).backgroundColor,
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
        expect(found.actionFill).toBe(found.tint);
        expect(found.actionFill).not.toBe(found.mark.fill);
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
          const page = render({ align: "top" }).replace(/<h1\b[^>]*>Anmelden<\/h1>/, task);
          await tab.setContent(html(page));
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
          const page = render({ width: "document", align: "start" }).replace(/<h1\b[^>]*>Anmelden<\/h1>/, task);
          await tab.setContent(html(page));
          await settled(tab);
          return tab.evaluate(() => ({
            plate: document.querySelector(".minimal-reception-plate")!.getBoundingClientRect().top,
            footer: document.querySelector("footer")!.getBoundingClientRect().bottom,
          }));
        };
        const short = await plateTop('<div style="height:120px"></div>');
        const long = await plateTop('<div style="height:560px"></div>');
        expect(long.plate).toBe(short.plate);
        // the frame's own top edge: 64 px, 40 px on the phone
        expect(Math.round(short.plate)).toBe(view < 768 ? 40 : 64);
        // a tall task still ends in the first window, its footer too
        if (view >= 768) expect(long.footer).toBeLessThanOrEqual(900);
      } finally {
        await tab.close();
      }
    }, 30_000);

  test("the dark theme keeps the column in its place and uses the same opaque wash with its own tokens", async () => {
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const look = async (theme: "light" | "dark") => {
        await tab.setContent(html(render({ width: "share" }), theme === "dark"));
        await settled(tab);
        return tab.evaluate(() => {
          const col = document.querySelector(".minimal-reception-col")!.getBoundingClientRect();
          return { top: col.top, left: col.left, wash: getComputedStyle(document.querySelector("main")!, "::before").backgroundImage };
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

  for (const dark of [false, true])
    for (const preferences of [true, false])
      test(`${dark ? "dark" : "light"}, footer ${preferences}: the opaque wash stays fixed behind content and the sibling footer`, async () => {
        const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        try {
          // A place's inline primary must reach the wash, including outside main's own box.
          const reception = { width: "document", align: "start", plate: { name: "Theater", mark: { color: "#ea580c" } } } as const;
          await tab.setContent(html(task(reception, '<div style="height:1800px;background:#19ab63" id="tall"></div>', preferences), dark));
          await settled(tab);
          const expected = await tab.evaluate(() => {
            const main = document.querySelector("main")!;
            const color = (value: string) => {
              const probe = document.createElement("span");
              probe.style.color = value;
              main.append(probe);
              const canvas = document.createElement("canvas").getContext("2d")!;
              canvas.fillStyle = getComputedStyle(probe).color;
              canvas.fillRect(0, 0, 1, 1);
              const rgb = [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
              probe.remove();
              return rgb;
            };
            const layer = getComputedStyle(main, "::before");
            return {
              start: color("color-mix(in srgb, var(--k2-primary) 14%, var(--k2-surface))"),
              end: color("var(--k2-surface)"),
              position: layer.position,
              inset: [layer.top, layer.right, layer.bottom, layer.left],
              z: layer.zIndex,
              pointer: layer.pointerEvents,
              main: getComputedStyle(main).backgroundColor,
            };
          });
          expect(expected).toMatchObject({
            position: "fixed",
            inset: ["0px", "0px", "0px", "0px"],
            z: "-1",
            pointer: "none",
            main: "rgba(0, 0, 0, 0)",
          });
          // WebKit's scrollable-viewport capture changes the single pixel at (0, 0), even on a flat page.
          // Read its immediate neighbour in the same strongest part of the wash, with the same channel tolerance.
          const first = await pixels(tab, [
            [1, 1],
            [1439, 899],
            [720, 400],
            [0, 899],
          ]);
          near(first[0]!, expected.start);
          near(first[1]!, expected.end);
          near(first[2]!, [25, 171, 99]); // real content paints above the opaque layer
          await tab.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await settled(tab);
          const last = await pixels(tab, [
            [1, 1],
            [1439, 899],
            [0, 899],
          ]);
          near(last[0]!, first[0]!);
          near(last[1]!, expected.end);
          near(last[2]!, first[3]!); // at the tinted left edge the sibling footer has no surface hiding the wash
          expect(await tab.evaluate(() => window.scrollY)).toBeGreaterThan(900);
          if (preferences) {
            // A sentinel at the footer's far left proves the later sibling paints above the main's layer.
            await tab.evaluate(() => {
              const footer = document.querySelector("footer")!;
              const marker = document.createElement("span");
              marker.style.cssText = "position:absolute;left:0;top:0;width:8px;height:8px;background:#19ab63";
              footer.append(marker);
            });
            await settled(tab);
            const footer = await tab.locator("footer").boundingBox();
            near((await pixels(tab, [[2, Math.ceil(footer!.y) + 2]]))[0]!, [25, 171, 99]);
          }
        } finally {
          await tab.close();
        }
      }, 30_000);

  for (const [width, height] of [
    [390, 844],
    [1024, 900],
    [1440, 900],
  ] as const)
    test(`middle at ${width}: a short message and its plate stay centred, with the approved gap`, async () => {
      const tab = await browser.newPage({ viewport: { width, height } });
      try {
        await tab.setContent(
          html(
            task(
              { width: "share", align: "middle" },
              '<h1 style="margin:0;font:var(--k2-t-lead);text-align:center">Danke, deine Angaben sind angekommen.</h1>',
            ),
          ),
        );
        await settled(tab);
        const found = await tab.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          const main = box("main");
          const column = box(".minimal-reception-col");
          const plate = box(".minimal-reception-plate");
          const logo = box(".minimal-reception-logo");
          const who = box(".minimal-reception-who");
          return {
            mainMiddle: (main.top + main.bottom) / 2,
            columnMiddle: (column.top + column.bottom) / 2,
            plateMiddle: (plate.left + plate.right) / 2,
            identityMiddle: (logo.left + who.right) / 2,
            gap: box(".minimal-reception-task").top - plate.bottom,
            text: getComputedStyle(document.querySelector(".minimal-reception-plate")!).textAlign,
          };
        });
        expect(Math.abs(found.columnMiddle - found.mainMiddle)).toBeLessThanOrEqual(1);
        expect(Math.abs(found.identityMiddle - found.plateMiddle)).toBeLessThanOrEqual(1);
        expect(found.text).toBe("center");
        expect(found.gap).toBe(width < 1024 ? 28 : 40);
        if (shots) {
          await tab.screenshot({ path: join(shots, `reception-share-middle-light-${width}.png`) });
          await tab.evaluate(() => (document.documentElement.className = "dark"));
          await settled(tab);
          await tab.screenshot({ path: join(shots, `reception-share-middle-dark-${width}.png`) });
        }
      } finally {
        await tab.close();
      }
    }, 30_000);

  for (const width of [390, 1440])
    for (const dark of [false, true])
      test(`${width}, ${dark ? "dark" : "light"}: fonts and real preference islands keep the server's plate and column geometry`, async () => {
        const tab = await browser.newPage({ viewport: { width, height: width < 1024 ? 844 : 900 } });
        const origin = "https://reception.example.test";
        const errors = pageErrors(tab);
        try {
          const plex = plexPreloads(`${origin}/fonts/`);
          const markup = html(
            task({ width: "share", align: "middle" }, '<h1 style="margin:0;font:var(--k2-t-lead)">Danke für deine Antwort.</h1>'),
            dark,
          ).replace(
            `<style>${css}</style>`,
            `${plex.links}<link rel="stylesheet" href="/fonts.css"><link rel="stylesheet" href="/frame.css"><style>solid-island,solid-client{display:contents}</style>`,
          );
          await tab.route(`${origin}/**`, async (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path === "/") return route.fulfill({ contentType: "text/html", body: markup });
            if (path === "/frame.css" || path === "/fonts.css") {
              await plex.ready;
              return route.fulfill({ contentType: "text/css", body: path === "/fonts.css" ? fontCss : css });
            }
            if (path.startsWith("/fonts/")) return plex.fulfill(route, resolve(import.meta.dir, "../../../ui/dist", path.slice(1)));
            if (path.startsWith("/islands/")) return route.fulfill({ path: join(root, path) });
            if (path === "/branding/logo") return route.fulfill({ path: resolve(cloud, "public/logo.svg") });
            return route.fulfill({ status: 404, body: "" });
          });
          await tab.goto(origin);
          await settled(tab);
          const geometry = () =>
            tab.evaluate(() =>
              [".minimal-reception-col", ".minimal-reception-plate"].map((selector) => {
                const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
                return { x, y, width, height };
              }),
            );
          const first = await geometry();
          expect(await tab.evaluate(() => document.fonts.check('600 30px "Onest"'))).toBe(true);
          const mounted = await tab.evaluate(async () => {
            const wrappers = [...document.querySelectorAll<HTMLElement>("solid-island")].filter((element) =>
              element.querySelector("[data-footer-preferences]"),
            );
            if (wrappers.length !== 1) throw new Error("Expected the real preferences island.");
            await Promise.all(wrappers.map((element) => import(`/islands/${element.dataset.id}.js`)));
            await document.fonts.ready;
            // The real runtime consumes each props comment when mounting the island.
            return wrappers.every(
              (element) =>
                ![...element.childNodes].some((node) => node.nodeType === Node.COMMENT_NODE && node.nodeValue?.startsWith("ssr-props:")),
            );
          });
          await settled(tab);
          expect(mounted).toBe(true);
          expect(await geometry()).toEqual(first);
          expect(errors).toEqual([]);
          // A real interaction confirms the preferences mounted, beyond the absence of a layout shift.
          await tab.locator("[data-footer-preferences] button").first().click();
          await tab.getByRole("menu").waitFor({ state: "visible" });
        } finally {
          await tab.close();
        }
      }, 30_000);

  test("visitor questions wrap fully with optional at the top; other field labels keep their clamp", async () => {
    const tab = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
      const field =
        '<div class="k2-field"><span class="k2-field-label"><span class="k2-field-name">Wann können wir dein Fahrrad frühestens abholen, falls die Reparatur länger dauert als geplant und wir weitere Ersatzteile bestellen müssen?</span><span class="k2-field-optional">optional</span></span><input aria-label="Abholung"></div>';
      await tab.setContent(html(task({}, field) + `<div style="width:358px">${field}</div>`));
      await settled(tab);
      const found = await tab.evaluate(() => {
        const name = document.querySelector("main .k2-field-name")!;
        const optional = document.querySelector("main .k2-field-optional")!;
        return {
          height: name.getBoundingClientRect().height,
          scroll: name.scrollHeight,
          line: Number.parseFloat(getComputedStyle(name).lineHeight),
          top: name.getBoundingClientRect().top,
          optionalTop: optional.getBoundingClientRect().top,
          outside: getComputedStyle(document.querySelector("body > div > .k2-field .k2-field-name")!).webkitLineClamp,
        };
      });
      expect(found.height).toBeGreaterThan(found.line * 2);
      expect(found.height).toBe(found.scroll);
      expect(found.optionalTop).toBe(found.top);
      expect(found.outside).toBe("2");
    } finally {
      await tab.close();
    }
  }, 30_000);

  for (const width of [390, 1440])
    test(`reception fields at ${width}: natural labels, full-width rows and phone actions`, async () => {
      const tab = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        const fields = renderToString(() => [
          createComponent(Field.Row, {
            get children() {
              return ["Vorname", "Nachname"].map((label) =>
                createComponent(Field, {
                  label,
                  get children() {
                    return createComponent(Input, {});
                  },
                }),
              );
            },
          }),
          createComponent(Button, { variant: "primary", children: "Absenden" }),
        ]);
        await tab.setContent(html(task({}, fields)));
        await settled(tab);
        const geometry = await tab.evaluate(() => {
          const row = document.querySelector("main .k2-frow")!;
          const fields = [...row.querySelectorAll(".k2-field")].map((field) => field.getBoundingClientRect());
          return {
            labelHeights: [...row.querySelectorAll(".k2-field-label")].map((label) => label.getBoundingClientRect().height),
            padding: getComputedStyle(row).padding,
            gap: window.innerWidth < 1024 ? fields[1]!.top - fields[0]!.bottom : fields[1]!.left - fields[0]!.right,
            left: fields[0]!.left - row.getBoundingClientRect().left,
            right: row.getBoundingClientRect().right - fields[1]!.right,
            labelGap:
              row.querySelector(".k2-input")!.getBoundingClientRect().top -
              row.querySelector(".k2-field-label")!.getBoundingClientRect().bottom,
            button: document.querySelector("main .k2-btn")!.getBoundingClientRect().height,
          };
        });
        expect(geometry).toEqual({
          labelHeights: [16, 16],
          padding: "0px",
          gap: width < 1024 ? 20 : 16,
          left: 0,
          right: 0,
          labelGap: 4,
          button: width < 1024 ? 44 : 36,
        });
        if (width >= 1024) {
          await tab
            .locator("main .k2-field-name")
            .first()
            .evaluate((element) => {
              element.textContent = "Wann können wir dein Fahrrad frühestens abholen, falls die Reparatur länger dauert als geplant?";
            });
          await settled(tab);
          const paired = await tab.evaluate(() => {
            const fields = [...document.querySelectorAll("main .k2-field")];
            return {
              label: fields[0]!.querySelector(".k2-field-label")!.getBoundingClientRect().height,
              controls: fields.map((field) => field.querySelector(".k2-input")!.getBoundingClientRect().top),
            };
          });
          expect(paired.label).toBeGreaterThan(32);
          expect(paired.controls[0]).toBe(paired.controls[1]);
        }
      } finally {
        await tab.close();
      }
    }, 30_000);

  for (const dark of [false, true])
    test(`${dark ? "dark" : "light"}: every text tone reads at least 4.5:1 at the wash's strongest point`, async () => {
      const tab = await browser.newPage();
      try {
        const controls = renderToString(() => [
          createComponent(Text, { href: "/terms", children: "Nutzungsbedingungen" }),
          createComponent(Button, { variant: "primary", children: "Weiter" }),
        ]);
        await tab.setContent(html(task({}, controls), dark));
        await settled(tab);
        const ratios = await tab.evaluate(() => {
          const main = document.querySelector("main")!;
          const context = document.createElement("canvas").getContext("2d")!;
          const rgb = (value: string) => {
            const probe = document.createElement("span");
            probe.style.color = value;
            main.append(probe);
            context.fillStyle = getComputedStyle(probe).color;
            context.fillRect(0, 0, 1, 1);
            probe.remove();
            return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
          };
          const luminance = (rgb: number[]) =>
            rgb
              .map((value) => {
                const c = value / 255;
                return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
              })
              .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
          const contrast = (a: number[], b: number[]) => {
            const x = luminance(a),
              y = luminance(b);
            return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
          };
          const wash = rgb("color-mix(in srgb, var(--k2-primary) 14%, var(--k2-surface))");
          const footer = document.querySelector<HTMLElement>("footer[data-reception]");
          // the quiet tone on the wash of any house colour, from black to white (a place brings its own)
          const quiet = ["", "#000000", "#ffffff", "#facc15", "#ea580c"].map((primary) => {
            if (primary) main.style.setProperty("--k2-primary", primary);
            const ground = rgb("color-mix(in srgb, var(--k2-primary) 14%, var(--k2-surface))");
            const ratio = contrast(rgb("var(--k2-subtle)"), ground);
            main.style.removeProperty("--k2-primary");
            return ratio;
          });
          return {
            text: contrast(rgb("var(--k2-text)"), wash),
            text2: contrast(rgb("var(--k2-text-2)"), wash),
            muted: contrast(rgb("var(--k2-muted)"), wash),
            subtle: contrast(rgb("var(--k2-subtle)"), wash),
            subtleAnyHouse: Math.min(...quiet),
            footer: footer ? contrast(rgb(getComputedStyle(footer).color), wash) : 0,
            link: contrast(rgb(getComputedStyle(main.querySelector(".k2-link")!).color), wash),
            primary: contrast(rgb("var(--k2-primary)"), wash),
            buttonInkOnWash: contrast(rgb(getComputedStyle(main.querySelector(".k2-btn")!).color), wash),
            button: contrast(
              rgb(getComputedStyle(main.querySelector(".k2-btn")!).color),
              rgb(getComputedStyle(main.querySelector(".k2-btn")!).backgroundColor),
            ),
          };
        });
        console.info(`RECEPTION_CONTRAST ${dark ? "dark" : "light"} ${JSON.stringify(ratios)}`);
        expect(ratios.text).toBeGreaterThanOrEqual(4.5);
        expect(ratios.text2).toBeGreaterThanOrEqual(4.5);
        expect(ratios.muted).toBeGreaterThanOrEqual(4.5);
        expect(ratios.subtle).toBeGreaterThanOrEqual(4.5);
        expect(ratios.subtleAnyHouse).toBeGreaterThanOrEqual(4.5);
        expect(ratios.footer).toBeGreaterThanOrEqual(4.5);
        expect(ratios.link).toBeGreaterThanOrEqual(4.5);
        expect(ratios.button).toBeGreaterThanOrEqual(4.5);
      } finally {
        await tab.close();
      }
    }, 30_000);
});
