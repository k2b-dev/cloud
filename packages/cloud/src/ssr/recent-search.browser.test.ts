import { beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { launchBrowser, settled } from "../../../ui/test/browser";
import type { SearchItem, SearchResponse } from "../api/search/schemas";
import { html, installCompactShellHarness, laptop, open, phone } from "./compact-shell.browser-harness";

installCompactShellHarness(launchBrowser);

// Real Layout and shipped search dialog; only the API responses contain fictional resource fixtures.
const ui = resolve(import.meta.dir, "../../../ui");
const examples = [
  {
    appId: "filesv2",
    appName: "Files",
    type: "entry",
    typeName: "File or folder",
    title: "Project plan.pdf",
    location: "Team files / Plans",
    icon: "ti ti-file-type-pdf",
    preview: "Team files / Plans",
  },
  {
    appId: "notebooks",
    appName: "Notebooks",
    type: "note",
    typeName: "Note",
    title: "Launch checklist",
    location: "Project handbook",
    icon: "ti ti-file-text",
    preview: "Review the final checklist with the team before launch.",
  },
  {
    appId: "spaces",
    appName: "Spaces",
    type: "item",
    typeName: "Space item",
    title: "Prepare the launch",
    location: "Project planning",
    icon: "ti ti-checkbox",
    preview: "Review the final checklist with the team before launch.",
  },
  {
    appId: "grids",
    appName: "Grids",
    type: "base",
    typeName: "Base",
    title: "Project data",
    location: "Grids",
    icon: "ti ti-table",
    preview: "Track the project.",
  },
  {
    appId: "grids",
    appName: "Grids",
    type: "table",
    typeName: "Table",
    title: "Deliverables",
    location: "Project data",
    icon: "ti ti-table",
    preview: "Track the deliverables.",
  },
  {
    appId: "notebooks",
    appName: "Notebooks",
    type: "notebook",
    typeName: "Notebook",
    title: "Project handbook",
    location: "Notebooks",
    icon: "ti ti-notebook",
    preview: "The project reference.",
  },
  {
    appId: "spaces",
    appName: "Spaces",
    type: "space",
    typeName: "Space",
    title: "Project planning",
    location: "Spaces",
    icon: "ti ti-layout-kanban",
    preview: "Plan the project.",
  },
];
const recent: (SearchItem & { openedAt: string })[] = examples.map((entry, index) => ({
  ...entry,
  ref: { type: `${entry.appId}.${entry.type}`, id: `Recent${index}` },
  href: `/app/${entry.appId}/Recent${index}`,
  appIcon: entry.icon,
  readable: true,
  priority: 7,
  metadata: [{ label: "Type", value: entry.typeName }],
  openedAt: "2026-12-01T10:00:00Z",
}));
const apps = [...new Map(examples.map((entry) => [entry.appId, { id: entry.appId, name: entry.appName, icon: entry.icon }])).values()];
let bundle: string;
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const entry = resolve(import.meta.dir, "recent-search.fixture.ts");
  const result = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: 'import { createGlobalSearchHost } from "./global-search-host"; createGlobalSearchHost(() => []).open({});' },
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-recent-search",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const transformed = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: transformed.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!result.success) throw new AggregateError(result.logs, "Could not build recent search fixture");
  bundle = await result.outputs[0]!.text();
}, 60_000);

for (const device of [phone, laptop]) {
  test(`recent rows keep their kind and place without snippet prose, real shell at ${device.width}`, async () => {
    const { page, context } = await open(device, "/app/mail/inbox", { language: "en", attached: false });
    try {
      await context.addInitScript((at: number) => {
        const RealDate = Date;
        class PinnedDate extends RealDate {
          constructor(...args: ConstructorParameters<DateConstructor> | []) {
            if (args.length === 0) super(at);
            else super(...(args as ConstructorParameters<DateConstructor>));
          }
          static override now() {
            return at;
          }
        }
        globalThis.Date = PinnedDate as DateConstructor;
      }, Date.parse("2026-12-06T12:00:00Z"));
      const markup = await html("/app/mail/inbox", { language: "en" });
      await page.route("https://recent-search.test/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/search/recent") return route.fulfill({ json: { items: recent } });
        if (path === "/api/search/preview") return route.fulfill({ json: { view: null } });
        if (path === "/api/capabilities/v1/catalog")
          return route.fulfill({ json: { protocolVersion: 2, apps: [], page: { hasMore: false } } });
        if (path === "/api/search")
          return route.fulfill({ json: { query: "", count: 0, apps, items: [], failedApps: [] } satisfies SearchResponse });
        if (path === "/branding/logo") return route.fulfill({ path: resolve(import.meta.dir, "../../public/logo.svg") });
        if (path.startsWith("/ui/") && /^[\w./-]+\.(css|woff2)$/.test(path.slice(4)) && !path.includes(".."))
          return route.fulfill({
            contentType: path.endsWith(".css") ? "text/css" : "font/woff2",
            body: Buffer.from(await Bun.file(resolve(ui, "dist", path.slice(4))).arrayBuffer()),
          });
        return route.fulfill({ contentType: "text/html", body: markup });
      });
      await page.goto("https://recent-search.test/");
      await page.addStyleTag({ url: "/ui/onest.css" });
      await page.addStyleTag({ url: "/ui/tabler.css" });
      await page.addScriptTag({ content: bundle });
      const dialog = page.locator('[data-port="global-search"]');
      await dialog.getByText("Recently opened", { exact: true }).waitFor();
      const rows = dialog.locator('[role="option"]');
      await rows.nth(examples.length - 1).waitFor();
      expect(await rows.locator(".gs-t2").allTextContents()).toEqual(examples.map((entry) => `${entry.typeName} in ${entry.location}`));
      expect((await rows.allTextContents()).join(" ")).not.toContain("Review the final checklist");
      await dialog.locator(".gs-chip-skeleton").first().waitFor({ state: "hidden" });
      if (!device.touch) await dialog.locator(".gs-det").waitFor();
      await settled(page);
      expect(await dialog.getByText("Search is currently unavailable. Try again.", { exact: false }).count()).toBe(0);
      const shots = process.env.RECENT_SEARCH_SHOTS;
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: resolve(shots, `recent-list-light-${device.width}.png`) });
      }
      if (device.touch) await rows.first().click();
      await dialog.locator(".gs-det").waitFor();
      expect(await dialog.locator(".gs-k").textContent()).toContain("File or folder in Team files / Plans");
      expect(await dialog.locator(".gs-pvb > .k2-state").count()).toBe(0);
      expect(await dialog.locator(".gs-pvb").textContent()).not.toContain("Team files / Plans");
      if (shots) await page.screenshot({ path: resolve(shots, `recent-detail-light-${device.width}.png`) });
    } finally {
      await context.close();
    }
  });
}
