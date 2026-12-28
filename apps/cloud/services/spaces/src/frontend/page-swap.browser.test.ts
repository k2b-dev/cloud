import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { launchHookMs, pageErrors } from "../../../../../../packages/ui/test/browser";
import {
  columnMounted,
  installSsrTransform,
  type PageSwapApp,
  type PageSwapEnvironment,
  pageSwapContract,
  startPageSwapApp,
} from "../../../../../../scripts/fixtures/page-swap-app";
import { SPACE_NOW, spaceScreenProps } from "./[id]/_components/workspace/space-screen.fixture";
import { overviewWork } from "./overview.fixture";

setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../..");
installSsrTransform(appRoot);
const adminActivity = await import("../admin-activity");
const { default: administration } = await import("./admin");
const { default: myWork } = await import("./page");
const { default: settings } = await import("./[id]/settings.page");
const settingsState = await import("./[id]/_components/edit/settings-state");
const { default: space } = await import("./[id]/page");
const { spacesService } = await import("../service");
const publicAddress = await import("../service/public-origin");
const { spacesPublicResources } = await import("../service/public-resources");
const grants = await import("../service/space-grants");
const mail = await import("../service/mail-integration");
const overview = await import("../service/overview");
const reach = await import("../service/reach");
const workspace = await import("./[id]/_components/workspace/workspace-state");
const first = "/app/spaces";
const second = first + "/Space1?item=Item01";
const failurePath = first + "/failed";
const fixture = spaceScreenProps(second);
const spies = [
  spyOn(settingsState, "loadSpaceSettingsContext").mockImplementation(async ({ settings }) =>
    ok({
      space: fixture.state.space,
      permission: "admin" as const,
      settings,
      accessEntries: [],
      apiKeys: [],
      wormholes: [],
      githubTokenConfigured: false,
      deletion: { open: 1, done: 0, tags: 0, templates: 0 },
    }),
  ),
  spyOn(reach, "readReachableSpaceIds").mockResolvedValue([]),
  spyOn(overview, "loadSpacesSidebar").mockResolvedValue(fixture.sidebar),
  spyOn(overview, "loadOverviewWork").mockResolvedValue(overviewWork),
  spyOn(spacesService.activity, "list").mockResolvedValue({ items: [], nextCursor: null }),
  spyOn(mail, "isMailInvitationIntegrationAvailable").mockResolvedValue(false),
  spyOn(publicAddress, "publicOrigin").mockResolvedValue("https://cloud.example.test"),
  spyOn(spacesPublicResources, "resolvePublicId").mockResolvedValue("22222222-2222-4222-8222-222222222222"),
  spyOn(grants, "loadSpaceGrants").mockImplementation(async () => ["read", "read"]),
  spyOn(workspace, "loadSpacesWorkspaceState").mockImplementation(async ({ href }) => ({
    ...spaceScreenProps(href).state,
    canWrite: false,
    snapshotAt: SPACE_NOW,
  })),
];
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "spaces",
      name: "Spaces",
      icon: "ti ti-layout-kanban",
      description: "Spaces",
      routes: ["/admin/spaces", "/app/spaces", "/api/spaces", "/public/spaces"],
      nav: { href: first, section: "primary" },
    },
    routes: new Hono<PageSwapEnvironment>()
      .use("*", async (c, next) => {
        const user = c.get("user");
        if (!user) throw new Error("Missing test user");
        c.set("actor", { kind: "user", user });
        c.set("credentialKind", "session");
        c.set("accessSubject", { type: "user", userId: user.id });
        await next();
      })
      .get("/admin/spaces", ...administration)
      .get(first + "/:id/settings", ...settings)
      .delete("/api/spaces/Space1", (c) => c.json({ ok: true }))
      .post("/api/spaces", (c) => c.json({ id: "Space1" }))
      .get("/api/spaces/Space1/items/Item01/detail", (c) => c.json(fixture.state.selectedItemDetail))
      .get("/api/spaces/Space1/wormholes", (c) => c.json([]))
      .get("/api/spaces/workspace/view", (c) => c.json({ kind: "list", currentView: "list", itemsResult: fixture.state.itemsResult }))
      .get(first, ...myWork)
      .get(first + "/:id", ...space),
    failurePath,
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  for (const spy of spies) spy.mockRestore();
  await app?.close();
});
const toSecond = `[data-nav-root] a.xp-t[href="${second}"]`;
pageSwapContract(
  "Spaces",
  () => app,
  {
    first,
    second,
    toSecond,
    toFirst: `[data-nav-root] a[href="${first}"]`,
    ready: async (page, path) => {
      await page
        .locator(path === second ? '[data-nav-root] [data-k2-part="Pane"][data-detail]' : toSecond)
        .first()
        .waitFor();
    },
    regions: ['[data-k2-part="Nav"]', '[data-k2-part="Pane"][data-detail]'],
  },
  failurePath,
);

test("creating a Space opens it in the current document and Back returns to My work", async () => {
  const page = await app.browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "en" });
  const errors = pageErrors(page);
  try {
    await page.goto(app.origin + first);
    await columnMounted(page);
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
    });
    await page.getByRole("button", { name: "New space" }).click();
    const dialog = page.getByRole("dialog", { name: "New space" });
    await dialog.getByRole("textbox", { name: "Name" }).fill("Night shift");
    await dialog.getByRole("button", { name: "Create" }).click();
    await page.waitForURL(app.origin + first + "/Space1");
    await page.locator('[data-k2-part="Tabs"][aria-label="Views"]').first().waitFor();
    expect(await dialog.count()).toBe(0);
    // an open dialog ends with its page
    await page.getByRole("button", { name: "New space" }).click();
    await dialog.waitFor();
    await page.goBack();
    await page.locator(toSecond).first().waitFor();
    await dialog.waitFor({ state: "detached" });
    expect(documents).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("after deletion My work replaces the deleted Space settings in the same document", async () => {
  const page = await app.browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "en" });
  const errors = pageErrors(page);
  try {
    await page.goto(app.origin + first + "/Space1/settings");
    await columnMounted(page);
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
    });
    const length = await page.evaluate(() => history.length);
    await page.locator("#danger").getByRole("button", { name: "Delete Space" }).click();
    const question = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await question.getByRole("button", { name: "Delete Space" }).click();
    await page.locator(toSecond).first().waitFor();
    expect(page.url()).toBe(app.origin + first);
    expect(await page.evaluate(() => history.length)).toBe(length);
    expect(documents).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const width of [1440, 390]) {
  test(`${width}: list and table keep the same view tabs and restore each entry's scroll position`, async () => {
    const page = await app.browser.newPage({ viewport: { width, height: 420 }, locale: "en" });
    const errors = pageErrors(page);
    try {
      await page.goto(app.origin + first + "/Space1?view=list&groupBy=none");
      await columnMounted(page);
      const tabs = page.locator('[data-k2-part="Tabs"][aria-label="Views"]').first();
      const held = await tabs.evaluateHandle((element) => element);
      const key = (view: string) => {
        const region = width === 390 ? "stack-" + view : view === "table" ? "table-rows" : "list";
        return `[data-scroll-preserve="spaces-${region}-Space1"]`;
      };
      const scroll = (view: string, y: number) =>
        page.locator(key(view)).evaluate((element, top) => {
          element.scrollTop = top;
          return element.scrollTop;
        }, y);
      const restored = (view: string, y: number) =>
        page.waitForFunction(
          ({ selector, top }) => document.querySelector(selector)?.scrollTop === top,
          { selector: key(view), top: y },
          { timeout: 4000 },
        );

      const table = tabs.locator('a[href*="view=table"]');
      await table.focus();
      expect(await scroll("list", 80)).toBe(80);
      await page.keyboard.press("Enter");
      await restored("table", 0);
      expect(await table.evaluate((link) => document.activeElement === link)).toBe(true);
      expect(await scroll("table", 40)).toBe(40);
      await page.goBack();
      await restored("list", 80);
      await page.goForward();
      await restored("table", 40);
      expect(await held.evaluate((element) => element.isConnected)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
}

test("the hydrated administration table continues a filtered Space list and preserves its detail URL", async () => {
  const makeRows = (start: number, length: number) =>
    Array.from({ length }, (_, i) => ({
      id: "sp" + String(i + start).padStart(4, "0"),
      name: "Workshop " + (i + start),
      color: "#99aabb",
      description: null,
      permissionCount: 0,
      openItems: 0,
      changes: 0,
      lastChangeAt: null,
      access: [],
    }));
  const read = spyOn(adminActivity, "readAdminActivity").mockResolvedValue({ page: 1, total: 121, hasMore: true, items: makeRows(0, 100) });
  const summary = spyOn(spacesService.space.admin, "summary").mockResolvedValue({
    total: 121,
    orphaned: 121,
    active: 0,
    totalPermissions: 0,
  });
  const page = await app.browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "en" });
  const errors = pageErrors(page);
  try {
    const queries: string[] = [];
    await page.route("**/api/spaces/admin/activity?*", (route) => {
      const params = new URL(route.request().url()).searchParams;
      queries.push([params.get("page"), params.get("view"), params.get("search")].join("/"));
      return route.fulfill({ json: { page: 2, total: 121, hasMore: false, items: makeRows(99, 22) } });
    });
    await page.goto(app.origin + "/admin/spaces?view=noaccess&search=Workshop");
    // The server's rows already scroll and carry indices, so only the mounted island says that its own table stands.
    await columnMounted(page);
    const rows = page.locator("tbody tr[data-virtual-index]:has(a)");
    await rows.first().waitFor();
    /** Scrolls the surface that holds the table and says how high it is. The table stays; its rows change while it scrolls. */
    const bottom = () =>
      page.getByRole("table").evaluate((table) => {
        let el = table.parentElement;
        while (el && !(el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY.match(/auto|scroll/))) el = el.parentElement;
        if (!el) throw new Error("The table has no scroller.");
        el.scrollTop = el.scrollHeight;
        return el.scrollHeight;
      });
    expect(await rows.count()).toBeLessThan(80);
    expect(queries).toEqual([]);
    const last = rows.filter({ hasText: "Workshop 120" });
    // Measured rows move the end, so the list is scrolled until page two extends it; then its last row is in reach.
    expect(await bottom()).toBeGreaterThan(4000);
    for (let step = 0; step < 50 && (await page.getByRole("table").getAttribute("aria-rowcount")) !== "122"; step++) {
      await bottom();
      await page.waitForTimeout(100);
    }
    await bottom();
    await last.waitFor();
    expect(await last.locator("a").getAttribute("href")).toBe("/admin/spaces?view=noaccess&search=Workshop&page=2&open=sp0120");
    expect(await last.getAttribute("aria-rowindex")).toBe("122");
    expect(queries).toEqual(["2/noaccess/Workshop"]);
    await page.route("**/api/spaces/admin/activity?*", (route) => route.fulfill({ status: 403, json: {} }));
    // Reload restores the previous window by requesting page two again. A refusal clears the whole view.
    await page.reload();
    await page.getByText("You no longer have access to Spaces administration.").waitFor();
    expect(await rows.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    summary.mockRestore();
    read.mockRestore();
    await page.close();
  }
});
