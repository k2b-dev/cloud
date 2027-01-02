import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { Hono } from "hono";
import { pageErrors } from "../../../../../../packages/ui/test/browser";
import { filtersStay } from "../../../../../../scripts/fixtures/filters-stay";
import {
  columnMounted,
  type PageSwapApp,
  type PageSwapEnvironment,
  pageSwapContract,
  startPageSwapApp,
} from "../../../../../../scripts/fixtures/page-swap-app";
import { NOTES_NOW, sampleNotes } from "./[id]/notes/notes-list.fixture";
import { notesHref, notesQuery, notesViews } from "./[id]/notes/query";

setDefaultTimeout(120_000);
const appRoot = resolve(import.meta.dir, "../..");

import "./[id]/_components/detail/ssr-test-plugin";

const { default: notes } = await import("./[id]/notes/page");
const { default: attachments } = await import("./[id]/attachments/page");
const { notebooksService: service } = await import("../service");
const cloud = await import("@k2b/cloud/services");
const { mockNoteTree } = await import("./[id]/page-tree.test-fixture");
const failurePath = "/app/notebooks/failure";
const first = "/app/notebooks/book01/notes?mode=write";
const second = "/app/notebooks/book01/attachments?mode=write";
const spies: { mockRestore: () => void }[] = [];
let app: PageSwapApp;

beforeAll(async () => {
  const notebook = {
    id: "22222222-2222-4222-8222-222222222222",
    shortId: "book01",
    name: "Handbook",
    description: null,
    icon: null,
    homepageNoteId: null,
    homepageNoteShortId: null,
    defaultPresentationMode: "write" as const,
    noteDeletePermission: "write" as const,
    defaultNoteTitleTemplate: "Note",
    createdBy: "11111111-1111-4111-8111-111111111111",
    createdAt: NOTES_NOW,
    updatedAt: NOTES_NOW,
  };
  spies.push(
    spyOn(cloud, "get").mockResolvedValue("/"),
    spyOn(service.notebook, "getByShortId").mockResolvedValue(notebook),
    spyOn(service.notebook, "get").mockResolvedValue(notebook),
    spyOn(service.notebook.permission, "get").mockResolvedValue("write"),
    spyOn(service.workspaceEvents, "latestCursor").mockResolvedValue("1-0"),
    ...mockNoteTree([]),
    spyOn(service.attachment, "count").mockResolvedValue(1),
    spyOn(service.note.favorites, "listIds").mockResolvedValue([]),
    spyOn(service.tag, "listForNotebook").mockResolvedValue([]),
    spyOn(service.pageTemplate, "list").mockResolvedValue({ ok: true, data: [] }),
    spyOn(service.calloutLook, "list").mockResolvedValue({ ok: true, data: [] }),
    spyOn(service.pages, "list").mockImplementation(async ({ favorite }) =>
      favorite ? { items: [], total: 0 } : { items: sampleNotes(50), total: 150 },
    ),
    spyOn(service.figures, "attachments").mockResolvedValue({ count: 1, bytes: 1024, added: 1, days: Array(30).fill(0) }),
    spyOn(service.attachment, "listPaginated").mockResolvedValue({
      items: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          shortId: "Att001",
          kind: "file",
          filename: "Plan.pdf",
          notebookId: notebook.id,
          mimeType: "application/pdf",
          sizeBytes: 1024,
          createdBy: null,
          createdAt: NOTES_NOW,
          source: { id: "N00000", title: "Tourenplanung KW 48" },
        },
      ],
      page: 1,
      perPage: 200,
      total: 1,
      hasNext: false,
    }),
  );
  const routes = new Hono<PageSwapEnvironment>();
  routes.use("*", async (c, next) => {
    const user = c.get("user")!;
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    await next();
  });
  routes.get("/api/notebooks/:id/note-list", (c) => {
    const page = Number(c.req.query("page"));
    return c.json({
      page,
      items: sampleNotes(150)
        .slice((page - 1) * 50, page * 50)
        .map(({ shortId, ...note }) => ({ ...note, id: shortId })),
      hasMore: page < 3,
    });
  });
  routes.get("/app/notebooks/:id/notes", ...notes);
  routes.get("/app/notebooks/:id/attachments", ...attachments);
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src/frontend")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "notebooks",
      name: "Notebooks",
      icon: "ti ti-note",
      description: "Notebooks",
      routes: ["/app/notebooks"],
      nav: { href: "/app/notebooks", section: "primary" },
    },
    routes,
    failurePath,
    // These pages need an open workspace socket for the disposal checks. Serve it on
    // the same listener so island modules never pass through a second HTTP server.
    livePath: "/api/notebooks/ws",
  });
}, 180000);

afterAll(async () => {
  await app?.close();
  for (const spy of spies) spy.mockRestore();
});

test("notes and attachments keep the document and restore the scrolled table on Back", async () => {
  const context = await app.browser.newContext({
    viewport: { width: 1440, height: 450 },
    timezoneId: "UTC",
    locale: "en",
    reducedMotion: "reduce",
  });
  try {
    await context.addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = pageErrors(page);
    const panes: string[] = [];
    page.on("request", (request) => {
      if (request.headers()["x-notebook-listing"] === "1") panes.push(request.url());
    });
    await page.goto(app.origin + first);
    await page.locator(".nb-tbl").waitFor();
    await page.locator("[data-nav-announcer]").waitFor({ state: "attached" });
    await page.evaluate(() => (document.documentElement.dataset.kept = "yes"));
    await columnMounted(page);
    expect(panes).toEqual([]);
    const sidebar = page.locator(".notebook-sidebar-frame");
    await sidebar.evaluate((element) => element.setAttribute("data-kept", "yes"));
    const list = page.locator(".k2-pane > .k2-scroll:has(.nb-notes)");
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.waitForFunction(() => document.querySelector(".k2-pane > .k2-scroll:has(.nb-notes)")!.scrollHeight > 4000);
    await list.evaluate((element) => {
      element.scrollTop = 3400;
    });
    expect(await list.evaluate((element) => element.scrollTop)).toBe(3400);
    const deepRow = list.locator('[data-virtual-index="80"] .nb-t');
    await deepRow.waitFor();
    const position = await deepRow.boundingBox();
    expect(position).not.toBeNull();
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
    });
    await page.locator(`[data-nav-root] a[href="${second}"]:visible`).first().click();
    await page.locator(".nb-file").getByText("Plan.pdf").waitFor();
    expect(await sidebar.getAttribute("data-kept")).toBe("yes");
    expect(await sidebar.locator('a[aria-current="page"]').getAttribute("href")).toBe(second);
    expect(await page.title()).toContain("Attachments");
    expect(await page.locator("main h1:focus").textContent()).toBe("Attachments");
    await page.goBack();
    await page.locator(".nb-tbl").waitFor();
    expect(page.url()).toBe(app.origin + first);
    await page.waitForFunction(() => document.querySelector(".k2-pane > .k2-scroll:has(.nb-notes)")?.scrollTop === 3400);
    await deepRow.waitFor();
    expect(await deepRow.boundingBox()).toEqual(position);
    expect(await sidebar.getAttribute("data-kept")).toBe("yes");
    expect(await sidebar.locator('a[aria-current="page"]').getAttribute("href")).toBe(first);
    expect(await page.title()).toContain("Handbook");
    await page.goForward();
    await page.locator(".nb-file").waitFor();
    expect(await sidebar.getAttribute("data-kept")).toBe("yes");
    await page.locator(`[data-nav-root] a[href="${first}"]:visible`).first().click();
    await page.locator(".nb-tbl").waitFor();
    await columnMounted(page);
    expect(panes).toEqual([second, first, second, first].map((path) => app.origin + path));
    // A real wheel movement takes over from the virtualizer while it is still settling the restored rows.
    await page.waitForFunction(() => document.querySelector(".k2-pane > .k2-scroll:has(.nb-notes)")?.scrollTop === 3400);
    await list.hover();
    // Engines apply different distances for one wheel event. Back must restore the distance actually travelled.
    await list.evaluate((area) => {
      area.addEventListener(
        "wheel",
        () => {
          area.addEventListener("scrollend", () => area.setAttribute("data-moved", String(area.scrollTop)), { once: true });
        },
        { once: true },
      );
    });
    await page.mouse.wheel(0, -150);
    await page.waitForSelector(".k2-scroll:has(.nb-notes)[data-moved]");
    const moved = Number(await list.getAttribute("data-moved"));
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThan(3400);
    await page.locator('.nb-tbl th a[href*="sort=title.asc"]').click();
    await page.locator('.nb-tbl th[aria-sort="ascending"]').waitFor();
    expect(await list.evaluate((element) => element.scrollTop)).toBe(0);
    await page.goBack();
    await page.waitForFunction((top) => document.querySelector(".k2-pane > .k2-scroll:has(.nb-notes)")?.scrollTop === top, moved);
    await columnMounted(page);
    expect(await list.evaluate((area) => area.scrollTop)).toBe(moved);
    expect(await page.locator("html").getAttribute("data-kept")).toBe("yes");
    expect(documents).toEqual([]);
    expect(app.fallbacks).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60000);

test("the phone menu keeps the open notebook, including its workspace socket, and Back restores the filtered files", async () => {
  const context = await app.browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "en",
    timezoneId: "UTC",
    reducedMotion: "reduce",
    isMobile: true,
    hasTouch: true,
  });
  try {
    await context.addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = pageErrors(page);
    const filtered = second + "&search=Plan&type=pdf";
    const sockets: string[] = [];
    page.on("websocket", (socket) => sockets.push(new URL(socket.url()).pathname));
    const socket = page.waitForEvent("websocket", (socket) => socket.url().includes("/api/notebooks/ws"));
    await page.goto(app.origin + filtered);
    await socket;
    await columnMounted(page);
    const visits: string[] = [];
    page.on("request", (request) => {
      if (request.headers()["x-notebook-listing"] === "1") visits.push(request.url());
    });
    // This page has a parent. The phone bar shows the way up beside the app menu.
    await page.locator(".layout-header .cloud-launchpad-news button").click();
    await page.locator(`dialog a[href="${first}"]`).click();
    await page.locator(".nb-tbl").waitFor();
    await page.goBack();
    await page.locator(".nb-file").getByText("Plan.pdf").waitFor();
    expect(page.url()).toBe(app.origin + filtered);
    expect(await page.locator('input[name="search"]').first().inputValue()).toBe("Plan");
    expect(visits).toEqual([app.origin + first, app.origin + filtered]);
    expect(sockets.filter((path) => path === "/api/notebooks/ws")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60000);

test("a failed request leaves the table in place and retry opens files just once", async () => {
  const page = await app.browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
    locale: "en",
    reducedMotion: "reduce",
  });
  try {
    page.setDefaultTimeout(10000);
    await page.context().addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    await page.goto(app.origin + first);
    await columnMounted(page);
    await page.route(app.origin + second, (route) => route.fulfill({ status: 503, body: "Unavailable" }), { times: 1 });
    await page.locator(`[data-nav-root] a[href="${second}"]:visible`).first().click();
    await page.locator('[data-k2-part="Toast"]').getByText("Could not load the list.").waitFor();
    expect(page.url()).toBe(app.origin + first);
    await page.locator(".nb-tbl").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Retry|Try again/ }).click();
    await page.locator(".nb-file").getByText("Plan.pdf").waitFor();
    expect(page.url()).toBe(app.origin + second);
    await page.getByRole("button", { name: "Plan.pdf", exact: true }).click();
    const preview = page.getByRole("dialog");
    await preview.waitFor();
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    await page.goBack();
    await page.locator(".nb-tbl").waitFor();
    expect(page.url()).toBe(app.origin + first);
  } finally {
    await page.context().close();
  }
}, 60000);

test("when Back fails, the address stays with the visible files and retry restores the entry", async () => {
  const page = await app.browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
    locale: "en",
    reducedMotion: "reduce",
  });
  try {
    page.setDefaultTimeout(10000);
    await page.context().addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    await page.goto(app.origin + first);
    await columnMounted(page);
    await page.locator(`[data-nav-root] a[href="${second}"]:visible`).first().click();
    await page.locator(".nb-file").waitFor();
    await page.route(app.origin + first, (route) => route.fulfill({ status: 503, body: "Unavailable" }), { times: 1 });
    await page.goBack();
    await page.locator('[data-k2-part="Toast"]').getByText("Could not load the list.").waitFor();
    expect(page.url()).toBe(app.origin + second);
    await page.locator(".nb-file").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /Retry|Try again/ }).click();
    await page.locator(".nb-tbl").waitFor();
    expect(page.url()).toBe(app.origin + first);
    await page.goForward();
    await page.locator(".nb-file").waitFor();
    expect(page.url()).toBe(app.origin + second);
  } finally {
    await page.context().close();
  }
}, 60000);

test("a pane for a different user requires a fresh document", async () => {
  const page = await app.browser.newPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
    locale: "en",
    reducedMotion: "reduce",
  });
  try {
    page.setDefaultTimeout(10000);
    await page.context().addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    await page.goto(app.origin + first);
    await columnMounted(page);
    await page.evaluate(() => (document.documentElement.dataset.kept = "yes"));
    const visits: string[] = [];
    await page.route(app.origin + second, async (route) => {
      if (route.request().isNavigationRequest()) {
        visits.push("document");
        return route.continue();
      }
      const response = await route.fetch();
      visits.push(route.request().headers()["x-notebook-listing"] === "1" ? "pane" : "page");
      await route.fulfill({ json: { ...(await response.json()), userId: "another-user" } });
    });
    await page.locator(`[data-nav-root] a[href="${second}"]:visible`).first().click();
    await page.locator(".nb-file").getByText("Plan.pdf").waitFor();
    expect(visits).toEqual(["pane", "document"]);
    expect(await page.locator("html").getAttribute("data-kept")).toBeNull();
  } finally {
    await page.context().close();
  }
}, 60000);

test("sorting while attachments load supersedes the older request and preserves Back", async () => {
  const context = await app.browser.newContext({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
    locale: "en",
    reducedMotion: "reduce",
  });
  const gate = Promise.withResolvers<void>();
  try {
    await context.addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(app.origin + first);
    await page.locator("[data-nav-announcer]").waitFor({ state: "attached" });
    await page.evaluate(() => (document.documentElement.dataset.kept = "yes"));
    const pending = Promise.withResolvers<void>();
    await page.route(app.origin + second, async (route) => {
      pending.resolve();
      await gate.promise;
      await route.continue();
    });
    await page.locator(`[data-nav-root] a[href="${second}"]:visible`).first().click();
    await pending.promise;
    await page.locator('.nb-tbl th a[href*="sort=title.asc"]').click();
    await page.locator('.nb-tbl th[aria-sort="ascending"]').waitFor();
    gate.resolve();
    await page.goBack();
    await page.locator('.nb-tbl th[aria-sort="descending"]').waitFor();
    expect(page.url()).toBe(app.origin + first);
    expect(await page.locator("html").getAttribute("data-kept")).toBe("yes");
    expect(app.fallbacks).toEqual([]);
  } finally {
    gate.resolve();
    await context.close();
  }
}, 60000);

// Both tabs remain visible on phones, where the notebook sidebar lives in a sheet.
const query = notesQuery("en", []);
const favorites = notesHref("book01", query, notesViews(query).favorites, 1, "write");
pageSwapContract(
  "Notebooks",
  () => app,
  {
    first,
    second: favorites,
    toFirst: `[data-nav-root] a[href="${first}"]`,
    toSecond: `[data-nav-root] a[href="${favorites}"]`,
    withState: first + "&sort=title.asc",
    async ready(page, path) {
      if (path === second) await page.locator(".nb-file").getByText("Plan.pdf").waitFor();
      else if (path === favorites) await page.locator('[data-nav-root] [data-k2-part="Empty"]').first().waitFor();
      else
        await page
          .locator(path === first ? ".nb-tbl .nb-row" : '.nb-tbl th[aria-sort="ascending"]')
          .first()
          .waitFor();
    },
    regions: ['[data-k2-part="Tabs"]', '[data-k2-part="Empty"]'],
    tour: [first, second],
  },
  failurePath,
);

test("search supersedes a pending page change and replaces the notes entry", async () => {
  const previousFallbacks = app.fallbacks.length;
  const context = await app.browser.newContext({
    viewport: { width: 1440, height: 900 },
    timezoneId: "UTC",
    locale: "en",
    reducedMotion: "reduce",
  });
  const gate = Promise.withResolvers<void>();
  try {
    await context.addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    const page = await context.newPage();
    const errors = pageErrors(page);
    page.setDefaultTimeout(10000);
    await page.goto(app.origin + first);
    await columnMounted(page);
    await page.locator("[data-nav-announcer]").waitFor({ state: "attached" });
    await page.evaluate(() => (document.documentElement.dataset.kept = "yes"));
    const pending = Promise.withResolvers<void>();
    await page.route(app.origin + second, async (route) => {
      pending.resolve();
      await gate.promise;
      await route.continue();
    });
    await page.locator(`[data-nav-root] a[href="${second}"]:visible`).first().click();
    await pending.promise;
    const historyLength = await page.evaluate(() => history.length);
    const search = page.locator('.k2-fbar input[type="search"]');
    await search.fill("Tourenplanung");
    await search.press("Enter");
    await page.waitForURL((url) => url.searchParams.get("q") === "Tourenplanung");
    expect(await page.evaluate(() => history.length)).toBe(historyLength);
    gate.resolve();
    await page.locator(`[data-nav-root] a[href="${second}"]:visible`).first().click();
    await page.getByText("Plan.pdf", { exact: true }).waitFor();
    await page.goBack();
    await page.locator(".nb-tbl").waitFor();
    expect(new URL(page.url()).searchParams.get("q")).toBe("Tourenplanung");
    expect(await search.inputValue()).toBe("Tourenplanung");
    expect(await page.locator("html").getAttribute("data-kept")).toBe("yes");
    expect(app.fallbacks).toHaveLength(previousFallbacks);
    expect(errors).toEqual([]);
  } finally {
    gate.resolve();
    await context.close();
  }
}, 60000);

filtersStay(() => app, {
  Notes: { address: `${first}&page=2`, field: "Favorite", option: "favorites only", goes: "text=Earlier rows", empty: true },
});
