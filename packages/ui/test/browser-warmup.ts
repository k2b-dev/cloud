/**
 * Pays an engine's one-time costs before a browser test run, outside every test's budget.
 * Usage: bun test/browser-warmup.ts
 *
 * A fresh Playwright container has no shader cache, so whichever test draws first compiles
 * about 100 shaders and loses seconds of its limit to it (#2149). Each suite starts its own browser and
 * shares only that on-disk cache with this process, so no test sees any other state from here.
 * Any failure exits non-zero: the runner stops, since the first test would otherwise fail in disguise. So does a runner
 * too slow for browser tests, which would otherwise fail one by one as if they hung (#3526).
 */
import { resolve } from "node:path";
import { transformAsync } from "@babel/core";
import typescript from "@babel/preset-typescript";
import solid from "babel-preset-solid";
import tailwind from "bun-plugin-tailwind";
import { browserName, launchBrowser, settled, warmUp } from "./browser";
import { startMapDialogFixture } from "./map-dialog-fixture";

if (Bun.argv.includes("--help")) {
  console.log(
    "Usage: bun test/browser-warmup.ts\nDraws real @k2b/ui surfaces once, so the engine's one-time costs fall outside every test.",
  );
  process.exit(0);
}

const began = performance.now();
const script = await Bun.build({
  entrypoints: [resolve(import.meta.dir, "browser-warmup.browser-harness.tsx")],
  target: "browser",
  format: "iife",
  conditions: ["browser"],
  plugins: [
    {
      name: "browser-warmup-dom",
      setup(builder) {
        builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
          const result = await transformAsync(await Bun.file(path).text(), {
            filename: path,
            babelrc: false,
            configFile: false,
            presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
          });
          if (!result?.code) throw new Error(`Could not transform ${path}`);
          return { contents: result.code, loader: "js" };
        });
      },
    },
  ],
});
if (!script.success) throw new AggregateError(script.logs, "Browser warm-up harness failed");
const styles = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../cloud/src/styles/global.css")], plugins: [tailwind] });
if (!styles.success) throw new AggregateError(styles.logs, "Browser warm-up styles failed");
const bundle = await script.outputs[0]!.text();
const css = await styles.outputs[0]!.text();

const browser = await launchBrowser();
let slow: string | undefined;
try {
  const scenes = [390, 1440].flatMap((width) =>
    [false, true].map((dark) => async () => {
      const sceneBegan = performance.now();
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("https://cloud.example.test/warmup.js", (route) =>
        route.fulfill({ contentType: "text/javascript; charset=utf-8", body: bundle }),
      );
      await page.route("https://cloud.example.test/warmup", (route) =>
        route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: `<!doctype html><html lang="en" class="${dark ? "dark" : ""}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body class="k2b-ui" data-theme="${dark ? "dark" : "light"}"><main id="root"></main><script src="/warmup.js"></script></body></html>`,
        }),
      );
      await page.goto("https://cloud.example.test/warmup");
      await page.getByRole("button", { name: "Open", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("combobox").fill("Option");
      await page.getByRole("option", { name: /Option/ }).click();
      await dialog.getByRole("button", { name: "Done", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.close();
      if (errors.length) throw new Error(`Browser warm-up page errors: ${errors.join("; ")}`);
      const ms = Math.round(performance.now() - sceneBegan);
      console.log(`browser warm-up ${browserName} ${width} ${dark ? "dark" : "light"}: ${ms} ms`);
      return ms;
    }),
  );
  slow = await warmUp(scenes, async () => {
    // The dialog scenes above do not draw WebGL. Pay the map's first render here too, before a suite's five-second tests.
    const mapBegan = performance.now();
    const mapFixture = await startMapDialogFixture();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(mapFixture.url);
        await page.evaluate(() => {
          if (!("mountScene" in window) || typeof window.mountScene !== "function") throw new Error("Warm-up map fixture missing");
          window.mountScene("route");
        });
        await page.locator('.k2b-map-view[data-state="ready"]').first().waitFor();
        await settled(page);
        await page.locator(".k2b-map-tile__open").click();
        await page.locator('dialog[open] .k2b-map-view[data-state="ready"]').waitFor();
        await page.locator('dialog[open] [data-place-id="b"]').click();
        await page.locator('dialog[open] [data-place-id="b"][aria-selected="true"]').waitFor();
        if (errors.length) throw new Error(`Browser warm-up map errors: ${errors.join("; ")}`);
      } finally {
        await page.close();
      }
    } finally {
      mapFixture.stop();
    }
    console.log(`browser warm-up ${browserName} map: ${Math.round(performance.now() - mapBegan)} ms`);
  });
} finally {
  await browser.close();
}
console.log(`browser warm-up ${browserName}: ${((performance.now() - began) / 1000).toFixed(1)} s`);
if (slow) {
  console.log(`::error title=Browser runner too slow::${slow}`);
  process.exit(1);
}
