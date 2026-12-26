import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Browser, Locator } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../packages/ui/test/browser";

// Whoever shares a file publicly has to read how long the link stays valid. A tooltip does not open on touch, so no word
// of the five values may be cut on a phone.
const ui = new URL("../../../../../../packages/ui/", import.meta.url).pathname;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./ShareDialog.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-share-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Share dialog harness build failed");
  return build.outputs[0]!.text();
};

const sheet = (name: string) => readFileSync(`${ui}dist/${name}`, "utf8");
let assets: Record<string, [string, string]>;
let browser: Browser;
beforeAll(async () => {
  const [harness, launched] = await Promise.all([buildHarness(), launchBrowser()]);
  browser = launched;
  assets = {
    "/harness.js": ["text/javascript; charset=utf-8", harness],
    "/tabler.css": ["text/css", sheet("tabler.css")],
    "/onest.css": ["text/css", sheet("onest.css")],
    "/styles.css": ["text/css", sheet("styles.css")],
  };
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const page = (lang: string) =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/styles.css">` +
  `</head><body class="k2b-ui" data-theme="light"><div id="root"></div><script src="/harness.js"></script></body></html>`;

/** Whether every word of the element shows: no part of it is wider than its place. */
const whole = (place: Locator) =>
  place.evaluate((element) =>
    [element, ...element.querySelectorAll("*")].every((part) => part.scrollWidth <= part.clientWidth + 1 || part.clientWidth === 0),
  );

for (const [lang, name, values] of [
  ["en", "Link validity", ["1 day", "7 days", "30 days", "90 days", "No expiry"]],
  ["de", "Gültigkeit des Links", ["1 Tag", "7 Tage", "30 Tage", "90 Tage", "Ohne Ablaufdatum"]],
] as const) {
  for (const width of [1440, 390]) {
    test(`${lang}, ${width} px: every validity of a link can be read in full, open and chosen`, async () => {
      const tab = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 1024, reducedMotion: "reduce" });
      const errors = pageErrors(tab);
      try {
        await tab.route("http://share.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === "/") return route.fulfill({ contentType: "text/html", body: page(lang) });
          if (route.request().method() === "POST") return route.fulfill({ status: 200, json: { url: null, passwordProtected: false } });
          const asset = assets[path];
          if (asset) return route.fulfill({ contentType: asset[0], body: asset[1] });
          if (path.endsWith(".woff2")) return route.fulfill({ contentType: "font/woff2", body: readFileSync(`${ui}dist${path}`) });
          return route.fulfill({ status: 404 });
        });
        await tab.goto("http://share.test/");
        await tab.waitForFunction(() => typeof window.openShare === "function");
        await tab.evaluate(() => window.openShare());
        const field = tab.getByRole("combobox", { name });
        await field.waitFor();
        await tab.evaluate(() => document.fonts.ready);
        await settled(tab);
        expect(await field.innerText()).toContain(values[2]);
        expect(await whole(field)).toBe(true);
        for (const value of values) {
          await field.click();
          const options = tab.getByRole("option");
          await options.first().waitFor();
          expect((await options.allInnerTexts()).map((text) => text.trim())).toEqual([...values]);
          for (const option of await options.all()) expect(await whole(option)).toBe(true);
          await tab.getByRole("option", { name: value, exact: true }).click();
          await options.first().waitFor({ state: "detached" });
          expect(await field.innerText()).toContain(value);
          expect(await whole(field), value).toBe(true);
        }
        const sent = tab.waitForRequest((request) => request.method() === "POST");
        await tab.locator('button[type="submit"]').click();
        expect((await sent).postDataJSON().expiresIn).toBe("unlimited");
        expect(errors).toEqual([]);
      } finally {
        await tab.close();
      }
    }, 30_000);
  }
}
