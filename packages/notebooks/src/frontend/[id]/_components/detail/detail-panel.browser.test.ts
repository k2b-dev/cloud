import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser } from "../../../../../../ui/test/browser";
import { recordLoadedList } from "../../../../../test/loaded-list-proof";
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

const activityPage = {
  data: ["note.edited", "comment.created", "note.restored", "note.edited", "note.created"].map((action, index) => ({
    id: `activity-${index}`,
    actor: { kind: "user", id: "00000000-0000-4000-8000-000000000002", displayName: "Jana Berger", avatarHash: "h1" },
    action,
    metadata: { commentId: "m11" },
    occurrenceCount: 1,
    lastOccurredAt: "2026-10-16T19:18:00.000Z",
  })),
  nextCursor: null,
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
const backlinkShapes = (rows: Locator) =>
  rows.evaluateAll((elements) =>
    elements.map((row) => {
      const bounds = row.getBoundingClientRect();
      const name = row.querySelector(".nb-nm")!.getBoundingClientRect();
      const time = row.querySelector(".nb-meta")!.getBoundingClientRect();
      return {
        height: bounds.height,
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
const rowShapes = (rows: Locator) =>
  rows.evaluateAll((elements) =>
    elements.map((row) => {
      const bounds = row.getBoundingClientRect();
      const title = row.querySelector(".k2-row-l1")!.getBoundingClientRect();
      const avatar = row.querySelector(".k2-row-lead > .k2-av")?.getBoundingClientRect();
      const time = row.querySelector(".k2-row-time")!.getBoundingClientRect();
      return {
        height: bounds.height,
        titleLeft: title.left - bounds.left,
        titleTop: title.top - bounds.top,
        avatar: avatar
          ? { left: avatar.left - bounds.left, top: avatar.top - bounds.top, width: avatar.width, height: avatar.height }
          : null,
        time: { right: bounds.right - time.right, top: time.top - bounds.top, height: time.height },
      };
    }),
  );
for (const width of [1440, 390]) {
  test(`${width}: loaded backlinks keep main port rows and the other loaded lists`, async () => {
    const { page, release } = await open(width, false, "page-loading");
    try {
      const links = page.locator(section("Verlinkt von"));
      const shapes = await backlinkShapes(links.locator(".nb-lrows > .nb-lrow"));
      expect(shapes.length).toBe(3);
      for (const shape of shapes) {
        expect(shape.height).toBe(36);
        expect(shape.borderTop).toBe("0px");
        expect(shape.borderBottom).toBe("0px");
      }
      await recordLoadedList(`backlinks-loaded-light-${width}`, links, page);
      if (process.env.QM_SCREENSHOTS === "1") await page.screenshot({ path: `notebooks-validation/backlinks-loaded-light-${width}.png` });
      for (const title of ["Aktivität", "Kommentare"])
        await recordLoadedList(
          `${title === "Aktivität" ? "activity" : "comments"}-loaded-light-${width}`,
          page.locator(section(title)),
          page,
        );
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test(`${width}: an activity retry keeps keyboard focus and remains available`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: "light" });
    await page.addInitScript(pinPageDate, Date.parse("2026-10-16T19:30:00.000Z"));
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let attempt = 0;
    try {
      await page.route("**/api/notebooks/overview/activity?*", async (route) => {
        if (++attempt === 1) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
        await gate;
        if (!page.isClosed()) await route.fulfill({ json: { data: [], nextCursor: null } });
      });
      await page.goto(`${server.url}?state=standard&activity=older`);
      const activity = page.locator(section("Aktivität"));
      await activity.getByRole("button", { name: "Ältere laden" }).click();
      const retry = activity.locator("[data-k2-part=Notice]").getByRole("button", { name: "Neu laden" });
      const held = await retry.elementHandle();
      const strip = await activity.locator("[data-k2-part=Notice]").elementHandle();
      await retry.focus();
      expect(await retry.evaluate((button) => button === document.activeElement)).toBe(true);
      await retry.press("Enter");
      await activity.locator("[data-k2-part=Loading]").waitFor();
      expect(await held!.evaluate((button) => button.isConnected && button === document.activeElement)).toBe(true);
      expect(await strip!.evaluate((element) => element.isConnected)).toBe(true);
      expect(await retry.isEnabled()).toBe(true);
      expect(await retry.evaluate((button) => button === document.activeElement)).toBe(true);
      await retry.press("Enter");
      await settle(page);
      expect(attempt).toBe(2);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test(`${width}: a later backlinks page shows loading in one place`, async () => {
    const { page } = await open(width, false, "page-loading");
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    try {
      await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
        await gate;
        if (!page.isClosed()) await route.fulfill({ json: { data: [], pagination: { total: 3, has_next: false } } });
      });
      const links = page.locator(section("Verlinkt von"));
      const loaded = await links.locator(".nb-lrows > .nb-lrow").first().elementHandle();
      const before = await links.locator(".nb-lrows > .nb-lrow").first().boundingBox();
      await (await moreBacklinks(page)).click();
      await links.locator(".nb-backlinks-loading").waitFor();
      await settle(page);
      expect(await visibleCount(links.getByRole("button"))).toBe(0);
      expect(await loaded!.evaluate((element) => element.isConnected)).toBe(true);
      expect(await links.locator(".nb-lrows > .nb-lrow").first().boundingBox()).toEqual(before);
      const real = await backlinkShapes(links.locator(".nb-lrows > .nb-lrow"));
      const pending = await backlinkShapes(links.locator(".nb-backlinks-loading .nb-lrow"));
      for (const shape of [...real, ...pending]) {
        expect(shape.height).toBe(36);
        expect(shape).toEqual(real[0]!);
      }
      expect(await links.locator("[role=status]").count()).toBe(1);
      expect(await links.locator(".nb-backlinks-loading [aria-hidden=true] .nb-lrow").count()).toBe(4);
      for (const barWidth of await links
        .locator(".nb-backlinks-loading .nb-link-bar")
        .evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().width)))
        expect(barWidth).toBeGreaterThan(0);
      console.info("exact backlinks shapes", width, { real: real[0], pending: pending[0] });
      console.info(
        "backlinks row geometry",
        width,
        await links.evaluate((element) => ({
          row: element.querySelector(".nb-lrows > .nb-lrow")!.getBoundingClientRect().height,
          loading: [...element.querySelectorAll(".nb-backlinks-loading .nb-lrow")].map((row) => row.getBoundingClientRect().height),
          lineWidths: [...element.querySelectorAll(".nb-backlinks-loading .nb-link-bar")].map((line) => line.getBoundingClientRect().width),
        })),
      );
      if (process.env.QM_SCREENSHOTS === "1") await page.screenshot({ path: `notebooks-validation/backlinks-loading-light-${width}.png` });
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test(`${width}: later backlink failure keeps its strip mounted during retry`, async () => {
    const { page } = await open(width, false, "page-loading");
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
      const links = page.locator(section("Verlinkt von"));
      await (await moreBacklinks(page)).click();
      const notice = links.locator('[data-k2-part="Notice"]');
      await notice.waitFor();
      expect(Math.abs((await notice.boundingBox())!.x - (await links.locator("h3").boundingBox())!.x)).toBeLessThanOrEqual(0.5);
      const strip = await notice.elementHandle();
      const height = (await notice.boundingBox())!.height;
      if (process.env.QM_SCREENSHOTS === "1") await page.screenshot({ path: `notebooks-validation/backlinks-failed-light-${width}.png` });
      const retry = notice.getByRole("button", { name: "Erneut versuchen" });
      await retry.focus();
      await retry.press("Enter");
      await links.locator(".nb-backlinks-loading").waitFor();
      expect(await retry.isEnabled()).toBe(true);
      expect(await retry.evaluate((button) => button === document.activeElement)).toBe(true);
      expect(await strip!.evaluate((element) => element.isConnected)).toBe(true);
      expect((await notice.boundingBox())!.height).toBe(height);
      expect(await links.locator('[data-k2-part="Failed"]').count()).toBe(0);
      expect(await visibleCount(links.locator(".nb-backlinks-loading .nb-lrow"))).toBe(4);
      if (process.env.QM_SCREENSHOTS === "1") await page.screenshot({ path: `notebooks-validation/backlinks-retry-light-${width}.png` });
      release();
      await notice.waitFor({ state: "detached" });
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test(`${width}: later activity loading reserves each avatar row and hides its control`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: "light" });
    await page.addInitScript(pinPageDate, Date.parse("2026-10-16T19:30:00.000Z"));
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    try {
      await page.route("**/api/notebooks/overview/activity?*", async (route) => {
        await gate;
        if (!page.isClosed()) await route.fulfill({ json: { data: [], nextCursor: null } });
      });
      await page.goto(`${server.url}?state=standard&activity=older`);
      const activity = page.locator(section("Aktivität"));
      await activity.getByRole("button", { name: "Ältere laden" }).click();
      const loading = activity.locator('[data-k2-part="Loading"]');
      await loading.waitFor();
      await settle(page);
      const geometry = await activity.evaluate((element) => ({
        rows: [...element.querySelectorAll(":scope > .k2-row")].map((row) => row.getBoundingClientRect().height),
        loading: [...element.querySelectorAll('[data-k2-part="Loading"] .k2-row')].map((row) => row.getBoundingClientRect().height),
        firstLineWidths: [...element.querySelectorAll('[data-k2-part="Loading"] .k2-row-l1 .k2-skel')].map(
          (line) => line.getBoundingClientRect().width,
        ),
      }));
      console.info("activity row geometry", width, geometry);
      const real = await rowShapes(activity.locator(":scope > .k2-row"));
      const pending = await rowShapes(loading.locator(".k2-row"));
      for (const shape of pending) expect(shape).toEqual(real[0]!);
      for (const barWidth of geometry.firstLineWidths) expect(barWidth).toBeGreaterThan(0);
      console.info("exact activity shapes", width, { real: real[0], pending: pending[0] });
      expect(geometry.rows.length).toBeGreaterThan(0);
      expect(geometry.loading.every((height) => height === geometry.rows[0])).toBe(true);
      expect(await activity.getByRole("button", { name: "Ältere laden" }).count()).toBe(0);
      await loading.scrollIntoViewIfNeeded();
      if (process.env.QM_SCREENSHOTS === "1") await page.screenshot({ path: `notebooks-validation/activity-loading-light-${width}.png` });
    } finally {
      release();
      await page.close();
    }
  }, 60_000);
}
const accessMembers = [
  { principal: { type: "group", groupId: "00000000-0000-4000-8000-0000000000a1" }, permission: "write", displayName: "Lager-Team" },
  ...(
    [
      ["00000000-0000-4000-8000-000000000002", "Jana Berger", "admin"],
      ["00000000-0000-4000-8000-000000000001", "Anna Becker", "admin"],
      ["00000000-0000-4000-8000-000000000004", "Mira Schulz", "write"],
      ["00000000-0000-4000-8000-000000000003", "Paul Wagner", "read"],
      ["00000000-0000-4000-8000-000000000005", "Tom Krüger", "write"],
    ] as const
  ).map(([userId, displayName, permission]) => ({
    principal: { type: "user", userId },
    permission,
    displayName,
    // One picture and initials for the others, so the access list shows both avatar forms.
    avatarHash: displayName === "Jana Berger" ? "h1" : null,
  })),
  { principal: { type: "authenticated" }, permission: "read" },
];
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const axeSource = await Bun.file(Bun.resolveSync("axe-core/axe.min.js", `${resolve(import.meta.dir, "../../../../../../ui")}/`)).text();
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
  const ui = `${resolve(import.meta.dir, "../../../../../../ui")}/`;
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
    [resolve(import.meta.dir, "../../../../styles/app.css"), resolve(import.meta.dir, "../../../../../../../styles.css")].map(
      async (entry) => {
        const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
        if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}.`);
        return build.outputs[0]!.text();
      },
    ),
  );
  const v2Css = await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text();
  const css = ["@layer properties, theme, base, components, utilities;", ...outputs, v2Css].join("\n");

  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/api/notebooks/overview/activity") return Response.json(activityPage);
      if (path === "/api/notebooks/book01/access/members") return Response.json(accessMembers);
      // further backlinks of the "linked" note, a page at a time, as the API answers (#4417)
      if (path === "/api/notebooks/book01/notes/note01/backlinks") {
        const query = new URL(request.url).searchParams;
        const page = Number(query.get("page"));
        const perPage = Number(query.get("per_page"));
        const first = (page - 1) * perPage + 1;
        const data = Array.from({ length: Math.max(0, Math.min(perPage, 251 - first)) }, (_, index) => ({
          noteId: `l${String(first + index).padStart(4, "0")}`,
          title: `Lieferschein ${first + index}`,
          notebookId: "book01",
          notebookName: "Handbuch Logistik",
          updatedAt: "2026-10-16T19:00:00.000Z",
        }));
        return Response.json({
          data,
          pagination: { page, per_page: perPage, total: 250, total_pages: Math.ceil(250 / perPage), has_next: page * perPage < 250 },
        });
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
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head><body class="k2b-ui" style="margin:0"><div id="root" class="k2-ui" style="position:fixed;inset:0;display:flex"></div><script type="module" src="/harness.js"></script></body></html>`,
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

const settle = async (page: Page) => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
};
const open = async (width: number, delayActivity = false, state = "many", activityState?: "empty" | "error") => {
  const page = await browser.newPage({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 1024,
  });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested = () => {};
  const request = new Promise<void>((resolve) => {
    requested = resolve;
  });
  try {
    await page.addInitScript(pinPageDate, Date.parse("2026-10-16T19:30:00.000Z"));
    if (delayActivity || activityState)
      await page.route("**/api/notebooks/overview/activity?*", async (route) => {
        if (delayActivity) {
          requested();
          await gate;
        }
        if (page.isClosed()) return;
        if (activityState === "error" && !delayActivity)
          return route.fulfill({ status: 500, json: { error: { message: "Fixture unavailable" } } });
        if (activityState === "empty") return route.fulfill({ json: { data: [], nextCursor: null } });
        await route.continue();
      });
    await page.goto(`${server.url}?state=${state}&activity=${activityState ?? "loaded"}`);
    await page.waitForFunction(() => Boolean(window.harness));
    if (delayActivity) {
      await page.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
      await request;
    } else
      await page.locator('[data-k2-part="Section"]:has(h3:text-is("Aktivität")) [data-k2-part="Loading"]').waitFor({ state: "detached" });
    await settle(page);
    return { page, release };
  } catch (error) {
    release();
    await page.close();
    throw error;
  }
};
/** A section by its title: a v2 one, or one ported from the mockup (its count stands in its title). */
const section = (title: string) =>
  `[data-k2-part="Section"]:has(> div h3:text-is("${title}")), [data-k2-part="Section"]:has(h3:text-is("${title}")), .nb-dsec:has(> h3:text-matches("^${title}( |$)"))`;
const box = async (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    });

/** The way to more backlinks at the end of the "Verlinkt von" section. */
const moreBacklinks = async (page: Page) => {
  const more = page.locator(section("Verlinkt von")).getByRole("button", { name: /^Weitere Verweise laden/ });
  await more.waitFor();
  return more;
};
/** The count in the "Verlinkt von" section's head: every backlink, also those not loaded. */
const linksCount = (page: Page) => page.locator(section("Verlinkt von")).locator("h3 em").textContent();
const loadedBacklinks = (page: Page) => page.getByText(/^Lieferschein \d+$/).count();
/** Answers the panel's backlinks request like the API: one page of the 250 "Lieferschein" notes, `shift` moving them. */
const backlinksPage = (page: number, perPage: number, shift = 0) => {
  const first = (page - 1) * perPage + 1 - shift;
  const data = Array.from({ length: Math.max(0, Math.min(perPage, 251 - first)) }, (_, index) => ({
    noteId: `l${String(first + index).padStart(4, "0")}`,
    title: `Lieferschein ${first + index}`,
    notebookId: "book01",
    notebookName: "Handbuch Logistik",
    updatedAt: "2026-10-16T19:00:00.000Z",
  }));
  return {
    data,
    pagination: { page, per_page: perPage, total: 250, total_pages: Math.ceil(250 / perPage), has_next: page * perPage < 250 },
  };
};

test("a note linked from many counts all its backlinks, holds one page and loads the rest a page at a time", async () => {
  const { page } = await open(1440, false, "linked");
  try {
    const more = await moreBacklinks(page);
    // the section counts every backlink, the panel holds the server's first page
    expect(await linksCount(page)).toBe("250");
    expect(await more.textContent()).toContain("100 von 250");
    expect(await loadedBacklinks(page)).toBe(100);
    await more.click();
    await page.waitForFunction(() => document.body.textContent?.includes("200 von 250"));
    // loaded rows show at once
    expect(await loadedBacklinks(page)).toBe(200);
    await more.click();
    await more.waitFor({ state: "detached" });
    expect(await loadedBacklinks(page)).toBe(250);
  } finally {
    await page.close();
  }
}, 60_000);

test("a backlink that moves between pages while reading neither repeats nor stops the loading", async () => {
  const { page } = await open(1440, false, "linked");
  const asked: number[] = [];
  try {
    // one source was edited after page 1 came: it moved to the top, so every later page starts one row earlier
    await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      asked.push(Number(query.get("page")));
      await route.fulfill({ json: backlinksPage(Number(query.get("page")), Number(query.get("per_page")), 1) });
    });
    const more = await moreBacklinks(page);
    await more.click();
    await page.waitForFunction(() => document.body.textContent?.includes("199 von 250"));
    await more.click();
    // the next page is page 3, not page 2 again, and the server's has_next ends the loading
    await more.waitFor({ state: "detached" });
    expect(asked).toEqual([2, 3]);
    // the repeated row (Lieferschein 100) shows once, and every backlink is there
    expect(await loadedBacklinks(page)).toBe(250);
    expect(await page.getByText("Lieferschein 100", { exact: true }).count()).toBe(1);
    expect(await linksCount(page)).toBe("250");
  } finally {
    await page.unrouteAll({ behavior: "wait" });
    await page.close();
  }
}, 60_000);

test("a backlinks page that fails keeps the loaded ones and says so with Retry", async () => {
  const { page } = await open(1440, false, "linked");
  let fail = true;
  try {
    await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      if (fail) return route.fulfill({ status: 503, json: { error: { message: "Fixture unavailable" } } });
      await route.fulfill({ json: backlinksPage(Number(query.get("page")), Number(query.get("per_page"))) });
    });
    const more = await moreBacklinks(page);
    await more.click();
    const alert = page.locator(section("Verlinkt von")).getByRole("alert").filter({ hasText: "Weitere Verweise laden nicht." });
    await alert.waitFor();
    expect(await loadedBacklinks(page)).toBe(100);
    fail = false;
    await alert.getByRole("button", { name: "Erneut versuchen" }).click();
    await page.waitForFunction(() => document.body.textContent?.includes("200 von 250"));
    expect(await page.getByRole("alert").filter({ hasText: "Weitere Verweise laden nicht." }).count()).toBe(0);
  } finally {
    await page.unrouteAll({ behavior: "wait" });
    await page.close();
  }
}, 60_000);

for (const width of [1440, 390]) {
  test(`${width}: the details are a clean v2 detail pane`, async () => {
    const { page, release } = await open(width);
    try {
      await page.mouse.move(0, 0);
      const outline = await describeV2Page(page, "#root");
      expect(outline.includes("Problems (") ? outline : "").toBe("");
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
      // the tinted head names the note one level below the page (h2), never as a second h1, and axe finds nothing
      const pane = page.locator('[data-k2-part="Pane"][data-detail]');
      expect(await pane.locator(".nb-dhead h2").textContent()).toBe("Wareneingang");
      expect(await pane.locator("h1").count()).toBe(0);
      expect(await axeViolations(page)).toEqual([]);
      // nothing in the details is wider than the phone
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test(`${width}: people coming, going, and the connection failing never move what is below`, async () => {
    const { page, release } = await open(width);
    try {
      const below = section("Aufgaben");
      await page.evaluate(() => window.harness.presence(0));
      await page.waitForTimeout(50);
      const alone = await box(page, below);
      const measure = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('[data-k2-part="Pane"][data-detail] :is([data-k2-part="Section"], .nb-dsec)')].map(
            (element) => `${element.querySelector("h3")?.textContent}:${Math.round(element.getBoundingClientRect().height)}`,
          ),
        );
      const before = (await measure()).join(" ");
      for (const step of [() => window.harness.presence(5), () => window.harness.presence(1), () => window.harness.offline(true)]) {
        await page.evaluate(step);
        await page.waitForTimeout(50);
        const now = await box(page, below);
        const heights = await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              '[data-k2-part="Pane"][data-detail] :is([data-k2-part="Section"], .nb-dsec), [data-k2-part="Pane"][data-detail] > div > [data-k2-part="Bar"]',
            ),
          ].map(
            (element) =>
              `${element.querySelector("h3")?.textContent ?? element.getAttribute("data-k2-part")}:${Math.round(element.getBoundingClientRect().height)}`,
          ),
        );
        expect(Math.abs(now.y - alone.y), `${before} || ${heights.join(" ")}`).toBeLessThanOrEqual(0.5);
      }
    } finally {
      release();
      await page.close();
    }
  }, 60_000);
}

test("access is a read-only list that public-link readers never see", async () => {
  const members = await open(1440, false, "readonly");
  try {
    const access = members.page.locator(section("Zugriff"));
    await access.getByText("Lager-Team").waitFor();
    expect(await access.getByText("Zugriff verwalten").count()).toBe(0);
  } finally {
    members.release();
    await members.page.close();
  }
  const reader = await open(1440, false, "publiclink");
  try {
    expect(await reader.page.locator(section("Zugriff")).count()).toBe(0);
  } finally {
    reader.release();
    await reader.page.close();
  }
}, 60_000);

test("server activity is visible without a hydration request, including an explicit server failure", async () => {
  for (const activity of ["loaded", "error"]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const requests: string[] = [];
    await page.route("**/api/notebooks/overview/activity?*", async (route) => {
      requests.push(route.request().url());
      await route.fulfill({ json: activityPage });
    });
    try {
      await page.goto(`${server.url}?state=many&activity=${activity}`);
      await page.waitForFunction(() => Boolean(window.harness));
      await settle(page);
      const log = page.locator(section("Aktivität"));
      expect(requests).toEqual([]);
      expect(await log.locator("[data-k2-part=Loading]").count()).toBe(0);
      if (activity === "error" && process.env.QM_SCREENSHOTS === "1") {
        await log.scrollIntoViewIfNeeded();
        await page.screenshot({ path: "notebooks-validation/notebooks-activity-failure-light-1440.png" });
      }
      if (activity === "error") await log.getByRole("button", { name: "Erneut versuchen" }).waitFor();
      else await log.getByText("Jana Berger").first().waitFor();
    } finally {
      await page.close();
    }
  }
}, 60_000);

test("later backlinks append a full page of loading rows when enough links remain and keep the loaded links", async () => {
  const { page, release: releaseOpen } = await open(1440, false, "linked");
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
    await gate;
    if (!page.isClosed()) await route.fulfill({ json: backlinksPage(2, 100) });
  });
  try {
    const links = page.locator(section("Verlinkt von"));
    const first = await links.locator(".nb-lrows > .nb-lrow").first().elementHandle();
    await (await moreBacklinks(page)).click();
    await links.locator(".nb-backlinks-loading").waitFor();
    expect(await visibleCount(links.locator(".nb-lrows > .nb-lrow"))).toBe(100);
    const heights = await links.evaluate((element) => ({
      result: element.querySelector(".nb-lrows > .nb-lrow")?.getBoundingClientRect().height,
      loading: element.querySelector(".nb-backlinks-loading")?.getBoundingClientRect().height,
    }));
    console.info("backlink loading geometry (100 rows)", heights);
    if (process.env.QM_SCREENSHOTS === "1")
      await page.screenshot({ path: "notebooks-validation/notebooks-backlinks-loading-light-1440.png" });
    expect(await visibleCount(links.getByRole("button"))).toBe(0);
    expect(await first?.evaluate((element) => element.isConnected)).toBe(true);
    release();
    await links.locator(".nb-backlinks-loading").waitFor({ state: "detached" });
    expect(await visibleCount(links.locator(".nb-lrows > .nb-lrow"))).toBe(200);
  } finally {
    release();
    releaseOpen();
    await page.close();
  }
}, 60_000);

test("the last backlinks page reserves only the known remaining rows", async () => {
  const { page, release: releaseOpen } = await open(1440, false, "linked");
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    const pageNumber = Number(query.get("page"));
    if (pageNumber === 3) await gate;
    if (!page.isClosed()) await route.fulfill({ json: backlinksPage(pageNumber, Number(query.get("per_page"))) });
  });
  try {
    const links = page.locator(section("Verlinkt von"));
    await (await moreBacklinks(page)).click();
    await page.waitForFunction(() => document.body.textContent?.includes("200 von 250"));
    await (await moreBacklinks(page)).click();
    const loading = links.locator(".nb-backlinks-loading");
    await loading.waitFor();
    expect(await visibleCount(loading.locator(".nb-lrow"))).toBe(50);
    expect(await visibleCount(links.locator(".nb-lrows > .nb-lrow"))).toBe(200);
    release();
    await loading.waitFor({ state: "detached" });
    expect(await visibleCount(links.locator(".nb-lrows > .nb-lrow"))).toBe(250);
  } finally {
    release();
    releaseOpen();
    await page.close();
  }
}, 60_000);

test("backlink loading rows match the loaded row height", async () => {
  const { page, release: releaseOpen } = await open(1440, false, "linked");
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
    await gate;
    if (!page.isClosed()) await route.fulfill({ json: backlinksPage(2, 100) });
  });
  try {
    const links = page.locator(section("Verlinkt von"));
    await (await moreBacklinks(page)).click();
    const loading = links.locator(".nb-backlinks-loading");
    await loading.waitFor();
    const row = await links.locator(".nb-lrows > .nb-lrow").first().boundingBox();
    expect((await loading.boundingBox())?.height).toBe((row?.height ?? 0) * 100);
  } finally {
    release();
    releaseOpen();
    await page.close();
  }
}, 60_000);

test("a failed server activity read waits for Retry and keeps what stands above it in place", async () => {
  const { page, release } = await open(1440, true, "many", "error");
  try {
    const activity = page.locator(section("Aktivität"));
    await activity.locator('[data-k2-part="Loading"]').waitFor();
    const above = await page
      .locator(section("Eigenschaften"))
      .evaluate((element) => (element instanceof HTMLElement ? element.offsetTop : null));
    release();
    await activity.locator('[data-k2-part="Loading"]').waitFor({ state: "detached" });
    await activity.getByText("Jana Berger").first().waitFor();
    const after = await page
      .locator(section("Eigenschaften"))
      .evaluate((element) => (element instanceof HTMLElement ? element.offsetTop : null));
    expect(after).toBe(above);
  } finally {
    release();
    await page.close();
  }
}, 60_000);

test("an own comment is edited and deleted from its menu, and the list shows each change", async () => {
  const { page, release } = await open(1440, false, "standard");
  try {
    // The fixture's own comment; the server answers each change, then the refreshed page.
    let content = "Ist fett gesetzt.";
    let deleted = false;
    const changes: string[] = [];
    await page.route("**/api/notebooks/book01/notes/*/comments/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith("/comments/page")) {
        const items = (await page.evaluate(() => window.harness.comments())).filter((item) => !(deleted && item.id === "c3"));
        return route.fulfill({
          json: {
            page: 1,
            perPage: 30,
            total: items.length,
            hasNext: false,
            items: items.map((item) => (item.id === "c3" ? { ...item, content } : item)),
          },
        });
      }
      changes.push(`${request.method()} ${path.split("/").at(-1)}`);
      if (request.method() === "PATCH") {
        content = (request.postDataJSON() as { content: string }).content;
        const item = (await page.evaluate(() => window.harness.comments())).find((entry) => entry.id === "c3")!;
        return route.fulfill({ json: { ...item, content, updatedAt: "2026-10-16T19:30:00.000Z" } });
      }
      if (request.method() === "DELETE") {
        deleted = true;
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ status: 404 });
    });
    const comments = page.locator(section("Kommentare"));
    const own = comments.locator('[data-k2-part="Band"]', { hasText: "Ist fett gesetzt." });

    await own.getByRole("button", { name: "Aktionen zum Kommentar" }).click();
    await page.getByRole("menuitem", { name: "Kommentar bearbeiten" }).click();
    const field = comments.getByRole("textbox", { name: "Kommentar bearbeiten" });
    await field.fill("Ist fett gesetzt, und die Grenze steht in der Tabelle.");
    await comments.getByRole("button", { name: "Kommentar speichern" }).click();
    await comments.getByText("Ist fett gesetzt, und die Grenze steht in der Tabelle.").waitFor();
    await field.waitFor({ state: "detached" });

    const edited = comments.locator('[data-k2-part="Band"]', { hasText: "und die Grenze" });
    await edited.getByRole("button", { name: "Aktionen zum Kommentar" }).click();
    await page.getByRole("menuitem", { name: "Kommentar löschen" }).click();
    // The delete asks first, and only Löschen removes it.
    await page.getByRole("alertdialog").getByRole("button", { name: "Löschen" }).click();
    await edited.waitFor({ state: "detached" });

    expect(changes).toEqual(["PATCH c3", "DELETE c3"]);
    expect(await comments.locator('[data-k2-part="Band"]').count()).toBe(2);
  } finally {
    release();
    await page.close();
  }
}, 60_000);
