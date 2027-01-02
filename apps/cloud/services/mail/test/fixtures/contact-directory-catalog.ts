import { spyOn } from "bun:test";
import type { CapabilityCatalogApp } from "@k2b/cloud/capabilities/server";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "@k2b/cloud/services/identity";
import * as registry from "../../../../../../packages/cloud/src/_internal/registry";

/** Real catalog readers with only their live registry replaced. */
export const contactDirectoryCatalogFixture = (catalog: CapabilityCatalogApp) => {
  const entry = {
    id: catalog.appId,
    name: catalog.appName,
    icon: catalog.appIcon,
    description: catalog.appDescription,
    baseUrl: "http://directory.test",
    routes: [],
    access: { kind: "roles" as const, roles: ["user" as const] },
    invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
    capabilities: { protocolVersion: 3 as const, manifestHash: catalog.manifest.manifestHash },
  };
  return [
    spyOn(registry, "getApp").mockResolvedValue(entry),
    spyOn(registry, "listApps").mockResolvedValue([entry]),
    spyOn(registry, "getCapability").mockResolvedValue({ ...catalog, endpoint: "http://directory.test/capabilities" }),
  ];
};
