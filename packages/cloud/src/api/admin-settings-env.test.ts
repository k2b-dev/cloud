import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { generateKeyPair } from "jose";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import * as registry from "../_internal/registry";
import type { EnvSettingStatus } from "../contracts/settings-env";
import { sql } from "../runtime/clients";
import * as gateways from "../services/gateway";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import { signInvocationToken } from "../services/identity/invocation-token";
import * as issuer from "../services/identity/issue-invocation";
import * as keyRing from "../services/identity/key-ring";
import { session } from "../services/session";
import { buildProjectedUser } from "../services/session/user";
import "../services/logging";
import * as diagnostics from "../services/settings/env-status";
import * as settingStore from "../services/settings/store";
import { adminSettingsEnvRoutes } from "./admin-settings-env";
import { settingsInvocationOperation } from "./settings-ops";

useUnitClients();

const now = Date.parse("2026-10-30T01:00:00Z");
const row: EnvSettingStatus = {
  key: "gotenberg.url",
  envVariable: "GOTENBERG_URL",
  storedValuePresent: true,
  envValuePresent: false,
  conflict: "none",
  unreadableStoredValue: false,
  invalidEnvValue: false,
  needsAttention: false,
};
const user = buildProjectedUser({ id: "00000000-0000-4000-8000-000000000003", provider: "local", profile: "user", effective_admin: true });
beforeEach(() => {
  spyOn(Date, "now").mockReturnValue(now);
  spyOn(session, "authenticateRequest").mockResolvedValue({
    user,
    data: { userId: user.id, sid: "test", authEpoch: 0, kind: "web", expiresAt: "2026-10-31T00:00:00Z" },
  });
  spyOn(registry, "listApps").mockResolvedValue([]);
  spyOn(diagnostics, "readEnvSettingsStatus").mockResolvedValue([row]);
  spyOn(gateways, "listGatewayRouteSnapshots").mockResolvedValue([
    {
      instanceId: "gateway-one",
      baseUrl: "http://gateway:3000",
      startedAt: now,
      updatedAt: now,
      tableVersion: 1,
      tableBuiltAt: now,
      routeCount: 0,
      routeHash: "hash",
      routeWarnings: [],
      routes: [],
      stats: { totalRequests: 0, noRouteCount: 0, byApp: [], byRoute: [] },
      envSettings: [row],
    },
  ]);
});
afterEach(() => mock.restore());
const read = () => adminSettingsEnvRoutes.request("/status", { headers: { cookie: "session_token=test" } });

test.each(["freeipa.admin_groups", "freeipa.groups.base_sync"])("Core %s writes use the protected settings endpoint", async (key) => {
  const lookup = spyOn(registry, "getApp").mockResolvedValue({
    id: "core",
    name: "Core",
    description: "",
    icon: "settings",
    baseUrl: "http://core:3000",
    invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
    routes: [],
  });
  const sign = spyOn(keyRing, "withActiveIdentitySigner").mockRejectedValue(new Error("Core settings must not be forwarded"));
  const response = await adminSettingsEnvRoutes.request(`/core/${key}`, {
    method: "PUT",
    headers: { cookie: "session_token=test", "content-type": "application/json" },
    body: JSON.stringify({ value: ["other"] }),
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "CORE_SETTINGS_REQUIRED" });
  expect(lookup).not.toHaveBeenCalled();
  expect(sign).not.toHaveBeenCalled();
});

test("the settings of an app built with another protocol version are neither read nor changed", async () => {
  const mail = {
    id: "mail",
    name: "Mail",
    description: "",
    icon: "mail",
    baseUrl: "http://mail:3000",
    invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION - 1,
    routes: [],
  };
  spyOn(registry, "getApp").mockResolvedValue(mail);
  spyOn(registry, "listApps").mockResolvedValue([mail]);
  const sign = spyOn(keyRing, "withActiveIdentitySigner").mockRejectedValue(new Error("The app must not be called"));
  const response = await adminSettingsEnvRoutes.request("/mail/mail.example", {
    method: "PUT",
    headers: { cookie: "session_token=test", "content-type": "application/json" },
    body: JSON.stringify({ value: true }),
  });
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "APP_UPDATE_REQUIRED" });
  expect(await (await read()).json()).toMatchObject({
    needsAttention: true,
    processes: [{ appId: "core" }, { appId: "mail", status: "unavailable", settings: [] }, { appId: "gateway" }],
  });
  expect(sign).not.toHaveBeenCalled();
});

test("status requires an administrator before touching stored settings", async () => {
  spyOn(session, "authenticateRequest").mockResolvedValue(null);
  const response = await read();
  expect(response.status).toBe(401);
  expect(diagnostics.readEnvSettingsStatus).not.toHaveBeenCalled();
});
test("healthy gateway and Core diagnostics need no attention and return no values", async () => {
  const response = await read();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({
    needsAttention: false,
    processes: [
      { appId: "core", status: "ok", settings: [row] },
      { appId: "gateway", instanceId: "gateway-one", sampledAt: now, status: "ok", settings: [row] },
    ],
  });
});
test("a missing gateway snapshot never reports a healthy migration", async () => {
  spyOn(gateways, "listGatewayRouteSnapshots").mockResolvedValue([]);
  expect(await (await read()).json()).toMatchObject({
    needsAttention: true,
    processes: [{ appId: "core" }, { appId: "gateway", status: "unavailable" }],
  });
});
test("application checks use operation-bound invocations and sanitize remote fields", async () => {
  spyOn(registry, "listApps").mockResolvedValue([
    {
      id: "mail",
      name: "Mail",
      description: "",
      icon: "mail",
      baseUrl: "http://mail:3000",
      invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
      routes: [],
    },
  ]);
  const key = (await generateKeyPair("RS256")).privateKey;
  spyOn(keyRing, "withActiveIdentitySigner").mockImplementation(async (_purpose, callback) =>
    callback({ kid: "33333333-3333-4333-8333-333333333333", key, issuer: "https://cloud.test", signUntil: new Date(now + 60_000) }, sql),
  );
  const sign = spyOn(issuer, "issueInvocationToken").mockImplementation((params) =>
    signInvocationToken({ ...params, issuedAt: new Date(now), jti: "22222222-2222-4222-8222-222222222222" }),
  );
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]) => {
        const request = new Request(input, init);
        expect(request.url).toBe("http://mail:3000/_internal/settings/env");
        expect(request.headers.get("cookie")).toBeNull();
        expect(request.headers.get("authorization")).toStartWith("Bearer ");
        return Response.json({ settings: [{ ...row, conflict: "differs", needsAttention: true, value: "must-never-leak" }] });
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  const response = await read();
  const text = await response.text();
  expect(JSON.parse(text)).toMatchObject({
    needsAttention: true,
    processes: [{ appId: "core" }, { appId: "mail", status: "ok" }, { appId: "gateway" }],
  });
  expect(text).not.toContain("must-never-leak");
  expect(sign.mock.calls[0]?.[0]).toMatchObject({
    targetAppId: "mail",
    callingAppId: "core",
    operation: settingsInvocationOperation("GET", "env"),
  });
  fetch.mockResolvedValue(Response.json({ message: "older app" }, { status: 404 }));
  expect(await (await read()).json()).toMatchObject({
    needsAttention: true,
    processes: [{ appId: "core" }, { appId: "mail", status: "unavailable", settings: [] }, { appId: "gateway" }],
  });
});

test("omitted app exposes platform settings to CLI show; explicit core stays scoped", async () => {
  const states = spyOn(settingStore, "readStates").mockImplementation(
    async (keys) => new Map(keys.map((key) => [key, { value: "must-not-leak", stored: "none" as const }])),
  );
  const request = (path: string) => adminSettingsEnvRoutes.request(path, { headers: { cookie: "session_token=test" } });
  const response = await request("/catalog");
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.settings).toContainEqual({
    key: "logs.trace_retention_days",
    kind: "number",
    group: "logs",
    stored: "none",
    storedValuePresent: false,
    envBacked: false,
  });
  expect(body.settings.some((setting: { key: string }) => setting.key === "logs.retention_days")).toBe(true);
  expect(JSON.stringify(body)).not.toContain("must-not-leak");
  const core = await request("/catalog?app=core");
  expect(core.status).toBe(200);
  expect((await core.json()).settings.some((setting: { key: string }) => setting.key.startsWith("logs."))).toBe(false);
  expect(states).toHaveBeenCalled();
});
