import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { Hono } from "hono";
import {
  installSsrTransform,
  type Page,
  type PageSwapApp,
  type PageSwapEnvironment,
  pageSwapContract,
  startPageSwapApp,
} from "../../../../scripts/fixtures/page-swap-app";
import type { DirectoryResult, FileEntry } from "../contracts";

// Files swaps between its folders (`pageSwap: ["/app/filesv2"]`), so an upload keeps running while the person moves
// on. The folder pages run on the real page route; the service answers from a small storage ("werkstatt").

setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../..");
installSsrTransform(appRoot);
const { default: frontend } = await import("./index");
const { filesService } = await import("../service");
const { bases } = await import("./start/files-start.fixture");
const failurePath = "/app/filesv2/page-swap-failure";

const werkstatt = bases.find((base) => base.id === "werkstatt")!;
const entry = (path: string, directory = false): FileEntry => ({
  name: path.split("/").at(-1)!,
  path,
  directory,
  size: directory ? 0 : 120_000,
  modified: "2026-12-01T10:00:00Z",
});
/** The storage: two folders at the top, a folder and a file in "Projekte", a file in "Projekte/Bad". */
const tree: Record<string, FileEntry[]> = {
  "": [entry("Lager", true), entry("Projekte", true)],
  Projekte: [entry("Projekte/Bad", true), entry("Projekte/Angebot 2026-118.pdf")],
  "Projekte/Bad": [entry("Projekte/Bad/Fliesen Wand.jpg")],
  Lager: [entry("Lager/Bestand.xlsx")],
};
/** The file each folder page shows, so a test knows the page arrived. */
const shows: Record<string, string> = {
  "": "Projekte",
  Projekte: "Angebot 2026-118.pdf",
  "Projekte/Bad": "Fliesen Wand.jpg",
  Lager: "Bestand.xlsx",
};
const list = (input: { path?: string; type?: string }): DirectoryResult => {
  const items = (tree[input.path ?? ""] ?? []).filter((item) => input.type !== "directories" || item.directory);
  return { base: werkstatt, path: input.path ?? "", items, next: null, readme: null, actions: { create: true } };
};
const spies = [
  spyOn(filesService, "bases").mockResolvedValue({ items: bases, issues: [], editor: null }),
  spyOn(filesService, "listMany").mockImplementation(async (_call, inputs) => Promise.allSettled(inputs.map(async (input) => list(input)))),
  spyOn(filesService, "activity").mockResolvedValue({
    items: [],
    next: null,
    visibleCount: 0,
    batches: [],
    exhausted: true,
    scanLimitReached: false,
    searchLimitReached: false,
  }),
  spyOn(filesService, "activeShareCount").mockResolvedValue(0),
  // a file of the address opens beside its folder: its entry, and no versions (the storage keeps none)
  spyOn(filesService, "entry").mockImplementation(async (_call, input) => {
    const found = Object.values(tree)
      .flat()
      .find((item) => item.path === input.path);
    if (!found) throw new Error(`no entry ${input.path}`);
    return { base: werkstatt, entry: found, favorite: false };
  }),
  spyOn(filesService, "versions").mockResolvedValue([]),
  spyOn(filesService, "storagePeople").mockResolvedValue(null),
];
let app: PageSwapApp;

beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "filesv2",
      name: "Files",
      icon: "ti ti-folder",
      description: "Files",
      routes: ["/app/filesv2"],
      nav: { href: "/app/filesv2", section: "primary" },
    },
    routes: new Hono<PageSwapEnvironment>().route("/", frontend),
    failurePath,
  });
}, 180_000);
afterAll(async () => {
  for (const spy of spies) spy.mockRestore();
  await app?.close();
});

/** A folder's address as its row links it (the list's address keeps the slashes of a path). */
const folder = (path: string) =>
  `/app/filesv2?${new URLSearchParams({ base: "werkstatt", ...(path ? { path } : {}) })}`.replaceAll("%2F", "/");
const ready = async (page: Page, address: string) => {
  const path = new URL(address, "http://files.test").searchParams.get("path") ?? "";
  await page
    .locator("[data-nav-root] main")
    .getByText(shows[path] ?? "", { exact: true })
    .first()
    .waitFor();
};
/** Waits until every island of the column mounted (the framework's island registry, as the contract reads it). */
const mounted = (page: Page) =>
  page.waitForFunction(() => {
    const registry = (globalThis as Record<symbol, { mounted?: WeakMap<Element, unknown> } | undefined>)[Symbol.for("@k2b/ssr/islands")];
    return [...document.querySelectorAll("[data-nav-root] solid-island")].every((wrapper) => registry?.mounted?.has(wrapper));
  });

pageSwapContract(
  "Files",
  () => app,
  {
    first: folder("Projekte"),
    second: folder("Projekte/Bad"),
    // the folder's row, and the way back in the sidebar's tree
    toSecond: `[data-nav-root] a[href="${folder("Projekte/Bad")}"]`,
    toFirst: `[data-nav-root] a[href="${folder("Projekte")}"]`,
    ready,
    // down a folder, across the sidebar's tree to another one, and back
    tour: [folder("Projekte"), folder("Projekte/Bad"), folder("Lager")],
    regions: ['[data-k2-part="Nav"]', '[data-k2-part="Bar"]', '[data-k2-part="Table"]'],
  },
  failurePath,
);

test("a file's link opens it beside its folder in a swap, and Back closes it again without a document load", async () => {
  const page = await app.browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.context().addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    await page.goto(`${app.origin}${folder("Projekte")}`);
    await ready(page, folder("Projekte"));
    // the folder's island owns its links once it is mounted
    await mounted(page);
    app.fallbacks.length = 0;
    let navigated = false;
    page.on("request", (request) => {
      if (request.isNavigationRequest()) navigated = true;
    });
    const loaded = page.waitForURL((url) => url.searchParams.get("file") === "Projekte/Angebot 2026-118.pdf");
    await page.locator("[data-nav-root] main a.k2-row-open").filter({ hasText: "Angebot 2026-118.pdf" }).click();
    await loaded;
    // the file's detail stands beside the list, whose row of the file is the current one
    await page.locator("[data-nav-root] main").getByRole("button", { name: "Download" }).first().waitFor();
    await page.locator("[data-nav-root] main tr[aria-current]", { hasText: "Angebot 2026-118.pdf" }).waitFor();
    await page.goBack();
    await page.waitForURL((url) => !url.searchParams.has("file"));
    await page.locator("[data-nav-root] main tr[aria-current]").waitFor({ state: "detached" });
    expect(navigated).toBe(false);
    expect(app.fallbacks).toEqual([]);
  } finally {
    await page.close();
  }
});

test("an upload keeps running while the person moves to another folder, and the next folder's tray shows it", async () => {
  const page = await app.browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.context().addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    // the upload: a session Filegate already holds whole (no bytes move), whose commit waits until the test lets it go
    let release = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    const listed: string[] = [];
    await page.route("**/api/filesv2/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/uploads")) {
        const body = JSON.parse(route.request().postData() ?? "{}") as { path: string; size: number };
        return route.fulfill({
          json: { id: "u0", path: body.path, size: body.size, chunkSize: 8_388_608, state: "committed", expires: "2099-01-01T00:00:00Z" },
        });
      }
      if (url.pathname.endsWith("/uploads/u0/commit")) {
        await held;
        return route.fulfill({
          json: { base: { id: "werkstatt" }, entry: { ...entry("Projekte/Plan.pdf"), size: 1 } },
        });
      }
      if (url.pathname.endsWith("/entries")) {
        listed.push(url.searchParams.get("path") ?? "");
        return route.fulfill({ json: list({ path: url.searchParams.get("path") ?? "", type: url.searchParams.get("type") ?? undefined }) });
      }
      return route.fulfill({ status: 404, json: { code: "not_found", message: "not here" } });
    });
    await page.goto(`${app.origin}${folder("Projekte")}`);
    await ready(page, folder("Projekte"));
    await mounted(page);
    await page.evaluate(() => Object.assign(window, { swapMark: "kept" }));
    const choosing = page.waitForEvent("filechooser");
    await page.locator("body").press("u");
    await (await choosing).setFiles({ name: "Plan.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") });
    const tray = page.locator('[data-k2-part="ProgressTray"]').filter({ visible: true });
    await tray.locator('.k2-tray-row[data-state="running"]').filter({ hasText: "Plan.pdf" }).waitFor();

    // to the folder below: the page swaps, the upload runs on, and this folder's tray shows it
    await page
      .locator(`[data-nav-root] a[href="${folder("Projekte/Bad")}"]`)
      .first()
      .click();
    await ready(page, folder("Projekte/Bad"));
    await mounted(page);
    expect(await page.evaluate(() => (window as unknown as { swapMark?: string }).swapMark)).toBe("kept");
    await tray.locator('.k2-tray-row[data-state="running"]').filter({ hasText: "Plan.pdf" }).waitFor();

    // it lands in "Projekte": the tray says it is through, and the folder shown now does not load its list again
    listed.length = 0;
    release();
    await tray.locator('.k2-tray-row[data-state="running"]').waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    expect(listed.filter((path) => path === "Projekte/Bad")).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { swapMark?: string }).swapMark)).toBe("kept");
  } finally {
    await page.close();
  }
}, 60_000);
