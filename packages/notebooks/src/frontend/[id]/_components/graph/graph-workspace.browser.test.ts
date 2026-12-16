import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../ui/test/browser";
import { HANDBOOK_IDS } from "./graph.fixtures";

const ui = `${resolve(import.meta.dir, "../../../../../../ui")}/`;
/** With CLOUD_NOTEBOOKS_GRAPH_SHOTS=<dir>, the run also writes light screenshots of the empty notebook's graph. */
const shots = process.env.CLOUD_NOTEBOOKS_GRAPH_SHOTS;
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "graph-workspace.browser-harness.tsx")],
    target: "browser",
    conditions: ["browser"],
    format: "esm",
    plugins: [
      {
        name: "solid-graph-workspace-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the graph workspace harness.");
  const bundle = await build.outputs[0]!.text();
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", `${resolve(import.meta.dir, "../../../../../../cloud")}/`)))
    .default;
  const sheet = async (entry: string) => {
    const output = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
    if (!output.success) throw new AggregateError(output.logs, `Could not compile ${entry}.`);
    return output.outputs[0]!.text();
  };
  // the shipped page-head order and cascade: Cloud, the app, then v2
  const css = [
    "@layer properties, theme, base, components, utilities;",
    await sheet(resolve(import.meta.dir, "../../../../styles/app.css")),
    await sheet(resolve(import.meta.dir, "../../../../../../../styles.css")),
    await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text(),
  ].join("\n");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/harness.js")
        return new Response(bundle, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      if (/^\/(fonts\/)?[a-zA-Z0-9._-]+\.(woff2|css)$/.test(url.pathname))
        return new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(1))));
      if (url.pathname.startsWith("/api/")) return new Response("Unavailable", { status: 503 });
      // a note opens as a plain page, so opening and Back are real navigations
      if (/^\/app\/notebooks\/\w{6}\/notes\/\w{6}$/.test(url.pathname) && url.searchParams.get("mode") !== "graph")
        return new Response('<!doctype html><html><body><h1 id="note-page">Note</h1></body></html>', {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head><body class="k2b-ui" style="margin:0;--app-accent:#eab308"><div id="root" class="k2-ui" data-k2-host-navigation style="position:fixed;inset:0;display:flex"></div><script type="module" src="/harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

// every page's errors; a view transition that a navigation away cuts short is the browser's, not the page's
const errors: string[][] = [];
afterEach(() => {
  expect(
    errors
      .splice(0)
      .flat()
      .filter((message) => !message.includes("ViewTransition")),
  ).toEqual([]);
});
const open = async (path: string, width = 1440) => {
  const page = await browser.newPage({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 1024,
  });
  // an error in the page fails the test that opened it, with its message
  errors.push(pageErrors(page));
  await page.goto(new URL(path, server.url).href);
  await page.locator("[data-k2-workspace]").waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
};
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const handbook = `/app/notebooks/hand01/notes/${HANDBOOK_IDS.wein}?mode=graph`;

for (const width of [1440, 390]) {
  test(`${width}: the graph is a clean v2 workspace with its views, filters and the display in a Canvas`, async () => {
    const page = await open(handbook, width);
    try {
      await page.locator('[data-k2-part="Canvas"] .notebook-graph').waitFor();
      const outline = await describeV2Page(page, "#root");
      expect(outline.includes("Problems (") ? outline : "").toBe("");
      // the pane; the sidebar keeps the v1 note tree (k2b-ui gap: Nav tree)
      expect((await measureV2Layout(page, { root: '[data-k2-part="Pane"]' })).problems).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      // the display fills the pane below its filters
      const canvas = await page.locator('[data-k2-part="Canvas"]').boundingBox();
      expect(canvas!.height).toBeGreaterThan(300);
    } finally {
      await page.close();
    }
  }, 60_000);
}

// break-ui: the worst notebook (1,000 notes, 200-character, unbreakable, one-letter, empty, emoji, Japanese, Arabic and
// Vietnamese titles) in its displays, as a list and without links, one link, notes without links, and no notes
const samples = [
  ["worst", "/app/notebooks/wrst01?mode=graph"],
  ["worst timeline", "/app/notebooks/wrst01?mode=graph&display=timeline"],
  ["worst list", "/app/notebooks/wrst01?mode=graph&list=1"],
  ["worst no links", "/app/notebooks/wrst02?mode=graph"],
  ["one link", "/app/notebooks/one001?mode=graph"],
  ["one link list", "/app/notebooks/one001?mode=graph&list=1"],
  ["no links", "/app/notebooks/free01?mode=graph"],
  ["no notes", "/app/notebooks/none01?mode=graph"],
] as const;
for (const [sample, path] of samples)
  for (const width of [390, 1440])
    test(`break-ui ${sample} at ${width}: the pane keeps the v2 rules and the page never scrolls sideways`, async () => {
      const page = await open(path, width);
      try {
        // the head and the pane; the sidebar keeps the v1 note tree (k2b-ui gap: Nav tree). The drawing in the Canvas is
        // free drawing and not measured; its labels end with "…" in labels.ts.
        // an empty notebook draws no head row (its empty state closes the graph), so the head is measured where it stands
        const bar = '[data-k2-workspace] [data-slot="head"] [data-k2-part="Bar"]';
        const head = (await page.locator(bar).count()) ? await measureV2Layout(page, { root: bar }) : undefined;
        const pane = await measureV2Layout(page, { root: '[data-k2-part="Pane"]' });
        expect([...(head?.problems ?? []), ...pane.problems]).toEqual([]);
        expect((head?.measured.texts ?? 0) + pane.measured.texts).toBeGreaterThan(0);
        expect(head === undefined).toBe(sample === "no notes");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      } finally {
        await page.close();
      }
    }, 60_000);
for (const width of [390, 1440])
  test(`break-ui worst list at ${width}: 1,000 notes draw the rows in view, and scrolling reaches the last`, async () => {
    const page = await open("/app/notebooks/wrst01?mode=graph&list=1", width);
    try {
      const rows = page.locator(width === 390 ? ".k2-table-phone .k2-virtual-item" : '[data-k2-part="Table"] tbody tr[data-virtual-index]');
      const visible = () => rows.evaluateAll((all) => all.filter((row) => row.getClientRects().length > 0).length);
      await page.waitForFunction(() => document.querySelectorAll("[data-virtual-index]").length < 100);
      expect(await visible()).toBeGreaterThan(5);
      expect(await visible()).toBeLessThanOrEqual(40);
      if (width === 1440) expect(await page.getByRole("table").getAttribute("aria-rowcount")).toBe("1001");
      // the order is the areas': the last area's last note
      // a table scrolls in its own box, its phone form in the pane
      await page.locator(width === 390 ? '[data-k2-part="Pane"] .k2-scroll' : '[data-k2-part="Table"]').evaluate((port) => {
        port.scrollTop = port.scrollHeight;
      });
      await rows.filter({ hasText: "Archiv 110", visible: true }).first().waitFor();
      expect(await visible()).toBeLessThanOrEqual(40);
    } finally {
      await page.close();
    }
  }, 60_000);

test("break-ui worst no links: Enter in the search reaches a note whose row is not drawn", async () => {
  const page = await open("/app/notebooks/wrst02?mode=graph");
  try {
    await page.locator('[data-k2-part="VirtualList"]').waitFor();
    await page.waitForFunction(() => document.querySelectorAll("[data-virtual-index]").length < 100);
    const rows = page.locator('[data-k2-part="VirtualList"] [data-k2-part="Row"]');
    expect(await rows.count()).toBeGreaterThan(5);
    expect(await rows.filter({ hasText: "Archiv 110" }).count()).toBe(0);
    await page.getByRole("searchbox", { name: "Find a note in the graph" }).fill("Archiv 110");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.closest('[data-k2-part="Row"]')?.textContent?.includes("Archiv 110"));
    // the row stands whole in the pane
    const [row, port] = await page.evaluate(() =>
      [document.activeElement!.closest('[data-k2-part="Row"]')!, document.querySelector('[data-k2-part="Pane"] .k2-scroll')!].map(
        (element) => element.getBoundingClientRect().toJSON() as DOMRect,
      ),
    );
    expect(row!.top).toBeGreaterThanOrEqual(port!.top);
    expect(row!.bottom).toBeLessThanOrEqual(port!.bottom);
  } finally {
    await page.close();
  }
}, 60_000);
/** Scrolls the element of `selector` to `offset` and waits until it stands there for two frames. */
const scrollTo = async (page: Page, selector: string, offset: number) => {
  await page.locator(selector).evaluate((element, value) => element.scrollTo({ top: value }), offset);
  await standsAt(page, selector, offset);
  await frames(page, 2);
};
const standsAt = (page: Page, selector: string, offset: number) =>
  page.waitForFunction(
    ([css, value]) => Math.abs((document.querySelector(css!)?.scrollTop ?? -1) - Number(value)) <= 1,
    [selector, String(offset)],
  );
const frames = (page: Page, count: number) =>
  page.evaluate(async (left) => {
    for (let frame = 0; frame < left; frame++) await new Promise((done) => requestAnimationFrame(done));
  }, count);

test("a large notebook's list keeps its place per page its graph is drawn around: another page starts at the top", async () => {
  const table = '[data-k2-part="Table"]';
  // over 500 notes the graph holds the notes around the page in the address, so the list around another page is another
  const around = (note: string) => `/app/notebooks/wrst01?mode=graph&list=1&scope=1&note=${note}`;
  const page = await open(around("w00002"));
  try {
    await page.locator(`${table} tbody tr`).first().waitFor();
    await scrollTo(page, table, 1300);
    await page.goto(new URL(around("w0000a"), server.url).href);
    await page.locator(`${table} tbody tr`).first().waitFor();
    // a stored place is taken within the first frames after mounting
    await frames(page, 10);
    expect(await page.locator(table).evaluate((element) => element.scrollTop)).toBe(0);
    // Back is the graph around the first page again, at its place
    await page.goBack();
    await page.locator(`${table} tbody tr`).first().waitFor();
    await standsAt(page, table, 1300);
  } finally {
    await page.close();
  }
}, 60_000);

test("notes without links keep their place through reload, opening a note and Back", async () => {
  const list = '[data-k2-part="VirtualList"]';
  const pane = '[data-k2-part="Pane"] .k2-scroll';
  const page = await open("/app/notebooks/wrst02?mode=graph");
  try {
    await page.locator(list).waitFor();
    await scrollTo(page, pane, 1500);
    await page.reload();
    await page.locator(list).waitFor();
    await standsAt(page, pane, 1500);
    // a row whole in view, so the click scrolls nothing (rows drawn above the view for scrolling count as visible too)
    const links = page.locator(`${list} a[href*="/notes/"]`);
    const inView = await links.evaluateAll((elements, css) => {
      const port = document.querySelector(css)!.getBoundingClientRect();
      return elements.findIndex((element) => {
        const box = element.getBoundingClientRect();
        return box.height > 0 && box.top >= port.top && box.bottom <= port.bottom;
      });
    }, pane);
    expect(inView).toBeGreaterThanOrEqual(0);
    await links.nth(inView).click();
    await page.locator("#note-page").waitFor();
    await page.goBack();
    await page.locator(list).waitFor();
    await standsAt(page, pane, 1500);
  } finally {
    await page.close();
  }
}, 60_000);

for (const width of [390, 1440])
  test(`break-ui worst at ${width}: the areas in Which notes stay on one line each, cut with "…", inside the screen`, async () => {
    const page = await open("/app/notebooks/wrst01?mode=graph", width);
    try {
      await page.getByRole("button", { name: "Which notes" }).click();
      const menu = page.locator('[data-k2-part="Menu"]');
      await menu.getByRole("menuitemcheckbox").first().waitFor();
      const layout = await measureV2Layout(page, { root: '[data-k2-part="Menu"]', oneLine: ".k2-mi-label" });
      expect(layout.problems).toEqual([]);
      expect(layout.measured.texts).toBeGreaterThan(0);
      const box = await menu.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    } finally {
      await page.close();
    }
  }, 60_000);

test("a display tab, the links filter and an area go into the address and survive a reload", async () => {
  const page = await open(handbook);
  try {
    const display = (name: string) => page.locator('[data-k2-part="Tabs"]').getByRole("button", { name });
    await display("Circle").click();
    expect(param(page, "display")).toBe("circle");
    await page.getByRole("button", { name: "Which notes" }).click();
    await page.getByRole("menuitemradio", { name: "Only linked" }).click();
    expect(param(page, "links")).toBe("linked");
    // the areas stand in the same menu, each one ticked while it shows
    await page.getByRole("button", { name: "Which notes" }).click();
    const area = page.getByRole("menuitemcheckbox").first();
    expect(await area.getAttribute("aria-checked")).toBe("true");
    await area.click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("hide") !== null);
    await page.reload();
    await page.locator("[data-k2-workspace]").waitFor();
    expect(await display("Circle").getAttribute("aria-current")).toBe("page");
    await page.getByRole("button", { name: "Which notes" }).click();
    expect(await page.getByRole("menuitemradio", { name: "Only linked" }).getAttribute("aria-checked")).toBe("true");
    expect(await page.getByRole("menuitemcheckbox").first().getAttribute("aria-checked")).toBe("false");
  } finally {
    await page.close();
  }
}, 60_000);

test("As list shows the notes as a table whose rows open the note, and Back returns to the list", async () => {
  const page = await open(handbook);
  try {
    await page.getByRole("button", { name: "As list" }).click();
    expect(param(page, "list")).toBe("1");
    const rows = page.locator('[data-k2-part="Table"] tbody tr');
    await rows.first().waitFor();
    // the table draws the rows in view and says how many there are, with its head
    expect(await page.getByRole("table").getAttribute("aria-rowcount")).toBe("50");
    await rows.first().locator("a").first().click();
    await page.locator("#note-page").waitFor();
    await page.goBack();
    await page.locator('[data-k2-part="Table"]').waitFor();
    expect(param(page, "list")).toBe("1");
  } finally {
    await page.close();
  }
}, 60_000);

test("the search counts its matches and Enter moves into the graph", async () => {
  const page = await open(handbook);
  try {
    await page.locator('[data-k2-part="Canvas"] .notebook-graph').waitFor();
    const search = page.getByRole("searchbox", { name: "Find a note in the graph" });
    await search.fill("no-such-note");
    await page.getByText("0 matches", { exact: true }).waitFor();
    await search.fill("Kühl");
    await page
      .getByText(/\d+ match/)
      .first()
      .waitFor();
    // Enter in the search moves the focus to the first match in the graph
    await search.press("Enter");
    await page.waitForFunction((id) => document.activeElement?.getAttribute("data-node") === id, HANDBOOK_IDS.kuehl!);
    // the search reaches the address once typing pauses
    await page.waitForFunction(() => new URL(location.href).searchParams.get("q") === "Kühl");
  } finally {
    await page.close();
  }
}, 60_000);

test("notes without links list themselves with the way back, and an empty notebook says so", async () => {
  const page = await open("/app/notebooks/free01?mode=graph");
  try {
    await page.getByText("6 notes, not linked yet").waitFor();
    // without links there is nothing to filter or zoom
    expect(await page.getByRole("button", { name: "Zoom in" }).count()).toBe(0);
    expect(await page.locator('[data-k2-part="VirtualList"] [data-k2-part="Row"]').count()).toBeGreaterThan(0);
    // the way back is the head's ×
    await page.getByRole("link", { name: "Close graph" }).waitFor();
    await page.goto(new URL("/app/notebooks/none01?mode=graph", server.url).href);
    await page.getByText("This notebook has no notes yet.").waitFor();
    // no head row with a lone × (sol review of #5791): the empty state's own way out closes the graph
    expect(await page.locator('.k2-ws-main > [data-slot="head"] > .k2-bar').count()).toBe(0);
    await page.locator('[data-k2-part="Empty"]').getByRole("link", { name: "Close graph" }).waitFor();
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).heads).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/graph-empty-light-1440.png` });
  } finally {
    await page.close();
  }
  // the phone keeps no empty head row beside the empty state either
  const phone = await open("/app/notebooks/none01?mode=graph", 390);
  try {
    await phone.getByText("This notebook has no notes yet.").waitFor();
    expect((await measureV2Layout(phone, { root: "[data-k2-workspace]" })).heads).toEqual([]);
    if (shots) await phone.screenshot({ path: `${shots}/graph-empty-light-390.png` });
  } finally {
    await phone.close();
  }
}, 60_000);

test("clearing an empty list search keeps the active link filter", async () => {
  const page = await open(handbook + "&list=1&links=linked&q=nomatchxyz");
  try {
    await page.getByText("No notes match this search.").waitFor();
    await page.getByRole("button", { name: "Clear search", exact: true }).last().click();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has("q"));
    expect(param(page, "links")).toBe("linked");
    expect(param(page, "list")).toBe("1");
    await page.locator('[data-k2-part="Table"]').first().waitFor();
  } finally {
    await page.close();
  }
}, 60_000);
