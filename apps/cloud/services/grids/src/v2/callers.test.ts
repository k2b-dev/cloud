import { expect, test } from "bun:test";
import { type InvocationProvenance, type RequestActor, type RequestAuthority, requestCaller } from "@k2b/cloud/server";
import type { ServiceAccount } from "@k2b/cloud/services";
import { baseCaller } from "./access";
import { getBaseBackupUsage } from "./bases";
import { accountInAudit, actorIdOf } from "./people";

// Who acts in Grids, for every way to sign in. What the access to a base gives each of them stands in
// `service-accounts.integration.test.ts`.
const ANNA = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const APP_KEY = "33333333-3333-4333-8333-333333333333";
const MANDATE = "55555555-5555-4555-8555-555555555555";

type Actor = Extract<RequestActor, { kind: "user" }>;
const anna: Actor["user"] = {
  id: ANNA,
  uid: "anna",
  // Every caller below belongs to an administrator, so that only the sign-in and the account make a difference.
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Anna",
  sn: "Muster",
  displayName: "Anna Muster",
  mail: null,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};

const passedOn = (credentialKind: InvocationProvenance["credentialKind"]): InvocationProvenance => ({
  kind: "invocation",
  callingAppId: "core",
  credentialKind,
  invocationId: "44444444-4444-4444-8444-444444444444",
  requestId: null,
  ...(credentialKind === "mandate"
    ? { mandateId: MANDATE, mandateRevision: 1, workloadType: "code.version", workloadId: "66666666-6666-4666-8666-666666666666" }
    : {}),
});
const person = (credentialKind: RequestAuthority["credentialKind"], actor: Partial<Actor> = {}): RequestAuthority => ({
  actor: { kind: "user", user: anna, ...actor },
  accessSubject: { type: "user", userId: ANNA },
  credentialKind,
  scopes: credentialKind === "oauth" ? ["admin"] : [],
});
const program = (facts: Pick<ServiceAccount, "kind"> & Partial<ServiceAccount>, delegation?: InvocationProvenance): RequestAuthority => {
  const serviceAccount: ServiceAccount = {
    id: ACCOUNT,
    name: "Script",
    status: "active",
    delegatedUserId: null,
    appId: null,
    resourceType: null,
    resourceId: null,
    createdBy: null,
    createdAt: "2027-01-02T08:00:00.000Z",
    owner: { kind: "organization" },
    access: "own",
    managedBy: null,
    ...facts,
  };
  const sign = { kind: "service_account" as const, serviceAccount, scopes: ["admin"], ...(delegation ? { delegation } : {}) };
  const credentialKind = delegation ? "invocation" : "api_key";
  return serviceAccount.access === "owner"
    ? {
        actor: { ...sign, delegatedUser: anna, credentialId: APP_KEY },
        accessSubject: { type: "user", userId: ANNA, delegatedByServiceAccountId: ACCOUNT },
        credentialKind,
        scopes: ["admin"],
      }
    : {
        actor: { ...sign, delegatedUser: null, credentialId: APP_KEY },
        accessSubject: { type: "service_account", serviceAccountId: ACCOUNT },
        credentialKind,
        scopes: ["admin"],
      };
};
const resource = (type: string, id: string): Pick<ServiceAccount, "owner"> => ({ owner: { kind: "resource", ref: { type, id } } });
const allRights = { kind: "user_delegated", delegatedUserId: ANNA, owner: { kind: "person", userId: ANNA }, access: "owner" } as const;
const code = {
  kind: "code",
  ...resource("grids.base", "base"),
  managedBy: { appId: "core", for: { type: "core.code", id: "code" } },
} as const;

/** Under a mandate no key signs in, and only the actor has a level. */
const codeUnderMandate: RequestAuthority = (() => {
  const { actor, ...authority } = program(code, passedOn("mandate"));
  if (actor.kind !== "service_account") throw new Error("Code acts with a service account.");
  return { ...authority, scopes: [], actor: { ...actor, scopes: ["read", "write"], credentialId: null } };
})();

/** `stored`: who stands in a history. `backups`: a person who administers Cloud reads the storage of any base. */
const callers: [string, RequestAuthority, { stored: string; backups: boolean }][] = [
  ["a person in the browser", person("session"), { stored: `account:${ANNA}`, backups: true }],
  ["the Cloud app on a phone", person("session", { sessionKind: "app" }), { stored: `account:${ANNA}`, backups: false }],
  ["a program that signs in as the person", person("oauth"), { stored: `account:${ANNA}`, backups: true }],
  [
    "a person through another application",
    person("invocation", { delegation: passedOn("session") }),
    { stored: `account:${ANNA}`, backups: true },
  ],
  [
    "a phone through another application",
    person("invocation", { delegation: passedOn("session"), sessionKind: "app" }),
    { stored: `account:${ANNA}`, backups: false },
  ],
  ["a mandate of a person", person("invocation", { delegation: passedOn("mandate") }), { stored: `account:${ANNA}`, backups: true }],
  ["a program with all rights of a person", program(allRights), { stored: `service_account:${ACCOUNT}`, backups: false }],
  [
    "the same program through another application",
    program(allRights, passedOn("api_key")),
    { stored: `service_account:${ACCOUNT}`, backups: false },
  ],
  [
    "a person's own account",
    program({ kind: null, owner: { kind: "person", userId: ANNA } }),
    { stored: `service_account:${ACCOUNT}`, backups: false },
  ],
  [
    "an account of a base",
    program({ kind: "resource_bound", appId: "grids", resourceType: "base", resourceId: "base", ...resource("grids.base", "base") }),
    { stored: `service_account:${ACCOUNT}`, backups: false },
  ],
  ["Code", codeUnderMandate, { stored: `service_account:${ACCOUNT}`, backups: false }],
  ["an account of the organization", program({ kind: "standalone" }), { stored: `service_account:${ACCOUNT}`, backups: false }],
  [
    "the account with which an app signs in",
    program({
      kind: "resource_bound",
      appId: "grids",
      resourceType: "cloud.app",
      resourceId: "grids",
      ...resource("cloud.app", "grids"),
      managedBy: { appId: "grids", for: null },
    }),
    { stored: `service_account:${ACCOUNT}`, backups: false },
  ],
];

for (const [who, authority, expected] of callers)
  test(`${who} is stored as the account that acts, and ${expected.backups ? "reads" : "does not read"} the storage of a base`, async () => {
    const caller = baseCaller(authority);
    expect(actorIdOf(caller)).toBe(expected.stored);
    // An audit entry names a service account beside the person whose rights apply.
    expect(accountInAudit(caller)).toEqual(expected.stored.startsWith("account:") ? {} : { serviceAccountId: ACCOUNT });
    // Whoever may ask hears that there is no such base.
    expect(await getBaseBackupUsage("no base", caller)).toMatchObject({ ok: false, error: { status: expected.backups ? 404 : 403 } });
  });

test("Code is called here as Cloud really calls it: under a mandate, without a key, and with a level only at the actor", () => {
  const { actor, scopes } = codeUnderMandate;
  expect(scopes).toEqual([]);
  expect(actor).toMatchObject({ kind: "service_account", scopes: ["read", "write"], credentialId: null });
  expect(actor.delegation).toMatchObject({ credentialKind: "mandate", mandateId: MANDATE, mandateRevision: 1 });
  expect(requestCaller(codeUnderMandate)).toMatchObject({ mandate: { id: MANDATE, revision: 1 }, credential: null });
});

test("a stored removal acts as the account that started it, and reads no storage", async () => {
  const { actor, accessSubject } = person("session");
  const caller = {
    destruction: true,
    confirmedBy: `service_account:${ACCOUNT}`,
    actorId: `account:${ANNA}`,
    actor,
    accessSubject,
  } as const;
  expect(actorIdOf(caller)).toBe(`account:${ANNA}`);
  expect(await getBaseBackupUsage("no base", caller)).toMatchObject({ ok: false, error: { status: 403 } });
});

test("a person who administers nothing reads no storage", async () => {
  const caller = baseCaller(person("session", { user: { ...anna, roles: ["user"] } }));
  expect(await getBaseBackupUsage("no base", caller)).toMatchObject({ ok: false, error: { status: 403 } });
});
