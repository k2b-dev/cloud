import { spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { loadShellAssets, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { Hono } from "hono";
import type { Browser, BrowserContext, Locator, Page, WebSocketRoute } from "playwright";
import { pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { cloudShellSheets } from "../../../../../../scripts/fixtures/cloud-shell-sheets";
import { stubRailSnapshot } from "../../../../../../tests/fixtures/rail-snapshot";
import type { FilesScreenProps } from "./FilesScreen";
import { type FakeFiles, ME, NOW } from "./files-server.fixture";
import { readPlace } from "./place";

// The pages of Files in the real Cloud shell, for browser tests: every address is drawn by the real page for the server
// in memory, and the screen is alive in it. So a reload, Back and a link behave as in Cloud.

const root = mkdtempSync(join(tmpdir(), "files-shell-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: frontend } = await import("./page");
const { entriesService, storagesService } = await import("../service");
const liveModule = await import("../service/live");

const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
const cloud = resolve(import.meta.dir, "../../../../../../packages/cloud");
const user = {
  id: ME,
  uid: "mara.weiss",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Mara",
  sn: "Weiss",
  displayName: "Mara Weiss",
  mail: "mara.weiss@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;
const app = (id: string, name: string, icon: string) => ({ id, name, icon: `ti ti-${icon}`, description: "", routes: [`/app/${id}`] });
const runtime = {
  apps: [
    app("chat", "Chat", "message"),
    app("files", "Files", "folders"),
    app("mail", "Mail", "mail"),
    app("spaces", "Spaces", "layout-kanban"),
  ],
} as unknown as CloudRuntime;

/** The scripts by their path, split like the ones Cloud sends: what loads later is no part of what starts the page. */
const buildHarness = async (): Promise<Map<string, string>> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "Files.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    splitting: true,
    naming: { entry: "start.js", chunk: "[hash].js" },
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-files-shell",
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
  if (!build.success) throw new AggregateError(build.logs, "The screen of Files could not be built for the browser");
  return new Map(
    await Promise.all(build.outputs.map(async (output) => [`/__files/${basename(output.path)}`, await output.text()] as const)),
  );
};

const buildAssets = async (): Promise<ShellAssets> => {
  // Files has no styles of its own: everything on its pages comes from Cloud's shared sheet.
  const none = resolve(root, "none.css");
  await Bun.write(none, "");
  return loadShellAssets(await cloudShellSheets({ id: "files", css: none }, cloud));
};

let parts: Promise<{ harness: Map<string, string>; assets: ShellAssets }> | undefined;
export const prepareShell = () =>
  (parts ??= Promise.all([buildHarness(), buildAssets()]).then(([harness, assets]) => ({ harness, assets })));

const drawPage = async (files: FakeFiles, url: URL, locale: string): Promise<{ status: number; html: string }> => {
  const down = (await files.before({ method: "PAGE", path: url.pathname })) === "offline";
  const unread = (await files.before({ method: "PAGE", path: "/storages" })) === "offline";
  const gone = (id: string) =>
    files.storages.find((storage) => storage.id === id && storage.deletedAt && storage.permission === "admin") ?? null;
  const spies = [
    spyOn(storagesService, "get").mockImplementation(async (_caller, id) => {
      const data = gone(id);
      return data ? { ok: true, data } : { ok: false, error: { code: "NOT_FOUND", message: "", status: 404 } };
    }),
    stubRailSnapshot(),
    spyOn(liveModule, "liveCursor").mockResolvedValue("1"),
    spyOn(storagesService, "all").mockImplementation(async () => {
      if (unread) throw new Error("unavailable");
      return { ok: true, data: files.listed() };
    }),
    spyOn(entriesService, "view").mockImplementation(async (_caller, id, query) => {
      if (down) throw new Error("unavailable");
      const view = files.view(id, query);
      return view ? { ok: true, data: view } : { ok: false, error: { code: "NOT_FOUND", message: "", status: 404 } };
    }),
  ];
  try {
    const server = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    server.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user });
      c.set("user", user);
      c.set("accessSubject", { type: "user", userId: user.id });
      c.set("credentialKind", "session");
      c.set("runtime", runtime);
      await next();
    });
    server.get("/app/files", ...frontend);
    server.get("/app/files/:id", ...frontend);
    const response = await server.request(`${url.pathname}${url.search}`, { headers: { "Accept-Language": locale } });
    const home = unread ? undefined : files.listed().find((storage) => storage.personal)?.id;
    const place = readPlace(url, home ?? null);
    const props: FilesScreenProps = {
      place,
      view: place && !down ? files.view(place.id, { ...place, limit: 200 }) : null,
      deleted: place && !down ? gone(place.id) : null,
      failed: down || (unread && !place),
      storages: unread ? null : files.listed(),
      cursor: "1",
      now: NOW,
      timeZone: "Europe/Berlin",
      viewer: { id: user.id, name: user.displayName, avatarHash: user.avatarHash },
    };
    const extra = `<script type="application/json" id="files-props">${JSON.stringify(props).replaceAll("<", "\\u003c")}</script><script type="module" src="/__files/start.js"></script>`;
    return { status: response.status, html: (await response.text()).replace("</body>", () => `${extra}</body>`) };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

/** The files of the page opened last. A browser takes a download past the routes of the page, so a real server hands them out. */
let handsOut: FakeFiles | undefined;
let origin: string | undefined;
const startServer = () => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const id = new URL(request.url).pathname.match(/^\/api\/files\/entries\/([^/]+)\/content$/)?.[1];
      const name = id && handsOut?.entries.get(id)?.name;
      if (!name) return new Response("Not Found", { status: 404 });
      return new Response(`content of ${name}`, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        },
      });
    },
  });
  server.unref();
  return server.url.origin;
};

/** Longer than something must have stood at its place before Files takes a press on it. */
export const SEEN_MS = 400;
/** A press by a person, who needs a moment to see what is there. */
export const press = async (what: Locator, how: "click" | "dblclick" | "tap" = "click", options?: { button?: "right" }) => {
  await what.scrollIntoViewIfNeeded();
  await Bun.sleep(SEEN_MS);
  await what[how](options);
};

export type OpenFiles = { tab: Page; context: BrowserContext; errors: string[]; downloads: string[] };

/** Opens an address of Files as somebody signed in would see it. The clock of the page stands still at `NOW`. */
export const openFiles = async (
  browser: Browser,
  files: FakeFiles,
  {
    path = "/app/files",
    width = 1440,
    locale = "de",
    wait = true,
  }: { path?: string; width?: number; locale?: string; wait?: boolean } = {},
): Promise<OpenFiles> => {
  const { harness, assets } = await prepareShell();
  origin ??= startServer();
  handsOut = files;
  files.locale = locale;
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    deviceScaleFactor: 1,
    ...(phone && browser.browserType().name() !== "firefox" ? { isMobile: true, hasTouch: true } : {}),
    reducedMotion: "reduce",
    colorScheme: "light",
    locale,
    timezoneId: "Europe/Berlin",
  });
  const sockets = new Map<WebSocketRoute, Map<string, { channel: string; scope: { storageId?: string } }>>();
  await context.routeWebSocket(/\/api\/files\/live/, (socket) => {
    const subscriptions = new Map<string, { channel: string; scope: { storageId?: string } }>();
    sockets.set(socket, subscriptions);
    socket.onClose(() => void sockets.delete(socket));
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      if (message.t === "unsub") subscriptions.delete(message.id);
      if (message.t !== "sub") return;
      subscriptions.set(message.id, message);
      socket.send(JSON.stringify({ t: "ready", id: message.id, cursor: message.after ?? "1" }));
    });
  });
  let cursor = 1;
  files.send = (data) => {
    cursor++;
    for (const [socket, subscriptions] of sockets)
      for (const [id, { channel, scope }] of subscriptions)
        if (channel === "all" || scope.storageId === data.storageId)
          socket.send(JSON.stringify({ t: "event", id, cursor: String(cursor), data }));
  };
  files.revoke = (storage) => {
    for (const [socket, subscriptions] of sockets)
      for (const [id, { scope }] of subscriptions)
        if (scope.storageId === storage) socket.send(JSON.stringify({ t: "revoked", id, code: "access_denied" }));
  };
  const downloads: string[] = [];
  await context.route("**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort("blockedbyclient");
    // The page's own scripts: the harness stands in for the island of Files, the others stay as the server drew them.
    if (url.pathname.startsWith("/app/files/_ssr/")) return route.fulfill({ contentType: "text/javascript", body: "" });
    if (/^\/app\/files(\/|$)/.test(url.pathname)) {
      const { status, html } = await drawPage(files, url, locale);
      return route.fulfill({ status, contentType: "text/html; charset=utf-8", body: html });
    }
    const script = harness.get(url.pathname);
    if (script !== undefined) return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
    if (/^\/api\/files\/entries\/[^/]+\/content$/.test(url.pathname)) return route.continue();
    if (url.pathname.startsWith("/api/files/")) {
      const reply = await files.answer(request.method(), url, request.postDataBuffer());
      if (reply === "offline") return route.abort("connectionrefused").catch(() => {});
      return route.fulfill({ status: reply.status, contentType: "application/json", body: JSON.stringify(reply.body) }).catch(() => {});
    }
    if (url.pathname === "/api/accounts/entities")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(files.find(url.searchParams.get("search") ?? "", url.search)),
      });
    // No other application offers files, so an upload comes from the device.
    if (url.pathname === "/api/capabilities/v1/catalog")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ protocolVersion: 2, apps: [], page: { hasMore: false } }),
      });
    if (await assets.serve(route, url)) return;
    if (request.resourceType() === "script") return route.fulfill({ contentType: "text/javascript", body: "" });
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  // Only the date stands still. Playwright's own clock also takes away how the page was reached, which Files asks for.
  await tab.addInitScript((now) => {
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...parts: unknown[]) {
        super(...((parts.length ? parts : [now]) as [number]));
      }
      static override now() {
        return now;
      }
    } as DateConstructor;
  }, Date.parse(NOW));
  const errors = pageErrors(tab);
  tab.on("download", (download) => void downloads.push(download.url().split("/").at(-2) ?? ""));
  const traces: string[] = [];
  tab.on("pageerror", (error) => void traces.push(error.stack ?? error.message));
  await tab.goto(`${origin}${path}`);
  await tab.waitForSelector("body[data-ready]", { state: "attached" }).catch(async (error: unknown) => {
    const shown = (await tab.content()).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, "").slice(0, 2_000);
    throw new Error(`Files did not start: ${traces.join("\n")}\n${shown}`, { cause: error });
  });
  if (wait) {
    await tab.evaluate(() => document.fonts.ready.then(() => undefined));
    await settled(tab);
  }
  return { tab, context, errors, downloads };
};

const axeSource = await Bun.file(createRequire(resolve(ui, "package.json")).resolve("axe-core/axe.min.js")).text();
/** What axe finds against WCAG 2.0 and 2.1 A and AA, one line per rule and element. */
export const axeViolations = async (tab: Page): Promise<string[]> => {
  await tab.addScriptTag({ content: axeSource });
  return tab.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: { run: (context: Document, options: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> };
    };
    const { violations } = await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });
    return violations.flatMap(({ id, nodes }) => nodes.map(({ target }) => `${id}: ${target.join(" ")}`));
  });
};
