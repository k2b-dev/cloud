import { expect, test } from "bun:test";
import type { AuthContext } from "@k2b/cloud/server";
import { appPublicRouteMatcher, requireAppAccess } from "@k2b/cloud/server/middleware/app-access";
import { Hono } from "hono";
import { prepareNoTransformRouterTest } from "../../../../../scripts/fixtures/no-transform";
import { stubConnections } from "../../../../../scripts/fixtures/platform";
import { app } from "./config";

prepareNoTransformRouterTest();
// The start route for apps reads the connections once, when it is created.
stubConnections({ nats: { servers: ["nats://127.0.0.1:1"], namespace: "test-unit", replicas: 1, ignoreClusterUpdates: true } });
const { router } = await import("./router");

/** Core's private namespace, read from the real mounts. `ALL` entries are middleware, not an endpoint. */
const internalRoutes = router.routes.filter((route) => route.method !== "ALL" && route.path.split("/").includes("_internal"));
const example = (pattern: string) => pattern.replace(/:[A-Za-z]+(\{[^}]*\})?/g, "example").replace(/\*$/, "example");

// Callers in this namespace are services: they hold a signed proof or a shared secret, never a session. A route that
// is mounted here but missing from `publicRoutes` therefore answers 401 to every caller, while its own test passes.
test("every mounted internal route reaches its own authentication", () => {
  const isPublic = appPublicRouteMatcher(app.meta);
  const paths = [...new Set(internalRoutes.map((route) => route.path))];
  expect(paths.length).toBeGreaterThan(20);
  expect(paths.filter((path) => !isPublic(example(path)))).toEqual([]);
});

test("a key probe without a proof is refused by the probe, not by Core's sign-in", async () => {
  const core = new Hono<AuthContext>()
    .use(requireAppAccess(app.meta, async () => new Response("Core denied", { status: 403 })))
    .route("/", router);
  for (const scope of ["identity:invoke", "oauth:issue"]) {
    const response = await core.request(`/api/_internal/identity/v1/migration-probe/${scope}`, { method: "POST", body: "{}" });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "invalid_proof" });
  }
});
