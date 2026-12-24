import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { hoverInPlace, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import type { VersionSample } from "./version-history.browser-harness";

const ui = `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`;
declare global {
  interface Window {
    axe?: {
      run: (
        context: unknown,
        options: unknown,
      ) => Promise<{ violations: { id: string; impact: string | null; nodes: { target: string[] }[] }[] }>;
    };
  }
}
const axeSource = await Bun.file(Bun.resolveSync("axe-core/axe.min.js", ui)).text();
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
const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "version-history.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-version-history-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Version history harness build failed");
  return build.outputs[0]!.text();
};
const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", `${resolve(import.meta.dir, "../../../../../../../../../packages/cloud")}/`))
  ).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

const restorePath = "/api/notebooks/Book01/notes/Note01/versions/Version01/restore";
let restoreReceived = Promise.withResolvers<void>();
let pendingRestore: { request: Request; release: (response: Response) => void } | undefined;
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
beforeAll(async () => {
  const harness = await buildHarness();
  // the shipped page-head order and cascade: Cloud, the app, then v2
  const css = [
    "@layer properties, theme, base, components, utilities;",
    await buildCss(resolve(import.meta.dir, "../../../../styles/app.css")),
    await buildCss(resolve(import.meta.dir, "../../../../../../../../../styles.css")),
    await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text(),
  ].join("\n");
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === restorePath && request.method === "POST")
        return new Promise<Response>((release) => {
          pendingRestore = { request, release };
          restoreReceived.resolve();
        });
      if (/^\/api\/notebooks\/Book01\/notes\/Note01\/versions\/Version0[123]\/content$/.test(path))
        return Response.json({ contentMd: "# Saved content\n\nA previous version of the runbook.", yjsSnapshot: "" });
      if (/^\/api\/accounts\/users\/[^/]+\/avatar$/.test(path))
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#247b92"/></svg>',
          { headers: { "content-type": "image/svg+xml" } },
        );
      if (/^\/(fonts\/)?[a-zA-Z0-9._-]+\.(woff2|css)$/.test(path)) return new Response(Bun.file(resolve(ui, "dist", path.slice(1))));
      if (path === "/harness.js") return new Response(harness, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      if (path.startsWith("/api/")) return new Response("Not found", { status: 404 });
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head><body class="k2b-ui" style="margin:0"><div id="root" class="k2-ui" data-k2-host-navigation style="position:fixed;inset:0;display:flex"></div><script type="module" src="/harness.js"></script></body></html>`,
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

const viewports: { name: string; options: BrowserContextOptions }[] = [
  { name: "desktop", options: { viewport: { width: 1440, height: 900 }, colorScheme: "light" } },
  { name: "phone", options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "light" } },
];
for (const width of [1440, 390])
  test(`${width}: an older versions failure keeps the rows and says so at the list's end, with its retry`, async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let attempt = 0;
    const page = await open({ viewport: { width, height: 900 }, colorScheme: "light" }, "de", false, null, "paged", (tab) =>
      tab.route("**/api/notebooks/Book01/notes/Note01/versions?*", async (route) => {
        if (++attempt === 1) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
        await gate;
        if (!tab.isClosed())
          await route.fulfill({ json: { data: [], pagination: { page: 2, per_page: 20, total: 3, total_pages: 1, has_next: false } } });
      }),
    );
    try {
      // the list's end is in view, so the next page loads by itself: no button asks for it
      const end = page.locator(".nb-versions .k2-virtual-end");
      const failed = end.locator('[data-k2-part="Failed"]');
      await failed.waitFor();
      expect(await page.locator(".nb-versions .k2-event a.k2-row-open").count()).toBe(3);
      expect(await page.getByRole("button", { name: "Mehr laden" }).count()).toBe(0);
      // the retry asks again and the failure stays, with the focus on its button, until the answer
      await failed.getByRole("button").click();
      await page.waitForFunction(() => document.activeElement?.closest(".k2-virtual-end") !== null);
      for (let step = 0; step < 50 && attempt < 2; step++) await page.waitForTimeout(20);
      expect(attempt).toBe(2);
      expect(await page.locator(".nb-versions .k2-event a.k2-row-open").count()).toBe(3);
      release();
      await end.waitFor({ state: "detached" });
      expect(await page.locator(".nb-versions .k2-event a.k2-row-open").count()).toBe(3);
    } finally {
      release();
      await page.context().close();
    }
  }, 60_000);

const versionRowShapes = (rows: Locator) =>
  rows.evaluateAll((elements) =>
    elements.map((row) => {
      const bounds = row.getBoundingClientRect();
      const face = row.querySelector(".k2-row-lead .k2-av")!.getBoundingClientRect();
      const name = row.querySelector(".k2-row-l1")!.getBoundingClientRect();
      const time = row.querySelector(".k2-row-l2")!.getBoundingClientRect();
      return {
        height: bounds.height,
        face: { x: face.x, width: face.width, height: face.height },
        textStart: name.x,
        timeStart: time.x,
      };
    }),
  );

for (const width of [1440, 390])
  test(`${width}: older versions load at the list's end in the same event slots`, async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const page = await open(
      { viewport: { width, height: width < 600 ? 844 : 900 }, colorScheme: "light", isMobile: width < 600, hasTouch: width < 600 },
      "de",
      false,
      null,
      "huge",
      (tab) =>
        tab.route("**/api/notebooks/Book01/notes/Note01/versions?*", async (route) => {
          await gate;
          if (!tab.isClosed())
            await route.fulfill({ json: { data: [], pagination: { page: 2, per_page: 20, total: 20, total_pages: 1, has_next: false } } });
        }),
    );
    try {
      const loaded = page.locator(".nb-versions .k2-virtual-item > .k2-event > .k2-row");
      await loaded.first().waitFor();
      expect(await loaded.first().getByRole("link").textContent()).toBe("Version gespeichert");
      expect(await loaded.first().locator(".k2-event-time").textContent()).toContain(" · ");
      await loaded.nth(1).waitFor();
      await settled(page);
      const reference = (await versionRowShapes(loaded.nth(1)))[0]!;
      expect(reference.height).toBe(53);
      expect(reference.face.width).toBe(17);
      expect(reference.face.height).toBe(17);
      expect(reference.textStart - reference.face.x).toBe(26);
      expect(reference.timeStart).toBe(reference.textStart);
      expect(await loaded.nth(1).locator("time[datetime]").count()).toBe(1);
      // all-forms: a version must never nest a second list item, including in an off-screen row.
      expect(await page.locator('.nb-versions [role="listitem"] [role="listitem"]').count()).toBe(0);
      // scrolling to the end of the list loads the next page: its rows wait in the shape of the loaded ones
      const pending = page.locator(".nb-versions .k2-virtual-end .k2-loading .k2-row");
      for (let step = 0; step < 20 && (await pending.count()) === 0; step++) {
        await page.evaluate(() =>
          [...document.querySelectorAll(".nb-versions [data-virtual-index]")].at(-1)?.scrollIntoView({ block: "end" }),
        );
        await page.waitForTimeout(100);
      }
      await pending.first().waitFor();
      await settled(page);
      expect(await pending.count()).toBe(3);
      for (const shape of await versionRowShapes(pending)) expect(shape).toEqual(reference);
      expect(await page.locator(".nb-versions .k2-virtual-end a, .nb-versions .k2-virtual-end button").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Mehr laden" }).count()).toBe(0);
      release();
      await page.locator(".nb-versions .k2-virtual-end").waitFor({ state: "detached" });
    } finally {
      release();
      await page.context().close();
    }
  }, 60_000);
const labels = {
  en: { primary: "Restore this version", copy: "As new note", locked: "Locked", back: "Saved versions", note: "Note" },
  de: {
    primary: "Diese Version wiederherstellen",
    copy: "Als neue Notiz",
    locked: "Gesperrt",
    back: "Gespeicherte Versionen",
    note: "Notiz",
  },
};
/** Pins only Date in the page (timers and frames stay real), from this instant on. */
const pinPageDate = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};
const listUrl = "/app/notebooks/Book01/notes/Note01?mode=versions";
const open = async (
  options: BrowserContextOptions,
  locale: "en" | "de",
  locked = false,
  version: string | null = null,
  sample: VersionSample = "normal",
  /** Runs before the page loads, such as a route for the list's next page, which the list asks for by itself. */
  before?: (page: Page) => unknown,
) => {
  const context = await browser.newContext(options);
  // relative times ("yesterday") read the clock, so the page's Date starts at a fixed instant
  await context.addInitScript(pinPageDate, Date.parse("2026-10-12T10:00:00.000Z"));
  const page = await context.newPage();
  await before?.(page);
  await page.goto(new URL(version ? `${listUrl}&version=${version}` : listUrl, server.url).href);
  await page.waitForFunction(() => typeof window.mountVersionHistory === "function");
  await page.evaluate(({ locale, locked, version, sample }) => window.mountVersionHistory(locale, locked, version, sample), {
    locale,
    locked,
    version,
    sample,
  });
  await page.locator('[data-k2-part="Pane.Split"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
};
const settle = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const article = (page: Page) => page.locator("article").getByRole("heading", { name: "Saved content" });
const head = (page: Page) => page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="Bar"]').first();
type Box = { x: number; y: number; width: number; height: number } | null;
const sameBox = (before: Box, after: Box, name: string) => {
  expect(before, `${name} before`).not.toBeNull();
  expect(after, `${name} after`).not.toBeNull();
  for (const axis of ["x", "y", "width", "height"] as const)
    expect(Math.abs(after![axis] - before![axis]), `${name}.${axis} ${before![axis]} -> ${after![axis]}`).toBeLessThanOrEqual(0.5);
};

test("only the chosen version owns progress and history when a slow read loses", async () => {
  const page = await open({ viewport: { width: 1440, height: 900 } }, "de");
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let documents = 0;
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents++;
  });
  await page.route("**/versions/Version01/content", async (route) => {
    started.resolve();
    await gate.promise;
    if (!page.isClosed()) await route.fulfill({ json: { contentMd: "# Old content", yjsSnapshot: "" } });
  });
  try {
    const rows = page.locator(".nb-versions .k2-event a.k2-row-open");
    const length = await page.evaluate(() => history.length);
    await rows.first().click();
    await started.promise;
    expect(await page.locator("html[data-nav-pending]").count()).toBe(1);
    await rows.nth(1).click();
    await article(page).waitFor();
    await page.locator("html[data-nav-pending]").waitFor({ state: "detached" });
    gate.resolve();
    await settle(page);
    expect(new URL(page.url()).searchParams.get("version")).toBe("Version02");
    expect(await article(page).count()).toBe(1);
    await rows.nth(1).click();
    await settle(page);
    expect(await page.evaluate(() => history.length)).toBe(length + 2);
    expect(documents).toBe(0);
  } finally {
    gate.resolve();
    await page.context().close();
  }
}, 60_000);

for (const viewport of viewports) {
  for (const locale of ["en", "de"] as const) {
    describe(`version history ${viewport.name} ${locale}`, () => {
      test("the list and the open version are a clean v2 workspace, and the open version is in the address", async () => {
        const page = await open(viewport.options, locale);
        try {
          await page.locator(".nb-versions .k2-event a.k2-row-open").first().click();
          await article(page).waitFor();
          expect(new URL(page.url()).searchParams.get("version")).toBe("Version01");
          if (viewport.name === "desktop") {
            const graph = page.locator('a[href*="mode=graph"]').first();
            expect(new URL((await graph.getAttribute("href")) ?? "", page.url()).searchParams.get("back")).toBe(
              `${listUrl}&version=Version01`,
            );
          }
          await settle(page);
          const outline = await describeV2Page(page, "#root");
          expect(outline.includes("Problems (") ? outline : "").toBe("");
          // the panes; the sidebar keeps the v1 note tree (k2b-ui gap: Nav tree)
          expect((await measureV2Layout(page, { root: '[data-k2-part="Pane.Split"]' })).problems).toEqual([]);
          // the note's tinted head names the page (its one h1 outside the saved content's own article) and offers its
          // views; axe finds nothing
          expect(await page.locator("h1:not(article h1)").allTextContents()).toEqual(["Runbook"]);
          if (viewport.name === "desktop") {
            await page.locator(".nb-vhead nav").getByRole("link", { name: labels[locale].note, exact: true }).waitFor();
            expect(await page.locator('.nb-vhead nav a[aria-current="page"]').textContent()).toMatch(/3$/);
          }
          expect(await axeViolations(page)).toEqual([]);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
          if (viewport.name === "phone") {
            // on the phone the open version is the page, and its way back returns to the list
            await page.getByRole("link", { name: labels[locale].back }).click();
            await page.locator("article").waitFor({ state: "detached" });
            expect(new URL(page.url()).searchParams.get("version")).toBeNull();
          } else {
            await page.goBack();
            await page.locator("article").waitFor({ state: "detached" });
          }
        } finally {
          await page.context().close();
        }
      }, 60_000);

      test("Restore stays in place while it runs and after it fails, and the failure says the server's reason", async () => {
        const page = await open(viewport.options, locale, false, "Version01");
        try {
          await article(page).waitFor();
          const restore = page.getByRole("button", { name: labels[locale].primary, exact: true });
          const before = { head: await head(page).boundingBox(), restore: await restore.boundingBox() };
          restoreReceived = Promise.withResolvers<void>();
          await restore.click();
          await restoreReceived.promise;
          await page.waitForFunction(() => document.querySelector('[data-k2-part="Button"][aria-busy="true"]') !== null);
          sameBox(before.restore, await restore.boundingBox(), "pending restore");
          expect(new URL(pendingRestore!.request.url).pathname).toBe(restorePath);
          pendingRestore!.release(Response.json({ message: "Cannot restore locked note" }, { status: 403 }));
          pendingRestore = undefined;
          await page.locator('[data-k2-part="Toast"]').getByText("Cannot restore locked note").waitFor();
          await page.waitForFunction(() => document.querySelector('[data-k2-part="Button"][aria-busy="true"]') === null);
          await settle(page);
          sameBox(before.head, await head(page).boundingBox(), "head after the failure");
          sameBox(before.restore, await restore.boundingBox(), "restore after the failure");
        } finally {
          pendingRestore?.release(Response.json({ message: "Cancelled" }, { status: 403 }));
          pendingRestore = undefined;
          await page.context().close();
        }
      }, 60_000);

      test("Restore has its translated name and stays put on hover, and As new note stands beside it or in the head's fold", async () => {
        const page = await open(viewport.options, locale, false, "Version01");
        try {
          await article(page).waitFor();
          const restore = page.getByRole("button", { name: labels[locale].primary, exact: true });
          const before = await restore.boundingBox();
          await hoverInPlace(restore);
          await settle(page);
          sameBox(before, await restore.boundingBox(), "hover restore");
          // the mockup's "Als neue Notiz": a button of its own, or, where the head has no room for it, in the bar's "…"
          const copy = head(page).getByRole("button", { name: labels[locale].copy, exact: true });
          if (!(await copy.isVisible())) {
            await head(page).locator('button[aria-haspopup="menu"]').last().click();
            await page.getByRole("menuitem").filter({ hasText: labels[locale].copy }).waitFor();
          }
        } finally {
          await page.context().close();
        }
      }, 60_000);

      test("a locked note offers only Restore as copy, and says Locked under the head", async () => {
        const page = await open(viewport.options, locale, true, "Version01");
        try {
          await article(page).waitFor();
          expect(await page.getByRole("button", { name: labels[locale].primary, exact: true }).count()).toBe(0);
          // the state of the version stands under its head, beside the views
          await page
            .locator('[data-k2-part="Pane"][data-detail] [data-k2-part="Bar"]')
            .nth(1)
            .getByText(labels[locale].locked, { exact: true })
            .waitFor();
          const copy = page.getByRole("button", { name: labels[locale].copy, exact: true });
          expect(await copy.isEnabled()).toBe(true);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        } finally {
          await page.context().close();
        }
      }, 60_000);
    });
  }
}

const shots = process.env.NOTEBOOKS_V2_SHOTS;
/** A picture of the page for the review, when the run asks for pictures. */
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await settled(page);
  await page.screenshot({ path: resolve(shots, `notebooks-versions-${name}.png`) });
};
const emptyPlace = (page: Page) => page.locator("[data-detail-empty]");

test("with several versions and none chosen, the free place shows the shared motif and one sentence", async () => {
  const page = await open(viewports[0]!.options, "de");
  try {
    await emptyPlace(page).locator('svg.k2-ill[data-name="preview"]').waitFor();
    expect((await emptyPlace(page).textContent())?.trim()).toBe("Nichts ausgewählt");
    // in the middle of the free place
    const offset = await emptyPlace(page).evaluate((place) => {
      const free = place.getBoundingClientRect();
      const motif = place.querySelector("svg.k2-ill")!.getBoundingClientRect();
      return Math.abs(motif.x + motif.width / 2 - (free.x + free.width / 2));
    });
    expect(offset).toBeLessThanOrEqual(1);
    await shot(page, "none-1440");
  } finally {
    await page.context().close();
  }
}, 60_000);

test("a note without a version says so once, over the whole width", async () => {
  for (const viewport of viewports) {
    const page = await open(viewport.options, "de", false, null, "empty");
    try {
      await page.locator('[data-k2-part="Empty"] svg.k2-ill[data-name="welcome"]').waitFor();
      const empty = page.locator('[data-k2-part="Empty"]');
      expect(await empty.getByRole("heading", { level: 2 }).allTextContents()).toEqual(["Noch keine Versionen"]);
      expect(await empty.locator(".k2-state-text").allTextContents()).toEqual([
        "Sie werden automatisch gespeichert, wenn jemand die Notiz bearbeitet.",
      ]);
      expect(await emptyPlace(page).count()).toBe(0);
      await shot(page, `empty-${viewport.options.viewport!.width}`);
    } finally {
      await page.context().close();
    }
  }
}, 60_000);

test("the only version stands open beside the list on a computer, and the address stays as it was", async () => {
  const page = await open(viewports[0]!.options, "de", false, null, "single");
  try {
    await article(page).waitFor();
    expect(await emptyPlace(page).count()).toBe(0);
    expect(new URL(page.url()).searchParams.get("version")).toBeNull();
    const row = page.locator(".nb-versions .k2-event a.k2-row-open");
    expect(await row.getAttribute("aria-current")).toBe("true");
    await shot(page, "single-1440");
    // its row gives it an address of its own, and Back takes that away without an empty place in between
    await row.click();
    await page.waitForURL((url) => url.searchParams.get("version") === "Version01");
    await article(page).waitFor();
    await page.goBack();
    await page.waitForURL((url) => url.searchParams.get("version") === null);
    await article(page).waitFor();
    expect(await emptyPlace(page).count()).toBe(0);
  } finally {
    await page.context().close();
  }
}, 60_000);

test("on the phone the only version waits in the list until it is opened", async () => {
  const page = await open(viewports[1]!.options, "de", false, null, "single");
  try {
    const row = page.locator(".nb-versions .k2-event a.k2-row-open");
    await row.waitFor();
    await settled(page);
    await page.locator("article").waitFor({ state: "hidden" });
    expect(await row.getAttribute("aria-current")).toBeNull();
    await shot(page, "single-390");
    await row.click();
    await article(page).waitFor();
    expect(new URL(page.url()).searchParams.get("version")).toBe("Version01");
    await page.getByRole("link", { name: labels.de.back }).click();
    await row.waitFor();
    await page.locator("article").waitFor({ state: "hidden" });
    expect(new URL(page.url()).searchParams.get("version")).toBeNull();
  } finally {
    await page.context().close();
  }
}, 60_000);

// break-ui: worst-case names (a title without breaks, a 45+ character person among twelve, one-letter names, emoji),
// non-Latin text (Japanese, Chinese, Arabic, Vietnamese), no versions, one, and 1,200 (the first page of 20) keep the
// v2 rules at the phone's and a wide width, with the list alone and with a version open; the page never scrolls
// sideways and throws nothing.
describe("version history under worst-case data", () => {
  for (const sample of ["normal", "worst", "intl", "empty", "single", "huge"] as const)
    for (const viewport of viewports)
      for (const opened of sample === "empty" ? [false] : [false, true])
        test(`${sample} ${viewport.name}${opened ? " with a version open" : ""}: the v2 rules hold and the page fits its width`, async () => {
          let errors: string[] = [];
          const page = await open(viewport.options, "de", false, opened ? "Version01" : null, sample, (tab) => {
            errors = pageErrors(tab);
          });
          try {
            if (opened) await article(page).waitFor();
            else await page.locator('.nb-versions .k2-event, [data-k2-part="Empty"]').first().waitFor();
            await settled(page);
            // the head with the note's title and the panes; k2b-ui gap: Nav tree – the v1 sidebar body stands in the
            // slot, so its inside is measured once v2 has the tree (the line it draws itself still counts)
            const { problems } = await measureV2Layout(page, { root: "[data-k2-workspace]", skip: "[data-k2-canvas], .k2-ws-side" });
            expect(problems).toEqual([]);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
            expect(errors).toEqual([]);
          } finally {
            await page.context().close();
          }
        }, 60_000);
});
