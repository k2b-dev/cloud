import { expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { withAdminOAuth } from "../../../../scripts/fixtures/admin-oauth";
import { useTestAppRegistry } from "../../../../scripts/fixtures/app-registry";
import { personalApiKeys } from "../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import "../../../../scripts/fixtures/authorization-preload";
import * as resources from "../_internal/app-access-resources";
import { compileCapabilities } from "../_internal/capabilities";
import { defineCapabilities } from "../contracts/capabilities";
import type { AppRegistryEntry, CapabilityRegistryEntry } from "../contracts/registry";
import * as connectionState from "../runtime/connections";
import { ok } from "../server";
import * as appAccess from "../services/app-access";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import { createResourceAppAccessRoutes } from "./app-resource-access";
import { createCapabilityRoutes } from "./capabilities";

useTestAppRegistry(["demo", "foreign"]);

suiteFor(
  "database",
  "nats",
  "valkey",
)("Core target-aware credential admission", () => {
  test(
    "app-only Write and Admin keys reach only matching Commands, reviews and resource probes",
    () =>
      withAdminOAuth(
        async ({ userId, sessionHeaders, readHeaders, writeHeaders }) => {
          const token = sessionHeaders.cookie?.replace("session_token=", "");
          if (!token) throw new Error("Missing sign-in");
          const keys = await personalApiKeys(userId, token);
          const compiled = compileCapabilities(
            "demo",
            defineCapabilities({
              protocolVersion: 3,
              commands: { open: { title: "Open", description: "Open a page", path: "/app/demo", input: z.object({}).strict() } },
              actions: {
                change: {
                  title: "Change",
                  description: "Change a record",
                  input: z.object({}).strict(),
                  data: z.object({}).strict(),
                  approval: "rememberable",
                  openWorld: false,
                  destructive: false,
                  idempotency: "none",
                  review: async () => ok({ message: "Change record", approvalScope: "record" }),
                  run: async () => ok({ data: {} }),
                },
              },
            }),
          );
          const app = (id: string): AppRegistryEntry => ({
            id,
            name: id,
            description: id,
            icon: "ti ti-box",
            baseUrl: `http://${id}:3000`,
            invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
            routes: [`/app/${id}`],
            access: { kind: "signedIn" },
          });
          const entry = (id: string): CapabilityRegistryEntry => ({
            appId: id,
            appName: id,
            appIcon: "ti ti-box",
            appDescription: id,
            endpoint: `http://${id}:3000/api/_internal/capabilities/v1`,
            manifest: { ...compiled.manifest, appId: id },
          });
          let providerCalls = 0;
          const snapshot = connectionState.connections();
          const spies = [
            spyOn(connectionState, "connections").mockReturnValue({ ...snapshot, appId: "core" }),
            spyOn(appAccess, "canUseApp").mockResolvedValue(true),
            spyOn(resources, "resourceAccessApp").mockImplementation(async (id) => ({
              ...app(id),
              access: { kind: "resources", adapters: ["record"] },
            })),
          ];
          const router = new Hono()
            .route(
              "/",
              createCapabilityRoutes({
                listApps: async () => [app("demo"), app("foreign")],
                getApp: async (id) => app(id),
                getCapability: async (id) => entry(id),
                appUrl: async () => "https://cloud.example.test",
                fetch: async () => {
                  providerCalls++;
                  return Response.json({ message: "Change record", approvalScope: "record" });
                },
              }),
            )
            .route("/probe", createResourceAppAccessRoutes({ id: "core" }));
          const request = (path: string, headers: Record<string, string>) =>
            router.request(path, {
              method: "POST",
              headers: { ...headers, "content-type": "application/json" },
              body: JSON.stringify({ input: {} }),
            });
          try {
            for (const scope of ["demo:write", "demo:admin"]) {
              const issued = await serviceAccountCredentials.createApiToken({
                serviceAccountId: keys.accountId,
                name: scope,
                scopes: [scope],
              });
              if (!issued.ok) throw new Error("Missing scoped key");
              const headers = { authorization: `Bearer ${issued.data.token}` };
              for (const [suffix, success] of [
                ["/capabilities/v1/commands/demo/open", 200],
                ["/capabilities/v1/actions/demo/change/review", 200],
                ["/probe/apps/demo", 204],
              ] as const) {
                const response = await request(suffix, headers);
                expect({ scope, path: suffix, status: response.status, error: response.ok ? null : await response.json() }).toMatchObject({
                  status: success,
                });
                const before = providerCalls;
                expect((await request(suffix.replace("/demo", "/foreign"), headers)).status).toBe(403);
                expect(providerCalls).toBe(before);
              }
            }
            for (const [headers, status] of [
              [readHeaders, 200],
              [sessionHeaders, 200],
              [writeHeaders, 403],
            ] as const) {
              expect((await request("/capabilities/v1/commands/demo/open", headers)).status).toBe(status);
              expect((await request("/capabilities/v1/actions/demo/change/review", headers)).status).toBe(status);
              expect((await request("/probe/apps/demo", headers)).status).toBe(status === 200 ? 204 : 403);
            }
          } finally {
            for (const spy of spies) spy.mockRestore();
            await (await import("../runtime/clients")).sql`DELETE FROM auth.service_accounts WHERE id=${keys.accountId}::uuid`;
          }
        },
        { admin: false },
      ),
    30000,
  );
});
