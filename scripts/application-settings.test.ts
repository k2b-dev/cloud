import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import "../apps/cloud/services/assistant/src/config";
import "../apps/cloud/services/pulse/src/config";
import "../apps/cloud/services/filesv2/src/config";
import "../apps/cloud/services/notebooks/src/config";
import "../apps/cloud/services/gateway-ops/src/config";
import "../apps/cloud/services/mail/src/config";
import adminCoreSettingsRoutes from "../packages/cloud/src/api/admin-core-settings";
import { createSettingsOpsRoutes } from "../packages/cloud/src/api/settings-ops";
import { APP_SETTING_PATHS } from "../packages/cloud/src/cli/admin/settings";
import type { AuthContext } from "../packages/cloud/src/server";
import { oauthTokens } from "../packages/cloud/src/services/oauth-tokens";
import { storage } from "../packages/cloud/src/services/object-store";
import { buildProjectedUser } from "../packages/cloud/src/services/session/user";
import { settingsService } from "../packages/cloud/src/services/settings/app";
import { SETTINGS_MAP } from "../packages/cloud/src/services/settings/defaults";
import { stubRouterInfrastructure } from "./fixtures/no-transform";
import { useUnitClients } from "./fixtures/unit-clients";

useUnitClients();
afterEach(() => mock.restore());

const services = join(import.meta.dir, "../apps/cloud/services");
const source = (app: string, path: string) => import(join(services, app, "src", path));

/** Every built-in application, from its own definition, so that a new one is covered without a change here. */
const applications = async (): Promise<Map<string, readonly string[]>> => {
  const found = new Map<string, readonly string[]>();
  for (const folder of readdirSync(services).sort()) {
    if (!existsSync(join(services, folder, "src/config.ts"))) continue;
    const { app } = await source(folder, "config.ts");
    // The gateway router is not a defineApp() application.
    if (app?.meta.settingKeys?.length) found.set(app.meta.id, app.meta.settingKeys);
  }
  return found;
};

/**
 * The route behind each entry of `APP_SETTING_PATHS`: `cld admin settings set --app <id>` sends the key there.
 * Every other application receives it on the route that `defineApp` mounts, which Core forwards to.
 */
const ownRoutes: Record<string, () => Promise<{ routes: Hono<any>; path: string }>> = {
  chat: async () => ({ routes: (await source("chat", "api/index.ts")).default, path: "/admin/settings/" }),
  "gateway-ops": async () => ({ routes: (await source("gateway-ops", "api.ts")).apiRoutes, path: "/settings/" }),
  grids: async () => ({ routes: (await source("grids", "api/index.ts")).default, path: "/admin/settings/" }),
  mail: async () => ({ routes: (await source("mail", "api/index.ts")).default, path: "/admin/settings/" }),
  notebooks: async () => ({ routes: (await source("notebooks", "api/index.ts")).default, path: "/admin/settings/" }),
  tools: async () => ({ routes: (await source("tools", "api/index.ts")).createToolsApiRouter(), path: "/admin/settings/" }),
};

/** Settings that are written only as a whole structure, through a command and route of their own. */
const structuredKeys = [
  "filesv2.configuration",
  "filesv2.versions",
  "pulse.base_creation",
  "pulse.clickhouse_connection",
  "pulse.default_bytes_per_minute",
  "pulse.default_max_event_kinds",
  "pulse.default_max_series",
  "pulse.default_max_state_keys",
  "pulse.default_profile",
  "pulse.default_queries_per_hour",
  "pulse.default_storage_bytes",
  "pulse.default_values_per_minute",
  "pulse.max_bases",
  "pulse.max_raw_retention_days",
];

const signedInAdmin = () => {
  const user = buildProjectedUser({
    id: "11111111-1111-4111-8111-111111111111",
    provider: "local",
    profile: "user",
    effective_admin: true,
  });
  stubRouterInfrastructure();
  spyOn(oauthTokens, "verifyAccessToken").mockResolvedValue({ kind: "user", payload: {}, user, scopes: ["read", "write", "admin"] });
  return user;
};
const headers = { authorization: "Bearer application-settings-test", "content-type": "application/json" };

test("every setting an application declares is accepted by the route that cld writes it to", async () => {
  const user = signedInAdmin();
  const apps = await applications();
  // The owners below the routes: this test is about which keys a route takes, not about what each owner stores.
  spyOn(settingsService.entry, "update").mockResolvedValue({ ok: true, data: undefined });
  const { contactDirectory } = await source("mail", "service/index.ts");
  spyOn(contactDirectory, "saveContactDirectory").mockResolvedValue({ ok: true, config: {} } as never);
  const { notebooksService, reindexRuntime } = await source("notebooks", "service/index.ts");
  spyOn(notebooksService.backup, "updateCron").mockResolvedValue({ ok: true, data: undefined } as never);
  spyOn(reindexRuntime, "updateCron").mockResolvedValue(undefined);
  spyOn(await source("gateway-ops", "lifecycle.ts"), "updateHealthSchedule").mockResolvedValue(undefined as never);
  spyOn(storage, "buckets").mockResolvedValue([{ id: "default" as never, name: "Default", isDefault: true, connected: true }]);

  // A new entry in APP_SETTING_PATHS needs its route here.
  expect(Object.keys(ownRoutes).sort()).toEqual(Object.keys(APP_SETTING_PATHS).sort());

  const refused: string[] = [];
  for (const [appId, keys] of apps) {
    // Core's settings have their own route, see the next test.
    if (appId === "core") continue;
    const owner = ownRoutes[appId]
      ? await ownRoutes[appId]()
      : {
          routes: new Hono<AuthContext>()
            .use("*", async (c, next) => {
              c.set("user", user);
              c.set("credentialKind", "session");
              return next();
            })
            .route("/", createSettingsOpsRoutes(keys)),
          path: "/",
        };
    for (const key of keys) {
      if (structuredKeys.includes(key)) continue;
      const response = await owner.routes.request(`${owner.path}${key}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ value: SETTINGS_MAP.get(key)!.default }),
      });
      if (!response.ok) refused.push(`${key}: ${response.status} ${await response.text()}`);
    }
  }
  expect(refused).toEqual([]);
  // Nothing stays listed after it was removed or got a route that takes it.
  const declared = [...apps.values()].flat();
  expect(structuredKeys.filter((key) => !declared.includes(key) || SETTINGS_MAP.get(key)?.adminWrite !== "application")).toEqual([]);
});

test("Core's settings route knows every setting Core declares", async () => {
  signedInAdmin();
  const keys = (await applications()).get("core")!;
  // The route refuses unknown and reserved keys before it reads or writes anything.
  const response = await adminCoreSettingsRoutes.request("/", {
    method: "PUT",
    headers,
    body: JSON.stringify({ updates: Object.fromEntries(keys.map((key) => [key, null])) }),
  });
  expect(response.status).toBe(400);
  const { errors } = (await response.json()) as { errors: Record<string, string> };
  // `cld admin geo key set` writes the key; nothing writes the retired admin group.
  expect(Object.keys(errors).sort()).toEqual(["freeipa.groups.admin", "geo.api_key"].filter((key) => keys.includes(key)));
});

const ownerKeys = [
  "geo.api_key",
  "freeipa.ca_cert",
  "freeipa.sync_guard.max_user_changes",
  "freeipa.sync_guard.max_group_deletions",
  "user.category.guest.enabled",
  "user.category.guest.visible",
  "user.category.login.enabled",
  "user.category.login.visible",
  "user.category.login.label",
  "user.category.freeipa.enabled",
  "user.category.freeipa.visible",

  "pulse.clickhouse_connection",
  "pulse.max_bases",
  "pulse.max_raw_retention_days",
  "pulse.default_values_per_minute",
  "pulse.default_bytes_per_minute",
  "pulse.default_storage_bytes",
  "pulse.default_max_series",
  "pulse.default_max_event_kinds",
  "pulse.default_queries_per_hour",
  "pulse.default_max_state_keys",
  "pulse.base_creation",
  "pulse.default_profile",
  "filesv2.configuration",
  "filesv2.versions",
  "notebooks.reindex_cron",
  "notebooks.snapshot_cron",
  "gateway.health_check_schedule",
  "mail.contact_directory.app",
  "mail.contact_directory.suggest",
  "mail.contact_directory.resolve",
  "mail.contact_directory.read",
  "mail.contact_directory.list_writable_books",
  "mail.contact_directory.create",
];

const coreSignInKeys = ["freeipa.ca_cert", "user.category.login.enabled", "user.category.freeipa.enabled"];

test("Core sign-in and application-owned settings retain their owning write paths through the generic settings route", async () => {
  const update = spyOn(settingsService.entry, "update").mockResolvedValue({ ok: true, data: undefined });
  try {
    const user = buildProjectedUser({
      id: "11111111-1111-4111-8111-111111111111",
      provider: "local",
      profile: "user",
      effective_admin: true,
    });
    const app = new Hono<AuthContext>()
      .use("*", async (c, next) => {
        c.set("user", user);
        c.set("credentialKind", "session");
        return next();
      })
      .route("/", createSettingsOpsRoutes(ownerKeys));
    for (const key of ownerKeys) {
      const response = await app.request(`/${key}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "unvalidated" }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(
        coreSignInKeys.includes(key)
          ? { code: "CORE_SETTINGS_REQUIRED", message: "Use PUT /api/admin/core/settings with an updates object for Core settings." }
          : { message: "This setting must be changed through its application API" },
      );
    }
    expect(update).not.toHaveBeenCalled();
  } finally {
    update.mockRestore();
  }
});

test("retired Studio settings remain unknown and cannot write through the generic settings route", async () => {
  const retiredKeys = [
    "assistant.rsql_url",
    "assistant.rsql_api_token",
    "assistant.rsql_allowed_targets",
    "assistant.storage_file_mib",
    "assistant.storage_total_mib",
  ];
  const update = spyOn(settingsService.entry, "update").mockResolvedValue({ ok: true, data: undefined });
  try {
    const user = buildProjectedUser({
      id: "11111111-1111-4111-8111-111111111111",
      provider: "local",
      profile: "user",
      effective_admin: true,
    });
    // Even a stale caller's allowlist must not revive a removed registry entry.
    const app = new Hono<AuthContext>()
      .use("*", async (c, next) => {
        c.set("user", user);
        c.set("credentialKind", "session");
        return next();
      })
      .route("/", createSettingsOpsRoutes(retiredKeys));
    for (const key of retiredKeys) {
      const response = await app.request(`/${key}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "unvalidated" }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message: "Unknown application setting" });
    }
    expect(update).not.toHaveBeenCalled();
  } finally {
    update.mockRestore();
  }
});
