import type { User } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import type { ServiceAccount } from "@k2b/cloud/services";

const ACCOUNT_ID = "6a000000-0000-4000-8000-000000000001";

const account = (facts: Pick<ServiceAccount, "kind"> & Partial<ServiceAccount>): ServiceAccount => ({
  id: ACCOUNT_ID,
  name: "Example account",
  status: "active",
  delegatedUserId: null,
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: null,
  createdAt: "2026-10-01T12:00:00.000Z",
  ...facts,
});

/** A key without scopes. An account with rights of its own carries no person. */
const withKey = (
  serviceAccount: ServiceAccount,
  person: User | null,
  limit: { unscoped?: true } = { unscoped: true },
): RequestAuthority => {
  const key = { kind: "service_account" as const, serviceAccount, scopes: [], ...limit, credentialId: ACCOUNT_ID };
  return person
    ? {
        actor: { ...key, delegatedUser: person },
        accessSubject: { type: "user", userId: person.id },
        credentialKind: "api_key",
        scopes: [],
      }
    : {
        actor: { ...key, delegatedUser: null },
        accessSubject: { type: "service_account", serviceAccountId: serviceAccount.id },
        credentialKind: "api_key",
        scopes: [],
      };
};

/** Everyone who can call Core, with what Cloud knows about the call. */
export const callersOf = (person: User) => {
  const signedIn = { accessSubject: { type: "user" as const, userId: person.id }, credentialKind: "session" as const, scopes: [] };
  const owner = { kind: "person" as const, userId: person.id };
  const resource = (type: string, id: string) => ({ kind: "resource" as const, ref: { type, id } });
  const delegated = { kind: "user_delegated" as const, delegatedUserId: person.id };
  const code = account({
    kind: "code",
    access: "own",
    owner: resource("example.place", "one"),
    managedBy: { appId: "core", for: { type: "core.code", id: "c_other" } },
  });
  return {
    browser: { actor: { kind: "user", user: person }, ...signedIn },
    phone: { actor: { kind: "user", user: person, sessionKind: "app" }, ...signedIn },
    "program with all rights": withKey(account({ ...delegated, access: "owner", owner, managedBy: null }), person),
    // What a stored turn still holds from before accounts said whose they are, and keys that they have no limit.
    "program stored before the update": withKey(account(delegated), person, {}),
    "own account of the person": withKey(account({ kind: null, access: "own", owner, managedBy: null }), null),
    "account of an object": withKey(
      account({
        kind: "resource_bound",
        appId: "example",
        resourceType: "place",
        resourceId: "one",
        access: "own",
        owner: resource("example.place", "one"),
        managedBy: null,
      }),
      null,
    ),
    Code: {
      actor: {
        kind: "service_account",
        serviceAccount: code,
        delegatedUser: null,
        // Cloud gives the actor of Code this ceiling, while the authority below has no scopes.
        scopes: ["read", "write"],
        credentialId: null,
        delegation: {
          kind: "invocation",
          callingAppId: "core",
          credentialKind: "mandate",
          invocationId: "example",
          mandateId: "6a000000-0000-4000-8000-000000000002",
          mandateRevision: 1,
          workloadType: "code.version",
          workloadId: "6a000000-0000-4000-8000-000000000003",
          workloadRun: "6a000000-0000-4000-8000-000000000004",
        },
      },
      accessSubject: { type: "service_account", serviceAccountId: code.id },
      credentialKind: "invocation",
      scopes: [],
    },
    "account of the organization": withKey(
      account({ kind: "standalone", access: "own", owner: { kind: "organization" }, managedBy: null }),
      null,
    ),
    "account with which an app signs in": withKey(
      account({
        kind: "resource_bound",
        appId: "example",
        resourceType: "cloud.app",
        resourceId: "example",
        access: "own",
        owner: resource("cloud.app", "example"),
        managedBy: { appId: "example", for: null },
      }),
      null,
    ),
  } satisfies Record<string, RequestAuthority>;
};

/** Every caller that is an account, not the person themselves. */
export const accountsOf = (person: User): [string, RequestAuthority][] =>
  Object.entries(callersOf(person)).filter(([who]) => who !== "browser" && who !== "phone");
