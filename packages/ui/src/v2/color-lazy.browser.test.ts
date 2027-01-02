import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page, Route } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { splitV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-color-wheel.client";

// The picker of a `ColorInput` loads on its own (test/v2-color-wheel.client.tsx, built with its chunks as in production): a page
// pays nothing for it at its start, a press that comes first waits for it, and a picker that cannot load says so.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "body { margin: 0; height: 100vh; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
/** The file that holds color-panel.tsx. */
let pickerFile = "";
/** The files the page loads before anyone opens a picker. */
const first = new Set<string>();
beforeAll(async () => {
  const [launched, { outputs, scripts }] = await Promise.all([launchBrowser(), splitV2Entry("v2-color-wheel.client.tsx")]);
  browser = launched;
  const holds = (input: string) =>
    [...outputs].find(([name, output]) => name.endsWith(".js") && Object.keys(output.inputs).some((path) => path.endsWith(input)))?.[0];
  pickerFile = holds("v2/color-panel.tsx") ?? "";
  const start = [...outputs].find(([, output]) => output.entryPoint?.endsWith("v2-color-wheel.client.tsx"))?.[0];
  const walk = (file: string) => {
    if (first.has(file)) return;
    first.add(file);
    for (const { path, kind } of outputs.get(file)?.imports ?? [])
      if (kind !== "dynamic-import") walk(path.slice(path.lastIndexOf("/") + 1));
  };
  if (!start || !pickerFile) throw new Error("the page or its picker has no file");
  walk(start);
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const name = new URL(request.url).pathname.slice(1);
      if (!name)
        return new Response(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div><script type="module" src="/${start}"></script></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        );
      const script = scripts.get(name);
      return script === undefined
        ? new Response("none", { status: 404 })
        : new Response(script, { headers: { "Content-Type": "text/javascript" } });
    },
  });
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** Opens the page; `picker` decides what happens to each request for the picker. */
const withPage = async (picker: (route: Route) => Promise<void>, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.route(`**/${pickerFile}*`, picker);
    // not its `load`: an idle page asks for the picker by itself, in WebKit before that, and `load` then waits for the file
    await page.goto(`http://localhost:${server.port}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const field = (page: Page) => page.locator(".k2-field", { has: page.locator(".k2-field-name", { hasText: /^Plain$/ }) });
const button = (page: Page) => field(page).getByRole("button", { name: "Pick a colour" });

test("the page starts without the picker", () => {
  expect(first.has(pickerFile)).toBe(false);
});

test("a press before the picker is there waits for it: the button is busy, the page stays as it is, and then it opens", async () => {
  let release = () => {};
  const waiting = new Promise<void>((done) => {
    release = done;
  });
  await withPage(
    async (route) => {
      await waiting;
      await route.continue();
    },
    async (page) => {
      const before = await field(page).boundingBox();
      await button(page).click();
      await field(page).locator('button[aria-busy="true"]').waitFor();
      expect(await page.locator(".k2-color-pick").count()).toBe(0);
      expect(await field(page).boundingBox()).toEqual(before);
      release();
      await page.getByRole("slider", { name: "Hue" }).waitFor();
      expect(await button(page).getAttribute("aria-busy")).toBeNull();
      expect(await button(page).getAttribute("aria-expanded")).toBe("true");
      expect(await page.evaluate(() => window.__k2Heard)).toEqual([]);
    },
  );
});

test("a picker that cannot load says so at the field, and the next press asks again", async () => {
  let refused = true;
  await withPage(
    (route) => (refused ? route.fulfill({ status: 503, body: "" }) : route.continue()),
    async (page) => {
      await button(page).click();
      const alert = field(page).getByRole("alert");
      await alert.waitFor();
      expect(await alert.innerText()).toBe("The colour picker could not be loaded. Press again to try once more.");
      expect(await button(page).getAttribute("aria-busy")).toBeNull();
      expect(await page.locator(".k2-color-pick").count()).toBe(0);
      refused = false;
      // with the key: the mouse so soon after its first press would be the second one of a double click
      await button(page).press("Enter");
      await page.getByRole("slider", { name: "Hue" }).waitFor();
      expect(await alert.count()).toBe(0);
    },
  );
});
