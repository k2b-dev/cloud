import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { launchBrowser } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import { appAccentStyle } from "./app-appearance";
import { appColors } from "./app-color";
import type { RuntimeContext } from "./runtime";

const root = mkdtempSync(resolve(tmpdir(), "cloud-dialog-app-colors-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { defineApp } = await import("../_internal/define-app");
const { default: Layout } = await import("./Layout");
const app = defineApp({
  id: "dialog-app-colors-probe",
  name: "Dialog app colors",
  icon: "ti ti-palette",
  description: "Portalled app color regression",
  baseUrl: "http://dialog-app-colors-probe:3000",
  routes: ["/dialog-app-colors"],
  appearance: { accent: "#0f766e" },
});
const server = new Hono<{ Variables: { runtime: RuntimeContext } }>()
  .use("*", async (c, next) => {
    c.set("runtime", { apps: [app.meta] });
    await next();
  })
  .get("/dialog-app-colors", ...app.ssr((c) => () => createComponent(Layout, { c, title: "App colors", children: "App content" })));

let browser: Browser;
let harness: string;
let html: string;
beforeAll(async () => {
  const ui = resolve(import.meta.dir, "../../../ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "dialog-app-colors.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "dialog-app-colors-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            if (!result?.code) throw new Error(`Could not compile ${path}`);
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not build the dialog app colors harness");
  harness = await build.outputs[0]!.text();
  const styles = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../styles.css")], plugins: [tailwind] });
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet");
  const css = await styles.outputs[0]!.text();
  const response = await server.request("/dialog-app-colors", { headers: { "Accept-Language": "en" } });
  expect(response.status).toBe(200);
  // Keep the real shell and body intact and inline the stylesheet its links name. The page route aborts every other
  // request, so the shell's island and module scripts never load.
  html = (await response.text())
    .replace(/<link\b[^>]*\brel="stylesheet"[^>]*>/g, "")
    .replace("</head>", () => `<style>${css}</style></head>`);
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)).join(", ")})`;
const defaults = {
  light: { ink: "#2469d4", selectedNav: "#eaf2ff" },
  dark: { ink: "#589aff", selectedNav: "#152742" },
};
const settle = (page: Page) =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const sectionBoxes = (page: Page) =>
  page
    .getByRole("navigation", { name: "Sections" })
    .getByRole("button")
    .evaluateAll((sections) =>
      sections.map((section) => {
        const { x, y, width, height } = section.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
const selectedColors = (page: Page) =>
  page.evaluate(() => {
    // color-mix() serializes as color(srgb …); a canvas turns every color into rgb().
    const context = document.createElement("canvas").getContext("2d")!;
    const rgbOf = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!] as const;
    };
    const section = getComputedStyle(document.querySelector("dialog nav [data-active] > button")!);
    const row = document.querySelector('dialog tr[data-selected="true"]')!;
    // The surface under the row, read in the row's own scope.
    const probe = row.querySelector("td")!.appendChild(document.createElement("span"));
    probe.style.background = "var(--k2b-surface)";
    const surface = rgbOf(getComputedStyle(probe).backgroundColor);
    probe.remove();
    return { ink: section.color, selectedNav: section.backgroundColor, row: rgbOf(getComputedStyle(row).backgroundColor), surface };
  });
const channels = (hex: string) => [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
const assertAppColors = async (page: Page, theme: "light" | "dark") => {
  const colors = await selectedColors(page);
  const expected = appColors("#0f766e")[theme];
  for (const key of ["ink", "selectedNav"] as const) {
    expect(colors[key], `${theme} ${key}`).toBe(rgb(expected[key]));
    expect(colors[key], `${theme} ${key} differs from platform default`).not.toBe(rgb(defaults[theme][key]));
  }
  // A selected table row is 16 % of the app ink on the surface, so it follows the app scope inside the portal too.
  const mix = (hex: string) => channels(hex).map((channel, i) => channel * 0.16 + colors.surface[i]! * 0.84);
  colors.row.forEach((channel, i) => expect(Math.abs(channel - mix(expected.ink)[i]!), `${theme} row`).toBeLessThanOrEqual(1.5));
  expect(
    colors.row.some((channel, i) => Math.abs(channel - mix(defaults[theme].ink)[i]!) > 3),
    `${theme} row differs from platform default`,
  ).toBe(true);
};

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`portalled navigation and rows inherit app colors and preserve local scopes at ${viewport.width}px`, async () => {
    const context = await browser.newContext({ viewport, reducedMotion: "reduce", colorScheme: "light" });
    try {
      const page = await context.newPage();
      await page.route("**/*", (route) =>
        route.request().url() === "http://localhost/dialog-app-colors"
          ? route.fulfill({ contentType: "text/html", body: html })
          : route.abort(),
      );
      await page.goto("http://localhost/dialog-app-colors");
      await page.addScriptTag({ content: harness });
      await page.getByRole("button", { name: "Open file browser", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("General selection", { exact: true }).waitFor({ state: "visible" });
      const portal = await page.locator("dialog[open]").evaluate((dialog) => {
        const root = dialog.closest("[data-k2b-ui-portal]");
        return { canvas: dialog.closest(".cloud-app-canvas") !== null, underBody: root !== null && document.body.contains(root) };
      });
      expect(portal).toEqual({ canvas: false, underBody: true });

      await page.evaluate((style) => {
        const scope = document.createElement("span");
        scope.id = "local-accent";
        scope.className = "app-accent-scope";
        scope.style.cssText = `${style};background-color:var(--ui-app-selected-nav);color:var(--ui-app-accent-text)`;
        document.body.append(scope);
      }, appAccentStyle("#eab308")!);

      for (const theme of ["light", "dark"] as const) {
        await page.evaluate((theme) => {
          document.documentElement.className = theme;
        }, theme);
        await settle(page);
        await assertAppColors(page, theme);
        const before = await sectionBoxes(page);
        expect(before).toHaveLength(2);
        const next = theme === "light" ? "Files" : "General";
        await dialog.getByRole("button", { name: next, exact: true }).click();
        await dialog.getByText(`${next} selection`, { exact: true }).waitFor({ state: "visible" });
        await settle(page);
        expect(await dialog.locator("nav [data-active] > button").innerText()).toBe(next);
        expect(await sectionBoxes(page)).toEqual(before);
        await assertAppColors(page, theme);

        const local = await page.locator("#local-accent").evaluate((element) => {
          const style = getComputedStyle(element);
          return { ink: style.color, selectedNav: style.backgroundColor };
        });
        const yellow = appColors("#eab308")[theme];
        const teal = appColors("#0f766e")[theme];
        for (const key of ["ink", "selectedNav"] as const) {
          expect(local[key]).toBe(rgb(yellow[key]));
          expect(local[key]).not.toBe(rgb(teal[key]));
        }
      }
    } finally {
      await context.close();
    }
  }, 20_000);
}
