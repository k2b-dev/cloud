import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, pageErrors, settled } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { scenes } from "./view-handover.fixtures";

// What a person did in the server's drawing goes to the right place of the view. Labels, scroll places and the lists that
// draw only the rows in sight behave as they do only in a real browser, with the components applications use.

const root = mkdtempSync(resolve(tmpdir(), "cloud-view-handover-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const [{ Scene }, { ServerDrawing }, { drawingScript }] = await Promise.all([
  import("./view-handover.fixtures"),
  import("./on-demand"),
  import("./view-handover"),
]);
type Name = keyof typeof scenes;

const ui = resolve(import.meta.dir, "../../../ui");
const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "view-handover.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-view-handover-test",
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
  if (!build.success) throw new AggregateError(build.logs, "The harness of the handover did not build");
  return build.outputs[0]!.text();
};

let browser: Browser;
let assets: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  const [harness, styles] = await Promise.all([
    buildHarness(),
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../styles/global.css")], plugins: [tailwind] }),
  ]);
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet.");
  const css = await styles.outputs[0]!.text();
  assets = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const answer = (body: string, type: string) => new Response(body, { headers: { "content-type": `${type}; charset=utf-8` } });
      if (url.pathname === "/harness.js") return answer(harness, "text/javascript");
      if (url.pathname === "/styles.css") return answer(css, "text/css");
      if (url.pathname !== "/") return new Response("", { status: 404 });
      const markup = renderToString(() =>
        createComponent(ServerDrawing, {
          name: "scene",
          script: drawingScript(),
          get children() {
            return createComponent(Scene, { name: url.searchParams.get("scene") as Name, side: "drawn" });
          },
        }),
      );
      return answer(
        `<!doctype html><html lang="en"><head><link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui"><main class="k2-ui">${markup}</main><script type="module" src="/harness.js"></script></body></html>`,
        "text/html",
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  assets?.stop(true);
});

/** `act` on the server's drawing, then the view comes; `look` at it. */
const handedOver = async (name: Name, act: (page: Page) => Promise<void>, look: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const errors = pageErrors(page);
  try {
    await page.goto(`${assets.url}?scene=${name}`);
    await page.waitForFunction(() => "viewComes" in window);
    await act(page);
    await page.evaluate((name) => window.viewComes(name), name);
    await look(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const knows = (page: Page) => page.evaluate(() => window.viewKnows());
/** Sets everything in a row, and leaves the caret in its text. */
const setRow = async (page: Page, row: string, text: string) => {
  const here = page.locator(`[data-virtual-key="${row}"], li:has-text("${row}")`);
  await here.getByRole("button", { name: "Done" }).click();
  await here.getByRole("checkbox").check();
  await here.getByText("More").click();
  await here.getByRole("textbox").fill(text);
  await here.getByRole("textbox").evaluate((field: HTMLInputElement) => field.setSelectionRange(2, 2));
};
const scrolled = (page: Page) =>
  page
    .locator("[data-area]")
    .first()
    .evaluate((area) => area.scrollTop);

test("rows far down in a long list keep what the person set, in the step in which the view comes", async () => {
  for (const name of ["list", "table"] as const) {
    let place = 0;
    await handedOver(
      name,
      async (page) => {
        // Out of sight again when the view comes: lost, and never given to another row.
        await setRow(page, "Invoice 2", "Lost");
        await setRow(page, "Invoice 29", "Ask");
        await setRow(page, "Invoice 31", "Call");
        place = await scrolled(page);
        expect(place).toBeGreaterThan(400);
      },
      async (page) => {
        const now = () =>
          page.evaluate(() => {
            const field = document.activeElement;
            return {
              row: field?.closest("[data-virtual-key]")?.getAttribute("data-virtual-key"),
              caret: field instanceof HTMLInputElement ? field.selectionStart : null,
              open: [...document.querySelectorAll("details[open]")].map((entry) =>
                entry.closest("[data-virtual-key]")?.getAttribute("data-virtual-key"),
              ),
              known: window.viewKnows(),
            };
          });
        const first = await now();
        const all = {
          row: "Invoice 31",
          caret: 2,
          open: ["Invoice 29", "Invoice 31"],
          known: {
            done: ["Invoice 29", "Invoice 31"],
            read: ["Invoice 29", "Invoice 31"],
            notes: { "Invoice 29": "Ask", "Invoice 31": "Call" },
            loads: 0,
          },
        };
        expect({ name, ...first }).toEqual({ name, ...all });
        // The browser's own scroll event comes with the next frame and changes nothing.
        await settled(page);
        expect({ name, ...(await now()) }).toEqual({ name, ...all });
        expect(Math.abs((await scrolled(page)) - place)).toBeLessThanOrEqual(1);
      },
    );
  }
}, 60_000);

test("typed text goes to the Field with the same label, or nowhere", async () => {
  const type = (page: Page) => page.getByRole("textbox", { name: "Name" }).fill("Mira");
  const typed = async (name: Name, act = type) => {
    let notes = {};
    let shown: string[] = [];
    await handedOver(name, act, async (page) => {
      notes = (await knows(page)).notes;
      shown = await page.getByRole("textbox").evaluateAll((fields: HTMLInputElement[]) => fields.map((field) => field.value));
    });
    return { notes, shown };
  };
  expect(await typed("more")).toEqual({ notes: { Name: "Mira" }, shown: ["", "Mira", ""] });
  expect(await typed("less")).toEqual({ notes: { Name: "Mira" }, shown: ["Mira", ""] });
  expect(await typed("gone")).toEqual({ notes: {}, shown: ["", ""] });
  const note = (page: Page) => page.getByRole("listitem").filter({ hasText: "Mira" }).getByRole("textbox", { name: "Note" }).fill("Call");
  expect(await typed("sorted", note)).toEqual({ notes: { Mira: "Call" }, shown: ["", "Call"] });
}, 60_000);

test("in a list inside a row with a key, what the person set stays with its own entry", async () => {
  const set = (page: Page) => setRow(page, "Offer", "Call");
  await handedOver("inner", set, async (page) =>
    expect(await knows(page)).toEqual({ done: ["Offer"], read: ["Offer"], notes: { Offer: "Call" }, loads: 0 }),
  );
  await handedOver("innerGone", set, async (page) => {
    expect(await knows(page)).toEqual({ done: [], read: [], notes: {}, loads: 0 });
    expect(await page.locator("details[open]").count()).toBe(0);
  });
}, 60_000);
