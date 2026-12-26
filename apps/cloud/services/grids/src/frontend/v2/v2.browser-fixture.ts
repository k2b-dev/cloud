import { expect } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Env, Hono } from "hono";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { recordResizeObservers } from "../../../../../../../packages/ui/test/resize-observers";
import { type Crumb, renderCloudShell } from "../../../../../../../tests/fixtures/cloud-shell";

/**
 * The Grids v2 screens in a real browser inside the real Cloud shell: the harness (v2.browser-harness.tsx) mounts the
 * screen for the address from the fixtures, the test stands in for the server. A test passes `shots` (its
 * `GRIDS_V2_SHOTS=<dir>`) to save pictures.
 */
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
export const origin = "https://cloud.example.test";

export type View = { width: number; height: number; touch: boolean; name: string };
export const wide: View = { width: 1440, height: 900, touch: false, name: "1440" };
export const phone: View = { width: 390, height: 844, touch: true, name: "390" };

const buildHarness = async (): Promise<{ entry: string; scripts: Map<string, string> }> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "v2.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    splitting: true,
    minify: true,
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-grids-v2-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Grids v2 harness build failed");
  const scripts = new Map<string, string>();
  for (const output of build.outputs) scripts.set(`/${output.path.replace(/^\.\//, "")}`, await output.text());
  const entry = [...scripts.keys()].find((path) => path.includes("v2.browser-harness"));
  if (!entry) throw new Error("the Grids v2 harness has no entry");
  return { entry, scripts };
};

const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../../../../packages/cloud"))))
    .default;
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
  shots?: string;
};
let setup: Setup | undefined;
let built: Pick<Setup, "css" | "harness" | "icons" | "plex"> | undefined;

/**
 * How long the harness and the styles may take to build, in a hook of their own before the browser starts: measured
 * 40 to 60 s on the shared development machine at a load of 15 to 45 (30.11.), with the access dialog in the harness.
 */
export const v2BuildMs = 120_000;

/** Builds the harness and the styles: `beforeAll(buildV2Browser, v2BuildMs)` before `startV2Browser`. */
export const buildV2Browser = async () => {
  const harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  const icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  const plexCss = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
  const plex = { css: (await Bun.file(plexCss).text()).replaceAll("./fonts/", "/fonts/"), dir: join(plexCss, "..", "fonts") };
  // Cloud global.css already includes the shipped v2 sheet. Load it once, as in production.
  const css = [
    "@layer properties, theme, base, components, utilities;",
    await buildCss(resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css")),
    await buildCss(resolve(import.meta.dir, "../../styles/app.css")),
  ].join("\n");
  built = { css, harness, icons, plex };
};

/** Starts the browser and the shell on what `buildV2Browser` built; a test passes `shots` to save pictures. */
export const startV2Browser = async (shots?: string) => {
  if (!built) throw new Error("buildV2Browser first");
  const { css, harness, icons, plex } = built;
  if (shots) mkdirSync(shots, { recursive: true });
  const [shell, browser] = await Promise.all([
    renderCloudShell({ id: "grids", name: "Grids", icon: "table", appearance: { accent: "#008f4c" } }),
    launchBrowser({ args: ["--lang=de-DE"] }),
  ]);
  setup = { browser, shell, css, harness, icons, plex, shots };
};

export const stopV2Browser = async () => {
  setup?.shell.restore();
  await setup?.browser.close();
};

/**
 * What the page itself gives the shell: its title (or its title array, whose page above the phone bar names as its way
 * up), and whether the phone bar names it instead of the app.
 */
export type ShellTitle = { title: string | Crumb[]; headTitle?: "page" };

/** What the page marks for the shell while the server renders it: its menu "…" for the phone bar. */
export type ShellMarks = { pageMenu?: boolean };

/** A page of the shell with the test's styles in place of the production links. */
const styled = (html: string, css: string) =>
  html
    .replace(/<link\b[^>]*rel="(?:stylesheet|preload)"[^>]*>/g, "")
    .replace(
      "</head>",
      `<link rel="stylesheet" href="${origin}/onest.css"><link rel="stylesheet" href="${origin}/tabler-icons.css"><style>${css}</style></head>`,
    );

const pageFor = async (address: string, own?: ShellTitle, marks?: ShellMarks) => {
  if (!setup) throw new Error("startV2Browser first");
  const html = own
    ? await setup.shell.page(address, typeof own.title === "string" ? [{ title: own.title }] : own.title, own.headTitle, marks)
    : await setup.shell.page(address, [{ title: "Start", href: "/" }, { title: "Grids" }], undefined, marks);
  return styled(html, setup.css).replace("</body>", `<script type="module" src="${setup.harness.entry}"></script></body>`);
};

/**
 * What Grids' own `routes` answer for an address, drawn by the server whole in the same shell (apps, person, styles)
 * and without the harness: `openV2`'s `configure` serves it, e.g. the old Grids' "no longer available".
 */
export const serverPage = async <E extends Env>(routes: Hono<E>, address: string) => {
  if (!setup) throw new Error("startV2Browser first");
  const { status, html } = await setup.shell.respond(routes, address);
  return { status, html: styled(html, setup.css) };
};

/** Opens a v2 address in a fresh light context of the view's size. */
export const openV2 = async (
  view: View,
  address: string,
  configure?: (tab: Page) => Promise<void>,
  shell?: ShellTitle,
  marks?: ShellMarks,
) => {
  if (!setup) throw new Error("startV2Browser first");
  const current = setup;
  const context: BrowserContext = await current.browser.newContext({
    locale: "de-DE",
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  await recordResizeObservers(tab);
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app/grids" || url.pathname.startsWith("/app/grids/"))
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: await pageFor(`${url.pathname}${url.search}`, shell, marks) });
    const script = current.harness.scripts.get(url.pathname);
    if (script !== undefined) return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: current.icons.css });
    if (url.pathname === "/onest.css") return route.fulfill({ contentType: "text/css", body: current.plex.css });
    if (url.pathname.startsWith("/fonts/")) return route.fulfill({ path: join(current.plex.dir, url.pathname.slice("/fonts/".length)) });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: current.icons.font });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await configure?.(tab);
  await tab.goto(`${origin}${address}`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

export const shoot = async (tab: Page, name: string) => {
  if (setup?.shots) await tab.screenshot({ path: join(setup.shots, `${name}.png`) });
};

/** The v2 outline and layout rules hold on the page. */
export const expectClean = async (tab: Page) => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
  expect(layout.problems).toEqual([]);
};

const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");
/** What axe finds in `include` (the screen's drawing by default, or an open dialog or menu). */
export const axeViolations = async (tab: Page, include = "[data-k2-canvas]") => {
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

/** A short column still has a full-height separator. Mouse and keyboard move the same visible edge. */
export async function expectResizableColumn(page: Page, selector: string) {
  await settled(page);
  const column = page.locator(selector);
  const grip = page.locator('[data-k2-part="Pane.Split"], [data-k2-part="Seam"]').getByRole("separator").last();
  expect(await grip.count()).toBe(1);
  const edge = () => column.evaluate((node) => node.getBoundingClientRect().left);
  const start = await edge();
  const seam = await grip.locator("..").boundingBox();
  expect(Math.abs(seam!.x + seam!.width - start)).toBeLessThan(2);
  const workspace = await page.locator('[data-k2-part="Workspace"] > [data-k2-column]').filter({ has: column }).boundingBox();
  expect(seam!.y + seam!.height).toBeGreaterThanOrEqual(workspace!.y + workspace!.height - 1);
  const center = await grip.boundingBox();
  const pointer = { x: center!.x + center!.width / 2, y: center!.y + center!.height / 2 };
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.down();
  await page.mouse.move(pointer.x - 42, pointer.y, { steps: 4 });
  await page.mouse.up();
  await settled(page);
  expect(Math.round(start - (await edge()))).toBe(42);
  await grip.press("ArrowRight");
  await settled(page);
  expect(Math.round(start - (await edge()))).toBe(34);
  await grip.press("Enter");
  await settled(page);
  expect(await edge()).toBe(start);
}
