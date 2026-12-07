import { expect, test } from "bun:test";
import type { RuntimeAppMeta } from "@k2b/cloud/contracts";
import { resolveRuntimeRoute } from "@k2b/cloud/ssr/app-navigation";
import { buildRouteTable, matchRoute } from "./trie";

// Pages decide which application owns a path with `resolveRuntimeRoute`, for example where Core may send a ticket;
// the gateway decides where the request goes with `matchRoute`. Both must name the same application for every path.
const apps = [
  { id: "core", routes: ["/", "/admin"] },
  { id: "freeipa", routes: ["/admin/freeipa", "/api/freeipa"] },
  { id: "callbacks", routes: ["/admin/freeipa/callback"] },
  { id: "notes", routes: ["/app/notes"] },
].map((app) => ({ ...app, name: app.id, icon: "ti ti-box", description: app.id })) satisfies RuntimeAppMeta[];
const table = buildRouteTable(
  apps.flatMap((app) => app.routes.map((prefix) => ({ prefix, appId: app.id, baseUrl: `http://${app.id}:3000` }))),
);

test.each([
  "/",
  "/admin",
  "/admin/people",
  "/admin/freeipa",
  "/admin/freeipa/accounts",
  "/admin/freeipa/callback",
  "/admin/freeipa/callback/x",
  "/admin/freeipa//callback",
  "//admin/freeipa/callback",
  "/admin/freeipa/callback/",
  "/admin/freeipacallback",
  "/admin/freeipa%2Fcallback",
  "/app/notes/1",
  "/app//notes/1",
])("the gateway and the pages agree who owns %s", (path) => {
  expect(resolveRuntimeRoute(apps, path)?.app.id ?? null).toBe(matchRoute(table, path)?.appId ?? null);
});

// Below `/app/<id>` the gateway answers only for the app `<id>`; the pages still name the owning prefix, and a request
// there reaches no application at all, so nothing sent there arrives anywhere else.
test.each(["/app/missing/x", "/app/notesx"])("the gateway sends %s to no application", (path) => {
  expect(matchRoute(table, path)).toBeNull();
  expect(resolveRuntimeRoute(apps, path)?.app.id).toBe("core");
});
