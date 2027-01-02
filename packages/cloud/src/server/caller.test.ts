import { expect, test } from "bun:test";
import { person } from "../_internal/define-app.test-fixture";
import type { ServiceAccountKind } from "../services/service-accounts";
import { objectOfAccount, requestCaller } from "./caller";
import type { InvocationProvenance, RequestAuthority, ServiceAccountRequestActor } from "./middleware/auth";

const accountId = "33333333-3333-4333-8333-333333333333";
const keyId = "44444444-4444-4444-8444-444444444444";

/** `owned` hands the account to the person, also for kinds that have no owner today. */
const key = (kind: ServiceAccountKind, options: { owned?: boolean; scopes?: string[] | null } = {}): RequestAuthority => {
  const scopes = options.scopes ?? [];
  const account = {
    id: accountId,
    name: "code:mail.mailbox:1",
    kind,
    // As the database stores it for today's kinds.
    access: kind === "user_delegated" ? ("owner" as const) : ("own" as const),
    status: "active" as const,
    delegatedUserId: null,
    appId: null,
    resourceType: null,
    resourceId: null,
    createdBy: null,
    createdAt: "2026-12-01T10:00:00.000Z",
  };
  const actor: ServiceAccountRequestActor = {
    kind: "service_account",
    serviceAccount: account,
    delegatedUser: options.owned ? person : null,
    scopes,
    ...(options.scopes === null ? { unscoped: true as const } : {}),
    credentialId: keyId,
    credentialExpiresAt: null,
  };
  return { actor, accessSubject: { type: "service_account", serviceAccountId: accountId }, credentialKind: "api_key", scopes };
};

test("only an account with its owner's access has a person", () => {
  expect(requestCaller(key("user_delegated", { owned: true })).person).toBe(person);
  for (const kind of ["resource_bound", "standalone", "agent", "code"] as const) {
    expect(requestCaller(key(kind)).person).toBeNull();
    expect(requestCaller(key(kind)).account).toMatchObject({ ownerName: null });
    // The account belongs to a person, but does not have their rights: the name is there, the way back to them is not.
    const owned = requestCaller(key(kind, { owned: true }));
    expect(owned.person).toBeNull();
    expect(owned.account).toMatchObject({ id: accountId, ownerName: "Mia Muster" });
    expect(JSON.stringify(owned)).not.toContain(person.id);
    expect(JSON.stringify(owned)).not.toContain(person.uid);
  }
});

test("the stored access decides, not the kind, and without it nobody gets the rights of a person", () => {
  const withAccess = (access: "own" | "owner" | undefined) => {
    const authority = key("user_delegated", { owned: true });
    if (authority.actor.kind === "service_account") authority.actor.serviceAccount.access = access;
    return requestCaller(authority);
  };
  expect(withAccess("owner").person).toBe(person);
  for (const access of ["own", undefined] as const)
    expect(withAccess(access)).toMatchObject({ person: null, credential: { kind: "api_key", scopes: [] } });
});

test("the type makes an application handle a missing person and offers no id of the owner", () => {
  const caller = requestCaller(key("standalone", { owned: true }));
  // @ts-expect-error `person` can be null.
  expect(() => caller.person.id).toThrow();
  // @ts-expect-error A service account names its owner only for display.
  expect(caller.account.ownerId).toBeUndefined();
});

test("no scopes mean no limit, and an empty list opens nothing for any owner", () => {
  const scopes = (authority: RequestAuthority) => requestCaller(authority).credential?.scopes;
  expect(scopes(key("user_delegated", { owned: true, scopes: null }))).toBeNull();
  expect(scopes(key("standalone", { scopes: null }))).toBeNull();
  expect(scopes(key("user_delegated", { owned: true }))).toEqual([]);
  expect(scopes(key("user_delegated", { owned: true, scopes: ["read"] }))).toEqual(["read"]);
  expect(scopes(key("standalone"))).toEqual([]);
  expect(scopes(key("standalone", { owned: true }))).toEqual([]);
  const oauth: RequestAuthority = {
    actor: { kind: "user", user: person, oauthScopes: [] },
    accessSubject: { type: "user", userId: person.id },
    credentialKind: "oauth",
    scopes: [],
  };
  expect(scopes(oauth)).toEqual([]);
});

test("a title replaces the technical name, and a person without a name shows their user name", () => {
  const authority = key("code");
  expect(requestCaller(authority).account.name).toBe("code:mail.mailbox:1");
  if (authority.actor.kind === "service_account") authority.actor.serviceAccount.title = "Invoices";
  expect(requestCaller(authority).account.name).toBe("Invoices");
  const unnamed: RequestAuthority = {
    actor: { kind: "user", user: { ...person, displayName: "" } },
    accessSubject: { type: "user", userId: person.id },
    credentialKind: "session",
    scopes: [],
  };
  expect(requestCaller(unnamed).account.name).toBe("mmuster");
});

test("the end of the sign-in and the short life of an invocation stay apart", () => {
  const authority = key("standalone", { scopes: ["read"] });
  const relayed: RequestAuthority = {
    ...authority,
    credentialKind: "invocation",
    actor: {
      ...(authority.actor as ServiceAccountRequestActor),
      credentialExpiresAt: "2026-12-26T12:00:30.000Z",
      delegation: {
        kind: "invocation",
        callingAppId: "core",
        credentialKind: "api_key",
        invocationId: keyId,
        credentialExpiresAt: "2027-01-31T00:00:00.000Z",
      },
    },
  };
  expect(requestCaller(relayed)).toMatchObject({
    credential: { kind: "api_key", id: keyId, scopes: ["read"], expiresAt: "2027-01-31T00:00:00.000Z" },
    relayedBy: "core",
    mandate: null,
  });
});

const passedOn = (authority: RequestAuthority, delegation: Partial<InvocationProvenance>): RequestAuthority => ({
  ...authority,
  credentialKind: "invocation",
  actor: {
    ...authority.actor,
    delegation: { kind: "invocation", callingAppId: "core", credentialKind: "mandate", invocationId: keyId, ...delegation },
  },
});

test("an account beside the session of its person shows both, and a phone stays a phone", () => {
  const beside = key("user_delegated", { owned: true, scopes: ["read", "write", "admin"] });
  const { credentialId: _none, ...actor } = beside.actor as Extract<ServiceAccountRequestActor, { delegatedUser: object }>;
  const caller = (sessionKind?: "app") =>
    requestCaller(
      passedOn(
        { ...beside, scopes: [], actor: { ...actor, ...(sessionKind ? { sessionKind } : {}) } },
        { credentialKind: "session", credentialExpiresAt: "2027-01-31T00:00:00.000Z" },
      ),
    );
  expect(caller()).toEqual({
    account: { kind: "service_account", id: accountId, name: "code:mail.mailbox:1", avatarHash: null, ownerName: "Mia Muster" },
    person,
    // The list for older readers is no limit of the session.
    credential: { kind: "session", id: null, scopes: null, expiresAt: "2027-01-31T00:00:00.000Z" },
    relayedBy: "core",
    mandate: null,
    signInLimit: null,
  });
  expect(caller("app").credential?.kind).toBe("mobile");
});

test("a mandate shows the limit of the sign-in it came from, and a copy of it", () => {
  const signInLimit = { kind: "oauth" as const, scopes: ["read"] };
  const mandate = { mandateId: accountId, mandateRevision: 2 };
  const limited = requestCaller(passedOn(key("standalone"), { ...mandate, signInLimit }));
  expect(limited).toMatchObject({ credential: null, mandate: { id: accountId, revision: 2 }, signInLimit });
  limited.signInLimit!.scopes.push("admin");
  expect(signInLimit.scopes).toEqual(["read"]);
  expect(requestCaller(passedOn(key("standalone"), mandate)).signInLimit).toBeNull();
});

test("only the account of an object names the object at which it stays", () => {
  const ref = { type: "mail.mailbox", id: "1" };
  const owned = (kind: ServiceAccountKind, account: Partial<ServiceAccountRequestActor["serviceAccount"]>) => {
    const authority = key(kind);
    if (authority.actor.kind === "service_account") Object.assign(authority.actor.serviceAccount, account);
    return authority;
  };
  expect(objectOfAccount(owned("resource_bound", { owner: { kind: "resource", ref } }))).toEqual(ref);
  // Code belongs to an object too, but reaches what was shared with it.
  expect(objectOfAccount(owned("code", { owner: { kind: "resource", ref } }))).toBeNull();
  expect(objectOfAccount(owned("standalone", { owner: { kind: "organization" } }))).toBeNull();
  expect(objectOfAccount(owned("user_delegated", { owner: { kind: "person", userId: person.id } }))).toBeNull();
  const session: RequestAuthority = {
    actor: { kind: "user", user: person },
    accessSubject: { type: "user", userId: person.id },
    credentialKind: "session",
    scopes: [],
  };
  expect(objectOfAccount(session)).toBeNull();
  // Without the object the answer must not say that the account may go everywhere.
  expect(() => objectOfAccount(key("resource_bound"))).toThrow("does not name its object");
});
