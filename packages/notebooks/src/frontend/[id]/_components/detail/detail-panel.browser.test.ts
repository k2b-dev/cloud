import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser } from "../../../../../../ui/test/browser";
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
for (const width of [1440, 390]) {
  test(`${width}: loaded backlinks keep the rows of the port without hairlines`, async () => {
    const { page, release } = await open(width, false, "page-loading");
    try {
      // the end of a short list is in view at once and asks for the next page
      await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", () => new Promise<void>(() => {}));
      const links = await openLinks(page);
      await settle(page);
      const shapes = await backlinkShapes(links.locator(".k2-virtual-item a.nb-rw"));
      expect(shapes.length).toBe(3);
      for (const shape of shapes) {
        expect(shape.height).toBe(width === 390 ? 40 : 32);
        expect(shape.borderTop).toBe("0px");
        expect(shape.borderBottom).toBe("0px");
      }
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test(`${width}: an older activity page that fails says so at the list's end, and its retry keeps the focus`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: "light" });
    await page.addInitScript(pinPageClock, FIXTURE_NOW);
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let attempt = 0;
    const cursors: (string | null)[] = [];
    try {
      await page.route("**/api/notebooks/overview/activity?*", async (route) => {
        cursors.push(new URL(route.request().url()).searchParams.get("cursor"));
        if (++attempt === 1) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
        await gate;
        if (!page.isClosed()) await route.fulfill({ json: { data: [], nextCursor: null } });
      });
      await page.goto(`${server.url}?state=standard&activity=older`);
      await page.waitForFunction(() => Boolean(window.harness));
      await openList(page, "more");
      const activity = page.locator(section("Aktivität"));
      // opened, the activity's end is in view and loads the older entries by itself
      await activity.getByRole("button", { name: "Ältere anzeigen" }).click();
      const failed = activity.locator(".k2-virtual-end [data-k2-part=Failed]");
      await failed.waitFor();
      expect(await activity.locator("[data-k2-part=Notice]").count()).toBe(0);
      const retry = failed.getByRole("button");
      await retry.focus();
      await retry.press("Enter");
      await page.waitForFunction(() => document.activeElement?.closest(".k2-virtual-end") !== null);
      for (let step = 0; step < 50 && attempt < 2; step++) await page.waitForTimeout(20);
      expect(attempt).toBe(2);
      // the retry asks for the same older page again
      expect(cursors[0]).not.toBeNull();
      expect(cursors[1]).toBe(cursors[0]!);
      release();
      await activity.locator(".k2-virtual-end").waitFor({ state: "detached" });
      expect(await activity.getByRole("button", { name: "Weniger anzeigen" }).count()).toBe(1);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

  test(`${width}: a later backlinks page loads at the list's end in the rows' own shape`, async () => {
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

  test(`${width}: later activity loads at the opened list's end in the rows' height, with no button for it`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: "light" });
    await page.addInitScript(pinPageClock, FIXTURE_NOW);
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
      await page.waitForFunction(() => Boolean(window.harness));
      await openList(page, "more");
      const activity = page.locator(section("Aktivität"));
      await activity.getByRole("button", { name: "Ältere anzeigen" }).click();
      const loading = activity.locator('.k2-virtual-end [data-k2-part="Loading"]');
      await loading.waitFor();
      await settle(page);
      const geometry = await activity.evaluate((element) => ({
        rows: [...element.querySelectorAll(".k2-virtual-item > .k2-row")].map((row) => row.getBoundingClientRect().height),
        loading: [...element.querySelectorAll('.k2-virtual-end [data-k2-part="Loading"] .k2-row')].map(
          (row) => row.getBoundingClientRect().height,
        ),
        firstLineWidths: [...element.querySelectorAll('.k2-virtual-end [data-k2-part="Loading"] .k2-row-l1 .k2-skel')].map(
          (line) => line.getBoundingClientRect().width,
        ),
        // the shape of a real row (#5101): the avatar in its place, the title where a real title starts
        shape: [".k2-virtual-item > .k2-row", '.k2-virtual-end [data-k2-part="Loading"] .k2-row'].map((selector) => {
          const row = element.querySelector(selector);
          const lead = row?.querySelector(".k2-row-lead")?.getBoundingClientRect();
          return {
            avatar: row?.hasAttribute("data-avatar") === true || row?.querySelector(".k2-row-lead .k2-av") !== null,
            lead: lead && { left: lead.left, width: lead.width, height: lead.height },
            title: row?.querySelector(".k2-row-title")?.getBoundingClientRect().left,
          };
        }),
      }));
      for (const barWidth of geometry.firstLineWidths) expect(barWidth).toBeGreaterThan(0);
      expect(geometry.rows.length).toBeGreaterThan(0);
      expect(geometry.loading.length).toBeGreaterThan(0);
      expect(geometry.loading.every((height) => height === geometry.rows[0])).toBe(true);
      expect(geometry.shape[1]).toEqual(geometry.shape[0]);
      expect(geometry.shape[1]?.avatar).toBe(true);
      expect(await activity.getByRole("button", { name: /^Ältere/ }).count()).toBe(0);
      release();
      await activity.locator(".k2-virtual-end").waitFor({ state: "detached" });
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
        return Response.json(backlinksPage(Number(query.get("page")), Number(query.get("per_page")), 0, query.get("q") ?? ""));
      }
      // the text of a day ago: none, unless a test serves one (direction B's dots)
      if (path === "/api/notebooks/book01/notes/note01/version-before") return Response.json({ version: null });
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

/** The fixture's "now": the harness dates its comments, edits and versions from it. */
const FIXTURE_NOW = Date.parse("2026-10-16T19:30:00.000Z");
/** Pins only the page's Date to the fixture's instant and lets it flow from there; timers and frames stay real. */
const pinPageClock = (at: number) => {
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
    await page.addInitScript(pinPageClock, FIXTURE_NOW);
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
      await openList(page, "more");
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
/** Opens a list of the index in the panel: "linkedBy", "linksTo", "attachments", "comments" or "more". */
const openList = async (page: Page, view: string) => {
  await page.locator(`.nb-ix button[data-view="${view}"]:visible, .nb-cmts button[data-view="${view}"]`).first().click();
  await page.locator('.nb-dhead button[aria-label="Zurück"]').waitFor();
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
/** How many entries the whole list holds, a notebook's header too, once all are loaded; -1 while more follow. */
const linksSize = async (page: Page) => Number(await page.locator(".nb-links .k2-virtual-item").first().getAttribute("aria-setsize"));
/**
 * Answers the panel's backlinks request like the API: one page of the 250 "Lieferschein" notes of one notebook,
 * `shift` moving them, `q` keeping the titles that contain it.
 */
function backlinksPage(page: number, perPage: number, shift = 0, q = "") {
  const all = Array.from({ length: 250 }, (_, index) => index + 1).filter((number) =>
    `Lieferschein ${number}`.toLowerCase().includes(q.toLowerCase()),
  );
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

// cloud-dev/notebooks-details-v2 v1, B2: "Verlinkt von" opens in the panel with Zurück, a search and pages of 100.
test("Verlinkt von opens in the panel, counts all its notes, holds a page and loads the rest as it is read; Zurück returns", async () => {
  const { page } = await open(1440, false, "linked");
  const asked: string[] = [];
  try {
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/backlinks")) asked.push(url.searchParams.get("page") ?? "");
    });
    const row = page.locator('.nb-ix button[data-view="linkedBy"]');
    expect(await row.locator(".nb-ct").textContent()).toBe("250");
    await openList(page, "linkedBy");
    // the head names the list and its count over the note's name; the way back has the focus
    expect(await page.locator(".nb-dhead h2").textContent()).toBe("Verlinkt von 250");
    expect(await page.locator(".nb-dhead .nb-ometa").textContent()).toBe("Wareneingang");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Zurück");
    // grouped by notebook, with the group's count
    expect(await page.locator(".nb-links .nb-grp").allTextContents()).toEqual(["Handbuch Logistik250"]);
    // the first page came with the note; no button asks for more, the end of the list loads the rest as it comes
    expect(await page.locator(".nb-links").getByRole("button").count()).toBe(0);
    expect(asked).toEqual([]);
    const last = page.locator(".nb-links").getByText("Lieferschein 250", { exact: true });
    await readLinksOn(page, async () => (await linksSize(page)) === 251 && (await last.count()) > 0);
    expect(asked).toEqual(["2", "3"]);
    expect(await last.count()).toBe(1);
    expect(await linksEnd(page).count()).toBe(0);
    await page.locator('.nb-dhead button[aria-label="Zurück"]').click();
    await row.waitFor();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-view"))).toBe("linkedBy");
  } finally {
    await page.close();
  }
}, 60_000);

test("the search of Verlinkt von asks the server after a pause in typing and pages its results", async () => {
  const { page } = await open(1440, false, "linked");
  const asked: string[] = [];
  try {
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/backlinks")) asked.push(`${url.searchParams.get("q") ?? ""}:${url.searchParams.get("page")}`);
    });
    await openList(page, "linkedBy");
    const search = page.getByRole("searchbox", { name: "Notizen durchsuchen, die hierher verlinken" });
    expect(await search.getAttribute("placeholder")).toBe("In 250 Notizen suchen");
    await search.pressSequentially("1", { delay: 20 });
    await page.waitForFunction(() => document.querySelector(".nb-links .nb-grp em")?.textContent === "133");
    // one request for the typed words, not one per key
    expect(asked).toEqual(["1:1"]);
    expect(await page.locator(".nb-links .nb-grp").textContent()).toBe("Handbuch Logistik133");
    // reading on to the end loads the search's next page
    await readLinksOn(page, async () => (await linksSize(page)) === 134);
    expect(asked).toEqual(["1:1", "1:2"]);
    // nothing found says so; an emptied search shows all again
    await search.fill("xyz");
    await page.locator(".nb-links").getByText("Keine Notiz passt.").waitFor();
    await search.fill("");
    await page.waitForFunction(() => document.querySelector(".nb-links .nb-grp em")?.textContent === "250");
    // the first page of all links came with the note, so showing all again asks nothing
    expect(asked).toEqual(["1:1", "1:2", "xyz:1"]);
  } finally {
    await page.close();
  }
}, 60_000);

test("another search waits in rows of the answer, and one that fails says so in their place with Retry", async () => {
  const { page } = await open(1440, false, "linked");
  let release = () => {};
  const gate = new Promise<void>((done) => {
    release = done;
  });
  let attempt = 0;
  try {
    await page.route("**/api/notebooks/book01/notes/note01/backlinks?*", async (route) => {
      if (++attempt === 1) {
        await gate;
        return route.fulfill({ status: 503, json: { error: { message: "Fixture unavailable" } } });
      }
      await route.fulfill({ json: backlinksPage(1, 100, 0, "1") });
    });
    const links = await openLinks(page);
    await links.getByRole("searchbox").fill("1");
    // none of the old rows stands under the new search; as many wait as stood there, at most a page
    await links.locator(".nb-backlinks-loading").waitFor();
    expect(await links.locator("a.nb-rw").count()).toBe(0);
    expect(await visibleCount(links.locator(".nb-backlinks-loading .nb-rw"))).toBe(100);
    release();
    const failed = links.locator("[data-k2-part=Failed]");
    await failed.waitFor();
    expect(await failed.textContent()).toContain("Die Suche lädt nicht.");
    expect(await links.locator("a.nb-rw").count()).toBe(0);
    await failed.getByRole("button", { name: "Erneut versuchen" }).click();
    await links.locator(".k2-virtual-item a.nb-rw").first().waitFor();
    expect(attempt).toBe(2);
    expect(await links.locator(".nb-grp").textContent()).toBe("Handbuch Logistik133");
  } finally {
    release();
    await page.close();
  }
}, 60_000);
test("a backlink that moves between pages while reading neither repeats nor stops the loading", async () => {
  const { page } = await open(1440, false, "linked");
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
    // the next page was page 3, not page 2 again; every backlink is there once, a header and 250 rows, and the
    // server's has_next ends the loading
    await readLinksOn(page, async () => (await linksSize(page)) === 251);
    expect(asked).toEqual([2, 3]);
    expect(await linksEnd(page).count()).toBe(0);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
    await page.close();
  }
}, 60_000);

test("a backlinks page that fails keeps the loaded ones and says so at the list's end with Retry", async () => {
  const { page } = await open(1440, false, "linked");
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

/** The text of the mockup's note a day ago: "Schäden melden" and "Lieferanten mit Zeitfenster" read differently. */
const mockupYesterday = `# Wareneingang

Der Wareneingang ist die erste Station im Lager. Hier prüfen wir jede Lieferung, bevor sie ins System gebucht wird.

## Ablauf an Rampe 2
- [x] Lieferschein mit Bestellung abgleichen
- [x] Ware auf Schäden prüfen, Fotos bei Mängeln
- [ ] Menge zählen, Abweichung über 2 % melden

### Schäden melden
Beschädigte Ware geht zurück.

### Einlagern
Die Ware geht auf den Platz, den das System vorschlägt.

## Lieferanten mit Zeitfenster
Zeitfenster gibt es noch nicht.

### Sonderfälle an Feiertagen
Vor Feiertagen gelten die Zeitfenster der Vorwoche.

## Rückfragen
- [ ] Einkauf zu Rampe 1 fragen`;
/** Serves yesterday's text to the panel, when `gate` resolves; the number of reads it saw. */
const serveYesterday = async (page: Page, gate: Promise<void> = Promise.resolve()) => {
  const reads: string[] = [];
  await page.route("**/api/notebooks/book01/notes/note01/version-before?*", async (route) => {
    reads.push(new URL(route.request().url()).searchParams.get("before") ?? "");
    await gate;
    if (page.isClosed()) return;
    await route.fulfill({ json: { version: { createdAt: "2026-10-15T08:00:00.000Z", contentMd: mockupYesterday } } });
  });
  return reads;
};
/** The outline's rows: name, what their slot says, whether they are the current one. */
const mapRows = (page: Page) =>
  page.locator(".nb-tree .nb-tn").evaluateAll((rows) =>
    rows.map((row) => ({
      name: row.querySelector(".nb-nm")?.textContent,
      dot: Boolean(row.querySelector(".nb-chg")),
      faces: [...row.querySelectorAll(".nb-av")].map((face) => face.getAttribute("data-initials")),
      tasks: row.querySelector(".nb-tk:has(.nb-ring)")?.textContent ?? "",
      current: row.getAttribute("aria-current") === "location",
    })),
  );

test("the outline carries the panel: rings, faces and dots arrive in place, and the current row follows the reading", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.addInitScript(pinPageClock, FIXTURE_NOW);
    const reads = await serveYesterday(page, gate);
    await page.goto(`${server.url}?state=mockup`);
    await page.waitForFunction(() => Boolean(window.harness));
    await settle(page);
    expect(await page.locator(section("Inhalt")).locator("h3").textContent()).toBe("Inhalt 62 von 4 Aufgaben");
    const before = await mapRows(page);
    expect(before.map((row) => `${row.name}|${row.tasks}`)).toEqual([
      "Ablauf an Rampe 2|2/3",
      "Schäden melden|",
      "Einlagern|",
      "Lieferanten mit Zeitfenster|",
      "Sonderfälle an Feiertagen|",
      "Rückfragen|0/1",
    ]);
    const below = await box(page, ".nb-cmts");
    const titles = await page.locator(".nb-tree .nb-nm").evaluateAll((names) => names.map((name) => name.getBoundingClientRect().left));
    // the text of a day ago arrives after the first picture, read once for the day before now
    release();
    await page.locator(".nb-tree .nb-chg").first().waitFor();
    // the page's clock flows from the fixture's instant: one read, for a day before it
    expect(reads).toHaveLength(1);
    expect(Math.abs(FIXTURE_NOW - 24 * 60 * 60 * 1000 - Date.parse(reads[0]!))).toBeLessThan(60_000);
    await page.evaluate(() => window.harness.presence(2));
    await page.locator(".nb-tree .nb-av").first().waitFor();
    const after = await mapRows(page);
    expect(after.filter((row) => row.dot).map((row) => row.name)).toEqual(["Schäden melden", "Lieferanten mit Zeitfenster"]);
    expect(after[0]?.faces).toEqual(["JK"]);
    expect(await page.locator(".nb-tleg-key[data-shown]").count()).toBe(1);
    // dots, faces and the legend move nothing: not the rows' titles, not what stands below
    expect(await page.locator(".nb-tree .nb-nm").evaluateAll((names) => names.map((name) => name.getBoundingClientRect().left))).toEqual(
      titles,
    );
    expect((await box(page, ".nb-cmts")).y).toBe(below.y);
    // the current row is tinted and follows the reading, one at a time
    for (const id of ["ablauf-an-rampe-2", "lieferanten-mit-zeitfenster", "rckfragen"]) {
      await page.evaluate((heading) => window.harness.heading(heading), id);
      const current = (await mapRows(page)).filter((row) => row.current).map((row) => row.name);
      expect(current).toEqual([
        { "ablauf-an-rampe-2": "Ablauf an Rampe 2", "lieferanten-mit-zeitfenster": "Lieferanten mit Zeitfenster", rckfragen: "Rückfragen" }[
          id
        ],
      ]);
    }
    // the head says who is here beside their faces
    expect(await page.locator(".nb-pres .nb-nm").textContent()).toBe("Jonas schreibt, Mara liest");
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
    await page.close();
  }
}, 60_000);

for (const way of ["Escape", "×"] as const)
  test(`390: the details are a sheet over the note, and ${way} closes it`, async () => {
    const { page, release } = await open(390, false, "mockup");
    try {
      const sheet = page.locator('[data-k2-part="Pane"][data-detail]');
      // a modal dialog over the note, whose sheet starts 14 px below the window's top (the pane itself fills the window)
      await page.waitForFunction(() => document.querySelector('[data-k2-part="Pane"][data-detail]')?.getAttribute("aria-modal") === "true");
      expect(await sheet.evaluate((pane) => getComputedStyle(pane, "::after").top)).toBe("14px");
      if (way === "Escape") await page.keyboard.press("Escape");
      else await page.locator('.nb-dhead button[aria-label="Notizdetails schließen"], .nb-dhead .nb-x [data-closes]').first().click();
      await sheet.waitFor({ state: "detached" });
    } finally {
      release();
      await page.close();
    }
  }, 60_000);

for (const width of [1440, 390]) {
  test(`${width}: "+ Tag" stands behind the tags and hands over to the editor, which keeps the focus`, async () => {
    const { page, release } = await open(width, false, "mockup");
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
      release();
      await page.close();
    }
  }, 60_000);
}

for (const state of ["readonly", "locked"]) {
  test(`a ${state} note offers no "+ Tag"`, async () => {
    const { page, release } = await open(1440, false, state);
    try {
      await page.locator(".nb-tags .nb-chip").first().waitFor();
      expect(await page.locator(".nb-chip-add").count()).toBe(0);
    } finally {
      release();
      await page.close();
    }
  }, 60_000);
}

test("390: the details are a map for the phone: comments as a row of the index, taller rows, a heading closes and jumps", async () => {
  const { page, release } = await open(390, false, "mockup");
  try {
    // the comments' short list gives way to their row of the index
    await page.locator(".nb-cmts").waitFor({ state: "hidden" });
    const comments = page.locator('.nb-ix button[data-view="comments"]');
    await comments.waitFor({ state: "visible" });
    expect(await comments.locator(".nb-ct").textContent()).toBe("12");
    expect((await box(page, ".nb-tree .nb-tn")).height).toBe(40);
    expect((await box(page, '.nb-ix button[data-view="linkedBy"]')).height).toBe(44);
    // the row opens the whole discussion in the panel
    await comments.click();
    await page.locator(section("Kommentare")).locator('[data-k2-part="Band"]').first().waitFor();
    await page.locator('.nb-dhead button[aria-label="Zurück"]').click();
    // a tap on a heading closes the details and the note goes there
    await page.evaluate(() => {
      (window as unknown as { jumped: string[] }).jumped = [];
      document.defaultView?.addEventListener("notebooks.editor.scrollToHeading", (event: Event) =>
        (window as unknown as { jumped: string[] }).jumped.push((event as CustomEvent<{ id: string }>).detail.id),
      );
    });
    await page.locator(".nb-tree .nb-tn", { hasText: "Rückfragen" }).click();
    await page.locator('[data-k2-part="Pane"][data-detail]').waitFor({ state: "detached" });
    await page.waitForFunction(() => (window as unknown as { jumped: string[] }).jumped.length === 1);
    expect(await page.evaluate(() => (window as unknown as { jumped: string[] }).jumped)).toEqual(["rckfragen"]);
  } finally {
    release();
    await page.close();
  }
}, 60_000);

for (const width of [1440, 390]) {
  for (const state of ["many", "mockup"]) {
    test(`${width}, ${state}: the details are a clean v2 detail pane`, async () => {
      const { page, release } = await open(width, false, state);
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
        release();
        await page.close();
      }
    }, 60_000);
  }

  test(`${width}: people coming, going, and the connection failing never move what is below`, async () => {
    const { page, release } = await open(width);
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
          [...document.querySelectorAll(".nb-dhead, .nb-dsec")].map(
            (element) => `${element.querySelector("h3, h2")?.textContent}:${Math.round(element.getBoundingClientRect().height)}`,
          ),
        );
        expect(Math.abs(now.y - alone.y), heights.join(" ")).toBeLessThanOrEqual(0.5);
      }
    } finally {
      release();
      await page.close();
    }
  }, 60_000);
}

test("access is a read-only list under 'Mehr zu dieser Notiz' that public-link readers never see", async () => {
  const members = await open(1440, false, "readonly");
  try {
    await openList(members.page, "more");
    const access = members.page.locator(section("Zugriff"));
    await access.getByText("Lager-Team").waitFor();
    expect(await access.getByText("Zugriff verwalten").count()).toBe(0);
  } finally {
    members.release();
    await members.page.close();
  }
  const reader = await open(1440, false, "publiclink");
  try {
    expect(await reader.page.locator('.nb-ix [data-view="more"] .nb-ct').textContent()).toBe("Verlauf");
    await openList(reader.page, "more");
    await reader.page.locator(section("Eigenschaften")).waitFor();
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
      expect(requests).toEqual([]);
      await openList(page, "more");
      const log = page.locator(section("Aktivität"));
      expect(await log.locator("[data-k2-part=Loading]").count()).toBe(0);
      if (activity === "error") await log.getByRole("button", { name: "Erneut versuchen" }).waitFor();
      else await log.getByText("Jana Berger").first().waitFor();
    } finally {
      await page.close();
    }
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
    // the whole discussion opens in the panel from the short list's "Alle anzeigen"
    await openList(page, "comments");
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
