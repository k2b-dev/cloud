import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { AppRegistryEntry } from "@k2b/cloud/contracts";
import * as services from "@k2b/cloud/services";
import { createLoginRedirectUrl } from "@k2b/cloud/shared";
import { useUnitClients } from "../../../../../scripts/fixtures/unit-clients";
import { cloudHostSet, type DomainSnapshot } from "./app-domains";
import { APPS_SETTLE_MS, createAvailability, VANISHED_APP_MS } from "./availability";
import { createGatewayHandler } from "./handler";
import { createProxyStats, NOT_FOUND_PAGE_PATH } from "./proxy";
import { buildAppRoutes } from "./routes";
import { buildRouteTable, type RouteTable } from "./trie";

useUnitClients();

const START = Date.UTC(2026, 10, 16, 13, 0);
const BARE = "Bad Gateway — no app registered for this path";
const page = { Accept: "text/html,application/xhtml+xml" };

const entry = (id: string, baseUrl: string, routes: string[]): AppRegistryEntry => ({
  id,
  name: id,
  icon: "box",
  description: "",
  baseUrl,
  routes,
});

const servers: Array<{ stop: (closeActiveConnections?: boolean) => unknown }> = [];
let telemetry: ReturnType<typeof spyOn>;
beforeEach(() => {
  telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
});
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
  telemetry.mockRestore();
});

/** Core answers every address it does not know with its 404 page; every app answers 200 with its own name. */
const fixture = () => {
  let clock = START;
  const core: Array<{ method: string; url: string; headers: Headers }> = [];
  const apps: string[] = [];
  const coreServer = Bun.serve({
    port: 0,
    fetch: (req) => {
      const url = new URL(req.url);
      core.push({ method: req.method, url: url.pathname + url.search, headers: req.headers });
      // A visitor without a session is sent to sign in, and back to what Core was asked for.
      if (req.headers.has("X-Sign-In")) return new Response(null, { status: 302, headers: { Location: createLoginRedirectUrl(req.url) } });
      return new Response("page not found", { status: 404, headers: { "Content-Type": "text/html" } });
    },
  });
  const appServer = Bun.serve({
    port: 0,
    fetch: (req) => {
      apps.push(new URL(req.url).pathname);
      return new Response("app");
    },
  });
  servers.push(coreServer, appServer);
  const availability = createAvailability({ now: () => clock });
  availability.setBranding({ name: "Musterverein Cloud", timeZone: "Europe/Berlin", locale: "en" });
  let table: RouteTable = buildRouteTable([]);
  const registered = {
    core: entry("core", coreServer.url.href, ["/", "/_ssr"]),
    files: entry("files", appServer.url.href, ["/app/files"]),
    reports: entry("reports", appServer.url.href, ["/api/reports"]),
  };
  /** A confirmed registry snapshot, as the runtime applies it. */
  const register = (...entries: AppRegistryEntry[]) => {
    availability.updateApps(entries);
    table = buildRouteTable(buildAppRoutes(entries));
  };
  const snapshot: DomainSnapshot = {
    cloudHosts: cloudHostSet("https://cloud.test", ["http://gateway:3000"], false),
    domainsReady: true,
    domains: new Map([["site.test", { host: "site.test", appId: "files", redirectTo: null, createdAt: "2026-10-30T00:00:00Z" }]]),
    apps: new Map([["files", { ...registered.files, public: true }]]),
    development: false,
  };
  const stats = createProxyStats();
  const handle = createGatewayHandler({
    snapshot: () => snapshot,
    table: () => table,
    stats,
    log: () => {},
    health: () => Response.json({ status: "ok" }),
    storage: async () => new Response("storage"),
    rate: async () => null,
    availability,
    now: () => clock,
  });
  const request = async (path: string, init: RequestInit = {}, host = "cloud.test") => {
    const headers = new Headers(init.headers);
    headers.set("Host", host);
    const response = await handle(
      new Request(`http://transport.test${path}`, { ...init, headers }),
      { timeout: () => {}, upgrade: () => false },
      { address: "203.0.113.7", forwardedFor: "203.0.113.7" },
    );
    if (!response) throw new Error("Unexpected upgrade");
    return response;
  };
  const running = () => {
    register(registered.core, registered.files, registered.reports);
    clock += APPS_SETTLE_MS;
  };
  return { request, register, registered, running, core, apps, stats, tick: (ms: number) => (clock += ms) };
};

test.each([
  "/app/invented",
  "/app/invented/deep/er?token=private#part",
  "/app//invented",
  "//app/invented",
  "/app/Files",
  "/app/files%2Fsettings",
  "/app/%2e%2e%2F%2e%2e%2Fapi%2Freports",
  "/app/invented%5C..%5Cfiles",
  `/app/${"a".repeat(8_000)}`,
])("opening %s shows Core's page and asks Core only for the made-up address", async (path) => {
  const f = fixture();
  f.running();
  const response = await f.request(path, {
    headers: { ...page, Cookie: "session_token=abc", "Accept-Language": "de", "X-Cloud-Public-Host": "forged.test" },
  });
  expect(response.status).toBe(404);
  expect(await response.text()).toBe("page not found");
  expect(f.core.map(({ method, url }) => `${method} ${url}`)).toEqual([`GET ${NOT_FOUND_PAGE_PATH}`]);
  expect(f.core[0]!.headers.get("Cookie")).toBe("session_token=abc");
  expect(f.core[0]!.headers.get("Accept-Language")).toBe("de");
  expect(f.core[0]!.headers.get("X-Cloud-Public-Host")).toBeNull();
  expect(f.apps).toEqual([]);
  expect(f.stats.noRouteCount).toBe(1);
  expect(telemetry).toHaveBeenCalledTimes(1);
  expect(telemetry.mock.calls[0]![0]).toMatchObject({
    appId: "gateway",
    routePrefix: "(unmatched)",
    status: 404,
    errorKind: "unmatched_route",
  });
  // The same redacted template as before, when the same address got the bare answer: never the query.
  await f.request(path, { method: "POST", headers: page });
  const [opened, posted] = telemetry.mock.calls.map((call: unknown[]) => (call[0] as { pathTemplate: string }).pathTemplate);
  expect(opened).toBe(posted!);
  expect(opened).not.toContain("private");
});

test("a visitor who must sign in comes back to the address they opened", async () => {
  const f = fixture();
  f.running();
  const login = async (path: string) => (await f.request(path, { headers: { ...page, "X-Sign-In": "1" } })).headers.get("Location");
  expect(await login("//app/invented/x?tab=2")).toBe("/auth/login?redirectTo=%2Fapp%2Finvented%2Fx%3Ftab%3D2");
  // As on every other invented address.
  expect(await login("/something-invented?tab=2")).toBe("/auth/login?redirectTo=%2Fsomething-invented%3Ftab%3D2");
});

test("HEAD gets the same status without a body", async () => {
  const f = fixture();
  f.running();
  const response = await f.request("/app/invented", { method: "HEAD", headers: page });
  expect(response.status).toBe(404);
  expect(await response.text()).toBe("");
  expect(f.core.map(({ method, url }) => `${method} ${url}`)).toEqual([`HEAD ${NOT_FOUND_PAGE_PATH}`]);
});

test.each<[string, RequestInit]>([
  ["a request without Accept", {}],
  ["a script or data read", { headers: { Accept: "*/*" } }],
  ["a JSON read", { headers: { Accept: "application/json" } }],
  ["a service worker script", { headers: { ...page, "Service-Worker": "script" } }],
  ["a POST", { method: "POST", headers: page, body: "x" }],
  ["a PUT", { method: "PUT", headers: page }],
  ["a PATCH", { method: "PATCH", headers: page }],
  ["a DELETE", { method: "DELETE", headers: page }],
  ["OPTIONS", { method: "OPTIONS", headers: page }],
])("%s keeps the answer it had", async (_name, init) => {
  const f = fixture();
  f.running();
  const response = await f.request("/app/invented", init);
  expect(response.status).toBe(502);
  expect(response.headers.get("Retry-After")).toBe("5");
  expect(await response.text()).toBe(BARE);
  expect(f.core).toEqual([]);
});

test("a WebSocket keeps the answer it had", async () => {
  const f = fixture();
  f.running();
  const response = await f.request("/app/invented", { headers: { ...page, Upgrade: "websocket", Origin: "https://cloud.test" } });
  expect(response.status).toBe(502);
  expect(await response.text()).toBe("WebSocket: no app registered for this path");
  expect(f.core).toEqual([]);
});

/** The body a browser gets when it opens `/app/files`. */
const openFiles = async (f: ReturnType<typeof fixture>) => (await f.request("/app/files", { headers: page })).text();

test("while the gateway starts, no app is called unknown", async () => {
  const f = fixture();
  // No registry snapshot yet.
  expect(await openFiles(f)).toBe(BARE);
  // The gateway starts before Core: an empty registry for the whole wait does not use it up.
  f.register();
  f.tick(APPS_SETTLE_MS);
  expect(await openFiles(f)).toBe(BARE);
  // Core is there first; the other apps still register.
  f.register(f.registered.core);
  expect(await openFiles(f)).toBe(BARE);
  f.tick(APPS_SETTLE_MS - 1);
  expect(await openFiles(f)).toBe(BARE);
  expect(f.core).toEqual([]);
  f.register(f.registered.core, f.registered.files);
  expect(await openFiles(f)).toBe("app");
  // Sixty seconds after Core appeared, a name that no app has is unknown.
  f.tick(1);
  expect((await f.request("/app/invented", { headers: page })).status).toBe(404);
});

test("other apps without Core do not start the wait", async () => {
  const f = fixture();
  f.register(f.registered.reports);
  f.tick(APPS_SETTLE_MS);
  expect(await openFiles(f)).toBe(BARE);
  f.register(f.registered.core, f.registered.reports);
  f.tick(APPS_SETTLE_MS - 1);
  expect(await openFiles(f)).toBe(BARE);
  f.tick(1);
  expect((await f.request("/app/files", { headers: page })).status).toBe(404);
});

test("after Core was away for a moment, the wait counts anew", async () => {
  const f = fixture();
  f.running();
  f.register(f.registered.files);
  f.tick(1_000);
  f.register(f.registered.core, f.registered.files);
  expect(await (await f.request("/app/invented", { headers: page })).text()).toBe(BARE);
  f.tick(APPS_SETTLE_MS);
  expect((await f.request("/app/invented", { headers: page })).status).toBe(404);
});

test("after everything was away long enough to be forgotten, Core's return starts the wait", async () => {
  const f = fixture();
  f.running();
  f.register();
  f.tick(VANISHED_APP_MS + 60_000);
  f.register(f.registered.core);
  f.tick(APPS_SETTLE_MS - 1);
  expect(await openFiles(f)).toBe(BARE);
  expect(f.core).toEqual([]);
  f.register(f.registered.core, f.registered.files);
  expect(await openFiles(f)).toBe("app");
});

test("an app that just left keeps its own page until it counts as gone", async () => {
  const f = fixture();
  f.running();
  f.register(f.registered.core);
  const response = await f.request("/app/files", { headers: page });
  expect(response.status).toBe(503);
  expect(await response.text()).toContain("files");
  expect(f.core).toEqual([]);
  f.tick(VANISHED_APP_MS);
  expect((await f.request("/app/files", { headers: page })).status).toBe(404);
});

test("a registered app without pages is not unknown", async () => {
  const f = fixture();
  f.running();
  expect(await (await f.request("/app/reports", { headers: page })).text()).toBe(BARE);
  expect(f.core).toEqual([]);
});

test("an app's own domain still asks only that app", async () => {
  const f = fixture();
  f.running();
  expect(await (await f.request("/app/invented", { headers: page }, "site.test")).text()).toBe("app");
  expect(f.apps).toEqual(["/_cloud/public/app/invented"]);
  expect(f.core).toEqual([]);
});

test("while Core is missing, no app is called unknown", async () => {
  const f = fixture();
  // Core was never there: the bare answer.
  f.register(f.registered.files);
  f.tick(APPS_SETTLE_MS);
  expect(await (await f.request("/app/invented", { headers: page })).text()).toBe(BARE);
  // Core left a moment ago: its own "unavailable" page, which the gateway already gave before.
  f.register(f.registered.core, f.registered.files);
  f.tick(APPS_SETTLE_MS);
  f.register(f.registered.files);
  expect((await f.request("/app/invented", { headers: page })).status).toBe(503);
  expect(f.core).toEqual([]);
});

test("an app cannot take Core's place by claiming the address Core is asked for", async () => {
  const f = fixture();
  f.register(f.registered.core, entry("files", f.registered.files.baseUrl, [NOT_FOUND_PAGE_PATH]));
  f.tick(APPS_SETTLE_MS);
  expect(await (await f.request("/app/invented", { headers: page })).text()).toBe(BARE);
  expect(f.apps).toEqual([]);
});
