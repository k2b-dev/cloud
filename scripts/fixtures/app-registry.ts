import { afterAll, beforeAll, spyOn } from "bun:test";
import * as registry from "../../packages/cloud/src/_internal/registry";
import { appAccess } from "../../packages/cloud/src/contracts/app-access";
import type { AppRegistryEntry, CapabilityRegistryEntry } from "../../packages/cloud/src/contracts/registry";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../../packages/cloud/src/services/identity/constants";

/** Supply finite live-app metadata without NATS; identity, entry and resource checks stay real. */
export const useTestAppRegistry = (appIds: readonly string[]): void => {
  const apps: AppRegistryEntry[] = appIds.map((id) => ({
    id,
    name: id,
    icon: "ti ti-test-pipe",
    description: "Integration fixture",
    baseUrl: `http://${id}.test:3000`,
    invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
    routes: [`/api/${id}`],
    access: appAccess.signedIn(),
  }));
  let getApp: ReturnType<typeof spyOn<typeof registry, "getApp">> | undefined;
  let listApps: ReturnType<typeof spyOn<typeof registry, "listApps">> | undefined;
  beforeAll(() => {
    getApp = spyOn(registry, "getApp").mockImplementation(async (id) => apps.find((app) => app.id === id) ?? null);
    listApps = spyOn(registry, "listApps").mockImplementation(async () => apps);
  });
  afterAll(() => {
    listApps?.mockRestore();
    getApp?.mockRestore();
  });
};

/** Supply the capabilities of one app inside a test, which restores the spy itself. */
export const spyOnRegisteredCapability = (entry: CapabilityRegistryEntry) => spyOn(registry, "getCapability").mockResolvedValue(entry);

/** Supply the live apps of an installation together with the capabilities they declare, without NATS. */
export const useTestCapabilityRegistry = (entries: readonly CapabilityRegistryEntry[]): void => {
  const apps: AppRegistryEntry[] = entries.map((entry) => ({
    id: entry.appId,
    name: entry.appName,
    icon: entry.appIcon,
    description: entry.appDescription,
    baseUrl: entry.endpoint,
    invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
    routes: [`/${entry.appId}`],
    capabilities: { protocolVersion: 3, manifestHash: entry.manifest.manifestHash },
  }));
  let spies: { mockRestore: () => void }[] = [];
  beforeAll(() => {
    spies = [
      spyOn(registry, "listApps").mockImplementation(async () => apps),
      spyOn(registry, "listCapabilities").mockImplementation(async () => [...entries]),
      spyOn(registry, "getCapability").mockImplementation(async (appId) => entries.find((entry) => entry.appId === appId) ?? null),
    ];
  });
  afterAll(() => {
    for (const spy of spies) spy.mockRestore();
  });
};
