import { expect, spyOn, test } from "bun:test";
import * as registry from "../_internal/registry";
import { recentTestApp, recentTestAuthority, recentTestRegistryApp } from "../ai/recent-resources.test-fixture";
import type { AppRegistryEntry } from "../contracts/registry";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import { getCapabilityActionWording, getCapabilityCatalogApp, listCapabilityCatalog } from "./server";

test("server catalog readers hide declared apps without usable authority and preserve legacy readers", async () => {
  let app: AppRegistryEntry = {
    ...recentTestRegistryApp,
    access: { kind: "roles", roles: ["admin"] },
    invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
    capabilities: { protocolVersion: 3, manifestHash: recentTestApp.manifest.manifestHash },
  };
  const spies = [
    spyOn(registry, "getApp").mockImplementation(async () => app),
    spyOn(registry, "listApps").mockImplementation(async () => [app]),
    spyOn(registry, "getCapability").mockResolvedValue(recentTestApp),
  ];
  try {
    expect(await getCapabilityCatalogApp(app.id, "en", recentTestAuthority)).toEqual({ ok: true, data: null });
    expect(await getCapabilityCatalogApp(app.id)).toEqual({ ok: true, data: null });
    expect(await listCapabilityCatalog({ authority: recentTestAuthority })).toMatchObject({
      ok: true,
      data: { apps: [], page: { hasMore: false } },
    });
    expect(await getCapabilityActionWording(app.id, "secret", "en", recentTestAuthority)).toBeNull();
    app = { ...app, access: undefined };
    expect(await getCapabilityCatalogApp(app.id)).toMatchObject({ ok: true, data: { appId: app.id } });
    expect(await listCapabilityCatalog()).toMatchObject({ ok: true, data: { apps: [{ appId: app.id }] } });
    app = { ...app, access: { kind: "signedIn" } };
    expect(await getCapabilityCatalogApp(app.id, "en", recentTestAuthority)).toMatchObject({ ok: true, data: { appId: app.id } });
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

test("the catalog of one app tells an app that is not registered from one that the person may not use", async () => {
  const app: AppRegistryEntry = { ...recentTestRegistryApp, access: { kind: "roles", roles: ["admin"] } };
  const apps = spyOn(registry, "getApp").mockResolvedValue(app);
  const capabilities = spyOn(registry, "getCapability").mockResolvedValue(recentTestApp);
  try {
    expect(await getCapabilityCatalogApp(app.id, "en", recentTestAuthority)).toEqual({ ok: true, data: null });
    apps.mockResolvedValue(null);
    expect(await getCapabilityCatalogApp(app.id, "en", recentTestAuthority)).toEqual({ ok: true, data: null, absent: true });
    apps.mockResolvedValue(app);
    capabilities.mockResolvedValue(null);
    expect(await getCapabilityCatalogApp(app.id, "en", recentTestAuthority)).toEqual({ ok: true, data: null, absent: true });
  } finally {
    apps.mockRestore();
    capabilities.mockRestore();
  }
});

test("single-app person catalog hides app-only queries while preserving localized reader presentation", async () => {
  const reader = recentTestApp.manifest.queries[0]!;
  const app = { ...recentTestRegistryApp, access: undefined };
  const spies = [
    spyOn(registry, "getApp").mockResolvedValue(app),
    spyOn(registry, "getCapability").mockResolvedValue({
      ...recentTestApp,
      manifest: { ...recentTestApp.manifest, queries: [reader, { ...reader, localId: "item.readable", appOnly: true }] },
      presentation: { baseLocale: "en", translations: { de: { queries: { [reader.localId]: { title: "Ressource lesen" } } } } },
    }),
  ];
  try {
    const result = await getCapabilityCatalogApp(app.id, "de");
    expect(result).toMatchObject({ ok: true, data: { manifest: { queries: [{ localId: reader.localId, title: "Ressource lesen" }] } } });
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});
