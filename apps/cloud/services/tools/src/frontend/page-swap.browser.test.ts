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
} from "../../../../../../scripts/fixtures/page-swap-app";

setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../..");
// Page modules render island wrappers with the ids the harness builds.
installSsrTransform(appRoot);
const { createToolsPageRoutes } = await import("./index");
const { app: tools } = await import("../config");
// The speed test page reads its server from the app's settings; the harness has no database.
const settings = spyOn(tools.settings, "get").mockImplementation((async (key: string) =>
  key === "tools.speedtest_enabled" ? true : "https://speed.example.test") as typeof tools.settings.get);
const failurePath = "/tools/page-swap-failure";
let app: PageSwapApp;

beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "tools",
      name: "Tools",
      icon: "ti ti-tools",
      description: "Tools",
      routes: ["/tools", "/public/tools"],
      nav: { href: "/tools", section: "more" },
    },
    routes: new Hono<PageSwapEnvironment>().route("/tools", createToolsPageRoutes()),
    failurePath,
  });
}, 180_000);
afterAll(async () => {
  settings.mockRestore();
  await app?.close();
});

const ready = async (page: Page, path: string) => {
  const url = new URL(path, "http://tools.test");
  if (url.pathname === "/tools") {
    await page.getByRole("searchbox").waitFor();
    // Back must bring the search the URL names, not an empty one.
    await page.waitForFunction(
      (query) => document.querySelector<HTMLInputElement>("[data-nav-root] input[type=search]")?.value === query,
      url.searchParams.get("q") ?? "",
    );
  } else await page.locator(`[data-nav-root] a[aria-current="page"][href="${url.pathname}"]`).first().waitFor({ state: "attached" });
};

pageSwapContract(
  "Tools",
  () => app,
  {
    first: "/tools",
    second: "/tools/hash",
    toSecond: '[data-nav-root] a[href="/tools/hash"]',
    toFirst: '[data-nav-root] a[href="/tools"]',
    ready,
    withState: "/tools?q=hash",
    // The tools that hold listeners, intervals, workers, sockets and object URLs while they show.
    tour: ["/tools", "/tools/speedtest", "/tools/image", "/tools/webhooks", "/tools/image-converter", "/tools/markdown-pdf", "/tools/hash"],
    // the v2 parts of the checksum page: sidebar, head, the result's section and facts (the v1 header is gone)
    regions: ['[data-k2-part="Nav"]', '[data-k2-part="Bar"]', '[data-k2-part="Section"]', '[data-k2-part="Facts"]'],
  },
  failurePath,
);

// #4762: the photo editor keeps open photos only in the page. A click on another tool swaps the page (pageSwap) and
// must ask first, as a reload does; cancel keeps the photo where it was.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQaPgPAAIzAZDtHsO2AAAAAElFTkSuQmCC", "base64");
test("an open photo asks before a click on another tool swaps the page away, and cancel keeps it (#4762)", async () => {
  const page = await app.browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${app.origin}/tools/image`);
    await ready(page, "/tools/image");
    await page.waitForLoadState("networkidle");
    const chooser = page.waitForEvent("filechooser");
    await page
      .getByRole("button", { name: /^(Add images|Bilder hinzufügen)$/ })
      .filter({ visible: true })
      .first()
      .click();
    await (await chooser).setFiles({ name: "photo.png", mimeType: "image/png", buffer: png });
    const opened = page.getByRole("button", { name: /^(Open photo\.png|photo\.png öffnen)$/ });
    await opened.waitFor();
    await page.locator('[data-nav-root] a[href="/tools/hash"]').first().click();
    const question = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await question.first().waitFor({ timeout: 5_000 });
    await question
      .first()
      .getByRole("button", { name: /^(Cancel|Abbrechen)$/ })
      .click();
    await question.first().waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toBe("/tools/image");
    expect(await opened.count()).toBe(1);
    // leaving on purpose goes where the click wanted
    await page.locator('[data-nav-root] a[href="/tools/hash"]').first().click();
    await question
      .first()
      .getByRole("button", { name: /^(Leave|Verlassen)$/ })
      .click();
    await page.waitForURL((url) => url.pathname === "/tools/hash");
  } finally {
    await page.close();
  }
}, 60_000);
