import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as capabilities from "@k2b/cloud/capabilities/server";
import type { AppRegistryEntry, CapabilityRegistryEntry } from "@k2b/cloud/contracts";
import * as registry from "../../../../../packages/cloud/src/_internal/registry";
import { adminAuthority, appStatusManifest } from "../../../../../scripts/fixtures/app-status";
import { createAppStatusReader } from "./app-status";
import * as knownApps from "./known-apps";

/** What the capability catalog of a full installation weighs: 22 apps, about 1.5 MB. */
const FULL_INSTALLATION = { apps: 22, bytes: 1_500_000 };

const { appStatus, ...plainManifest } = appStatusManifest("plain");
const padding = "x".repeat(Math.ceil(FULL_INSTALLATION.bytes / FULL_INSTALLATION.apps));
const entries: CapabilityRegistryEntry[] = Array.from({ length: FULL_INSTALLATION.apps }, (_, index) => {
  const appId = index === 11 ? "gateway-ops" : `app-${String(index).padStart(2, "0")}`;
  const manifest = { ...plainManifest, appId, manifestHash: `hash-${appId}` };
  const [query, ...queries] = manifest.queries;
  if (!query) throw new Error("The fixture manifest needs a query");
  return {
    appId,
    appName: appId,
    appIcon: "ti ti-box",
    appDescription: "Fixture",
    endpoint: `http://${appId}.test`,
    presentation: { baseLocale: "en", translations: {} },
    // Most of a real catalog is the schemas of capabilities that have nothing to do with app status.
    manifest: {
      ...manifest,
      ...(appId === "gateway-ops" ? { appStatus } : {}),
      queries: [{ ...query, inputSchema: { ...query.inputSchema, description: padding } }, ...queries],
    },
  };
});
const apps: AppRegistryEntry[] = entries.map((entry) => ({
  id: entry.appId,
  name: entry.appName,
  icon: entry.appIcon,
  description: entry.appDescription,
  baseUrl: entry.endpoint,
  routes: [`/${entry.appId}`],
  capabilities: { protocolVersion: 2, manifestHash: entry.manifest.manifestHash },
}));
let spies: { mockRestore: () => void }[] = [];

beforeEach(() => {
  spies = [
    spyOn(registry, "listApps").mockResolvedValue(apps),
    spyOn(registry, "listCapabilities").mockResolvedValue(entries),
    spyOn(registry, "getCapability").mockImplementation(async (appId) => entries.find((entry) => entry.appId === appId) ?? null),
    spyOn(knownApps, "rememberAppStatusReports").mockResolvedValue(undefined),
    spyOn(capabilities, "invokeCapability").mockResolvedValue({
      ok: true,
      data: { data: { apps: [{ appId: "app-01", traffic: { requests: 120, errors: 3, avgMs: 42 }, links: [] }], otherApps: [] } },
    }),
  ];
});
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
});

test("the Apps page reads traffic in an installation with every app: the size of the capability catalog does not count", async () => {
  const authority = adminAuthority();
  let bytes = 0;
  let cursor: string | undefined;
  do {
    const page = await capabilities.listCapabilityCatalog({ caller: { authority }, cursor });
    if (!page.ok) throw new Error(page.error.message);
    bytes += new TextEncoder().encode(JSON.stringify(page.data)).byteLength;
    cursor = page.data.page.hasMore ? page.data.page.nextCursor : undefined;
  } while (cursor);
  expect(bytes).toBeGreaterThan(FULL_INSTALLATION.bytes);

  const result = await createAppStatusReader().readAppStatusSummaries({ authority, locale: "en", appIds: ["app-01"], window: "24h" });
  expect(result.failures).toEqual([]);
  expect(result.byApp.get("app-01")).toMatchObject([
    { provider: { appId: "gateway-ops", name: "gateway-ops" }, traffic: { requests: 120, errors: 3 } },
  ]);
});
