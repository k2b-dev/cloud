import { expect } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, BrowserContext, Page } from "playwright";
import { renderCloudShell } from "../../../../../../tests/fixtures/cloud-shell";
import { launchBrowser, pageErrors, settled } from "../../../../../ui/test/browser";
import { SWITCHER } from "../_fixtures/bases";

// The page of a browser test of lane B's Grids v2 screens: the real Cloud shell (icon rail, page title, phone bar)
// around the screen, Cloud's and Grids' styles compiled as they ship, the real type (Onest) and icons, and the
// harness (`lane-b.browser-harness.tsx`) that mounts the screen from invented fixtures. The test stands in for the
// server. A test that passes a folder to `start` (its `GRIDS_V2_SHOTS`) keeps a picture of each view there.

const ui = resolve(import.meta.dir, "../../../../../ui");
export const origin = "https://cloud.example.test";
/** Where the pictures go, as the test file passed it to `start`; none without it. */
let shots: string | undefined;
// Monday 30.11.2026, 10:18 in Berlin: the mockup's "now" (calendar now line at 10:18)
export const FIXTURE_NOW = "2026-11-30T09:18:00.000Z";

export type View = { width: number; height: number; touch: boolean; name: string };
export const wide: View = { width: 1440, height: 900, touch: false, name: "1440" };
export const narrow: View = { width: 1024, height: 768, touch: false, name: "1024" };
export const phone: View = { width: 390, height: 844, touch: true, name: "390" };
export const xl: View = { width: 1920, height: 1080, touch: false, name: "1920" };

const buildHarness = async (): Promise<{ entry: string; scripts: Map<string, string> }> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "lane-b.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    splitting: true,
    minify: true,
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-grids-v2-lane-b",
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
  if (!build.success) throw new AggregateError(build.logs, "Grids v2 lane B harness build failed");
  const scripts = new Map<string, string>();
  for (const output of build.outputs) scripts.set(`/${output.path.replace(/^\.\//, "")}`, await output.text());
  const entry = [...scripts.keys()].find((path) => path.includes("lane-b.browser-harness"));
  if (!entry) throw new Error("the lane B harness has no entry");
  return { entry, scripts };
};

const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../../cloud")))).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

type Setup = {
  browser: Browser;
  shell: Awaited<ReturnType<typeof renderCloudShell>>;
  css: string;
  harness: Awaited<ReturnType<typeof buildHarness>>;
  icons: { css: string; font: string };
  plex: { css: string; dir: string };
};

let setup: Setup | undefined;

/** Builds the harness and the styles and starts the browser; once per test file, in `beforeAll` (with the picture folder). */
export const start = async (pictures?: string) => {
  shots = pictures || undefined;
  const harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  const icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  const plexCss = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
  const plex = { css: (await Bun.file(plexCss).text()).replaceAll("./fonts/", "/fonts/"), dir: join(plexCss, "..", "fonts") };
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  const css = [
    "@layer properties, theme, base, components, utilities;",
    await buildCss(resolve(import.meta.dir, "../../../../../../styles.css")),
    await buildCss(resolve(import.meta.dir, "../../../styles/app.css")),
    v2Css,
  ].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  const [shell, browser] = await Promise.all([
    // Grids' own colour (`appearance` in `src/config.ts`)
    renderCloudShell({ id: "grids", name: "Grids", icon: "table", appearance: { accent: "#008f4c" } }),
    launchBrowser(),
  ]);
  setup = { browser, shell, css, harness, icons, plex };
};

export const stop = async () => {
  setup?.shell.restore();
  await setup?.browser.close();
};

const page = async (address: string) => {
  if (!setup) throw new Error("start() first");
  // a table's view names the table in the phone's head, as the server's page does (`headTitle="page"`)
  const view = /\/(ersatzteile|termine|ausleihen|aufgaben|deals|buchungen)\/view-/.exec(address)?.[1];
  const titles: Record<string, string> = {
    ersatzteile: "Ersatzteile",
    termine: "Termine",
    ausleihen: "Ausleihen",
    aufgaben: "Aufgaben",
    deals: "Deals",
    buchungen: "Buchungen",
  };
  const html = view
    ? await setup.shell.page(address, [{ title: titles[view] ?? view }], "page")
    : await setup.shell.page(address, [{ title: "Start", href: "/" }, { title: "Grids" }]);
  return html
    .replace(/<link\b[^>]*rel="(?:stylesheet|preload)"[^>]*>/g, "")
    .replace(
      "</head>",
      `<link rel="stylesheet" href="${origin}/onest.css"><link rel="stylesheet" href="${origin}/tabler-icons.css"><style>${setup.css}</style></head>`,
    )
    .replace("</body>", `<script type="module" src="${setup.harness.entry}"></script></body>`);
};

/** Runs in the page: Date flows on from the pinned instant; timers and animation frames stay real. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

/**
 * Opens a screen of the harness (`/app/grids/<screen>?…`) in a fresh light context of the view's size; `prepare`
 * routes what the screen reads besides the harness (a base the test serves) before the page loads.
 */
export const open = async (view: View, address: string, prepare?: (tab: Page) => Promise<unknown>) => {
  if (!setup) throw new Error("start() first");
  const { browser, harness, icons, plex } = setup;
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
    timezoneId: "Europe/Berlin",
    locale: "de-DE",
  });
  await context.addInitScript(pinPageClock, Date.parse(FIXTURE_NOW));
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/grids/bases" && route.request().method() === "GET") return route.fulfill({ json: SWITCHER });
    if (url.pathname.startsWith("/app/grids/"))
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: await page(`${url.pathname}${url.search}`) });
    const script = harness.scripts.get(url.pathname);
    if (script !== undefined) return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/onest.css") return route.fulfill({ contentType: "text/css", body: plex.css });
    if (url.pathname.startsWith("/fonts/")) return route.fulfill({ path: join(plex.dir, url.pathname.slice("/fonts/".length)) });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await prepare?.(tab);
  await tab.goto(`${origin}${address}`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

export const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};

/** The rules of v2 hold in `root`: the outline names no problem and the layout measure finds none. */
export const expectClean = async (tab: Page, root = "[data-k2-workspace]") => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  const layout = await measureV2Layout(tab, { root });
  expect(layout.problems).toEqual([]);
};

const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");
/** What axe finds in `include`. */
export const axeViolations = async (tab: Page, include: string) => {
  await tab.addScriptTag({ content: axeSource });
  return tab.evaluate(async (include) => {
    const axe = (
      window as unknown as {
        axe: { run: (context: unknown, options: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> };
      }
    ).axe;
    const result = await axe.run(
      { include: [include] },
      { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] } },
    );
    return result.violations
      .filter((found) => found.id !== "region" && found.id !== "page-has-heading-one")
      .map((found) => `${found.id}: ${found.nodes.map((node) => node.target.join(" ")).join(", ")}`);
  }, include);
};
