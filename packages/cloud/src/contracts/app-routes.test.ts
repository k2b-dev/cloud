import { expect, test } from "bun:test";
import { appRouteOwner, buildAppRoutesDetailed, buildRouteTable, matchRoute } from "./app-routes";
import type { AppRegistryEntry } from "./registry";

const app = (id: string, routes: string[]): AppRegistryEntry => ({
  id,
  name: id,
  icon: "ti ti-box",
  description: id,
  baseUrl: `http://${id}:3000`,
  routes,
  startedAt: 0,
});
const core = app("core", ["/", "/admin"]);
/** Where the gateway sends the path: its accepted declarations first, then the longest prefix. */
const gateway = (apps: AppRegistryEntry[], path: string) =>
  matchRoute(buildRouteTable(buildAppRoutesDetailed(apps).routes), path)?.appId ?? null;

test.each([
  ["a prefix reserved for another app", [app("freeipa", ["/app/notes/receive"]), app("notes", ["/app/notes"])], "/app/notes/receive"],
  [
    "a duplicate prefix that sorts after another app",
    [app("freeipa", ["/admin/freeipa"]), app("aaa-callbacks", ["/admin/freeipa"])],
    "/admin/freeipa/accounts",
  ],
  [
    "an encoded prefix the gateway drops",
    [app("freeipa", ["/receive/%2Fcallback"]), app("receiver", ["/receive"])],
    "/receive/%2Fcallback",
  ],
] as const)("a path FreeIPA declares through %s belongs to nobody for certain", (_case, apps, path) => {
  const all = [core, ...apps];
  expect(gateway(all, path)).not.toBe("freeipa");
  expect(appRouteOwner(all, path)).toBeNull();
});

test("a duplicate prefix that FreeIPA wins today is still uncertain", () => {
  const apps = [core, app("freeipa", ["/admin/freeipa"]), app("zzz", ["/admin/freeipa"])];
  expect(gateway(apps, "/admin/freeipa/accounts")).toBe("freeipa");
  expect(appRouteOwner(apps, "/admin/freeipa/accounts")).toBeNull();
});

test("a dropped declaration makes only the paths below it uncertain", () => {
  const apps = [core, app("freeipa", ["/admin/freeipa"]), app("zzy", ["/admin/freeipa/callback"]), app("zzz", ["/admin/freeipa/callback"])];
  expect(appRouteOwner(apps, "/admin/freeipa/callback/x")).toBeNull();
  expect(appRouteOwner(apps, "/admin/freeipa/accounts")).toBe("freeipa");
});

test("a path with one certain owner names it, as the gateway does", () => {
  const apps = [core, app("freeipa", ["/admin/freeipa", "/api/freeipa"]), app("callbacks", ["/admin/freeipa/callback"])];
  for (const [path, owner] of [
    ["/admin/freeipa/accounts", "freeipa"],
    ["/admin/freeipa/callback", "callbacks"],
    ["/admin/freeipa//callback", "callbacks"],
    ["/admin/people", "core"],
    ["/app/missing/x", null],
  ] as const) {
    expect(gateway(apps, path)).toBe(owner);
    expect(appRouteOwner(apps, path)).toBe(owner);
  }
});

test("the gateway's own declarations never route, so they never make a path uncertain", () => {
  const apps = [core, app("freeipa", ["/admin/freeipa"]), app("gateway", ["/admin/freeipa"])];
  expect(appRouteOwner(apps, "/admin/freeipa/accounts")).toBe("freeipa");
});
