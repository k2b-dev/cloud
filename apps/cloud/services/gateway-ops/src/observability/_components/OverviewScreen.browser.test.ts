import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { expectRowHover } from "../../../../../../../packages/ui/test/row-hover";

// An operator opens Betrieb and sees what matters in the window: the server errors with their history, the key
// figures, the signals with a way to each, the failing routes and the log severity, beside them the services and apps.
// The screen is ported from the mockup (cloud-dev/v2-gwops-rest v7) and renders invented operations as the page does.
// `CLOUD_OVERVIEW_V2_SHOTS=<dir>` also saves a light screenshot per data set and width.
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_OVERVIEW_V2_SHOTS;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "OverviewScreen.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-overview-screen-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Overview screen harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
let fonts: string;
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  // the page's fonts as Cloud serves them (Onest), the Latin faces inlined so the page needs no more files
  const plexUrl = import.meta.resolve("@k2b/ui/fonts/onest.css");
  fonts = (await Bun.file(fileURLToPath(plexUrl)).text()).replace(/@font-face\{[^}]*\}/g, (face) =>
    face.includes("url(") && !face.includes("-latin-") ? "" : face,
  );
  for (const match of new Set(fonts.match(/\.\/[^)"'?]+\.woff2(?:\?[^)"']*)?/g) ?? [])) {
    const file = fileURLToPath(new URL(match.replace(/\?.*$/, ""), plexUrl));
    fonts = fonts.replaceAll(match, `data:font/woff2;base64,${Buffer.from(await Bun.file(file).arrayBuffer()).toString("base64")}`);
  }
  const styles = [
    resolve(import.meta.dir, "../../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const document = (state: string) =>
  `<!doctype html><html lang="de" class="light" data-state="${state}"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<link rel="stylesheet" href="${origin}/fonts.css">` +
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`;

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };
const tablet: View = { width: 1024, height: 800, touch: false };
const phone: View = { width: 390, height: 844, touch: true };

const open = async (view: View, address: string, state = "normal") => {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/admin/observability") return route.fulfill({ contentType: "text/html; charset=utf-8", body: document(state) });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/fonts.css") return route.fulfill({ contentType: "text/css", body: fonts });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    return route.fulfill({ status: 404, contentType: "text/html", body: "<!doctype html><title>elsewhere</title>" });
  });
  await tab.goto(`${origin}${address}`);
  await tab.waitForSelector('body[data-ready="true"]');
  await tab.evaluate(() => window.document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};

/**
 * The head rule (maintainer, 29.11.): the admin bar names the place, so the overview draws no head above its content.
 * Its first pane starts at the top of the workspace at 1440 and 390 px (between them the workspace keeps the row of
 * the admin bar's drawer button, which is the shell's).
 */
const paneStartsAtTop = (page: Page) =>
  page.evaluate(() => {
    const workspace = window.document.querySelector("[data-k2-workspace]");
    const pane = [...(workspace?.querySelectorAll('[data-k2-part="Pane"]') ?? [])].find((each) => each.getClientRects().length > 0);
    if (!workspace || !pane) return "no workspace or pane";
    const gap = Math.round(pane.getBoundingClientRect().top - workspace.getBoundingClientRect().top);
    return gap <= 1 ? true : `the first pane starts ${gap} px below the top of the workspace`;
  });

describe("the operations overview on v2", () => {
  test("a new window is a new address; each signal leads to the page that looks at it", async () => {
    const { context, tab, errors } = await open(desktop, "/admin/observability");
    try {
      const failed = tab.getByRole("link", { name: /fehlgeschlagene Ausführung/ });
      expect(await failed.getAttribute("href")).toBe("/admin/observability/runs?kind=job&status=failed&time=last-24h");
      await tab.getByRole("button", { name: "Zeitraum 24 Std" }).click();
      await tab.locator('[role^="menuitem"]', { hasText: "Letzte 7 Tage" }).click();
      await tab.waitForURL(/range=7d/);
      await tab.waitForSelector('body[data-ready="true"]');
      expect(await tab.getByRole("button", { name: "Zeitraum 7 Tage" }).innerText()).toContain("7 Tage");
      expect(await tab.getByRole("link", { name: /fehlgeschlagene Ausführung/ }).getAttribute("href")).toBe(
        "/admin/observability/runs?kind=job&status=failed&time=last-7d",
      );
      // a new read is the same address again
      expect(await tab.getByRole("link", { name: "Aktualisieren" }).getAttribute("href")).toBe("/admin/observability?range=7d");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const [view, theme] of [
    [desktop, "light"],
    [tablet, "dark"],
  ] as const) {
    test(`${view.width}px, ${theme}: routes align with their headers and hover extends into both gutters`, async () => {
      const { context, tab } = await open(view, "/admin/observability", "worst");
      try {
        await tab.evaluate((theme) => {
          window.document.documentElement.className = theme;
        }, theme);
        const [headers, ...routes] = await tab.locator(".gw-ov-tbl tr").evaluateAll((rows) =>
          rows.map((row) =>
            [...row.children].map((cell) => {
              const { left, right } = cell.getBoundingClientRect();
              return [left, right];
            }),
          ),
        );
        if (!headers) throw new Error("Missing route headers");
        expect(headers).toHaveLength(5);
        for (const route of routes) expect(route).toEqual(headers);
        const rows = tab.locator(".gw-ov-tbl tbody tr");
        const row = view === desktop ? rows.first() : rows.last();
        await expectRowHover(row);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("the services and apps stand as a dot and a word, each leading to its record", async () => {
    const { context, tab, errors } = await open(desktop, "/admin/observability", "worst");
    try {
      const services = tab.getByRole("list", { name: "Dienste" });
      expect(await services.innerText()).toMatch(/Postgres\s+Prüfen[\s\S]*Valkey\s+Gestört[\s\S]*NATS\s+nicht verfügbar/);
      expect(await services.getByRole("link", { name: /^Postgres/ }).getAttribute("href")).toBe(
        "/admin/observability/infrastructure/postgres",
      );
      expect(await services.getByRole("link", { name: /^NATS/ }).getAttribute("href")).toBe("/admin/observability/infrastructure/nats");
      const apps = tab.getByRole("list", { name: "Apps" });
      // a working app keeps its requests in the window; one that needs a look says so in a word, without a chip
      expect(await apps.getByRole("link", { name: /^Mail/ }).innerText()).toMatch(/Mail\s+1\.403\.450\.650\s+Online/);
      expect(await apps.getByRole("link", { name: /^Pulse/ }).innerText()).toMatch(/Pulse\s+Offline/);
      expect(await apps.getByRole("link", { name: /^Chat/ }).innerText()).toMatch(/Chat\s+Prüfen/);
      expect(await tab.locator('[data-k2-part="Chip"]').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the mockup's structure: the hero stands free, the exceptions are one flow line, the log chart is in sight", async () => {
    const { context, tab, errors } = await open(desktop, "/admin/observability");
    try {
      const shape = await tab.evaluate(() => {
        const box = (selector: string) => window.document.querySelector(selector)?.getBoundingClientRect();
        const items = [...window.document.querySelectorAll(".gw-ov-exc > li")].map((li) => li.getBoundingClientRect());
        return {
          hero: window.document.querySelector(".gw-ov-hero")?.textContent,
          // no figure sits in a boxed cell: the hero's block has no edge of its own
          heroEdge: getComputedStyle(window.document.querySelector(".gw-ov-hfig")!).borderTopWidth,
          // the exceptions flow: a line holds several of them side by side
          exceptions: items.length,
          lines: new Set(items.map((item) => Math.round(item.top))).size,
          chartBottom: Math.round(box(".gw-ov-chart")?.bottom ?? 9_999),
        };
      });
      expect(shape).toEqual({ hero: "311", heroEdge: "0px", exceptions: 4, lines: expect.any(Number), chartBottom: expect.any(Number) });
      expect(shape.lines).toBeLessThanOrEqual(2);
      expect(shape.chartBottom).toBeLessThanOrEqual(900);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the screen keeps the v2 rules at 1440, 1024 and 390 px, quiet, busy and with the worst real data", async () => {
    const cases: [string, string, View][] = [
      ["normal", "normal", desktop],
      ["normal", "normal", tablet],
      ["normal", "normal", phone],
      ["quiet", "quiet", desktop],
      ["quiet", "quiet", phone],
      ["worst", "worst", desktop],
      ["worst", "worst", phone],
    ];
    for (const [name, state, view] of cases) {
      const { context, tab, errors } = await open(view, "/admin/observability", state);
      try {
        const outline = await describeV2Page(tab, "#root");
        expect({ name, width: view.width, problems: outline.includes("Problems (") ? outline : "" }).toEqual({
          name,
          width: view.width,
          problems: "",
        });
        const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
        expect({ name, width: view.width, problems: layout.problems }).toEqual({ name, width: view.width, problems: [] });
        if (view.width !== 1024)
          expect({ name, width: view.width, top: await paneStartsAtTop(tab) }).toEqual({ name, width: view.width, top: true });
        // nothing reaches past the screen's edge sideways
        expect({ name, width: view.width, wide: await tab.evaluate(() => window.document.documentElement.scrollWidth) }).toEqual({
          name,
          width: view.width,
          wide: view.width,
        });
        if (state === "quiet") await tab.getByText("Keine aktiven Störungen").first().waitFor({ state: "visible" });
        await shoot(tab, `overview-${name}-${view.width}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 180_000);
});
