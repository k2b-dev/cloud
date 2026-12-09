import { expect, spyOn, test } from "bun:test";
import * as registry from "../packages/cloud/src/_internal/registry";
import { messageDraftProviders } from "../packages/cloud/src/capabilities/message-draft-providers";
import { compileCapabilityManifest } from "../packages/cloud/src/capabilities/testing";
import type { AppRegistryEntry } from "../packages/cloud/src/contracts/index.ts";
import type { RequestAuthority } from "../packages/cloud/src/server/index.ts";
import { mailCapabilities } from "../packages/mail/src/capabilities";

const authority: RequestAuthority = {
  actor: {
    kind: "service_account",
    serviceAccount: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Catalog reader",
      kind: "standalone",
      status: "active",
      delegatedUserId: null,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-10-01T00:00:00.000Z",
    },
    delegatedUser: null,
    scopes: ["read"],
  },
  accessSubject: { type: "service_account", serviceAccountId: "11111111-1111-4111-8111-111111111111" },
  credentialKind: "oauth",
  scopes: ["read"],
};

// Mail's live manifest with its messageDrafts role; without its events, so the catalog reads no subscriptions.
const manifest = { ...compileCapabilityManifest("mail", mailCapabilities), events: [] };

// #4777: Spaces finds the apps that draft its invitations through the person's catalog, never by Mail's name. The
// catalog decides with the request's authority: the credential's scopes and the app's access narrow what it finds.
test("message-draft discovery uses the request authority and keeps its credential caps", async () => {
  let app: AppRegistryEntry = {
    id: "mail",
    name: "Mail",
    icon: "ti ti-apps",
    description: "Catalog fixture",
    routes: [],
    baseUrl: "http://test.invalid",
    access: { kind: "signedIn" },
    capabilities: { protocolVersion: 2, manifestHash: manifest.manifestHash },
  };
  const spies = [
    spyOn(registry, "listApps").mockImplementation(async () => [app]),
    spyOn(registry, "getApp").mockImplementation(async () => app),
    spyOn(registry, "getCapability").mockImplementation(async () => ({
      appId: app.id,
      appName: app.name,
      appIcon: app.icon,
      appDescription: app.description,
      endpoint: "/api/mail/capabilities",
      manifest,
    })),
  ];
  const discover = async (caller: RequestAuthority | null) =>
    (await messageDraftProviders({ authority: caller ?? undefined }, { deadline: Date.now() + 10_000 })).map((provider) => [
      provider.app.appId,
      provider.senders,
      provider.create,
    ]);
  try {
    expect(await discover(authority)).toEqual([["mail", "message-draft.senders", "message-draft.create"]]);
    // The actor is unchanged; only the actual credential scope narrows.
    expect(await discover({ ...authority, scopes: ["other:read"] })).toEqual([]);
    app = { ...app, access: { kind: "roles", roles: ["admin"] } };
    expect(await discover(authority)).toEqual([]);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});
