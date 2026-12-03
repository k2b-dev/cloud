import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import { launchBrowser, pageErrors, settled } from "../../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";

// "Zuletzt", the start of Files, as the server sends it: the real `Layout ui="v2"` with the Cloud shell around the
// page (cloud-dev/files-v2-mockup v4, image 14). Every state keeps the v2 layout rules at 1440 and 390 px; the tree of
// the sidebar opens with the page's island running. With CLOUD_FILES_START_SHOTS set to a folder, the pictures stay there.
const shots = process.env.CLOUD_FILES_START_SHOTS;
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../../.."), componentRoots: [] });

const { defineApp } = await import("@k2b/cloud");
const { Layout } = await import("@k2b/cloud/ssr");
const { default: FilesStart } = await import("./FilesStart.island");
const fixtures = await import("./files-start.fixture");
const settings = await import("@k2b/cloud/server/middleware/settings");
const consent = await import("@k2b/cloud/ssr/panel-consent");
const spies = [
  stubRailSnapshot(),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
];

const app = defineApp({
  id: "filesv2",
  name: "Dateien",
  icon: "ti ti-folders",
  description: "Files start fixture",
  baseUrl: "http://filesv2:3000",
  routes: ["/app/filesv2"],
});
const person = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "mira.sommer",
  roles: ["user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Mira",
  sn: "Sommer",
  displayName: "Mira Sommer",
  mail: "mira@example.org",
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};
type Env = { Variables: { runtime: { apps: unknown[] }; user: typeof person } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...app.meta, nav: { href: "/app/filesv2", section: "primary" } }] });
    c.set("user", person);
    await next();
  })
  .get(
    "/app/filesv2",
    ...app.ssr<Env>(
      (c) => () =>
        createComponent(Layout, {
          c,
          ui: "v2",
          fullWidth: true,
          fullPage: true,
          title: [{ title: "Dateien" }],
          get children() {
            const state = fixtures.startStates[c.req.query("state") ?? "zuletzt"] ?? fixtures.startStates.zuletzt!;
            return createComponent(FilesStart, state());
          },
        }),
    ),
  );

const uiDist = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css")));
let browser: Browser;
let css: string;
let fonts: string;
let harness: Map<string, ArrayBuffer>;
beforeAll(async () => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../cloud/", import.meta.url).pathname))).default;
  const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../../styles.css")], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  css =
    (await build.outputs[0]!.text()) +
    (await Bun.file(resolve(import.meta.dir, "../../../../ui/src/v2/v2.css")).text()) +
    (await Bun.file(resolve(import.meta.dir, "../../styles/start.port.css")).text());
  fonts =
    (await Bun.file(resolve(uiDist, "onest.css")).text()).replaceAll("./fonts/", "https://files.test/fonts/") +
    (await Bun.file(resolve(uiDist, "tabler.css")).text()).replace(/\.\/(tabler-icons-[\w-]+\.woff2)(\?[^)]*)?/, "https://files.test/$1");
  // the island in the browser, for the tree that loads its folders when a storage opens
  const ui = resolve(import.meta.dir, "../../../../ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "FilesStart.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    splitting: true,
    naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
    plugins: [
      {
        name: "files-start-harness",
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
  if (!built.success) throw new AggregateError(built.logs, "Files start harness build failed");
  harness = new Map(await Promise.all(built.outputs.map(async (asset) => [basename(asset.path), await asset.arrayBuffer()] as const)));
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  for (const spy of spies) spy.mockRestore();
});

const open = async (state: string, width: number, height: number) => {
  const response = await server.request(`/app/filesv2?state=${state}`, { headers: { "accept-language": "de" } });
  expect(response.status).toBe(200);
  const html = await new HTMLRewriter()
    .on("script", { element: (element) => void element.remove() })
    .transform(response)
    .text();
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  const errors = pageErrors(page);
  await page.route("https://files.test/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/app/filesv2") return route.fulfill({ contentType: "text/html", body: html });
    if (path.startsWith("/harness/")) {
      const asset = harness.get(path.slice("/harness/".length));
      return asset ? route.fulfill({ contentType: "application/javascript", body: Buffer.from(asset) }) : route.fulfill({ status: 404 });
    }
    const entries = path.match(/^\/api\/filesv2\/bases\/([^/]+)\/entries$/);
    if (entries) {
      const items = fixtures.folders[`${decodeURIComponent(entries[1]!)}\u0000${url.searchParams.get("path") ?? ""}`] ?? [];
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ items, next: null }) });
    }
    if (path === "/branding/logo")
      return route.fulfill({
        contentType: "image/svg+xml",
        body: Buffer.from(await Bun.file(resolve(import.meta.dir, "../../../../cloud/public/logo.svg")).arrayBuffer()),
      });
    if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
      return route.fulfill({ body: Buffer.from(await Bun.file(resolve(uiDist, `.${path}`)).arrayBuffer()) });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("https://files.test/app/filesv2");
  await page.addStyleTag({ content: css });
  await page.addStyleTag({ content: fonts });
  await settled(page);
  return { page, context, errors };
};
const shoot = async (page: Page, name: string, width: number) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}-light-${width}.png`) });
};

/** What each state must show, beyond the layout rules. */
const expectations: Record<string, (page: Page) => Promise<void>> = {
  zuletzt: async (page) => {
    await page.getByText("Ansicht Front Eiche.jpg").filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("Alle anzeigen").filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("Gestern").filter({ visible: true }).first().waitFor({ state: "visible" });
  },
  leer: async (page) => {
    await page.getByText("Noch keine Favoriten").filter({ visible: true }).first().waitFor({ state: "visible" });
  },
  teilfehler: async (page) => {
    await page.getByText("Ansicht Front Eiche.jpg").filter({ visible: true }).first().waitFor({ state: "visible" });
  },
};

for (const state of Object.keys(expectations))
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    test(`"Zuletzt" keeps the v2 rules at ${width} px (${state})`, async () => {
      const { page, context, errors } = await open(state, width, height);
      try {
        await expectations[state]!(page);
        await shoot(page, `start-${state}`, width);
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
        // the column of what others changed gives way on a narrow page, and the list keeps its width
        expect(await page.locator(".fz-side").isVisible()).toBe(width >= 1280);
        // tiles stand two by two on the phone, never one alone in a row
        const tiles = await page
          .locator(".fz-tile")
          .evaluateAll((all) => all.filter((tile) => (tile as HTMLElement).offsetParent !== null).length);
        if (width < 600 && tiles > 0) expect(tiles % 2).toBe(0);
        const list = await page.locator(".fz-page > .fz").first().boundingBox();
        expect(list!.width).toBeGreaterThan(width < 600 ? 340 : 700);
        // nothing reaches past the screen's edge
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

test("a storage of the sidebar opens its folders, and a folder its own, with the island running", async () => {
  const { page, context, errors } = await open("zuletzt", 1440, 900);
  try {
    await page.addScriptTag({ url: "https://files.test/harness/entry.js", type: "module" });
    await page.waitForFunction(() => typeof window.mountFilesStart === "function");
    await page.evaluate(() => {
      const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
      window.mountFilesStart(workspace.parentElement!, "zuletzt");
    });
    const tree = page.getByRole("tree");
    await tree.getByRole("treeitem", { name: "Werkstatt" }).focus();
    await page.keyboard.press("ArrowRight");
    await tree.getByRole("treeitem", { name: "Projekte" }).waitFor({ state: "visible" });
    await tree.getByRole("treeitem", { name: "Projekte" }).focus();
    await page.keyboard.press("ArrowRight");
    await tree.getByRole("treeitem", { name: "Küche Lindqvist" }).waitFor({ state: "visible" });
    await settled(page);
    await shoot(page, "start-baum", 1440);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
