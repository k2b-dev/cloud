import { expect, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import "../../../../scripts/fixtures/authorization-preload";
import { compileCapabilities } from "../_internal/capabilities";
import { appRegistry, capabilityRegistry, listWidgets } from "../_internal/registry";
import { readNdjsonLines } from "../browser/ndjson";
import type { WidgetLoadRequest } from "../browser/widgets";
import { CAPABILITY_WIDGET_SIZE_HEADER, defineCapabilities } from "../contracts/capabilities";
import type { AppRegistryEntry } from "../contracts/registry";
import type { WidgetStreamLine } from "../contracts/widgets";
import { sql } from "../runtime/clients";
import type { AuthContext } from "../server";
import { auth } from "../server/middleware/auth";
import { requireInvocation } from "../server/middleware/invocation";
import { discoverableAppEntries } from "../services/app-discovery";
import { session } from "../services/session";
import { createTestSession } from "../services/session/session.test-fixture";
import { createCapabilityRoutes } from "./capabilities";
import { createWidgetRoutes, WIDGET_CONCURRENCY } from "./widgets";

suiteFor(
  "database",
  "nats",
  "valkey",
)("capability widgets at the app access boundary", () => {
  test("discovery and the widget stream enforce current app grants and dispatch as the person", async () => {
    const userId = crypto.randomUUID();
    const suffix = userId.slice(0, 8);
    const appX = `widget-access-x-${suffix}`;
    const appY = `widget-access-y-${suffix}`;
    const accessId = crypto.randomUUID();
    const yAccessId = crypto.randomUUID();
    const servers: ReturnType<typeof Bun.serve>[] = [];
    const calls: string[] = [];
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let holdX = false;
    let held = 0;
    let token: string | undefined;

    try {
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
        VALUES (${userId}::uuid, ${userId}, 'local', 'user', 'Widget caller')`;
      token = await createTestSession(userId);
      await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES
        (${appX}, '2026-11-01T12:00:00Z'), (${appY}, '2026-11-01T12:00:00Z')`;
      await sql`INSERT INTO auth.access (id, user_id, permission) VALUES
        (${accessId}::uuid, ${userId}::uuid, 'read'), (${yAccessId}::uuid, ${userId}::uuid, 'read')`;
      await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${appX}, ${accessId}::uuid)`;

      for (const appId of [appX, appY]) {
        const compiled = compileCapabilities(
          appId,
          defineCapabilities({
            protocolVersion: 3,
            queries: {
              overview: {
                title: "Overview",
                description: "Read the person's overview.",
                input: z.object({ note: z.string().max(40).optional().describe("A tile note.") }).strict(),
                data: z.object({}).strict(),
                openWorld: false,
                widget: { sizes: ["small", "large"], settings: { note: { label: "Note" } } },
                run: async () => {
                  throw new Error("Only the downstream app endpoint is stubbed");
                },
              },
            },
          }),
        );
        const provider = new Hono<AuthContext>().post(
          "/api/_internal/capabilities/v1/queries/overview",
          requireInvocation(() => ({
            targetAppId: appId,
            operation: "capability.query:overview",
            schemaHash: compiled.manifest.queries[0]!.schemaHash,
          })),
          async (c) => {
            calls.push(appId);
            // The real receiver verifies the signed invocation, reloads the person and installs their authority.
            expect(c.get("actor")).toMatchObject({ kind: "user", user: { id: userId } });
            expect(c.get("accessSubject")).toEqual({ type: "user", userId });
            expect(c.get("credentialKind")).toBe("invocation");
            expect(c.req.header("cookie")).toBeUndefined();
            // This is the Core-to-framework transport of CapabilityExecutionContext.widget.size.
            expect(c.req.header(CAPABILITY_WIDGET_SIZE_HEADER)).toBe("small");
            const { input } = z.object({ input: z.object({ note: z.string() }) }).parse(await c.req.json());
            if (input.note === "Submitted") return c.json({ data: {}, view: { version: 1, blocks: [{ kind: "Text", text: "Saved" }] } });
            expect(input.note).toBe("For this tile");
            if (holdX && appId === appX) {
              if (++held === WIDGET_CONCURRENCY) entered.resolve();
              await release.promise;
            }
            return c.json({
              data: {},
              view: {
                version: 1,
                blocks: [
                  {
                    kind: "Form",
                    id: "note",
                    title: "Overview",
                    fields: [{ kind: "text", name: "note", label: "Note", required: true }],
                    submit: "Show",
                    then: { query: `${appId}.query.overview` },
                  },
                ],
              },
            });
          },
        );
        const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: provider.fetch });
        servers.push(server);
        const entry: AppRegistryEntry = {
          id: appId,
          name: appId,
          icon: "ti ti-box",
          description: "Widget access fixture",
          baseUrl: server.url.origin,
          invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
          routes: [`/app/${appId}`],
          access: { kind: "grants" },
          capabilities: { protocolVersion: 3, manifestHash: compiled.manifest.manifestHash },
        };
        await appRegistry().upsert({ key: `apps/${appId}`, value: entry });
        await capabilityRegistry().upsert({ key: `capabilities/${appId}`, value: { appId, manifest: compiled.manifest } });
      }

      const core = new Hono<AuthContext>()
        .get("/catalog", auth.requireRole("authenticated"), async (c) =>
          c.json(await discoverableAppEntries(auth.getAuthority(c), await listWidgets("en"))),
        )
        .route("/api", createCapabilityRoutes())
        .route("/api", createWidgetRoutes());
      const headers = { cookie: `session_token=${token}`, "content-type": "application/json" };
      const tile = (id: string, appId: string): WidgetLoadRequest => ({
        id,
        key: `${appId}/overview`,
        size: "small",
        settings: { note: "For this tile" },
      });
      const stream = async (widgets: WidgetLoadRequest[]) => {
        const response = await core.request("/api/widgets/v1", { method: "POST", headers, body: JSON.stringify({ widgets }) });
        expect(response.status).toBe(200);
        const lines: WidgetStreamLine[] = [];
        await readNdjsonLines<WidgetStreamLine>(response, (line) => lines.push(line), "Widget access fixture");
        return lines;
      };

      const catalogResponse = await core.request("/catalog", { headers });
      expect(catalogResponse.status).toBe(200);
      const catalog = z
        .array(z.object({ appId: z.string(), widgetId: z.string(), capability: z.boolean() }))
        .parse(await catalogResponse.json());
      expect(catalog).toEqual([{ appId: appX, widgetId: "overview", capability: true }]);

      const denied = await core.request(`/api/capabilities/v1/queries/${appY}/overview`, {
        method: "POST",
        headers,
        body: JSON.stringify({ input: { note: "For this tile" } }),
      });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ code: "app_access_denied", app: appY });

      const initial = await stream([tile("allowed", appX), tile("hidden", appY)]);
      expect(initial[0]).toEqual({ type: "start", widgets: ["allowed"] });
      expect(initial).toContainEqual(
        expect.objectContaining({
          type: "widget",
          id: "allowed",
          status: "ok",
          widget: expect.objectContaining({ view: expect.anything() }),
        }),
      );
      expect(initial.some((line) => line.type === "widget" && line.id === "hidden")).toBe(false);
      expect(calls).toEqual([appX]);

      const issued = (lines: WidgetStreamLine[]) =>
        z.object({ widget: z.object({ formId: z.uuid() }) }).parse(lines.find((line) => line.type === "widget" && line.id === "allowed"))
          .widget.formId;
      const submit = async (id: string) => {
        const response = await core.request("/api/capabilities/v1/forms", {
          method: "POST",
          headers,
          body: JSON.stringify({ id, values: { note: "Submitted" } }),
        });
        expect(response.status).toBe(200);
        return response.json();
      };
      expect(await submit(issued(initial))).toEqual({ status: "done", view: { version: 1, blocks: [{ kind: "Text", text: "Saved" }] } });
      // The form proves what the app asked, never that the person still has access.
      const id = issued(await stream([tile("allowed", appX)]));
      await sql`DELETE FROM auth.app_access WHERE app_id = ${appX} AND access_id = ${accessId}::uuid`;
      expect(await submit(id)).toEqual({ status: "failed" });
      expect(calls).toEqual([appX, appX, appX]);
      await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${appX}, ${accessId}::uuid)`;

      // Admit Y at discovery, then revoke its real grant while all eight slots are held by X's endpoint.
      // This exercises the forbidden tile outcome without replacing discovery, access checks or dispatch.
      await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${appY}, ${yAccessId}::uuid)`;
      holdX = true;
      const pending = stream([
        ...Array.from({ length: WIDGET_CONCURRENCY }, (_, index) => tile(`queued-${index}`, appX)),
        tile("revoked", appY),
      ]);
      try {
        await Promise.race([
          entered.promise,
          pending.then(() => {
            throw new Error("The stream ended before all queue slots reached X");
          }),
        ]);
        await sql`DELETE FROM auth.app_access WHERE app_id = ${appY} AND access_id = ${yAccessId}::uuid`;
      } finally {
        release.resolve();
      }
      const revoked = await pending;
      expect(revoked[0]).toMatchObject({
        type: "start",
        widgets: [...Array.from({ length: WIDGET_CONCURRENCY }, (_, index) => `queued-${index}`), "revoked"],
      });
      expect(revoked).toContainEqual(
        expect.objectContaining({ type: "widget", id: "revoked", key: `${appY}/overview`, status: "forbidden" }),
      );
      expect(revoked.filter((line) => line.type === "widget" && line.status === "ok")).toHaveLength(WIDGET_CONCURRENCY);
      expect(calls.filter((appId) => appId === appY)).toHaveLength(0);
      expect(calls.filter((appId) => appId === appX)).toHaveLength(3 + WIDGET_CONCURRENCY);
      const denials = await sql`SELECT status, error_code, actor_id FROM capabilities.executions WHERE app_id = ${appY}`;
      expect(denials).toHaveLength(2);
      // The direct capability call and the queued widget are denied by the same service as the same person.
      for (const denial of denials) expect(denial).toEqual({ status: "denied", error_code: "app_access_denied", actor_id: userId });
    } finally {
      release.resolve();
      for (const server of servers) await server.stop(true);
      if (token) await session.revokeAllForUser(userId);
      for (const appId of [appX, appY]) {
        await capabilityRegistry().delete({ key: `capabilities/${appId}` });
        await appRegistry().delete({ key: `apps/${appId}` });
        await sql`DELETE FROM capabilities.executions WHERE app_id = ${appId}`;
        await sql`DELETE FROM auth.app_access_state WHERE app_id = ${appId}`;
      }
      await sql`DELETE FROM auth.access WHERE id IN (${accessId}::uuid, ${yAccessId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});
