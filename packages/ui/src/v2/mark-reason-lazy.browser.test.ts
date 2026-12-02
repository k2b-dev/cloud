import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Browser, Page, Route } from "playwright";
import { transform } from "../../../ssr/src/transform";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";

// The tip with the reason of a box loads apart from the page. Built with its chunks as in production, so a test can hold
// the chunk back or let it fail: what asked before it is there gets its answer when it comes.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const directory = mkdtempSync(join(tmpdir(), "k2-v2-mark-reason-"));
process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
const reason = "Already part of payment run 1042";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let chunkName = "";
beforeAll(async () => {
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../../test/v2-row-unavailable.entry.tsx")],
    outdir: join(directory, "out"),
    target: "browser",
    format: "esm",
    splitting: true,
    metafile: true,
    naming: { entry: "[name].js", chunk: "[name]-[hash].js" },
    plugins: [
      {
        name: "mark-reason-solid",
        setup(builder) {
          builder.onResolve({ filter: /^solid-js(?:\/(?:web|store))?$/ }, (args) => {
            const module = args.path === "solid-js" ? "solid" : args.path.slice("solid-js/".length);
            return { path: Bun.resolveSync(`${args.path}/dist/${module}.js`, import.meta.dir) };
          });
          builder.onLoad({ filter: /\.(tsx|jsx)$/ }, async ({ path }) => ({
            contents: await transform(await Bun.file(path).text(), path, "dom"),
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!result.success || !result.metafile) throw new AggregateError(result.logs, "mark reason build failed");
  const chunk = Object.entries(result.metafile.outputs).find(([, output]) =>
    Object.keys(output.inputs).some((input) => input.endsWith("mark-reason.tsx")),
  );
  if (!chunk) throw new Error("mark-reason.tsx has no chunk of its own");
  chunkName = basename(chunk[0]);
  const out = join(directory, "out");
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/")
        return new Response(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div><script type="module" src="/v2-row-unavailable.entry.js"></script></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        );
      return new Response(Bun.file(join(out, path.slice(1))), { headers: { "Content-Type": "text/javascript" } });
    },
  });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const withPage = async (run: (page: Page) => Promise<void>, chunk: (route: Route) => Promise<void> | void) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.route(`**/${chunkName}`, chunk);
    // WebKit holds the load event back for a pending chunk, which is what these tests hold
    await page.goto(`http://localhost:${server.port}/`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const held = () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release: () => release(), route: async (route: Route) => waiting.then(() => route.continue()) };
};
const box = (page: Page) => page.getByRole("checkbox", { name: "Grid Stadtwerke Auental", exact: true });
const tip = (page: Page) => page.locator(".k2-tip:visible").getByText(reason, { exact: true });
const tab = async (page: Page, target: ReturnType<typeof box>) => {
  for (let step = 0; step < 40; step++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the target");
};

for (const way of ["the keyboard on the box", "the keyboard on the row", "a tap on the box"] as const)
  test(`while the tip is on its way, ${way} gets its answer when it comes`, async () => {
    const chunk = held();
    await withPage(async (page) => {
      // until then the browser's own hint has the words
      expect(await page.locator(".k2-mark[title]").count()).toBeGreaterThan(0);
      if (way === "the keyboard on the box") await tab(page, box(page));
      else if (way === "the keyboard on the row")
        await tab(page, page.getByRole("button", { name: "List Stadtwerke Auental", exact: true }));
      else {
        await settled(page);
        const place = (await box(page).boundingBox())!;
        await page.touchscreen.tap(place.x + place.width / 2, place.y + place.height / 2);
      }
      expect(await page.locator(".k2-tip:visible").count()).toBe(0);
      chunk.release();
      await tip(page).waitFor();
      expect(await page.locator(".k2-mark[title]").count()).toBe(0);
    }, chunk.route);
  });

test("a tip that could not load keeps the browser's hint, and the next focus loads it again", async () => {
  let requests = 0;
  await withPage(
    async (page) => {
      await page.waitForFunction(() => document.querySelector(".k2-mark[title]") !== null);
      expect(await page.locator(".k2-mark[title]").first().getAttribute("title")).toBe(reason);
      const first = requests;
      await tab(page, box(page));
      await tip(page).waitFor();
      expect(requests).toBeGreaterThan(first);
    },
    async (route) => {
      requests += 1;
      // every box of the page asks once while it mounts
      if (requests <= 1) await route.abort();
      else await route.continue();
    },
  );
});
