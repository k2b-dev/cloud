import { describe, expect, test } from "bun:test";
import type { PermissionLevel, Principal, ServiceAccount, ServiceAccountKind, ServiceAccountOwnerWord } from "../contracts/shared";
import { ensureManagerRemains } from "../server/services/access";
import { canBecomeFirstManager, isManagerEntry, type ManagerCandidate, removesLastManager } from "./managers";
import { serviceAccountOwnerWord } from "./service-account-facts";

const entry = (principal: Principal, permission: PermissionLevel = "admin", serviceAccountOwner?: ServiceAccountOwnerWord) => ({
  principal,
  permission,
  serviceAccountOwner,
});
const person = (userId: string, permission: PermissionLevel = "admin") => entry({ type: "user", userId }, permission);

type Facts = Required<Pick<ServiceAccount, "owner" | "access" | "managedBy">>;
const organization = { kind: "organization" } as const;
/** Every kind of account that exists today, with its facts and whether it may manage something or create it at the top. */
const accounts: [ServiceAccountKind, Facts, { manages: boolean; creates: boolean }][] = [
  ["standalone", { owner: organization, access: "own", managedBy: null }, { manages: true, creates: true }],
  ["agent", { owner: organization, access: "own", managedBy: null }, { manages: true, creates: true }],
  ["user_delegated", { owner: { kind: "person", userId: "qdt" }, access: "owner", managedBy: null }, { manages: false, creates: true }],
  [
    "resource_bound",
    { owner: { kind: "resource", ref: { type: "contacts.book", id: "book" } }, access: "own", managedBy: null },
    { manages: false, creates: false },
  ],
  [
    "resource_bound",
    { owner: { kind: "resource", ref: { type: "cloud.app", id: "wiki" } }, access: "own", managedBy: { appId: "wiki", for: null } },
    { manages: false, creates: false },
  ],
  [
    "code",
    {
      owner: { kind: "resource", ref: { type: "grids.base", id: "base" } },
      access: "own",
      managedBy: { appId: "core", for: { type: "core.code", id: "code" } },
    },
    { manages: false, creates: false },
  ],
];

describe("the facts of an account and the word for its owner give the same answer", () => {
  test.each(accounts)("%s %j", (kind, facts, expected) => {
    const principal = { type: "service_account", serviceAccountId: "key" } as const;
    const { access: _access, ...managerFacts } = facts;
    const candidates: ManagerCandidate[] = [
      { principal, permission: "admin", serviceAccountOwner: serviceAccountOwnerWord({ kind, ...facts }) },
      { principal, permission: "admin", serviceAccountFacts: managerFacts },
      {
        principal,
        permission: "admin",
        serviceAccountOwner: serviceAccountOwnerWord({ kind, ...facts }),
        serviceAccountFacts: managerFacts,
      },
    ];
    expect(candidates.map(isManagerEntry)).toEqual(candidates.map(() => expected.manages));
    const serviceAccount: ServiceAccount = {
      id: "key",
      name: "Key",
      kind,
      status: "active",
      delegatedUserId: kind === "user_delegated" ? "qdt" : null,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    expect(canBecomeFirstManager({ kind: "service_account", serviceAccount })).toBe(expected.creates);
    expect(canBecomeFirstManager({ kind: "service_account", serviceAccount: { ...serviceAccount, ...facts } })).toBe(expected.creates);
  });

  test("an account of a person with rights of its own creates nothing at the top and never manages", () => {
    const facts = { owner: { kind: "person", userId: "mia" }, access: "own", managedBy: null } as const;
    const serviceAccount: ServiceAccount = {
      id: "program",
      name: "Program",
      kind: null,
      status: "active",
      delegatedUserId: null,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: "mia",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    expect(canBecomeFirstManager({ kind: "service_account", serviceAccount: { ...serviceAccount, ...facts } })).toBe(false);
    expect(isManagerEntry({ ...entry({ type: "service_account", serviceAccountId: "program" }), serviceAccountFacts: facts })).toBe(false);
    // Without the facts nothing says who owns it, so it counts even less.
    expect(canBecomeFirstManager({ kind: "service_account", serviceAccount })).toBe(false);
    expect(isManagerEntry(entry({ type: "service_account", serviceAccountId: "program" }))).toBe(false);
  });

  test("the account of a Code that is gone has the facts of one of the organization, and only the word tells them apart", () => {
    const gone = {
      principal: { type: "service_account", serviceAccountId: "key" },
      permission: "admin",
      serviceAccountFacts: { owner: organization, managedBy: null },
    } as const;
    expect(isManagerEntry({ ...gone, serviceAccountOwner: "code" })).toBe(false);
    expect(isManagerEntry({ ...gone, serviceAccountOwner: "organization" })).toBe(true);
  });

  test("a person can always become the first manager", () => {
    expect(canBecomeFirstManager({ kind: "user" })).toBe(true);
  });
});

describe("isManagerEntry", () => {
  test("counts Manage for people, groups, all signed-in users, and accounts of the organization", () => {
    expect(isManagerEntry(person("qdt"))).toBe(true);
    expect(isManagerEntry(entry({ type: "group", groupId: "staff" }))).toBe(true);
    expect(isManagerEntry(entry({ type: "authenticated" }))).toBe(true);
    expect(isManagerEntry(entry({ type: "service_account", serviceAccountId: "bot" }, "admin", "organization"))).toBe(true);
  });

  test("never counts an account that an application manages, which a list shows as an agent", () => {
    const facts = {
      owner: { kind: "resource", ref: { type: "core.agent", id: "desk" } },
      access: "own",
      managedBy: { appId: "core", for: { type: "core.agent", id: "desk" } },
    } as const;
    const word = serviceAccountOwnerWord({ kind: "resource_bound", ...facts });
    expect(word).toBe("organization");
    const account = entry({ type: "service_account", serviceAccountId: "agent" }, "admin", word);
    const shown = { ...account, serviceAccountManagedByApp: true as const };
    expect(isManagerEntry(account)).toBe(true);
    expect(isManagerEntry(shown)).toBe(false);
    // The facts need no such mark.
    expect(isManagerEntry({ ...account, serviceAccountFacts: facts })).toBe(false);
    expect(removesLastManager([person("qdt"), shown], [shown])).toBe(true);
  });

  test("never counts public access, keys that vanish with their resource or user, or lower levels", () => {
    expect(isManagerEntry(entry({ type: "public" }))).toBe(false);
    for (const owner of ["object", "person", "code", undefined] as const) {
      expect(isManagerEntry(entry({ type: "service_account", serviceAccountId: "key" }, "admin", owner))).toBe(false);
    }
    for (const level of ["none", "read", "write"] as const) expect(isManagerEntry(person("qdt", level))).toBe(false);
  });
});

describe("removesLastManager", () => {
  test("blocks only the step from at least one manager to none", () => {
    expect(removesLastManager([person("qdt")], [person("qdt", "write")])).toBe(true);
    expect(removesLastManager([person("qdt")], [])).toBe(true);
    expect(removesLastManager([person("qdt"), person("lym")], [person("lym")])).toBe(false);
    // A resource that already has no manager stays repairable.
    expect(removesLastManager([person("qdt", "read")], [])).toBe(false);
  });

  test("a resource-bound key does not stand in for the last person", () => {
    const key = entry({ type: "service_account", serviceAccountId: "key" }, "admin", "object");
    expect(removesLastManager([person("qdt"), key], [person("qdt", "read"), key])).toBe(true);
  });
});

describe("ensureManagerRemains", () => {
  test("fails with a stable code and a localized message", () => {
    for (const [locale, text] of [
      ["en", "The last entry with “Manage” access can't be lowered or removed."],
      ["de-DE", "Der letzte Eintrag mit Zugriff „Verwalten“ kann nicht herabgestuft oder entfernt werden."],
    ] as const) {
      const result = ensureManagerRemains({ before: [person("qdt")], after: [person("qdt", "write")], locale });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error).toMatchObject({ code: "LAST_MANAGER", status: 409 });
      expect(result.error.message).toStartWith(text);
    }
  });

  test("names the level with the word the application's editor shows", () => {
    const result = ensureManagerRemains({ before: [person("qdt")], after: [], locale: "en", level: "Admin" });
    expect(result.ok === false && result.error.message).toBe(
      "The last entry with “Admin” access can't be lowered or removed. Give another person or group “Admin” access first.",
    );
  });

  test("allows a change that keeps a manager", () => {
    expect(ensureManagerRemains({ before: [person("qdt"), person("lym")], after: [person("lym")] }).ok).toBe(true);
  });
});
