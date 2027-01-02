import { describe, expect, test } from "bun:test";
import type { ServiceAccount, ServiceAccountKind, User } from "@k2b/cloud/contracts";
import type { MailRequestContext } from "./auth";
import {
  actingAccount,
  actorRefFromRequest,
  auditActorFromRequest,
  capByCredentialScopes,
  durableCredentialSnapshot,
  isPlatformAdmin,
  userBackedActor,
} from "./auth";
import { commandStillAuthorized, type StoredCommandAuthorization } from "./command-authorization";

const serviceContext = (credential: { credentialId?: string | null; credentialExpiresAt?: string | null }): MailRequestContext => ({
  actor: {
    kind: "service_account",
    serviceAccount: {
      id: "9c537a43-930d-4557-aef4-00f45fb9a00f",
      kind: "resource_bound",
      status: "active",
      appId: "mail",
      resourceType: "mailbox",
      resourceId: "7d37d97c-fe73-49ab-954a-ce155e17610b",
    } as never,
    delegatedUser: null,
    scopes: ["mail:write"],
    ...credential,
  },
  accessSubject: {
    type: "service_account",
    serviceAccountId: "9c537a43-930d-4557-aef4-00f45fb9a00f",
  },
});

describe("durable Mail credential snapshots", () => {
  test("accepts an API credential with a stable database id", () => {
    expect(
      durableCredentialSnapshot(serviceContext({ credentialId: "446650b9-972e-4859-93f0-84d39c4efb88", credentialExpiresAt: null })),
    ).toEqual({
      scopes: ["mail:write"],
      credentialId: "446650b9-972e-4859-93f0-84d39c4efb88",
      credentialExpiresAt: null,
    });
    expect(
      durableCredentialSnapshot(
        serviceContext({
          credentialId: "446650b9-972e-4859-93f0-84d39c4efb88",
          credentialExpiresAt: new Date(Date.now() - 60_000).toISOString(),
        }),
      ),
    ).toBeNull();
  });

  test("accepts only an unexpired OAuth credential without a database id", () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    expect(durableCredentialSnapshot(serviceContext({ credentialId: null, credentialExpiresAt: future }))).toEqual({
      scopes: ["mail:write"],
      credentialId: null,
      credentialExpiresAt: future,
    });
    expect(
      durableCredentialSnapshot(serviceContext({ credentialId: null, credentialExpiresAt: new Date(Date.now() - 60_000).toISOString() })),
    ).toBeNull();
  });

  test("work of an account beside the session of its person lasts as long as this sign-in, not only during the short call", () => {
    const call = new Date(Date.now() + 30_000).toISOString();
    const signIn = new Date(Date.now() + 3_600_000).toISOString();
    const context = serviceContext({ credentialId: null, credentialExpiresAt: call });
    const passedOn = (credentialKind: "session" | "oauth"): MailRequestContext => ({
      ...context,
      actor: {
        ...context.actor,
        delegation: { kind: "invocation", callingAppId: "core", credentialKind, invocationId: "call", credentialExpiresAt: signIn },
      },
    });
    expect(durableCredentialSnapshot(passedOn("session"))?.credentialExpiresAt).toBe(signIn);
    expect(durableCredentialSnapshot(passedOn("oauth"))?.credentialExpiresAt).toBe(call);
  });

  test("stores the level only for a mandate that its policy limits; an empty list of any other caller stays empty", () => {
    const credentialExpiresAt = new Date(Date.now() + 60_000).toISOString();
    const scopesOf = (credential: { credentialId?: string; credentialKind?: "mandate" | "oauth"; unscoped?: true }) => {
      const { credentialId = null, credentialKind, unscoped } = credential;
      const context = serviceContext({ credentialId, credentialExpiresAt });
      if (context.actor.kind !== "service_account") throw new Error("Not a service account");
      const actor = {
        ...context.actor,
        scopes: [],
        ...(unscoped ? { unscoped } : {}),
        ...(credentialKind
          ? { delegation: { kind: "invocation" as const, callingAppId: "core", credentialKind, invocationId: "one" } }
          : {}),
      };
      return durableCredentialSnapshot({ ...context, actor })?.scopes;
    };
    expect(scopesOf({ credentialKind: "mandate", unscoped: true })).toEqual(["admin"]);
    expect(scopesOf({ credentialKind: "mandate" })).toEqual([]);
    expect(scopesOf({ credentialKind: "oauth" })).toEqual([]);
    expect(scopesOf({})).toEqual([]);
    expect(scopesOf({ credentialId: "446650b9-972e-4859-93f0-84d39c4efb88", unscoped: true })).toEqual([]);
  });

  test("rejects legacy service work without credential provenance", () => {
    expect(durableCredentialSnapshot(serviceContext({ credentialId: null, credentialExpiresAt: null }))).toBeNull();
  });

  test("fails a persisted legacy service command closed before database authorization", async () => {
    const command: StoredCommandAuthorization = {
      id: "3a0f4f0e-55c2-4d40-9a51-7a8f1c5f0b11",
      kind: "set_flags",
      target: {},
      mailbox_id: "7d37d97c-fe73-49ab-954a-ce155e17610b",
      actor_kind: "service_account",
      actor_id: "9c537a43-930d-4557-aef4-00f45fb9a00f",
      initiator_actor_kind: "service_account",
      initiator_actor_id: "9c537a43-930d-4557-aef4-00f45fb9a00f",
      access_subject_kind: "service_account",
      access_subject_id: "9c537a43-930d-4557-aef4-00f45fb9a00f",
      credential_scopes: ["mail:write"],
      credential_id: null,
      credential_expires_at: null,
    };
    expect(await commandStillAuthorized(command, "write")).toBe(false);
  });
});

describe("Mail credential scope cap", () => {
  const withAccount = (kind: ServiceAccountKind, scopes: string[]): MailRequestContext => {
    const context = serviceContext({ credentialId: null, credentialExpiresAt: null });
    if (context.actor.kind !== "service_account") throw new Error("Expected a service-account context");
    return { ...context, actor: { ...context.actor, serviceAccount: { ...context.actor.serviceAccount, kind }, scopes } };
  };

  test("caps inherited grants and every service account's own grants by its scopes", () => {
    for (const kind of ["standalone", "agent", "resource_bound", "user_delegated"] satisfies ServiceAccountKind[]) {
      expect(capByCredentialScopes(withAccount(kind, ["read"]), "write")).toBe("read");
      expect(capByCredentialScopes(withAccount(kind, ["read", "write"]), "write")).toBe("write");
      expect(capByCredentialScopes(withAccount(kind, ["admin"]), "write")).toBe("write");
      expect(capByCredentialScopes(withAccount(kind, ["openid"]), "admin")).toBe("none");
    }
  });

  test("lets a personal API key act with its user's grant", () => {
    const context = withAccount("user_delegated", []);
    if (context.actor.kind !== "service_account") throw new Error("Expected a service-account context");
    const key = { ...context.actor, credentialId: "personal-key" };
    expect(capByCredentialScopes({ ...context, actor: { ...key, unscoped: true } }, "admin")).toBe("admin");
    // An empty list allows nothing.
    expect(capByCredentialScopes({ ...context, actor: key }, "admin")).toBe("none");
  });
});

describe("who calls Mail", () => {
  const PERSON = "11111111-1111-4111-8111-111111111111";
  const ACCOUNT = "22222222-2222-4222-8222-222222222222";
  const user = {
    id: PERSON,
    uid: "anna",
    displayName: "Anna Example",
    avatarHash: null,
    provider: "local",
    roles: ["admin"],
  } as never as User;
  const phoneUser = { ...user, roles: [] } satisfies User;

  type Facts = Pick<ServiceAccount, "kind" | "owner" | "access" | "managedBy">;
  const program = (facts: Facts, person: User | null = null): MailRequestContext => ({
    actor: {
      kind: "service_account",
      serviceAccount: { id: ACCOUNT, name: "Script", title: "Title of an object", status: "active", ...facts } as never,
      scopes: ["admin"],
      credentialId: null,
      ...(person ? { delegatedUser: person } : { delegatedUser: null }),
    },
    accessSubject: person ? { type: "user", userId: person.id } : { type: "service_account", serviceAccountId: ACCOUNT },
  });
  const mailbox = { kind: "resource" as const, ref: { type: "mail.mailbox", id: "Box123" } };
  const own = { access: "own" as const, managedBy: null };
  const callers: Record<string, MailRequestContext> = {
    "a person in the browser": { actor: { kind: "user", user }, accessSubject: { type: "user", userId: PERSON } },
    "the Cloud app on a phone": {
      actor: { kind: "user", user: phoneUser, sessionKind: "app" },
      accessSubject: { type: "user", userId: PERSON },
    },
    "a program with all rights of a person": program(
      { kind: "user_delegated", owner: { kind: "person", userId: PERSON }, access: "owner", managedBy: null },
      user,
    ),
    "a person's own account": program({ kind: null, owner: { kind: "person", userId: PERSON }, ...own }),
    "an account of an object": program({ kind: "resource_bound", owner: mailbox, ...own }),
    Code: program({
      kind: "code",
      owner: mailbox,
      access: "own",
      managedBy: { appId: "core", for: { type: "core.code", id: "Code12" } },
    }),
    "an account of the organization": program({ kind: "standalone", owner: { kind: "organization" }, ...own }),
    "the account with which an app signs in": program({
      kind: "resource_bound",
      owner: { kind: "resource", ref: { type: "cloud.app", id: "demo" } },
      access: "own",
      managedBy: { appId: "demo", for: null },
    }),
  };

  const person = {
    account: { kind: "user", id: PERSON },
    person: PERSON,
    administers: true,
    stored: { kind: "user", userId: PERSON },
    audited: { userId: PERSON, uid: "anna", provider: "local", roles: ["admin"] },
  };
  const itself = {
    account: { kind: "service_account", id: ACCOUNT },
    person: null,
    administers: false,
    stored: { kind: "service_account", serviceAccountId: ACCOUNT, delegatedUserId: null },
    audited: { userId: null, uid: null, provider: null, roles: [] },
  };
  const expected: Record<string, object> = {
    "a person in the browser": person,
    "the Cloud app on a phone": { ...person, administers: false, audited: { ...person.audited, roles: [] } },
    "a program with all rights of a person": {
      ...person,
      account: itself.account,
      stored: { ...itself.stored, delegatedUserId: PERSON },
    },
  };

  test.each(Object.keys(callers))("%s", (name) => {
    const context = callers[name]!;
    expect({
      account: actingAccount(context),
      person: userBackedActor(context)?.id ?? null,
      administers: isPlatformAdmin(context),
      stored: actorRefFromRequest(context),
      audited: auditActorFromRequest(context),
    }).toEqual((expected[name] ?? itself) as never);
  });
});
