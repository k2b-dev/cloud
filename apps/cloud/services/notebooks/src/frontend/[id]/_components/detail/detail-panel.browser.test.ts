import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { pinPageClock } from "../pin-page-clock.browser-fixture";
import type { DetailPanelHarness } from "./detail-panel.browser-harness";

// Each fixture types its browser window locally; other harnesses use the same property.
declare const window: {
  harness: DetailPanelHarness;
  axe?: {
    run: (
      context: unknown,
      options: unknown,
    ) => Promise<{ violations: { id: string; impact: string | null; nodes: { target: string[] }[] }[] }>;
  };
};

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const axeSource = await Bun.file(
  Bun.resolveSync("axe-core/axe.min.js", `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`),
).text();
/** What axe finds against WCAG 2.2 AA on the page, one line per rule. */
const axeViolations = async (page: Page) => {
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async () => {
    const result = await window.axe!.run(document, {
      resultTypes: ["violations"],
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      // the harness page has no title of its own; the app's Layout gives every page one
      rules: { "document-title": { enabled: false } },
    });
    return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
  });
};
beforeAll(async () => {
  const ui = `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "detail-panel.browser-harness.tsx")],
    target: "browser",
    conditions: ["browser"],
    // The PDF dialog includes MapLibre's import.meta worker URLs.
    format: "esm",
    plugins: [
      {
        name: "solid-detail-panel-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the detail-panel harness.");
  const bundle = await build.outputs[0]!.text();
  // Use the shipped page-head order and cascade, including the responsive switch rule.
  const outputs = await Promise.all(
    [
      resolve(import.meta.dir, "../../../../styles/app.css"),
      resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"),
    ].map(async (entry) => {
      const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
      if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}.`);
      return build.outputs[0]!.text();
    }),
  );
  const v2Css = await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text();
  const css = ["@layer properties, theme, base, components, utilities;", ...outputs, v2Css].join("\n");

  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      // further backlinks of the "linked" note, a page at a time, as the API answers (#4417)
      if (path === "/api/notebooks/book01/notes/note01/backlinks") {
        const query = new URL(request.url).searchParams;
        return Response.json(backlinksPage(Number(query.get("page")), Number(query.get("per_page"))));
      }
      if (/^\/api\/accounts\/users\/[^/]+\/avatar$/.test(path))
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#247b92"/><circle cx="12" cy="9" r="4" fill="#fff"/></svg>',
          { headers: { "content-type": "image/svg+xml" } },
        );
      if (/^\/(fonts\/)?[a-zA-Z0-9._-]+\.(woff2|css)$/.test(path)) return new Response(Bun.file(resolve(ui, "dist", path.slice(1))));
      if (path.startsWith("/api/")) return new Response("Unexpected harness API", { status: 404 });
      if (path === "/harness.js") return new Response(bundle, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      return new Response(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head><body class="k2b-ui" style="margin:0"><div id="root" class="k2-ui" data-k2-host-navigation style="position:fixed;inset:0;display:flex"></div><script type="module" src="/harness.js"></script></body></html>`,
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

/** The fixture's "now": the harness dates its edits and versions from it. */
const FIXTURE_NOW = Date.parse("2026-10-16T19:30:00.000Z");
const settle = async (page: Page) => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
};
const open = async (width: number, state = "many") => {
  const page = await browser.newPage({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 1024,
  });
  await page.addInitScript(pinPageClock, FIXTURE_NOW);
  await page.goto(`${server.url}?state=${state}`);
  await page.waitForFunction(() => Boolean(window.harness));
  await settle(page);
  return page;
};
const section = (title: string) => `[data-k2-part="Section"]:has(h3:text-is("${title}"))`;
const box = async (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    });
const openList = async (page: Page, view: string) => {
  const row = page.locator(`.nb-ix button[data-view="${view}"]`);
  await row.click();
  await page.locator(`.nb-ix button[data-view="${view}"][aria-expanded="true"]`).waitFor();
};

const openLinks = async (page: Page) => {
  await openList(page, "linkedBy");
  return page.locator(".nb-links");
};
/** The end of the opened "Verlinkt von" list: the rows that wait for its next page, or the failure of one with Retry. */
const linksEnd = (page: Page) => page.locator(".nb-links .k2-virtual-end");
/**
 * Brings the end of the opened list into view, again and again until `done`: the list draws only the rows in view and
 * loads its next page before its end, so the way to more rows is to read on.
 */
const readLinksOn = async (page: Page, done: () => Promise<boolean>) => {
  for (let step = 0; step < 80 && !(await done()); step++) {
    await page.evaluate(() => [...document.querySelectorAll(".nb-links [data-virtual-index]")].at(-1)?.scrollIntoView({ block: "end" }));
    await page.waitForTimeout(100);
  }
};
/** How many entries the whole list holds, once all are loaded; -1 while more follow. */
const linksSize = async (page: Page) => Number(await page.locator(".nb-links .k2-virtual-item").first().getAttribute("aria-setsize"));
/**
 * Answers the panel's backlinks request like the API: one page of the 250 "Lieferschein" notes of one notebook,
 * optionally moving the first row to the previous page.
 */
function backlinksPage(page: number, perPage: number, shift = 0) {
  const all = Array.from({ length: 250 }, (_, index) => index + 1);
  const first = (page - 1) * perPage - shift;
  const data = all.slice(Math.max(0, first), Math.max(0, first + perPage)).map((number) => ({
    noteId: `l${String(number).padStart(4, "0")}`,
    title: `Lieferschein ${number}`,
    notebookId: "book01",
    notebookName: "Handbuch Logistik",
    updatedAt: "2026-10-16T19:00:00.000Z",
    notebookTotal: all.length,
  }));
  return {
    data,
    pagination: {
      page,
      per_page: perPage,
      total: all.length,
      total_pages: Math.ceil(all.length / perPage),
      has_next: page * perPage < all.length,
    },
  };
}
const backlinkShapes = (rows: Locator) =>
  rows.evaluateAll((elements) =>
    elements.map((row) => {
      const bounds = row.getBoundingClientRect();
      const name = row.querySelector(".nb-nm")!.getBoundingClientRect();
      const time = row.querySelector(".nb-mt")!.getBoundingClientRect();
      const mark = row.querySelector(".nb-mark")!.getBoundingClientRect();
      return {
        height: bounds.height,
        mark: { left: mark.left - bounds.left, top: mark.top - bounds.top, width: mark.width, height: mark.height },
        nameLeft: name.left - bounds.left,
        nameTop: name.top - bounds.top,
        nameHeight: name.height,
        timeRight: bounds.right - time.right,
        timeTop: time.top - bounds.top,
        timeHeight: time.height,
        borderTop: getComputedStyle(row).borderTopWidth,
        borderBottom: getComputedStyle(row).borderBottomWidth,
      };
    }),
  );

for (const way of ["Escape", "×"] as const)
  test(`390: the details are a sheet over the note, and ${way} closes it`, async () => {
    const page = await open(390);
    try {
      const sheet = page.locator('[data-k2-part="Pane"][data-detail]');
      // a modal dialog over the note, whose sheet starts 14 px below the window's top (the pane itself fills the window)
      await page.waitForFunction(() => document.querySelector('[data-k2-part="Pane"][data-detail]')?.getAttribute("aria-modal") === "true");
      expect(await sheet.evaluate((pane) => getComputedStyle(pane, "::after").top)).toBe("14px");
      if (way === "Escape") await page.keyboard.press("Escape");
      else await page.locator('.nb-dhead button[aria-label="Notizdetails schließen"], .nb-dhead .nb-x [data-closes]').first().click();
      await sheet.waitFor({ state: "detached" });
    } finally {
      await page.close();
    }
  }, 60_000);

for (const width of [1440, 390]) {
  test(`${width}: "+ Tag" stands behind the tags and hands over to the editor, which keeps the focus`, async () => {
    const page = await open(width);
    try {
      const add = page.getByRole("button", { name: "+ Tag", exact: true });
      await add.waitFor();
      const chips = await page.locator(".nb-chips > *").allTextContents();
      expect(chips.map((chip) => chip.trim())).toEqual(["wareneingang", "rampe", "+ Tag"]);
      // the editor takes the focus when it is asked to start a tag
      await page.evaluate(() => {
        const editor = document.body.appendChild(document.createElement("textarea"));
        editor.id = "editor";
        document.defaultView?.addEventListener("notebooks.editor.addTag", () => editor.focus());
      });
      await add.click();
      if (width === 390) await page.locator('[data-k2-part="Pane"][data-detail]').waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.id === "editor");
      await settle(page);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("editor");
      expect(await page.locator('[data-k2-part="Pane"][data-detail]').count()).toBe(width === 390 ? 0 : 1);
    } finally {
      await page.close();
    }
  }, 60_000);
}

for (const state of ["readonly", "locked"]) {
  test(`a ${state} note offers no "+ Tag"`, async () => {
    const page = await open(1440, state);
    try {
      await page.locator(".nb-chips .nb-chip").first().waitFor();
      expect(await page.locator(".nb-chip-add").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);
}

for (const width of [1440, 390]) {
  test(`${width}: the details are a clean v2 detail pane`, async () => {
    const page = await open(width);
    try {
      await page.mouse.move(0, 0);
      await page.evaluate(() => window.harness.presence(2));
      const outline = await describeV2Page(page, "#root");
      expect(outline.includes("Problems (") ? outline : "").toBe("");
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
      // the tinted head names the note one level below the page (h2), never as a second h1, and axe finds nothing
      const pane = page.locator('[data-k2-part="Pane"][data-detail]');
      expect(await pane.locator(".nb-dhead h2").textContent()).toBe("Wareneingang");
      expect(await pane.locator("h1").count()).toBe(0);
      expect(await axeViolations(page)).toEqual([]);
      // a list opened in the panel is as clean
      await openList(page, "linkedBy");
      expect(await axeViolations(page)).toEqual([]);
      // nothing in the details is wider than the phone
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  test(`${width}: people coming, going, and the connection failing never move what is below`, async () => {
    const page = await open(width);
    try {
      const below = ".nb-ix";
      await page.evaluate(() => window.harness.presence(0));
      await page.waitForTimeout(50);
      const alone = await box(page, below);
      for (const step of [() => window.harness.presence(5), () => window.harness.presence(1), () => window.harness.offline(true)]) {
        await page.evaluate(step);
        await page.waitForTimeout(50);
        const now = await box(page, below);
        const heights = await page.evaluate(() =>
          [...document.querySelectorAll(".nb-dhead, .nb-dsec, [data-k2-part=Section]")].map(
            (element) => `${element.querySelector("h3, h2")?.textContent}:${Math.round(element.getBoundingClientRect().height)}`,
          ),
        );
        expect(Math.abs(now.y - alone.y), heights.join(" ")).toBeLessThanOrEqual(0.5);
      }
    } finally {
      await page.close();
    }
  }, 60_000);
}

for (const width of [1440, 390]) {
  test(`${width}: loaded backlinks keep the rows of the port without hairlines`, async () => {
    const page = await open(width, "page-loading");
    try {
      // the end of a short list is in view at once and asks for the next page
      await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", () => new Promise<void>(() => {}));
      const links = await openLinks(page);
      await settle(page);
      const shapes = await backlinkShapes(links.locator(".k2-virtual-item a.nb-rw"));
      expect(shapes.length).toBe(3);
      const topGap = await page.locator('.nb-ix button[data-view="linkedBy"]').evaluate((button) => {
        const first = document.querySelector(".nb-links a.nb-rw")!;
        return first.getBoundingClientRect().top - button.getBoundingClientRect().bottom;
      });
      expect(Math.abs(topGap)).toBeLessThanOrEqual(1);
      for (const shape of shapes) {
        expect(shape.height).toBe(width === 390 ? 40 : 32);
        expect(shape.borderTop).toBe("0px");
        expect(shape.borderBottom).toBe("0px");
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  test(`${width}: a later backlinks page loads at the list's end in the rows' own shape`, async () => {
    const page = await open(width, "page-loading");
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    try {
      await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
        await gate;
        if (!page.isClosed()) await route.fulfill({ json: { data: [], pagination: { total: 3, has_next: false } } });
      });
      // a short list's end is in view at once, so its next page loads as the list opens
      const links = await openLinks(page);
      const rows = links.locator(".k2-virtual-item a.nb-rw");
      const loaded = await rows.first().elementHandle();
      const before = await rows.first().boundingBox();
      const pending = linksEnd(page).locator(".nb-rw");
      await pending.first().waitFor();
      await settle(page);
      expect(await visibleCount(links.getByRole("button"))).toBe(0);
      expect(await loaded!.evaluate((element) => element.isConnected)).toBe(true);
      expect(await rows.first().boundingBox()).toEqual(before);
      const real = await backlinkShapes(rows);
      for (const shape of [...real, ...(await backlinkShapes(pending))]) {
        expect(shape.height).toBe(width === 390 ? 40 : 32);
        expect(shape).toEqual(real[0]!);
      }
      expect(await links.locator("[role=status]").count()).toBe(1);
      expect(await pending.count()).toBe(3);
      for (const barWidth of await linksEnd(page)
        .locator(".nb-link-bar")
        .evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().width)))
        expect(barWidth).toBeGreaterThan(0);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test(`${width}: a later backlinks page that fails says so at the list's end, and its retry keeps the focus`, async () => {
    const page = await open(width, "page-loading");
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let attempt = 0;
    try {
      await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
        if (++attempt === 1) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
        await gate;
        if (!page.isClosed()) await route.fulfill({ json: { data: [], pagination: { total: 3, has_next: false } } });
      });
      const links = await openLinks(page);
      const failed = linksEnd(page).locator('[data-k2-part="Failed"]');
      await failed.waitFor();
      expect(await visibleCount(links.locator(".k2-virtual-item a.nb-rw"))).toBe(3);
      const retry = failed.getByRole("button");
      await retry.focus();
      await retry.press("Enter");
      await page.waitForFunction(() => document.activeElement?.closest(".nb-links .k2-virtual-end") !== null);
      for (let step = 0; step < 50 && attempt < 2; step++) await page.waitForTimeout(20);
      expect(attempt).toBe(2);
      expect(await visibleCount(links.locator(".k2-virtual-item a.nb-rw"))).toBe(3);
      release();
      await linksEnd(page).waitFor({ state: "detached" });
    } finally {
      release();
      await page.close();
    }
  }, 60_000);
}

test("Verlinkt von expands inline and loads all pages as the reader scrolls", async () => {
  const page = await open(1440, "linked");
  const asked: string[] = [];
  try {
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/backlinks")) asked.push(url.searchParams.get("page") ?? "");
    });
    const row = page.locator('.nb-ix button[data-view="linkedBy"]');
    expect(await row.locator(".nb-ct").textContent()).toBe("250");
    await openList(page, "linkedBy");
    expect(await page.locator(".nb-dhead h2").textContent()).toBe("Wareneingang");
    expect(await page.locator('.nb-dhead button[aria-label="Zurück"]').count()).toBe(0);
    expect(await page.locator(".nb-links .nb-grp").count()).toBe(0);
    expect(await page.locator(".nb-links").getByRole("searchbox").count()).toBe(0);
    // the first page came with the note; no button asks for more, the end of the list loads the rest as it comes
    expect(await page.locator(".nb-links").getByRole("button").count()).toBe(0);
    expect(asked).toEqual([]);
    const last = page.locator(".nb-links").getByText("Lieferschein 250", { exact: true });
    await readLinksOn(page, async () => (await linksSize(page)) === 250 && (await last.count()) > 0);
    expect(asked).toEqual(["2", "3"]);
    expect(await last.count()).toBe(1);
    expect(await linksEnd(page).count()).toBe(0);
    await row.click();
    expect(await row.getAttribute("aria-expanded")).toBe("false");
    expect(await page.locator(".nb-links").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

test("a backlink that moves between pages while reading neither repeats nor stops the loading", async () => {
  const page = await open(1440, "linked");
  const asked: number[] = [];
  let release = () => {};
  const gate = new Promise<void>((done) => {
    release = done;
  });
  try {
    // one source was edited after page 1 came: it moved to the top, so every later page starts one row earlier
    await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      asked.push(Number(query.get("page")));
      if (query.get("page") === "3") await gate;
      await route.fulfill({ json: backlinksPage(Number(query.get("page")), Number(query.get("per_page")), 1) });
    });
    await openList(page, "linkedBy");
    // reading on asks for page 2, then page 3, which is still on its way: rows wait for it at the end
    await readLinksOn(page, async () => asked.includes(3));
    await linksEnd(page).locator(".nb-rw").first().waitFor();
    release();
    // the next page was page 3, not page 2 again; every backlink is there once, 250 rows, and the
    // server's has_next ends the loading
    await readLinksOn(page, async () => (await linksSize(page)) === 250);
    expect(asked).toEqual([2, 3]);
    expect(await linksEnd(page).count()).toBe(0);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
    await page.close();
  }
}, 60_000);

test("a backlinks page that fails keeps the loaded ones and says so at the list's end with Retry", async () => {
  const page = await open(1440, "linked");
  let fail = true;
  const asked: number[] = [];
  try {
    await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      asked.push(Number(query.get("page")));
      if (fail) return route.fulfill({ status: 503, json: { error: { message: "Fixture unavailable" } } });
      await route.fulfill({ json: backlinksPage(Number(query.get("page")), Number(query.get("per_page"))) });
    });
    await openList(page, "linkedBy");
    const failed = linksEnd(page).locator('[data-k2-part="Failed"]');
    await readLinksOn(page, async () => (await failed.count()) > 0);
    await failed.waitFor();
    expect(await page.locator(".nb-links").getByText("Lieferschein 100", { exact: true }).count()).toBe(1);
    fail = false;
    await failed.getByRole("button").click();
    await failed.waitFor({ state: "detached" });
    await page.locator(".nb-links").getByText("Lieferschein 101", { exact: true }).waitFor({ state: "attached" });
    expect(asked.slice(-1)).toEqual([2]);
  } finally {
    await page.unrouteAll({ behavior: "wait" });
    await page.close();
  }
}, 60_000);

test("390: tall touch targets", async () => {
  const page = await open(390);
  try {
    expect((await box(page, '.nb-ix button[data-view="linkedBy"]')).height).toBe(44);
  } finally {
    await page.close();
  }
}, 60_000);

test("the column holds the tasks, the connections, references and properties; the last change and the contents stand under the title", async () => {
  for (const state of ["many", "readonly"] as const) {
    const page = await open(1440, state);
    try {
      await page.locator(section("Eigenschaften")).waitFor();
      expect(await page.locator(".nb-ix .nb-rw:not(.nb-tags) .nb-nm").allTextContents()).toEqual([
        "Verlinkt von",
        "Verweist auf",
        "Anhänge",
      ]);
      expect(
        await page
          .locator("[data-detail] :is(.nb-dsec, [data-k2-part=Section]) h3")
          .evaluateAll((all) => all.map((title) => title.firstChild?.textContent)),
      ).toEqual(state === "many" ? ["Aufgaben", "Referenzen", "Eigenschaften"] : ["Aufgaben", "Eigenschaften"]);
    } finally {
      await page.close();
    }
  }
}, 60000);
