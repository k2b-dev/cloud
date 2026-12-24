import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { adminAuthority, appStatusManifest } from "../../../../scripts/fixtures/app-status";
import * as registry from "../_internal/registry";
import { recentTestApp, recentTestAuthority, recentTestRegistryApp } from "../ai/recent-resources.test-fixture";
import type { AppRegistryEntry, CapabilityRegistryEntry } from "../contracts/registry";
import { appStatusProviders } from "./server";

const monitor = (appId: string): CapabilityRegistryEntry => ({ ...recentTestApp, appId, manifest: appStatusManifest(appId) });
const app = (id: string, access?: AppRegistryEntry["access"]): AppRegistryEntry => ({ ...recentTestRegistryApp, id, access });
const role = { summary: "status.summary", detail: "status.detail", forget: "status.forget" };
let capabilities: ReturnType<typeof spyOn<typeof registry, "listCapabilities">>;
let apps: ReturnType<typeof spyOn<typeof registry, "listApps">>;

beforeEach(() => {
  capabilities = spyOn(registry, "listCapabilities").mockResolvedValue([monitor("uptime"), recentTestApp, monitor("gateway-ops")]);
  apps = spyOn(registry, "listApps").mockResolvedValue([app("uptime"), app("demo"), app("gateway-ops")]);
});
afterEach(() => {
  capabilities.mockRestore();
  apps.mockRestore();
});

test("names the apps that declare the role, in a stable order and in the caller's language", async () => {
  expect(await appStatusProviders({ authority: adminAuthority(), locale: "de" })).toEqual([
    { appId: "gateway-ops", appName: "Beispiel", role },
    { appId: "uptime", appName: "Beispiel", role },
  ]);
  expect((await appStatusProviders({ authority: adminAuthority() })).map((provider) => provider.appName)).toEqual(["Demo", "Demo"]);
});

test("leaves out an app this authority may not use, and an app that is no longer registered", async () => {
  apps.mockResolvedValue([app("uptime", { kind: "roles", roles: ["admin"] })]);
  expect((await appStatusProviders({ authority: adminAuthority() })).map((provider) => provider.appId)).toEqual(["uptime"]);
  expect(await appStatusProviders({ authority: recentTestAuthority })).toEqual([]);
  expect(await appStatusProviders({})).toEqual([]);
});

test("an unavailable registry throws instead of reporting that no app has figures", async () => {
  capabilities.mockRejectedValue(new Error("Registry unavailable"));
  await expect(appStatusProviders({ authority: adminAuthority() })).rejects.toThrow("Registry unavailable");
});
