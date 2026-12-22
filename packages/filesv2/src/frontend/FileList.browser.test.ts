import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Browser, BrowserContextOptions } from "playwright";
import { hoverInPlace, launchBrowser, settled } from "../../../ui/test/browser";

// Ellipsis and hover stability need a real layout engine.
const ui = new URL("../../../ui/", import.meta.url).pathname;
const appCss = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8")
  // Tailwind directives; the list uses its own classes and @k2b/ui.
  .replace(/^@(import|source|custom-variant)[^\n]*\n/gm, "");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./FileList.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-file-list-test",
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
  if (!build.success) throw new AggregateError(build.logs, "File list harness build failed");
  return build.outputs[0]!.text();
};

const harness = await buildHarness();
const assets: Record<string, [string, string | Buffer]> = {
  "/harness.js": ["text/javascript; charset=utf-8", harness],
  // As in Cloud: the app sheet first, @k2b/ui after it.
  "/app.css": ["text/css", appCss],
  "/styles.css": ["text/css", readFileSync(`${ui}dist/styles.css`, "utf8")],
  "/tabler.css": ["text/css", readFileSync(`${ui}dist/tabler.css`, "utf8")],
};
const page = (theme: "light" | "dark", lang: string) =>
  `<!doctype html><html lang="${lang}" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/styles.css">` +
  `</head><body class="k2b-ui" data-theme="${theme}"><div id="root"></div><script src="/harness.js"></script></body></html>`;

const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const open = async (options: BrowserContextOptions, theme: "light" | "dark" = "light", lang = "en") => {
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
  const tab = await context.newPage();
  await tab.route("http://file-list.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: page(theme, lang) });
    const asset = assets[path] ?? (path.endsWith(".woff2") ? ["font/woff2", readFileSync(`${ui}dist${path}`)] : null);
    return asset ? route.fulfill({ contentType: asset[0], body: asset[1] }) : route.fulfill({ status: 404 });
  });
  await tab.goto("http://file-list.test/");
  await tab.waitForFunction(() => !!document.querySelector(".filesv2-folder-path__target"));
  return tab;
};

describe("the folder path in a browser", () => {
  for (const lang of ["en", "de"]) {
    for (const [device, options] of [
      ["desktop", desktop],
      ["phone", phone],
    ] as const) {
      test(`${lang} ${device}: a long parent leaves room for the current folder and stays out of the selection`, async () => {
        const tab = await open(options, lang === "en" ? "light" : "dark", lang);
        try {
          await tab.evaluate(() => document.fonts.ready);
          const path = tab.locator(".filesv2-folder-path");
          const up = path.getByRole("button");
          const name = up.locator(".filesv2-folder-path__name");
          const parent = await name.textContent();
          expect(await up.getAttribute("aria-label")).toBe(
            lang === "de" ? `Zum übergeordneten Ordner „${parent}“` : `Up to the parent folder “${parent}”`,
          );
          const bounds = () =>
            path.evaluate((root) => {
              const name = root.querySelector(".filesv2-folder-path__name")!;
              const title = root.querySelector("h1")!.getBoundingClientRect();
              const parent = name.getBoundingClientRect();
              return {
                overflow: root.scrollWidth - root.clientWidth,
                clipped: name.scrollWidth > name.clientWidth,
                space: title.left - parent.right,
                current: title.width,
                start: parent.left,
                top: parent.top,
              };
            });
          const before = await bounds();
          expect(before.overflow).toBe(0);
          expect(before.clipped).toBe(true);
          expect(before.space).toBeGreaterThan(0);
          expect(before.current).toBeGreaterThan(0);
          await hoverInPlace(up);
          await settled(tab);
          expect(await bounds()).toEqual(before);
          await tab.getByRole("button", { name: lang === "de" ? "Auswählen" : "Select", exact: true }).click();
          expect(await tab.locator(".filesv2-list__row").count()).toBe(3);
          expect(await path.locator('input,[role="checkbox"]').count()).toBe(0);
          await up.focus();
          await tab.keyboard.press("Space");
          expect(await tab.locator("#root").getAttribute("data-opened")).toBe(parent);
        } finally {
          await tab.context().close();
        }
      });
    }
  }
});
