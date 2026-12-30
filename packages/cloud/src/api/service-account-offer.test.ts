import { expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { compileCapabilities } from "../_internal/capabilities";
import { CAPABILITY_PROTOCOL_VERSION } from "../contracts/capabilities";
import type { ObjectServiceAccountsDeclaration } from "../contracts/object-service-accounts";
import type { AppRegistryEntry } from "../contracts/registry";
import type { RequestAuthority } from "../server";
import { buildProjectedUser } from "../services/session/user";
import { findServiceAccountOffer } from "./service-account-offer";

const user = buildProjectedUser({ id: "11111111-1111-4111-8111-111111111111", provider: "local", profile: "user", effective_admin: false });
const authority: RequestAuthority = {
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  credentialKind: "session",
  scopes: [],
};
const app: AppRegistryEntry = {
  id: "shelves",
  name: "Shelves",
  icon: "ti ti-books",
  description: "An example",
  baseUrl: "http://shelves:3000",
  routes: ["/api/shelves", "/app/shelves"],
};
const serviceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["write", "read"],
  authorize: async () => ok(null),
  grants: { read: async () => [], write: async () => ok(), remove: async () => ok() },
};
const { manifest } = compileCapabilities("shelves", {
  protocolVersion: CAPABILITY_PROTOCOL_VERSION,
  types: {
    shelf: { title: "Shelf", description: "An example object", serviceAccounts },
    box: { title: "Box", description: "An example object without service accounts" },
  },
});
const find = (type: string, { usable = true, declares = true } = {}) =>
  findServiceAccountOffer(type, authority, {
    appOf: async (id) => (id === app.id ? app : null),
    capabilityOf: async (appId) =>
      declares ? { appId, appName: app.name, appIcon: app.icon, appDescription: app.description, endpoint: app.baseUrl, manifest } : null,
    usable: async (_, apps) => (usable ? [...apps] : []),
  });

test("a type leads to the routes of its application and to the levels it offers", async () => {
  expect(await find("shelves.shelf")).toEqual(ok({ path: "/api/shelves/_cloud/service-accounts/shelf", levels: ["read", "write"] }));
});

test("an unknown type, an application that is not there and one that the caller cannot use look the same", async () => {
  const answers = [
    await find("shelves.lamp"),
    await find("shelves.shelf", { usable: false }),
    await find("shelves.shelf", { declares: false }),
    await find("missing.shelf"),
  ];
  expect(answers.map((answer) => (answer.ok ? "found" : [answer.error.code, answer.error.status]))).toEqual(
    Array.from({ length: 4 }, () => ["RESOURCE_TYPE_UNKNOWN", 404]),
  );
});

test("a type without service accounts says so", async () => {
  expect(await find("shelves.box")).toMatchObject({ ok: false, error: { code: "SERVICE_ACCOUNTS_NOT_OFFERED", status: 404 } });
});
