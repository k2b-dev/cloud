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
const { default: FilesTrash } = await import("../trash/FilesTrash.island");
const { default: FilesShares } = await import("../shares/FilesShares.island");
const fixtures = await import("./files-start.fixture");
const pages = await import("../v2/files-pages.fixture");
const { default: FilesFolder } = await import("../folder/FilesFolder.island");
const folders = await import("../folder/files-folder.fixture");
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
          headTitle: "page",
          title: [
            { title: "Dateien" },
            {
              title: c.req.query("state")?.startsWith("papierkorb")
                ? "Papierkorb"
                : c.req.query("state")?.startsWith("freigabe")
                  ? "Freigaben"
                  : c.req.query("state")?.startsWith("ordner")
                    ? "Küche Lindqvist"
                    : "Zuletzt",
            },
          ],
          get children() {
            const name = c.req.query("state") ?? "zuletzt";
            const trash = pages.trashStates[name];
            if (trash) return createComponent(FilesTrash, trash());
            const shares = pages.sharesStates[name];
            if (shares) return createComponent(FilesShares, shares());
            const folder = folders.folderStates[name];
            if (folder) return createComponent(FilesFolder, folder());
            const state = fixtures.startStates[name] ?? fixtures.startStates.zuletzt!;
            return createComponent(FilesStart, state());
          },
        }),
    ),
  );

const uiDist = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css")));
/** What the islands asked the API, and the requests that fail once (by `entries:<path>:<after>` or `search:<after>`). */
const calls: string[] = [];
/** The paths of the upload sessions opened, by their id's number. */
const sessions: string[] = [];
const failing = new Set<string>();
/** Continuations the server no longer takes, once each (`<path>:<after>`): it answers 409 cursor_invalid. */
const stale = new Set<string>();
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
    (await Bun.file(resolve(import.meta.dir, "../../styles/start.port.css")).text()) +
    (await Bun.file(resolve(import.meta.dir, "../../styles/art.port.css")).text()) +
    (await Bun.file(resolve(import.meta.dir, "../../styles/folder.port.css")).text());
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
    const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    const entries = path.match(/^\/api\/filesv2\/bases\/([^/]+)\/entries$/);
    if (entries) {
      calls.push(`entries?${url.searchParams}`);
      const at = url.searchParams.get("path") ?? "";
      const after = url.searchParams.get("after");
      if (failing.delete(`entries:${at}:${after ?? ""}`))
        return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
      if (after === "stale" || after === "stale-forever" || stale.delete(`${at}:${after ?? ""}`))
        return route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ code: "cursor_invalid", message: "The listing changed." }),
        });
      if (at === folders.folderPath && !after) return json({ items: folders.folderEntries, next: null });
      if (at === folders.staleFolder && !after) return json({ items: folders.staleEntries, next: "stale-forever" });
      if (at === `${folders.folderPath}/Aufmaß/Pläne`) return json({ items: folders.plans, next: null });
      if (at === `${folders.folderPath}/Raum 1`) return json({ items: folders.roomNook, next: null });
      if (at === folders.folderPath && after === "p2") return json({ items: folders.folderMore, next: null });
      if (at === `${folders.folderPath}/Aufmaß`)
        return json(after === "c2" ? { items: folders.levelMore, next: null } : { items: folders.levelFirst, next: "c2" });
      const items = fixtures.folders[`${decodeURIComponent(entries[1]!)}\u0000${at}`] ?? [];
      return json({ items, next: null });
    }
    // "Neu": the folders a name plans (a check, then the real thing), a Markdown document
    if (/^\/api\/filesv2\/bases\/[^/]+\/directories\/batch$/.test(path)) {
      const body = JSON.parse(route.request().postData() ?? "{}") as { paths: string[]; dryRun?: boolean };
      calls.push(`batch?${body.dryRun ? "dry" : "do"}:${body.paths.join(",")}`);
      const at = (folder: string) => folder.slice(folders.folderPath.length + 1);
      return json({
        base: { id: "werkstatt" },
        results: body.paths.map((folder) => ({
          path: folder,
          state: at(folder) === "Fotos" ? "existing" : body.dryRun ? "planned" : "created",
        })),
      });
    }
    if (/^\/api\/filesv2\/bases\/[^/]+\/markdown$/.test(path)) {
      const body = JSON.parse(route.request().postData() ?? "{}") as { path: string };
      calls.push(`markdown:${body.path}`);
      return json({
        entry: { name: body.path.split("/").at(-1), path: body.path, directory: false, size: 0, modified: "2026-12-02T10:00:00Z" },
      });
    }
    // an upload: Cloud opens a session that Filegate already holds whole (no bytes move here), then commits it; a name
    // in `failing` is refused for good, a name the folder holds is a conflict unless the upload replaces it
    if (/^\/api\/filesv2\/bases\/[^/]+\/uploads$/.test(path)) {
      const body = JSON.parse(route.request().postData() ?? "{}") as { path: string; size: number; onConflict: string };
      calls.push(`upload:${body.onConflict}:${body.path}`);
      if (failing.delete(`upload:${body.path.split("/").at(-1)}`))
        return route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ code: "quota_exceeded", message: "Kein Platz mehr in der Ablage" }),
        });
      if (body.onConflict === "error" && folders.folderEntries.some((entry) => entry.path === body.path))
        return route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ code: "path_conflict", message: "Existiert bereits" }),
        });
      sessions.push(body.path);
      const id = `u${sessions.length - 1}`;
      return json({ id, path: body.path, size: body.size, chunkSize: 8_388_608, state: "committed", expires: "2099-01-01T00:00:00Z" });
    }
    const commit = path.match(/^\/api\/filesv2\/bases\/[^/]+\/uploads\/u(\d+)\/commit$/);
    if (commit) {
      const at = sessions[Number(commit[1])]!;
      return json({
        base: { id: "werkstatt" },
        entry: { name: at.split("/").at(-1), path: at, directory: false, size: 1, modified: "2026-12-02T10:00:00Z" },
      });
    }
    // a row's deeds: rename, duplicate (a copy beside it), move to the trash
    if (/^\/api\/filesv2\/bases\/[^/]+\/rename$/.test(path)) {
      const body = JSON.parse(route.request().postData() ?? "{}") as { path: string; name: string };
      calls.push(`rename:${body.path}>${body.name}`);
      if (folders.folderEntries.some((entry) => entry.name === body.name))
        return route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ code: "path_conflict", message: "Dieser Name ist schon vergeben" }),
        });
      const at = `${body.path.split("/").slice(0, -1).join("/")}/${body.name}`;
      return json({
        base: { id: "werkstatt" },
        entry: { name: body.name, path: at, directory: false, size: 1, modified: "2026-12-02T10:00:00Z" },
      });
    }
    if (/^\/api\/filesv2\/bases\/[^/]+\/(copy|delete|move)$/.test(path)) {
      const deed = path.split("/").at(-1)!;
      const body = JSON.parse(route.request().postData() ?? "{}") as { paths: string[]; folder?: string; targetBaseId?: string };
      calls.push(`${deed}:${body.paths.join(",")}${body.folder === undefined ? "" : `>${body.targetBaseId ?? ""}:${body.folder}`}`);
      return json({
        base: { id: "werkstatt" },
        results: body.paths.map((at) => ({
          path: at,
          ok: true,
          entry: { name: at.split("/").at(-1), path: at, directory: false, size: 1, modified: "2026-12-02T10:00:00Z" },
        })),
        entries: [],
      });
    }
    // a public link: the server answers with its address, shown once
    if (/^\/api\/filesv2\/bases\/[^/]+\/shares$/.test(path)) {
      const body = JSON.parse(route.request().postData() ?? "{}") as { kind: string; paths: string[]; title: string; expiresIn: string };
      calls.push(`share:${body.kind}:${body.paths.join(",")}:${body.title}:${body.expiresIn}`);
      return json({ id: "s1", url: "https://cloud.test/s/abc", passwordProtected: false, title: body.title });
    }
    // a favorite, or no longer; "Muster" finds the list full
    if (/^\/api\/filesv2\/bases\/[^/]+\/favorite$/.test(path)) {
      const body = JSON.parse(route.request().postData() ?? "{}") as { path: string; favorite: boolean };
      calls.push(`favorite:${body.path}=${body.favorite}`);
      if (body.path.endsWith("/Muster Arbeitsplatte Granit.jpg"))
        return route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ code: "favorites_full", message: "Du hast die größte Zahl an Favoriten erreicht." }),
        });
      return json({ favorite: body.favorite });
    }
    if (/^\/api\/filesv2\/bases\/[^/]+\/search$/.test(path)) {
      calls.push(`search?${url.searchParams}`);
      const after = url.searchParams.get("after");
      if (failing.delete(`search:${after ?? ""}`)) return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
      const page = after === "s2" ? { items: folders.searchMore, next: null } : { items: folders.searchHits, next: "s2" };
      return json({ ...page, path: folders.folderPath, query: url.searchParams.get("q"), scope: "tree", total: 4, truncated: false });
    }
    // the preview service draws stand-ins: a photo as a soft gradient, a page as lines on white
    const preview = path.match(/^\/api\/filesv2\/bases\/[^/]+\/preview$/);
    if (preview) return route.fulfill({ contentType: "image/svg+xml", body: standIn(url.searchParams.get("path") ?? "") });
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
/** A stand-in for a preview, drawn from the path: the same file looks the same in every picture. */
const standIn = (path: string) => {
  const hue = [...path].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);
  if (/\.(jpe?g|png|webp|heic)$/i.test(path))
    return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 45% 72%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 35% 38%)"/></linearGradient></defs><rect width="320" height="240" fill="url(#g)"/><circle cx="240" cy="70" r="28" fill="hsl(${hue} 60% 90%)" opacity=".8"/><path d="M0 240 L90 130 L160 200 L220 150 L320 240 Z" fill="hsl(${(hue + 80) % 360} 25% 28%)" opacity=".7"/></svg>`;
  const lines = Array.from(
    { length: 9 },
    (_, index) => `<rect x="36" y="${60 + index * 18}" width="${index % 3 === 2 ? 150 : 248}" height="6" rx="3" fill="#d4d4d8"/>`,
  ).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240"><rect width="320" height="240" fill="#ffffff"/><rect x="36" y="28" width="140" height="12" rx="3" fill="hsl(${hue} 50% 45%)"/>${lines}</svg>`;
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
    // more favorites than the first row: head and link without a number (the exact one is under "Alle")
    await page.getByText("Alle anzeigen", { exact: true }).filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("Gestern").filter({ visible: true }).first().waitFor({ state: "visible" });
    // the photo, the PDF and the spreadsheet of the favorites show their pictures
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLImageElement>(".fz-face > img")].filter((image) => image.complete && image.naturalWidth > 0)
          .length >= 3,
    );
    // what was done: in its column on a wide page, in the one line under the name on the phone
    const phone = (page.viewportSize()?.width ?? 0) < 600;
    if (phone) await page.getByText("geöffnet · 10:02 · Küche Lindqvist").first().waitFor({ state: "visible" });
    else await page.locator(".fz-what", { hasText: "bearbeitet" }).first().waitFor({ state: "visible" });
    if (!phone) await page.locator(".fz-strip").getByText("+3").waitFor({ state: "visible" });
  },
  leer: async (page) => {
    await page.getByText("Noch keine Favoriten").filter({ visible: true }).first().waitFor({ state: "visible" });
  },
  alle: async (page) => {
    await page.getByText("Weniger anzeigen").filter({ visible: true }).first().waitFor({ state: "visible" });
    expect(await page.locator(".fz-gh em").first().textContent()).toBe("9");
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
        await page.locator(".fz-side").waitFor({ state: width >= 1280 ? "visible" : "hidden" });
        // the first row beside "Alle 9 anzeigen" shows two rows of two on the phone; all favorites show every one,
        // also the one that stands alone in its row
        const tiles = page.locator(".fz-tile");
        const shown = await tiles.evaluateAll((all) => all.filter((tile) => (tile as HTMLElement).offsetParent !== null).length);
        const held = await tiles.count();
        const firstRow = (await page.locator(".fz-tiles[data-first-row]").count()) > 0;
        expect(shown).toBe(firstRow && width < 600 ? 4 : held);
        if (state === "alle") expect({ firstRow, held, shown }).toEqual({ firstRow: false, held: 9, shown: 9 });
        if (state === "zuletzt") expect(firstRow).toBe(true);
        const list = await page.locator(".fz-page > .fz").first().boundingBox();
        expect(list!.width).toBeGreaterThan(width < 600 ? 340 : 700);
        // nothing reaches past the screen's edge
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

/** Every column of the list ends inside its pane: none is cut at the right edge (image 01 and 02 at 1440 px). */
const columnsFit = (page: Page) =>
  page.evaluate(() => {
    const heads = [...document.querySelectorAll<HTMLElement>("table thead th")].filter((th) => th.getClientRects().length > 0);
    const last = heads.at(-1);
    const pane = last?.closest<HTMLElement>(".k2-pane");
    return Boolean(last && pane && last.getBoundingClientRect().right <= pane.getBoundingClientRect().right + 1);
  });

/** What a folder, the trash and the shares must show (images 01, 19 and 18), beyond the layout rules. */
const pageExpectations: Record<string, (page: Page, width: number) => Promise<void>> = {
  ordner: async (page, width) => {
    await page.getByText("Ansicht Front Eiche.jpg").filter({ visible: true }).first().waitFor({ state: "visible" });
    if (width >= 600) {
      await page
        .getByText(/^13 Einträge · /)
        .first()
        .waitFor({ state: "visible" });
      await page.getByText("heute, 09:42").filter({ visible: true }).first().waitFor({ state: "visible" });
    }
    // beside the list on a large screen (image 01): the description, what changed since yesterday, who reaches it
    if (width >= 1400) {
      expect(await columnsFit(page)).toBe(true);
      for (const title of ["Beschreibung", "Neu seit gestern", "Zugriff"])
        await page.getByRole("heading", { name: title, exact: true }).waitFor({ state: "visible" });
      for (const words of ["Angebot 2026-118 kam unterschrieben zurück", "Gruppe Werkstatt", "2 öffentliche Links", "1 läuft ab 05.12."])
        await page.getByText(words, { exact: true }).first().waitFor({ state: "visible" });
      await page.getByRole("link", { name: "Bearbeiten" }).waitFor({ state: "visible" });
      // the group's first faces and how many more stand beside it, one picture with one name
      await page.getByRole("img", { name: "Gruppe Werkstatt: 6 Personen" }).waitFor({ state: "visible" });
      await page
        .locator("section", { has: page.getByRole("heading", { name: "Neu seit gestern" }) })
        .getByRole("link", { name: "Aktivität" })
        .waitFor({ state: "visible" });
    }
  },
  // the tiles stand alone, without the side column
  "ordner-raster": async (page) => {
    await page.getByText("Ansicht Front Eiche.jpg").filter({ visible: true }).first().waitFor({ state: "visible" });
    expect(await page.getByRole("heading", { name: "Neu seit gestern" }).count()).toBe(0);
  },
  "ordner-baum": async (page, width) => {
    await page.getByText("Fotos Baustelle").filter({ visible: true }).first().waitFor({ state: "visible" });
    // the levels lie in a window of rows, as every unbounded list does
    if (width >= 600) await page.locator('[data-k2-part="Table"][data-virtual]:has([role="treegrid"])').waitFor({ state: "attached" });
  },
  suche: async (page, width) => {
    await page.getByText("Angebot Arbeitsplatte Granit.pdf").filter({ visible: true }).first().waitFor({ state: "visible" });
    // each hit says the folder it lies in
    await page.getByText("in Angebote", { exact: false }).filter({ visible: true }).first().waitFor({ state: "visible" });
    if (width >= 600) {
      await page.getByText("4 Treffer").first().waitFor({ state: "visible" });
      // the search is the page's own, not a filter to reset
      expect(await page.getByRole("button", { name: "Zurücksetzen" }).count()).toBe(0);
    }
  },
  "suche-zu-lang": async (page) => {
    // the folder stands whole, the words stay in the field, and the page says why
    await page.getByText("Ansicht Front Eiche.jpg").filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("Diese Suche ist zu lang", { exact: false }).first().waitFor({ state: "visible" });
  },
  "ordner-baum-offen": async (page, width) => {
    // the level open in the address stands open at once, as the server read it
    if (width >= 600) await page.getByText("Skizze Ecke.png").filter({ visible: true }).first().waitFor({ state: "visible" });
  },
  "suche-leer": async (page) => {
    await page.getByRole("heading", { name: "Nichts gefunden für „Wendeltreppe“" }).waitFor({ state: "visible" });
    await page.getByRole("link", { name: "Im Verlauf suchen" }).first().waitFor({ state: "visible" });
    expect(await page.locator(".k2-ill[data-name=search]").count()).toBe(1);
  },
  "ordner-leer": async (page) => {
    await page.getByRole("heading", { name: "Dieser Ordner ist leer" }).waitFor({ state: "visible" });
    expect(await page.locator(".k2-ill[data-name=folder]").count()).toBe(1);
    // the line of facts never repeats what the state says
    expect(await page.getByText("0 Einträge").count()).toBe(0);
  },
  // a kind that leaves nothing keeps the list's round sign, and leads back to everything
  "ordner-leer-art": async (page) => {
    await page.getByText("Hier liegt nichts dieser Art.").first().waitFor({ state: "visible" });
    await page.getByRole("link", { name: "Alles zeigen" }).waitFor({ state: "visible" });
    expect(await page.locator(".k2-ill").count()).toBe(0);
  },
  "ordner-gesperrt": async (page) => {
    await page.getByRole("heading", { name: "Kein Zugriff auf diesen Ordner" }).waitFor({ state: "visible" });
    await page.getByRole("link", { name: "Zu Werkstatt" }).waitFor({ state: "visible" });
    expect(await page.locator(".k2-ill[data-name=lock]").count()).toBe(1);
    // nothing to filter, order or lay out: the bar keeps its place without a control
    expect(await page.locator(".k2-fbar :is(button, a, input)").filter({ visible: true }).count()).toBe(0);
  },
  "ordner-weg": async (page) => {
    await page.getByRole("heading", { name: "Diesen Ordner gibt es hier nicht" }).waitFor({ state: "visible" });
    await page.getByRole("link", { name: "Im Verlauf suchen" }).waitFor({ state: "visible" });
  },
  papierkorb: async (page, width) => {
    await page.getByText("Papierkorb von Werkstatt").first().waitFor({ state: "visible" });
    await page.getByText("Alter Entwurf.pdf").filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("Noch unbestätigt").filter({ visible: true }).first().waitFor({ state: "visible" });
    if (width >= 600) {
      await page.getByText("6 Einträge · bleiben, bis die Administration leert").first().waitFor({ state: "visible" });
      expect(await page.getByRole("button", { name: "Alter Entwurf.pdf wiederherstellen" }).count()).toBe(1);
    }
  },
  "papierkorb-leer": async (page) => {
    await page.getByText("Der Papierkorb dieser Ablage ist leer.", { exact: false }).first().waitFor({ state: "visible" });
  },
  freigaben: async (page, width) => {
    await page.getByText("Front für Kundin").filter({ visible: true }).first().waitFor({ state: "visible" });
    if (width >= 600) await page.getByText("2 laufen in 3 Tagen ab").first().waitFor({ state: "visible" });
    // the ended links stand under their own tab
    expect(await page.getByText("Aufmaß für Monteur").filter({ visible: true }).count()).toBe(0);
    // every row keeps its "…" and a link with a password its lock, on the phone too
    await page.getByRole("button", { name: "Weitere Aktionen für Front für Kundin" }).first().waitFor({ state: "visible" });
    await page.locator('[aria-label="Mit Passwort geschützt"]').filter({ visible: true }).first().waitFor({ state: "visible" });
  },
  "freigabe-offen": async (page) => {
    await page.getByText("Notiz für Besucher").filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("3 aus 2 Netzen").filter({ visible: true }).first().waitFor({ state: "visible" });
    // its one deed stands once, with its words, in its head under the facts, as in the mockup (image 18), on every
    // width; never on the head's edge in the page under it, and no "…" of its own repeats it (#6056)
    const detail = page.locator(".k2-pane[data-detail]");
    const revoke = detail.getByRole("button", { name: "Widerrufen" }).filter({ visible: true });
    await revoke.first().waitFor({ state: "visible" });
    expect(await revoke.count()).toBe(1);
    const head = (await detail.locator(".k2-ohead").boundingBox())!;
    const facts = (await detail.locator(".k2-ohead-facts").boundingBox())!;
    const box = (await revoke.boundingBox())!;
    expect(box.y).toBeGreaterThan(facts.y + facts.height);
    expect(box.y + box.height).toBeLessThanOrEqual(head.y + head.height);
    await revoke.locator(".k2-btn-label").waitFor({ state: "visible" });
    expect(
      await detail
        .getByRole("button", { name: /^Weitere Aktionen/ })
        .filter({ visible: true })
        .count(),
    ).toBe(0);
  },
  // a file open beside its folder (image 02): its head with Öffnen, Teilen and Herunterladen, its versions and history
  "ordner-datei": async (page, width) => {
    await page.getByRole("button", { name: "Öffnen" }).filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("vor dem Ölen", { exact: false }).filter({ visible: true }).first().waitFor({ state: "visible" });
    await page.getByText("Verlauf", { exact: true }).filter({ visible: true }).first().waitFor({ state: "visible" });
    // wide the list stays beside it with the open row marked; on the phone the file is a page of its own
    if (width >= 1400) {
      expect(await page.locator('table tbody tr[aria-current="true"]').filter({ hasText: "Ansicht Front Eiche.jpg" }).count()).toBe(1);
      expect(await columnsFit(page)).toBe(true);
    }
    // the folder's side column gives way to the file
    expect(await page.getByText("Neu seit gestern").filter({ visible: true }).count()).toBe(0);
  },
  "ordner-datei-weg": async (page) => {
    await page.getByText("Diese Datei liegt nicht mehr hier").filter({ visible: true }).first().waitFor({ state: "visible" });
  },
  "freigaben-beendet": async (page) => {
    await page.getByText("Aufmaß für Monteur").filter({ visible: true }).first().waitFor({ state: "visible" });
    expect(await page.getByText("Front für Kundin").filter({ visible: true }).count()).toBe(0);
  },
};

for (const state of Object.keys(pageExpectations))
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    test(`a folder, the trash and the shares keep the v2 rules at ${width} px (${state})`, async () => {
      const { page, context, errors } = await open(state, width, height);
      try {
        await pageExpectations[state]!(page, width);
        await shoot(page, `page-${state}`, width);
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

// a window lower than the open link, so its page scrolls: its head goes with it, and wide its line stays
for (const [width, height] of [
  [1440, 560],
  [390, 640],
] as const)
  test(`an open link's head scrolls away with its page at ${width} px, and wide its line stays`, async () => {
    const { page, context, errors } = await open("freigabe-lang", width, height);
    try {
      await page.addScriptTag({ url: "https://files.test/harness/entry.js", type: "module" });
      await page.waitForFunction(() => typeof window.mountFilesShares === "function");
      await page.evaluate(() => {
        const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
        window.mountFilesShares(workspace.parentElement!, "freigabe-lang");
      });
      const pane = page.locator(".k2-pane[data-detail][data-head-scrolls]");
      await page.locator(".k2-pane[data-detail][data-head-watched]").waitFor({ state: "attached" });
      await settled(page);
      await shoot(page, "freigabe-kopf", width);
      await pane.locator(":scope > .k2-scroll").evaluate((column) => column.scrollTo(0, column.scrollHeight));
      // wide the line comes; on the phone the head goes whole and no line comes (@k2b/ui Pane headScrolls)
      if (width === 390) {
        await page.waitForFunction(() => {
          const pane = document.querySelector(".k2-pane[data-detail]")!;
          const column = pane.querySelector(":scope > .k2-scroll")!.getBoundingClientRect();
          return pane.querySelector(".k2-ohead")!.getBoundingClientRect().bottom <= column.top + 1;
        });
        expect(await pane.getAttribute("data-head-rolled")).toBeNull();
      } else await page.locator(".k2-pane[data-detail][data-head-rolled]").waitFor({ state: "attached" });
      await settled(page);
      const where = await pane.evaluate((element) => {
        const column = element.querySelector(":scope > .k2-scroll")!;
        const name = element.querySelector(".k2-ohead-line-name")!.getBoundingClientRect();
        return {
          // the page itself scrolled, and its head went with it, out of the column's sight
          scrolled: column.scrollTop > 0,
          gone: element.querySelector(".k2-ohead")!.getBoundingClientRect().bottom <= column.getBoundingClientRect().top + 1,
          // the line with the name is what stands on top at its name
          line: Boolean(document.elementFromPoint(name.left + name.width / 2, name.top + name.height / 2)?.closest(".k2-ohead-line")),
        };
      });
      // the phone's bar stays the way back, and no line comes there (no name to find on top)
      expect(width === 390 ? { ...where, line: true } : where).toEqual({ scrolled: true, gone: true, line: true });
      // the revoke stays in reach: scrolled back up, it is there again
      await pane.locator(":scope > .k2-scroll").evaluate((column) => column.scrollTo(0, 0));
      await page.getByRole("button", { name: "Widerrufen" }).first().waitFor({ state: "visible" });
      await pane.locator(":scope > .k2-scroll").evaluate((column) => column.scrollTo(0, column.scrollHeight));
      await settled(page);
      await shoot(page, "freigabe-gerollt", width);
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

/** A folder's page with its island running, as the browser has it after hydration. */
const liveFolder = async (state: string, width = 1440) => {
  calls.length = 0;
  const opened = await open(state, width, 900);
  await opened.page.addScriptTag({ url: "https://files.test/harness/entry.js", type: "module" });
  await opened.page.waitForFunction(() => typeof window.mountFilesFolder === "function");
  await opened.page.evaluate((name) => {
    const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
    window.mountFilesFolder(workspace.parentElement!, name);
  }, state);
  await settled(opened.page);
  return opened;
};
const shown = (page: Page, text: string) =>
  page.getByText(text, { exact: true }).filter({ visible: true }).first().waitFor({ state: "visible" });

test("a search the server could not read asks again, shows its hits with their folders and pages on in its own order", async () => {
  failing.add("search:");
  const { page, context, errors } = await liveFolder("suche-fehler");
  try {
    await shown(page, "Die Suche ließ sich nicht ausführen. Der Ordner bleibt, wie er ist.");
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await shown(page, "Angebot Elektro Nachtrag.pdf");
    // the list's end loads the next page of the same search
    await shown(page, "Rückfragen zum Angebot.docx");
    const asked = calls.filter((call) => call.startsWith("search?")).map((call) => new URLSearchParams(call.slice(7)));
    expect(asked.map((params) => params.get("after"))).toEqual([null, null, "s2"]);
    for (const params of asked)
      expect(Object.fromEntries(["q", "sort", "order", "type", "scope", "facts"].map((key) => [key, params.get(key)]))).toEqual({
        q: "Angebot",
        sort: "relevance",
        order: "desc",
        type: "all",
        scope: "tree",
        facts: "1",
      });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

/**
 * Where the folder's head ends, without its line (a list draws the line with its own head, any other state with the
 * head's), and where its path stands: every state of the place keeps both.
 */
const headBottom = (page: Page) =>
  page.evaluate(() => {
    const head = [...document.querySelectorAll<HTMLElement>('[data-slot="head"] > .k2-bar')].find(
      (element) => element.getClientRects().length > 0,
    );
    if (!head) return null;
    const path = head.querySelector(".k2-path")?.getBoundingClientRect().top ?? null;
    return { bottom: Math.round((head.getBoundingClientRect().top + head.clientHeight) * 2) / 2, path };
  });

test("the head keeps its height in every state of the folder, so a change of state moves nothing", async () => {
  for (const width of [1440, 390]) {
    const bottoms: Record<string, Awaited<ReturnType<typeof headBottom>>> = {};
    // without a filter set: a filter set brings its statements, with or without a list
    for (const state of ["ordner", "ordner-leer", "ordner-gesperrt", "ordner-weg", "suche", "suche-leer"]) {
      const { page, context } = await open(state, width, 900);
      try {
        bottoms[state] = await headBottom(page);
      } finally {
        await context.close();
      }
    }
    expect({ width, bottoms }).toEqual({ width, bottoms: Object.fromEntries(Object.keys(bottoms).map((key) => [key, bottoms.ordner!])) });
  }
}, 120_000);

test("'Neu' in a folder offers what the person may create there, and a new folder or tree comes in its dialog", async () => {
  const { page, context, errors } = await liveFolder("ordner");
  try {
    await page.getByRole("button", { name: "Neu" }).filter({ visible: true }).first().click();
    const menu = page.getByRole("menu");
    for (const entry of ["Neuer Ordner", "Markdown-Dokument", "Aus Vorlage …", "Leere Datei"])
      await menu.getByRole("menuitem", { name: entry }).waitFor();
    // without an office editor there are no documents, tables or presentations
    expect(await menu.getByRole("menuitem", { name: "Textdokument" }).count()).toBe(0);
    await shoot(page, "page-neu-menu", 1440);
    await menu.getByRole("menuitem", { name: "Neuer Ordner" }).click();
    const dialog = page.getByRole("dialog", { name: "Neuer Ordner" });
    await dialog.waitFor();
    await dialog.getByRole("textbox").fill("Fotos/Vorher, Nachher");
    // what the name plans, checked against the storage while the person pauses: one is there, two come
    await dialog.getByText("vorhanden", { exact: false }).first().waitFor();
    const create = dialog.getByRole("button", { name: "2 Ordner anlegen" });
    await create.waitFor();
    await shoot(page, "page-neuer-ordner", 1440);
    const reloaded = page.waitForEvent("load");
    await create.click();
    await reloaded;
    expect(calls.filter((call) => call.startsWith("batch?do"))).toEqual([
      `batch?do:${folders.folderPath}/Fotos,${folders.folderPath}/Fotos/Vorher,${folders.folderPath}/Fotos/Nachher`,
    ]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a Markdown document asks for its name and opens in the editor", async () => {
  const { page, context, errors } = await liveFolder("ordner");
  try {
    await page.getByRole("button", { name: "Neu" }).filter({ visible: true }).first().click();
    await page.getByRole("menu").getByRole("menuitem", { name: "Markdown-Dokument" }).click();
    const dialog = page.getByRole("dialog", { name: "Markdown-Dokument" });
    await dialog.getByRole("textbox").fill("Aufmaß Notizen");
    const leaving = page.waitForRequest((request) => new URL(request.url()).searchParams.get("view") === "edit");
    await dialog.getByRole("button", { name: "Anlegen" }).click();
    const editor = new URL((await leaving).url());
    expect(editor.searchParams.get("file")).toBe(`${folders.folderPath}/Aufmaß Notizen.md`);
    expect(calls).toContain(`markdown:${folders.folderPath}/Aufmaß Notizen.md`);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

const tray = (page: Page) => page.locator('[data-k2-part="ProgressTray"]').filter({ visible: true });
const file = (name: string, mimeType: string) => ({ name, mimeType, buffer: Buffer.from("x") });

{
  const width = 1440;
  test("'Neu' starts with uploading: picked files go into the folder, a name that is there is asked about once, a failure tries again", async () => {
    failing.add("upload:Kaputt.jpg");
    const { page, context, errors } = await liveFolder("ordner", width);
    try {
      await page.getByRole("button", { name: "Neu" }).filter({ visible: true }).first().click();
      const menu = page.getByRole("menu").filter({ visible: true });
      await menu.getByRole("menuitem", { name: "Dateien hochladen" }).waitFor();
      // as in the mockup: the two uploads and a new folder first, then what is written; the page's keys as hints
      expect((await menu.getByRole("menuitem").allInnerTexts()).slice(0, 4).map((entry) => entry.replace(/\s+/g, " ").trim())).toEqual([
        "Dateien hochladen U",
        "Ordner hochladen",
        "Neuer Ordner ⇧N",
        "Markdown-Dokument",
      ]);
      const choosing = page.waitForEvent("filechooser");
      await menu.getByRole("menuitem", { name: "Dateien hochladen" }).click();
      await (await choosing).setFiles([
        file("Materialliste.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        file("Kaputt.jpg", "image/jpeg"),
        file("Neu.pdf", "application/pdf"),
      ]);
      // one of the three is there: the question names it and offers to send only the others
      const question = page.getByRole("alertdialog", { name: "Datei ersetzen?" });
      await question.getByRole("button", { name: "Nur die 2 neuen Dateien hochladen" }).waitFor();
      // what came stands in the list: it loads again once the upload is through
      const relisted = page.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/entries"));
      await question.getByRole("button", { name: "Bestehende ersetzen" }).click();
      await tray(page).getByText("Kein Platz mehr in der Ablage").waitFor();
      await tray(page).getByText("1 Fehler", { exact: true }).waitFor();
      // the pointer stays where the dialog's button was, over a cell of the list: its hover frame is no part of the layout
      await page.mouse.move(0, 0);
      await shoot(page, "page-hochladen-fehler", width);
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      expect(calls.filter((call) => call.startsWith("upload:"))).toEqual([
        `upload:overwrite:${folders.folderPath}/Materialliste.xlsx`,
        `upload:overwrite:${folders.folderPath}/Kaputt.jpg`,
        `upload:overwrite:${folders.folderPath}/Neu.pdf`,
      ]);
      await relisted;
      await tray(page).getByRole("button", { name: "Kaputt.jpg erneut versuchen" }).click();
      await tray(page).getByText("In „Küche Lindqvist“ hochgeladen").waitFor();
      expect(calls.filter((call) => call.startsWith("upload:")).at(-1)).toBe(`upload:overwrite:${folders.folderPath}/Kaputt.jpg`);
      await tray(page).getByRole("button", { name: "Schließen" }).click();
      await tray(page).waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
}

test("files dropped on the folder upload into it, and a name that is there stays when the question is answered no", async () => {
  const { page, context, errors } = await liveFolder("ordner");
  try {
    await page.evaluate(() => {
      const place = document.querySelector('[data-k2-part="FileDropTarget"]')!.parentElement!;
      const data = new DataTransfer();
      for (const name of ["Fenster Nordseite.jpg", "Fenster Südseite.jpg"]) data.items.add(new File(["x"], name, { type: "image/jpeg" }));
      for (const type of ["dragenter", "dragover", "drop"])
        place.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    const question = page.getByRole("alertdialog", { name: "Datei ersetzen?" });
    await question.getByRole("button", { name: "Nur die neue Datei hochladen" }).click();
    await tray(page).getByText("In „Küche Lindqvist“ hochgeladen").waitFor();
    expect(calls.filter((call) => call.startsWith("upload:"))).toEqual([
      `upload:error:${folders.folderPath}/Fenster Nordseite.jpg`,
      `upload:error:${folders.folderPath}/Fenster Südseite.jpg`,
    ]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("an empty folder offers to upload into it", async () => {
  const { page, context, errors } = await liveFolder("ordner-leer");
  try {
    const choosing = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Hochladen" }).filter({ visible: true }).click();
    expect((await choosing).isMultiple()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a row's deeds: its '…' and F2 rename it, Duplizieren copies it beside it, Entf moves it to the trash after asking", async () => {
  const { page, context, errors } = await liveFolder("ordner");
  try {
    const name = "Angebot 2026-118.pdf";
    const row = page.locator("table tbody tr").filter({ hasText: name });
    await row.hover();
    await row.locator("td[data-row-menu] > .k2-btn").click();
    const menu = page.getByRole("menu").filter({ visible: true });
    await menu.getByRole("menuitem", { name: "Umbenennen" }).waitFor();
    // as in the mockup: open, download and mark it, then what changes it, the trash last on its own
    expect((await menu.getByRole("menuitem").allInnerTexts()).map((entry) => entry.replace(/\s+/g, " ").trim())).toEqual([
      "Öffnen",
      "Herunterladen",
      "Teilen …",
      "Zu Favoriten",
      "Umbenennen F2",
      "Duplizieren",
      "Verschieben nach …",
      "Kopieren nach …",
      "Verlauf",
      "In den Papierkorb Entf",
    ]);
    expect(await menu.getByRole("separator").count()).toBe(2);
    await shoot(page, "page-zeilenmenue", 1440);
    await menu.getByRole("menuitem", { name: "Umbenennen" }).click();
    const dialog = page.getByRole("dialog", { name: "Umbenennen" });
    const field = dialog.getByRole("textbox", { name: "Neuer Name" });
    expect(await field.inputValue()).toBe(name);
    // a name that is there: the dialog says so and stays
    await field.fill("Materialliste.xlsx");
    await dialog.getByRole("button", { name: "Umbenennen" }).click();
    await dialog.getByText("Dieser Name ist schon vergeben").waitFor();
    const relisted = page.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/entries"));
    await field.fill("Angebot 2026-118 final.pdf");
    await field.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await relisted;
    // F2 on the focused row renames it too; Escape leaves it as it was
    await row.locator(".k2-row-open").focus();
    await page.keyboard.press("F2");
    await dialog.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await row.hover();
    await row.locator("td[data-row-menu] > .k2-btn").click();
    await menu.getByRole("menuitem", { name: "Duplizieren" }).click();
    await page.getByText(`„${name}“ dupliziert`).waitFor();
    // Entf asks first; "no" leaves it
    await row.locator(".k2-row-open").focus();
    await page.keyboard.press("Delete");
    const question = page.getByRole("alertdialog", { name: "In den Papierkorb verschieben" });
    await question.waitFor();
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "hidden" });
    await row.locator(".k2-row-open").focus();
    await page.keyboard.press("Delete");
    await question.getByRole("button", { name: "In den Papierkorb" }).click();
    await page.getByText(`„${name}“ in den Papierkorb verschoben`).waitFor();
    const at = `${folders.folderPath}/${name}`;
    expect(calls.filter((call) => /^(rename|copy|delete):/.test(call))).toEqual([
      `rename:${at}>Materialliste.xlsx`,
      `rename:${at}>Angebot 2026-118 final.pdf`,
      `copy:${at}>werkstatt:${folders.folderPath}`,
      `delete:${at}`,
    ]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a row's menu marks a thing as a favorite or no longer, says why a full list refuses, and copies its Cloud ID", async () => {
  const { page, context, errors } = await liveFolder("ordner");
  try {
    // the page knows its Cloud's address (as the shell's data gives it), so a Cloud ID can be copied
    await page.evaluate(() => {
      const data = document.createElement("script");
      data.id = "cloud-shell-data";
      data.type = "application/json";
      data.textContent = JSON.stringify({ cloudOrigin: "https://files.test" });
      document.body.append(data);
      const copied: string[] = [];
      Object.assign(window, { __copied: copied });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => void copied.push(text),
          write: async (items: ClipboardItem[]) => {
            for (const item of items) if (item.types.includes("text/plain")) copied.push(await (await item.getType("text/plain")).text());
          },
        },
      });
    });
    const menuOf = async (name: string) => {
      const row = page.locator("table tbody tr").filter({ hasText: name });
      await row.hover();
      await row.locator("td[data-row-menu] > .k2-btn").click();
      const menu = page.getByRole("menu").filter({ visible: true });
      await menu.getByRole("menuitem").first().waitFor();
      return menu;
    };
    const at = (name: string) => `${folders.folderPath}/${name}`;

    let menu = await menuOf("Angebot 2026-118.pdf");
    expect(await menu.getByRole("menuitem", { name: "Cloud-ID kopieren" }).count()).toBe(1);
    const relisted = page.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/entries"));
    await menu.getByRole("menuitem", { name: "Zu Favoriten" }).click();
    await page.getByText("„Angebot 2026-118.pdf“ ist ein Favorit").waitFor();
    await relisted;
    // a favorite offers the way back
    menu = await menuOf("Materialliste.xlsx");
    await menu.getByRole("menuitem", { name: "Aus Favoriten" }).click();
    await page.getByText("„Materialliste.xlsx“ ist kein Favorit mehr").waitFor();
    // a full list: the toast says why, in the API's words
    menu = await menuOf("Muster Arbeitsplatte Granit.jpg");
    await menu.getByRole("menuitem", { name: "Zu Favoriten" }).click();
    await page.getByText("Du hast die größte Zahl an Favoriten erreicht.").waitFor();
    expect(calls.filter((call) => call.startsWith("favorite:"))).toEqual([
      `favorite:${at("Angebot 2026-118.pdf")}=true`,
      `favorite:${at("Materialliste.xlsx")}=false`,
      `favorite:${at("Muster Arbeitsplatte Granit.jpg")}=true`,
    ]);
    // the Cloud ID: the address that opens the thing in this Cloud
    menu = await menuOf("Angebot 2026-118.pdf");
    await menu.getByRole("menuitem", { name: "Cloud-ID kopieren" }).click();
    await page.waitForFunction(() => ((window as unknown as { __copied: string[] }).__copied ?? []).length > 0);
    const copied = await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
    expect(copied.some((text) => text.startsWith("https://files.test/"))).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("U uploads files and Shift+N makes a folder, but not while a field, a dialog or a menu has the focus", async () => {
  const { page, context, errors } = await liveFolder("ordner");
  try {
    const choosing = page.waitForEvent("filechooser");
    await page.locator("body").press("u");
    expect((await choosing).isMultiple()).toBe(true);
    // from here on no picker may open
    const chosen: string[] = [];
    page.on("filechooser", () => chosen.push("picker"));
    await page.locator("body").press("Shift+N");
    const dialog = page.getByRole("dialog", { name: "Neuer Ordner" });
    await dialog.waitFor();
    // in the dialog's field the keys are letters
    await dialog.getByRole("textbox").press("u");
    await dialog.getByRole("textbox").press("Shift+N");
    expect(await dialog.getByRole("textbox").inputValue()).toBe("uN");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    // the search field and an open menu keep their keys too
    const search = page.getByRole("searchbox").filter({ visible: true }).first();
    await search.focus();
    await search.press("u");
    await page.getByRole("button", { name: "Neu" }).filter({ visible: true }).first().click();
    await page.getByRole("menu").filter({ visible: true }).getByRole("menuitem", { name: "Neuer Ordner" }).waitFor();
    await page.keyboard.press("u");
    await page.keyboard.press("Escape");
    await settled(page);
    expect(chosen).toEqual([]);
    expect(await page.getByRole("dialog", { name: "Neuer Ordner" }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a storage that does not answer says so by its name, with its picture, and tries again", async () => {
  failing.add(`entries:${folders.folderPath}:`);
  const { page, context, errors } = await liveFolder("ordner-fehler");
  try {
    await page.getByRole("heading", { name: "Werkstatt ist gerade nicht erreichbar" }).waitFor({ state: "visible" });
    await shown(page, "Der Dateiserver antwortet nicht. Deine Dateien sind nicht weg.");
    expect(await page.locator(".k2-ill[data-name=error]").count()).toBe(1);
    await shoot(page, "page-ordner-fehler", 1440);
    // nothing to filter, order or lay out while no list stands there; the head keeps its height when the list comes
    expect(await page.locator(".k2-fbar :is(button, a, input)").filter({ visible: true }).count()).toBe(0);
    const failedHead = await headBottom(page);
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await shown(page, "Ansicht Front Eiche.jpg");
    await page.locator(".k2-fbar:not([data-off]) button").first().waitFor({ state: "attached" });
    expect(await headBottom(page)).toEqual(failedHead);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("the tiles load the folder's next page on a press, say when it failed, and try again", async () => {
  failing.add(`entries:${folders.folderPath}:p2`);
  const { page, context, errors } = await liveFolder("ordner-raster-mehr");
  try {
    await page.getByRole("button", { name: "Weitere laden" }).click();
    await page.getByRole("button", { name: "Laden fehlgeschlagen. Erneut versuchen" }).click();
    await shown(page, "Zuschnitt Wange links.jpg");
    await page.getByRole("button", { name: /Weitere laden|Erneut versuchen/ }).waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a level opens its things page by page, in the list's own kind and order", async () => {
  const { page, context, errors } = await liveFolder("ordner-baum-geaendert");
  try {
    const grid = page.getByRole("treegrid");
    await grid.locator("tr[data-tree-row]", { hasText: "Aufmaß" }).first().focus();
    await page.keyboard.press("ArrowRight");
    await shown(page, "Skizze Ecke.png");
    // the level's end loads its next page by itself
    await shown(page, "Skizze Wand.png");
    const asked = calls.filter((call) => call.includes("Aufm")).map((call) => new URLSearchParams(call.slice(8)));
    expect(asked.map((params) => [params.get("after"), params.get("sort"), params.get("order"), params.get("type")])).toEqual([
      [null, "modified", "desc", "all"],
      ["c2", "modified", "desc", "all"],
    ]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("the sidebar's way down folds shut and open again, and a level that holds only the way down loads its others beside it", async () => {
  const { page, context, errors } = await liveFolder("ordner-tief");
  try {
    const tree = page.getByRole("tree");
    const projects = tree.getByRole("treeitem", { name: "Projekte" });
    await tree.getByRole("treeitem", { name: "Küche Lindqvist" }).waitFor({ state: "visible" });
    await projects.focus();
    await page.keyboard.press("ArrowLeft");
    await tree.getByRole("treeitem", { name: "Küche Lindqvist" }).waitFor({ state: "hidden" });
    await page.keyboard.press("ArrowRight");
    await tree.getByRole("treeitem", { name: "Küche Lindqvist" }).waitFor({ state: "visible" });
    await tree.getByRole("treeitem", { name: /^Weitere .*laden$/ }).click();
    await tree.getByRole("treeitem", { name: "Bad Oswald" }).waitFor({ state: "visible" });
    expect(await tree.getByRole("treeitem", { name: "Küche Lindqvist" }).count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a continuation the server no longer takes starts the list, and a level, again from their first page", async () => {
  const { page, context, errors } = await liveFolder("ordner-alter-cursor");
  try {
    await shown(page, "Rundgang Aufmaß.mp4");
    const asked = calls
      .filter((call) => call.startsWith("entries?") && new URLSearchParams(call.slice(8)).get("path") === folders.folderPath)
      .map((call) => new URLSearchParams(call.slice(8)).get("after"));
    expect(asked).toEqual(["stale", null]);
    expect(await page.getByText("Weitere Einträge ließen sich nicht laden.").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
  stale.add(`${folders.folderPath}/Aufmaß:c2`);
  const tree = await liveFolder("ordner-baum-geaendert");
  try {
    const grid = tree.page.getByRole("treegrid");
    await grid.locator("tr[data-tree-row]", { hasText: "Aufmaß" }).first().focus();
    await tree.page.keyboard.press("ArrowRight");
    await shown(tree.page, "Skizze Ecke.png");
    // the level's end loads its next page by itself
    await shown(tree.page, "Skizze Wand.png");
    const asked = calls.filter((call) => call.includes("Aufm")).map((call) => new URLSearchParams(call.slice(8)).get("after"));
    expect(asked).toEqual([null, "c2", null, "c2"]);
    expect(await grid.locator("tr[data-tree-row]", { hasText: "Skizze Ecke.png" }).count()).toBe(1);
    expect(tree.errors).toEqual([]);
  } finally {
    await tree.context.close();
  }
}, 90_000);

test("a search Files does not take, typed on a search page, goes through the address: the search leaves, the folder comes", async () => {
  const { page, context, errors } = await liveFolder("suche");
  try {
    const words = "eins zwei drei vier fünf sechs sieben acht neun";
    const field = page.getByRole("searchbox", { name: "In diesem Ordner suchen" });
    await field.fill(words);
    const leaving = page.waitForRequest((request) => new URL(request.url()).pathname === "/app/filesv2");
    await field.press("Enter");
    const address = new URL((await leaving).url()).searchParams;
    // the folder's own address with the refused words, which the server shows whole with its note
    expect(address.get("q")).toBe(words);
    expect(address.get("path")).toBe(folders.folderPath);
    expect(address.get("sort")).toBeNull();
    // the search page may page on its own hits; the refused words never reach the API
    expect(calls.filter((call) => call.startsWith("search?") && new URLSearchParams(call.slice(7)).get("q") === words)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a continuation that stays stale starts the list again once, then stops and offers to try again", async () => {
  const { page, context, errors } = await liveFolder("ordner-ewig-alter-cursor");
  try {
    await shown(page, "Weitere Einträge konnten nicht geladen werden.");
    const asked = () =>
      calls
        .filter((call) => call.startsWith("entries?") && new URLSearchParams(call.slice(8)).get("path") === folders.staleFolder)
        .map((call) => new URLSearchParams(call.slice(8)).get("after"));
    expect(asked()).toEqual(["stale-forever", null, "stale-forever"]);
    await settled(page);
    expect(asked()).toHaveLength(3);
    // the person's retry may start it again once
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await page.waitForFunction(() => document.body.textContent?.includes("Weitere Einträge konnten nicht geladen werden."));
    expect(asked().length).toBeGreaterThan(3);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("the search of Files stands beside Neu at the top of the sidebar", async () => {
  const { page, context, errors } = await open(Object.keys(expectations)[0]!, 1440, 900);
  try {
    await settled(page);
    // #5191: the search is a symbol beside the main action at the top of the sidebar, not an entry of its list
    const nav = page.locator('[data-k2-part="Nav"]');
    expect(await nav.locator(".k2-nav-title").getByRole("button", { name: "Dateien suchen", exact: true }).count()).toBe(1);
    expect(await nav.getByText("Dateien suchen", { exact: true }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("the address keeps open levels by path, the last six opened, a level after the one it lies in", async () => {
  const { page, context, errors } = await liveFolder("ordner-baum");
  try {
    const grid = page.getByRole("treegrid");
    const toggle = async (name: string, key: string) => {
      await grid.locator("tr[data-tree-row]", { hasText: name }).first().focus();
      await page.keyboard.press(key);
    };
    const open = () => page.evaluate(() => new URLSearchParams(location.search).getAll("open"));
    await toggle("Aufmaß", "ArrowRight");
    await shown(page, "Pläne");
    await toggle("Pläne", "ArrowRight");
    await shown(page, "Plan A.pdf");
    // closed and opened again, the level below it stays in the address
    await toggle("Aufmaß", "ArrowLeft");
    await toggle("Aufmaß", "ArrowRight");
    await page.waitForFunction(() => new URLSearchParams(location.search).getAll("open").length === 2);
    expect(await open()).toEqual(["Aufmaß", "Aufmaß/Pläne"]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
  const seven = await liveFolder("ordner-baum-sieben");
  try {
    const grid = seven.page.getByRole("treegrid");
    for (let index = 1; index <= 7; index++) {
      await grid
        .locator("tr[data-tree-row]", { hasText: `Raum ${index}` })
        .first()
        .focus();
      await seven.page.keyboard.press("ArrowRight");
      await seven.page.waitForFunction((name) => new URLSearchParams(location.search).getAll("open").includes(name), `Raum ${index}`);
    }
    // the oldest leaves the address and stays open here
    expect(await seven.page.evaluate(() => new URLSearchParams(location.search).getAll("open"))).toEqual([
      "Raum 2",
      "Raum 3",
      "Raum 4",
      "Raum 5",
      "Raum 6",
      "Raum 7",
    ]);
    expect(await grid.locator('tr[data-tree-row][aria-expanded="true"]', { hasText: "Raum 1" }).count()).toBe(1);
    expect(seven.errors).toEqual([]);
  } finally {
    await seven.context.close();
  }
  // a level inside a level at the budget: the oldest level without one below it leaves, never a parent before its
  // level, so the address never names a level without its parent
  const nested = await liveFolder("ordner-baum-sieben");
  try {
    const grid = nested.page.getByRole("treegrid");
    const openLevel = async (name: string, path: string) => {
      await grid.locator("tr[data-tree-row]", { hasText: name }).first().focus();
      await nested.page.keyboard.press("ArrowRight");
      await nested.page.waitForFunction((path) => new URLSearchParams(location.search).getAll("open").includes(path), path);
    };
    await openLevel("Raum 1", "Raum 1");
    await openLevel("Nische", "Raum 1/Nische");
    for (let index = 2; index <= 5; index++) await openLevel(`Raum ${index}`, `Raum ${index}`);
    // the seventh: "Raum 1/Nische" is the oldest without a level below it ("Raum 1" holds it)
    await grid.locator("tr[data-tree-row]", { hasText: "Raum 6" }).first().focus();
    await nested.page.keyboard.press("ArrowRight");
    await nested.page.waitForFunction(() => new URLSearchParams(location.search).getAll("open").includes("Raum 6"));
    expect(await nested.page.evaluate(() => new URLSearchParams(location.search).getAll("open"))).toEqual([
      "Raum 1",
      "Raum 2",
      "Raum 3",
      "Raum 4",
      "Raum 5",
      "Raum 6",
    ]);
    expect(await grid.locator('tr[data-tree-row][aria-expanded="true"]', { hasText: "Nische" }).count()).toBe(1);
    expect(nested.errors).toEqual([]);
  } finally {
    await nested.context.close();
  }
}, 90_000);

test("an open level the server could not read stays open and loads its start; a failure shows there with a retry", async () => {
  // the room between the open level and the folder after it: the level's things, or the row where they will stand
  const room = (page: Page) =>
    page.getByRole("treegrid").evaluate((grid) => {
      const top = (name: string) =>
        [...grid.querySelectorAll("tr[data-tree-row]")].find((row) => row.textContent?.includes(name))!.getBoundingClientRect().top;
      return top("Fotos Baustelle") - top("Aufmaß");
    });
  // the server's page holds the level open, with the row where its things will stand
  const still = await open("ordner-baum-offen-fehler", 1440, 900);
  const before = await room(still.page);
  await still.context.close();
  failing.add(`entries:${folders.folderPath}/Aufmaß:`);
  const { page, context, errors } = await liveFolder("ordner-baum-offen-fehler");
  try {
    await shown(page, "Weitere Einträge konnten nicht geladen werden.");
    // the failure stands in the level's own row: nothing below it moves, and the level stays open
    expect(await room(page)).toBe(before);
    expect(await page.locator('tr[data-tree-row][aria-expanded="true"]', { hasText: "Aufmaß" }).count()).toBe(1);
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await shown(page, "Skizze Ecke.png");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a level the person opens stands in the address, so a reload reads it open again", async () => {
  const { page, context, errors } = await liveFolder("ordner-baum");
  try {
    const grid = page.getByRole("treegrid");
    await grid.locator("tr[data-tree-row]", { hasText: "Aufmaß" }).first().focus();
    await page.keyboard.press("ArrowRight");
    await shown(page, "Skizze Ecke.png");
    expect(await page.evaluate(() => new URLSearchParams(location.search).getAll("open"))).toEqual(["Aufmaß"]);
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => !new URLSearchParams(location.search).has("open"));
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
  // the page the server draws for that address holds the level open, without asking for it
  const reloaded = await liveFolder("ordner-baum-offen");
  try {
    await shown(reloaded.page, "Skizze Ecke.png");
    // its first page came with the page; only its continuation may follow
    expect(calls.filter((call) => call.includes("Aufm") && !new URLSearchParams(call.slice(8)).has("after"))).toEqual([]);
    expect(reloaded.errors).toEqual([]);
  } finally {
    await reloaded.context.close();
  }
}, 90_000);

test("chosen rows bring the floating bar: its count, Verschieben, Teilen, Herunterladen, and the rest under its '…'", async () => {
  const { page, context, errors } = await liveFolder("ordner");
  try {
    const box = (name: string) => page.locator("table tbody tr").filter({ hasText: name }).getByRole("checkbox");
    await box("Angebot 2026-118.pdf").check();
    await box("Ansicht Front Eiche.jpg").check();
    const bar = page.getByRole("toolbar").filter({ hasText: "2 ausgewählt" });
    await bar.waitFor();
    for (const deed of ["Verschieben", "Teilen", "Herunterladen"]) await bar.getByRole("button", { name: deed }).waitFor();
    await shoot(page, "page-auswahl", 1440);
    // the selection stays when the window narrows, and the bar keeps the v2 rules down to the phone
    for (const [width, height] of [
      [1280, 800],
      [390, 844],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await bar.waitFor();
      if (width !== 1440) await shoot(page, "page-auswahl", width);
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
    }
    await bar.getByRole("button", { name: "Weitere Aktionen" }).click();
    const more = page.getByRole("menu").filter({ visible: true });
    await more.getByRole("menuitem", { name: "Kopieren nach …" }).waitFor();
    await more.getByRole("menuitem", { name: "Als ZIP herunterladen" }).waitFor();
    await more.getByRole("menuitem", { name: "In den Papierkorb …" }).waitFor();
    // a photo among the PDFs: no PDF deeds
    expect(await more.getByRole("menuitem", { name: "Seiten herausnehmen …" }).count()).toBe(0);
    await page.keyboard.press("Escape");
    // Verschieben asks where (image 08): it opens one level up, where the things' folder says they lie there; a click
    // chooses a folder, its arrow opens it, and the button says where they go
    await bar.getByRole("button", { name: "Verschieben" }).click();
    const dialog = page.getByRole("dialog", { name: "2 Einträge verschieben" });
    await dialog.getByText("hier liegen sie gerade").waitFor();
    await dialog.getByRole("button", { name: "Bad Oswald", exact: true }).click();
    await dialog.getByRole("button", { name: "Nach „Bad Oswald“" }).waitFor();
    await shoot(page, "page-verschieben", 1440);
    await dialog.getByRole("button", { name: "„Küche Lindqvist“ öffnen" }).click();
    await dialog.getByRole("button", { name: "Aufmaß", exact: true }).click();
    await dialog.getByRole("button", { name: "Nach „Aufmaß“" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("2 Einträge verschoben").waitFor();
    expect(calls.filter((call) => call.startsWith("move:"))).toEqual([
      `move:${folders.folderPath}/Angebot 2026-118.pdf,${folders.folderPath}/Ansicht Front Eiche.jpg>:${folders.folderPath}/Aufmaß`,
    ]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("only PDFs chosen offer to take pages out (merging needs two); Escape clears the selection and the bar leaves", async () => {
  const { page, context, errors } = await liveFolder("ordner");
  try {
    await page.locator("table tbody tr").filter({ hasText: "Angebot 2026-118.pdf" }).getByRole("checkbox").check();
    const bar = page.getByRole("toolbar").filter({ hasText: "1 ausgewählt" });
    await bar.waitFor();
    await bar.getByRole("button", { name: "Weitere Aktionen" }).click();
    const more = page.getByRole("menu").filter({ visible: true });
    await more.getByRole("menuitem", { name: "Seiten herausnehmen …" }).waitFor();
    expect(await more.getByRole("menuitem", { name: "PDFs zusammenfügen …" }).count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await bar.waitFor({ state: "hidden" });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("'Teilen …' of a row makes a public link in its dialog and shows it once there", async () => {
  const { page, context, errors } = await liveFolder("ordner");
  try {
    const row = page.locator("table tbody tr").filter({ hasText: "Angebot 2026-118.pdf" });
    await row.hover();
    await row.locator("td[data-row-menu] > .k2-btn").click();
    await page.getByRole("menu").filter({ visible: true }).getByRole("menuitem", { name: "Teilen …" }).click();
    const dialog = page.getByRole("dialog", { name: "Öffentlich teilen" });
    await dialog.waitFor();
    // as in the mockup: seven days unless the person chooses otherwise, and the foot says what the link allows
    await dialog.getByText("Wer den Link hat, kann die Datei 7 Tage lang laden.").waitFor();
    // every button of the foot stands whole inside the dialog
    const frame = (await dialog.boundingBox())!;
    for (const name of ["Abbrechen", "Link erstellen"]) {
      const button = (await dialog.getByRole("button", { name, exact: true }).boundingBox())!;
      expect(button.x >= frame.x && button.x + button.width <= frame.x + frame.width).toBe(true);
    }
    await shoot(page, "page-teilen", 1440);
    await dialog.getByRole("button", { name: "Link erstellen" }).click();
    await dialog.getByRole("button", { name: "Link kopieren" }).waitFor();
    expect(await dialog.getByRole("textbox").first().inputValue()).toBe("https://cloud.test/s/abc");
    expect(calls.filter((call) => call.startsWith("share:"))).toEqual([
      `share:download:${folders.folderPath}/Angebot 2026-118.pdf:Angebot 2026-118.pdf:7d`,
    ]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

for (const [width, height] of [
  [1280, 800],
  [390, 844],
] as const)
  test(`a file opens beside its folder at ${width} px, with the way back to the folder`, async () => {
    const { page, context, errors } = await open("ordner-datei", width, height);
    try {
      await page.getByRole("button", { name: "Öffnen" }).filter({ visible: true }).first().waitFor({ state: "visible" });
      if (width === 390) {
        await page.getByRole("link", { name: "Zurück zum Ordner" }).filter({ visible: true }).first().waitFor({ state: "visible" });
        // the folder's "Neu" does not float over the file
        expect(await page.getByRole("button", { name: "Neu" }).filter({ visible: true }).count()).toBe(0);
      }
      // beside the folder: its list stays in view with the open file marked
      else await page.locator("table tbody tr[aria-current]").filter({ visible: true }).first().waitFor({ state: "visible" });
      await shoot(page, "page-datei", width);
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
