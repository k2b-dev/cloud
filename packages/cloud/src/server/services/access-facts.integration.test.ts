import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { managerEligibility } from "../../_internal/app-access-manager-sql";
import { canBecomeFirstManager, isManagerEntry } from "../../access/managers";
import { serviceAccountOwnerWord } from "../../access/service-account-facts";
import { appAccess, compileAppAccess } from "../../contracts/app-access";
import type { PermissionLevel, User } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { groupMemberCountsSubquery, recursiveGroupIdsSubquery } from "../../services/accounts/group-sql";
import { canUseApp, usableAppIds } from "../../services/app-access";
import { resolveResourceReaders } from "../../services/identity/resource-readers";
import { toPgUuidArray } from "../../services/postgres";
import { type ServiceAccount, serviceAccounts } from "../../services/service-accounts";
import type { RequestAuthority } from "../middleware/auth";
import {
  type AccessSubject,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  createAccess,
  getEffectivePermission,
  getEffectivePermissions,
  getMemberPermission,
  hasPermission,
  updateAccess,
} from "./access";

const suite = databaseSuite();
const LEVELS = ["none", "read", "write", "admin"] as const satisfies readonly PermissionLevel[];
const rank = (level: PermissionLevel) => LEVELS.indexOf(level);
const highest = (levels: readonly PermissionLevel[]) => levels.reduce<PermissionLevel>((a, b) => (rank(b) > rank(a) ? b : a), "none");

/** Every sort of account that exists today. `app` is the account with which an app itself signs in, `disabled` one switched off. */
const SORTS = ["standalone", "agent", "user_delegated", "resource_bound", "app", "code", "disabled"] as const;
type Sort = (typeof SORTS)[number];
type Tier = "own" | "group" | "authenticated" | "public";

const created = { access: [] as string[], accounts: [] as string[], users: [] as string[], groups: [] as string[], apps: [] as string[] };
const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The fixture row is missing");
  return id;
};

const addUser = async () => {
  const id = idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${`access-facts-${crypto.randomUUID()}`}, 'local', 'user', 'Fixture') RETURNING id`,
  );
  created.users.push(id);
  return id;
};
const addGroup = async () => {
  const name = `access-facts-${crypto.randomUUID()}`;
  const id = idOf(await sql`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`);
  created.groups.push(id);
  return id;
};
const addAccount = async (sort: Sort, userId: string) => {
  const mark = crypto.randomUUID();
  const appId = sort === "app" ? `facts-${mark}` : "fixture";
  const id =
    sort === "code"
      ? (await insertCodeAccount(`demo.item:${mark}`)).id
      : idOf(
          await sql`INSERT INTO auth.service_accounts (name, kind, status, delegated_user_id, app_id, resource_type, resource_id)
          VALUES (${`access-facts-${mark}`}, ${sort === "app" ? "resource_bound" : sort === "disabled" ? "agent" : sort},
            ${sort === "disabled" ? "disabled" : "active"}, ${sort === "user_delegated" ? userId : null}::uuid,
            ${sort === "resource_bound" || sort === "app" ? appId : null},
            ${sort === "app" ? "cloud.app" : sort === "resource_bound" ? "document" : null},
            ${sort === "app" ? appId : sort === "resource_bound" ? mark : null}) RETURNING id`,
        );
  created.accounts.push(id);
  return id;
};
/** The database lets nobody add such an account to a group today. A row from before must not count either. */
const addToGroup = (accountId: string, groupId: string) =>
  sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${accountId}::uuid, ${groupId}::uuid)
    ON CONFLICT DO NOTHING`;

type Target = { userId?: string; groupId?: string; serviceAccountId?: string; authenticated?: true };
const addAccess = async (target: Target, permission: PermissionLevel) => {
  const id = idOf(
    await sql`INSERT INTO auth.access (user_id, group_id, service_account_id, authenticated_only, permission)
    VALUES (${target.userId ?? null}::uuid, ${target.groupId ?? null}::uuid, ${target.serviceAccountId ?? null}::uuid,
      ${target.authenticated ?? false}, ${permission}) RETURNING id`,
  );
  created.access.push(id);
  return id;
};
const load = async (id: string): Promise<ServiceAccount> => {
  const account = await serviceAccounts.get({ id });
  if (!account) throw new Error("The fixture account is missing");
  return account;
};
const subjectOf = (sort: Sort, accountId: string, userId: string): AccessSubject =>
  sort === "user_delegated"
    ? { type: "user", userId, delegatedByServiceAccountId: accountId }
    : { type: "service_account", serviceAccountId: accountId };

afterAll(async () => {
  if (!created.users.length) return;
  for (const appId of created.apps) await sql`DELETE FROM auth.app_access_state WHERE app_id = ${appId}`;
  await sql`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(created.access)}::uuid[])`;
  await sql`DELETE FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(created.accounts)}::uuid[])`;
  await sql`DELETE FROM auth.groups WHERE id = ANY(${toPgUuidArray(created.groups)}::uuid[])`;
  await sql`DELETE FROM auth.users WHERE id = ANY(${toPgUuidArray(created.users)}::uuid[])`;
});

const columns = () => ({
  userId: sql`a.user_id`,
  groupId: sql`a.group_id`,
  serviceAccountId: sql`a.service_account_id`,
  authenticatedOnly: sql`a.authenticated_only`,
  basisId: sql`a.basis_id`,
  basisInherited: sql`a.basis_inherited`,
  permission: sql`a.permission`,
});
/** How an app asks in one of its own queries: the shared condition, and the shared level of the row. */
const joinedLevels = async (subject: AccessSubject | null, accessIds: readonly string[]) => {
  const rows = await sql<{ id: string; permission: PermissionLevel }[]>`
    SELECT a.id, ${buildAccessPrincipalPermission({ subject, columns: columns() })} AS permission FROM auth.access a
    WHERE a.id = ANY(${toPgUuidArray([...accessIds])}::uuid[]) AND ${buildAccessPrincipalCondition({ subject, columns: columns() })}`;
  return new Map(rows.map((row) => [row.id, row.permission]));
};

/** A query that says with `null` that public entries do not count for the accounts that may only read them. */
const matchedWithNull = async (subject: AccessSubject | null, accessIds: readonly string[]) => {
  const rows = await sql<{ id: string }[]>`SELECT a.id FROM auth.access a
    WHERE a.id = ANY(${toPgUuidArray([...accessIds])}::uuid[]) AND ${buildAccessPrincipalCondition({ subject, columns: { ...columns(), permission: null } })}`;
  return new Set(rows.map((row) => row.id));
};

/**
 * The rule before accounts had an owner: copied from the version that decided by `kind`, where the entry of a public
 * share gave Code nothing, and the account of an object its full level. It stays here as it was, so that every difference to it is one that somebody named.
 */
const levelsBefore = async (subject: AccessSubject | null, accessIds: readonly string[]) => {
  const userId = subject?.type === "user" ? subject.userId : null;
  const accountId = subject?.type === "service_account" ? subject.serviceAccountId : null;
  const rows = await sql<{ id: string; permission: PermissionLevel }[]>`
    WITH RECURSIVE account_groups AS (
      SELECT sg.group_id FROM auth.service_account_groups sg
      JOIN auth.service_accounts sa ON sa.id = sg.service_account_id
      JOIN auth.groups g ON g.id = sg.group_id
      WHERE sa.id = ${accountId}::uuid AND sa.status = 'active' AND sa.kind IN ('standalone', 'agent') AND g.provider = 'local'
      UNION
      SELECT gg.parent_group_id FROM auth.group_groups_v2 gg
      JOIN auth.groups parent ON parent.id = gg.parent_group_id
      JOIN account_groups ag ON ag.group_id = gg.child_group_id
      WHERE parent.provider = 'local'
    )
    SELECT a.id, a.permission FROM auth.access a
    WHERE a.id = ANY(${toPgUuidArray([...accessIds])}::uuid[]) AND (
      a.service_account_id = ${accountId}::uuid
      OR (
        NOT EXISTS (SELECT 1 FROM auth.service_accounts code_account WHERE code_account.id = ${accountId}::uuid AND code_account.kind = 'code')
        AND (
          a.user_id = ${userId}::uuid
          OR a.group_id IN (${recursiveGroupIdsSubquery(sql`${userId}::uuid`)})
          OR a.group_id IN (SELECT group_id FROM account_groups)
          OR (${userId !== null} AND a.authenticated_only)
          OR (a.user_id IS NULL AND a.group_id IS NULL AND a.service_account_id IS NULL AND NOT a.authenticated_only)
        )
      )
    )`;
  return new Map(rows.map((row) => [row.id, row]));
};

const authorityOf = (account: ServiceAccount, user: User | null, userId: string, route: "direct" | "passed on"): RequestAuthority => {
  const delegated = account.access === "owner";
  return {
    actor: {
      kind: "service_account",
      serviceAccount: account,
      delegatedUser: delegated ? user : null,
      scopes: ["read"],
      ...(route === "passed on"
        ? { delegation: { kind: "invocation", callingAppId: "caller", credentialKind: "api_key", invocationId: "call" } }
        : {}),
    },
    accessSubject: delegated
      ? { type: "user", userId, delegatedByServiceAccountId: account.id }
      : { type: "service_account", serviceAccountId: account.id },
    credentialKind: route === "direct" ? "api_key" : "invocation",
    scopes: ["read"],
  };
};

suite("access by the owner and the access of an account", () => {
  const accounts = {} as Record<Sort, string>;
  const entries = {} as Record<Exclude<Tier, "own">, Record<PermissionLevel, string>>;
  let userId = "";
  let groupId = "";
  beforeAll(async () => {
    userId = await addUser();
    groupId = await addGroup();
    for (const sort of SORTS) {
      accounts[sort] = await addAccount(sort, userId);
      await addToGroup(accounts[sort], groupId);
    }
    for (const [tier, target] of [
      ["group", { groupId }],
      ["authenticated", { authenticated: true }],
      ["public", {}],
    ] as const) {
      entries[tier] = {} as Record<PermissionLevel, string>;
      for (const level of LEVELS) entries[tier][level] = await addAccess(target, level);
    }
  });

  /** What an entry with `level` gives. `true`: the level itself. `false`: nothing. */
  const given: Record<Sort, Record<Tier, boolean | "read">> = {
    standalone: { own: true, group: true, authenticated: false, public: true },
    agent: { own: true, group: true, authenticated: false, public: true },
    // The person owns the account and is in none of its groups; everything else is the person's own right.
    user_delegated: { own: false, group: false, authenticated: true, public: true },
    resource_bound: { own: true, group: false, authenticated: false, public: "read" },
    // Nothing is shared with the account with which an app itself signs in.
    app: { own: false, group: false, authenticated: false, public: true },
    code: { own: true, group: false, authenticated: false, public: "read" },
    disabled: { own: true, group: false, authenticated: false, public: true },
  };

  test.each([...SORTS])("every resolver gives %s the same", async (sort) => {
    const subject = subjectOf(sort, accounts[sort], userId);
    const managed = sort === "app" || sort === "code";
    const own = {} as Record<PermissionLevel, string>;
    for (const level of LEVELS)
      if (!managed || level !== "admin") own[level] = await addAccess({ serviceAccountId: accounts[sort] }, level);
    const cases = (["own", "group", "authenticated", "public"] as const).flatMap((tier) =>
      Object.entries(tier === "own" ? own : entries[tier]).map(([key, accessId]) => {
        const level = LEVELS.find((candidate) => candidate === key) ?? "none";
        const rule = given[sort][tier];
        const expected = rule === false ? "none" : rule === "read" ? (rank(level) > rank("read") ? "read" : level) : level;
        return { tier, level, accessId, expected };
      }),
    );
    const joined = await joinedLevels(
      subject,
      cases.map((entry) => entry.accessId),
    );
    const withNull = await matchedWithNull(
      subject,
      cases.map((entry) => entry.accessId),
    );
    const batched = await getEffectivePermissions({ resources: cases.map((entry) => ({ subject, accessIds: [entry.accessId] })) });
    const readers = await resolveResourceReaders([{ type: "service_account", serviceAccountId: accounts[sort] }]);
    expect(readers.map((reader) => reader.subject)).toEqual(sort === "disabled" ? [] : [subject]);
    for (const [index, { tier, level, accessId, expected }] of cases.entries()) {
      const name = `${sort}: ${tier} with ${level}`;
      expect(await getEffectivePermission({ accessIds: [accessId], subject }), name).toBe(expected);
      expect(batched[index], name).toBe(expected);
      expect(joined.get(accessId) ?? "none", name).toBe(expected);
      // Nothing public instead of the full level of the entry.
      expect(withNull.has(accessId), name).toBe(given[sort][tier] === true);
      if (readers[0])
        expect(await getEffectivePermissions({ accessIds: [accessId], subjects: [readers[0].subject] }), name).toEqual([expected]);
      // What is public makes nobody a member.
      expect(await getMemberPermission({ accessIds: [accessId], subject }), name).toBe(tier === "public" ? "none" : expected);
    }
    const all = cases.map((entry) => entry.accessId);
    expect(await getEffectivePermission({ accessIds: all, subject })).toBe(highest(cases.map((entry) => entry.expected)));
  });

  test("a query says whether public entries count, or it does not compile", () => {
    const { permission: _, ...withoutLevel } = columns();
    const withNull = { ...withoutLevel, permission: null };
    // @ts-expect-error The level of the entry or `null` is required.
    expect(buildAccessPrincipalCondition({ subject: null, columns: withoutLevel })).toBeDefined();
    expect(buildAccessPrincipalCondition({ subject: null, columns: withNull })).toBeDefined();
    // @ts-expect-error Without the column there is no level to read.
    expect(() => buildAccessPrincipalPermission({ subject: null, columns: withNull })).not.toThrow();
  });

  test("the readers of a resource keep the binding of a key", async () => {
    const readers = await resolveResourceReaders(
      SORTS.map((sort) => ({ type: "service_account" as const, serviceAccountId: accounts[sort] })),
    );
    const binding = Object.fromEntries(
      readers.map((reader) => [
        SORTS.find((sort) => reader.principal.type === "service_account" && accounts[sort] === reader.principal.serviceAccountId),
        reader.binding,
      ]),
    );
    expect(binding).toEqual({
      standalone: null,
      agent: null,
      user_delegated: null,
      code: null,
      resource_bound: { appId: "fixture", resourceType: "document", resourceId: expect.any(String) },
      app: { appId: expect.stringMatching(/^facts-/), resourceType: "cloud.app", resourceId: expect.any(String) },
    });
  });

  test("some thousand random combinations differ from the rule before only where Code or the account of an object only reads what is public", async () => {
    // A small generator with a fixed start, so that every run asks the same questions.
    let state = 6931;
    const random = (below: number) => {
      state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
      return Math.floor((state / 4_294_967_296) * below);
    };
    const pick = <T>(values: readonly T[]): T => {
      const value = values[random(values.length)];
      if (value === undefined) throw new Error("Nothing to pick from");
      return value;
    };
    const users: string[] = [];
    for (let index = 0; index < 6; index++) users.push(await addUser());
    const groups: string[] = [];
    for (let index = 0; index < 10; index++) {
      const id = await addGroup();
      // Parents come before their children, so the graph has no circle.
      for (const parent of groups)
        if (random(4) === 0)
          await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${id}::uuid)`;
      groups.push(id);
    }
    for (const user of users)
      for (const group of groups)
        if (random(4) === 0) await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${user}::uuid, ${group}::uuid)`;
    const machines: { sort: Sort; id: string; subject: AccessSubject }[] = [];
    for (let index = 0; index < SORTS.length * 5; index++) {
      const sort = SORTS[index % SORTS.length] ?? "agent";
      // A person has at most one account that uses all their rights.
      const owner = users[Math.floor(index / SORTS.length)] ?? "";
      const id = await addAccount(sort, owner);
      for (const group of groups) if (random(3) === 0) await addToGroup(id, group);
      machines.push({ sort, id, subject: subjectOf(sort, id, owner) });
    }
    const shares: string[] = [];
    for (let index = 0; index < 240; index++) {
      const machine = pick(machines);
      const target = pick<Target>([
        { userId: pick(users) },
        { groupId: pick(groups) },
        { groupId: pick(groups) },
        { serviceAccountId: machine.id },
        { serviceAccountId: machine.id },
        { authenticated: true },
        {},
      ]);
      const managed = target.serviceAccountId !== undefined && (machine.sort === "app" || machine.sort === "code");
      shares.push(await addAccess(target, managed ? pick(["none", "read", "write"] as const) : pick(LEVELS)));
    }
    const anonymous = { sort: "anonymous", subject: null };
    const subjects: { sort: string; subject: AccessSubject | null }[] = [
      anonymous,
      ...users.map((id) => ({ sort: "person", subject: { type: "user" as const, userId: id } })),
      ...machines,
    ];
    const before = new Map(await Promise.all(subjects.map(async (entry) => [entry, await levelsBefore(entry.subject, shares)] as const)));

    const requests = Array.from({ length: 4_000 }, () => ({
      entry: pick(subjects),
      accessIds: Array.from({ length: random(6) }, () => pick(shares)),
    }));
    // Someone who is not signed in gets exactly what is public.
    const publicShares = new Map([...(await levelsBefore(null, shares))].map(([id, row]) => [id, row.permission]));
    // What is public counts for Code as well, and gives it and the account of an object `read` at most. The account with
    // which an app signs in has only what is public.
    const nowAt = (entry: (typeof subjects)[number], id: string) => {
      const open = publicShares.get(id);
      if (entry.sort === "app") return open;
      if (open && (entry.sort === "code" || entry.sort === "resource_bound")) return rank(open) > rank("read") ? "read" : open;
      return before.get(entry)?.get(id)?.permission;
    };
    const expected = requests.map(({ entry, accessIds }) => ({
      old: highest(accessIds.map((id) => before.get(entry)?.get(id)?.permission ?? "none")),
      now: highest(accessIds.map((id) => nowAt(entry, id) ?? "none")),
    }));
    const actual: PermissionLevel[] = [];
    for (let start = 0; start < requests.length; start += 500)
      actual.push(
        ...(await getEffectivePermissions({
          resources: requests.slice(start, start + 500).map(({ entry, accessIds }) => ({ subject: entry.subject, accessIds })),
        })),
      );
    expect(actual).toEqual(expected.map((entry) => entry.now));
    const changed = requests.flatMap(({ entry }, index) => {
      // It has a rule of its own, checked above: only what is public.
      if (entry.sort === "app") return [];
      const { old, now } = expected[index]!;
      return old === now ? [] : [{ sort: entry.sort, old, now }];
    });
    // The comparison meets both changes, and nobody else gets anything else. What an account of an object read, it still reads.
    const changedFor = (sort: string) => changed.filter((entry) => entry.sort === sort);
    expect(new Set(changed.map((entry) => entry.sort))).toEqual(new Set(["code", "resource_bound"]));
    for (const sort of ["code", "resource_bound"]) expect(changedFor(sort).length, sort).toBeGreaterThan(20);
    expect(new Set(changedFor("code").map(({ old, now }) => `${old} -> ${now}`))).toEqual(new Set(["none -> read"]));
    for (const { old, now } of changedFor("resource_bound"))
      expect([rank(now) < rank(old), hasPermission(now, "read")], `${old} -> ${now}`).toEqual([true, true]);

    for (const [index, { entry, accessIds }] of requests.slice(0, 800).entries())
      expect(await getEffectivePermission({ subject: entry.subject, accessIds })).toBe(expected[index]!.now);
    for (const entry of subjects) {
      const joined = await joinedLevels(entry.subject, shares);
      for (const id of shares) {
        expect(joined.get(id), `${entry.sort} at one share`).toBe(nowAt(entry, id));
      }
      const members = shares.filter((id) => !publicShares.has(id)).map((id) => nowAt(entry, id) ?? "none");
      expect(await getMemberPermission({ subject: entry.subject, accessIds: shares }), `${entry.sort} as a member`).toBe(highest(members));
    }

    // How many members a group has, and who can keep a list manageable.
    const counted = await sql<{ root: string; members: number }[]>`
      ${groupMemberCountsSubquery(sql`SELECT id, source FROM auth.groups WHERE id = ANY(${toPgUuidArray(groups)}::uuid[])`)} ORDER BY root`;
    const countedBefore = await sql<{ root: string; members: number }[]>`
      WITH RECURSIVE tree AS (
        SELECT id AS root, id AS group_id FROM auth.groups WHERE id = ANY(${toPgUuidArray(groups)}::uuid[])
        UNION SELECT t.root, gg.child_group_id FROM tree t JOIN auth.group_groups_v2 gg ON gg.parent_group_id = t.group_id
      )
      SELECT m.root, COUNT(*)::int AS members FROM (
        SELECT DISTINCT t.root, ug.user_id AS id FROM tree t JOIN auth.user_groups_v2 ug ON ug.group_id = t.group_id
        UNION ALL
        SELECT DISTINCT t.root, sg.service_account_id FROM tree t JOIN auth.service_account_groups sg ON sg.group_id = t.group_id
        JOIN auth.service_accounts s ON s.id = sg.service_account_id AND s.kind IN ('agent', 'standalone')
      ) m GROUP BY m.root ORDER BY root`;
    expect([...counted]).toEqual([...countedBefore]);
    const eligible = await sql<{ id: string }[]>`
      SELECT a.id FROM auth.access a WHERE a.id = ANY(${toPgUuidArray(shares)}::uuid[]) AND a.service_account_id IS NOT NULL
        AND (${managerEligibility(sql)}) ORDER BY a.id`;
    const eligibleBefore = await sql<{ id: string }[]>`
      SELECT a.id FROM auth.access a JOIN auth.service_accounts sa ON sa.id = a.service_account_id
      WHERE a.id = ANY(${toPgUuidArray(shares)}::uuid[]) AND sa.status = 'active' AND sa.kind IN ('standalone', 'agent') ORDER BY a.id`;
    expect(eligible.length).toBeGreaterThan(0);
    expect([...eligible]).toEqual([...eligibleBefore]);
  }, 120_000);

  test.each([...SORTS])("who can manage: %s", async (sort) => {
    const serviceAccount = await load(accounts[sort]);
    const principal = { type: "service_account" as const, serviceAccountId: accounts[sort] };
    const organization = sort === "standalone" || sort === "agent" || sort === "disabled";
    const entry = { principal, permission: "admin" as const };
    if (!serviceAccount.owner || serviceAccount.managedBy === undefined) throw new Error("A stored account has its facts");
    expect(isManagerEntry({ ...entry, serviceAccountOwner: serviceAccountOwnerWord(serviceAccount) })).toBe(organization);
    expect(isManagerEntry({ ...entry, serviceAccountFacts: { owner: serviceAccount.owner, managedBy: serviceAccount.managedBy } })).toBe(
      organization,
    );
    expect(canBecomeFirstManager({ kind: "service_account", serviceAccount })).toBe(organization || sort === "user_delegated");

    // An app that looks after an account may remove it at any time, so the account never gets `admin`.
    const managed = sort === "app" || sort === "code";
    // The account of an object manages only this object, so whoever gives it `admin` names the object.
    const owner = serviceAccount.owner;
    const object = sort === "resource_bound" && owner.kind === "resource" ? owner.ref : undefined;
    if (object)
      expect(await createAccess({ principal, permission: "admin" })).toMatchObject({
        ok: false,
        error: { status: 403, code: "ACCOUNT_MANAGES_ONLY_ITS_OBJECT" },
      });
    if (sort !== "disabled") {
      // An account with all rights of its person needs no entry, so nobody adds one. An entry that exists stays.
      const allRights = sort === "user_delegated";
      const granted = await createAccess({ principal, permission: "admin", object });
      if (granted.ok) created.access.push(granted.data.id);
      expect(granted.ok).toBe(!managed && !allRights);
      if (!granted.ok) expect(granted.error.status).toBe(allRights || sort === "app" ? 403 : 400);
    }
    const share = await addAccess({ serviceAccountId: accounts[sort] }, "write");
    const raised = await updateAccess({ id: share, permission: "admin", object });
    expect(raised.ok).toBe(!managed);
    const write = sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${accounts[sort]}::uuid, 'admin') RETURNING id`;
    if (managed) await expect(write.execute()).rejects.toMatchObject({ errno: "23514" });
    else created.access.push(idOf(await write));
  });

  describe("entry to an app", () => {
    const user = (id: string, profile: "user" | "guest", roles: User["roles"]): User => ({
      id,
      uid: "fixture",
      roles,
      provider: "local",
      profile,
      givenname: "Fixture",
      sn: "Person",
      displayName: "Fixture Person",
      mail: null,
      avatarHash: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
      ipa: null,
    });
    const mark = crypto.randomUUID();
    const apps = {
      "signed in": { id: `facts-signed-in-${mark}`, access: compileAppAccess(appAccess.signedIn()) },
      "no guests": { id: `facts-no-guests-${mark}`, access: compileAppAccess(appAccess.noGuests()) },
      administrators: { id: `facts-admins-${mark}`, access: compileAppAccess(appAccess.roles(["admin"])) },
      "a list with the account": { id: `facts-listed-${mark}`, access: compileAppAccess(appAccess.grants()) },
      "a list without it": { id: `facts-unlisted-${mark}`, access: compileAppAccess(appAccess.grants()) },
    };
    beforeAll(async () => {
      for (const app of [apps["a list with the account"], apps["a list without it"]]) {
        created.apps.push(app.id);
        await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES (${app.id}, '2026-01-01T00:00:00Z')`;
      }
      const listed = apps["a list with the account"].id;
      const someone = await addUser();
      const targets: Target[] = [{ userId }, ...SORTS.map((sort) => ({ serviceAccountId: accounts[sort] }))];
      for (const target of targets)
        await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${listed}, ${await addAccess(target, "read")}::uuid)`;
      const unlisted = apps["a list without it"].id;
      await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${unlisted}, ${await addAccess({ userId: someone }, "read")}::uuid)`;
    });

    /** signed in, no guests, administrators, a list with the account, a list without it */
    const own = [true, true, false, true, false];
    const nowhere = [false, false, false, false, false];
    test.each(["direct", "passed on"] as const)("every sort of account, %s", async (route) => {
      const enters = async (authority: RequestAuthority) => {
        const single = await Promise.all(Object.values(apps).map((app) => canUseApp(authority, app)));
        const many = await usableAppIds(authority, Object.values(apps));
        expect(Object.values(apps).map((app) => many.has(app.id))).toEqual(single);
        return single;
      };
      const expected: Record<Exclude<Sort, "user_delegated">, boolean[]> = {
        standalone: own,
        agent: own,
        resource_bound: own,
        app: [true, true, false, false, false],
        code: nowhere,
        disabled: nowhere,
      };
      for (const [sort, result] of Object.entries(expected)) {
        const account = await load(accounts[sort as Exclude<Sort, "user_delegated">]);
        expect(await enters(authorityOf(account, null, userId, route)), sort).toEqual(result);
      }
      const key = await load(accounts.user_delegated);
      const enter = (profile: "user" | "guest", roles: User["roles"]) =>
        enters(authorityOf(key, user(userId, profile, roles), userId, route));
      expect(await enter("user", ["user"]), "a person").toEqual([true, true, false, true, false]);
      expect(await enter("guest", ["guest"]), "a guest").toEqual([true, false, false, true, false]);
      expect(await enter("user", ["user", "admin"]), "an administrator").toEqual([true, true, true, true, false]);
    });

    test("Code enters only with the confirmed mandate of its version", async () => {
      const authority = authorityOf(await load(accounts.code), null, userId, "direct");
      if (authority.actor.kind !== "service_account") throw new Error("fixture");
      const delegation = {
        kind: "invocation" as const,
        callingAppId: "core",
        credentialKind: "mandate" as const,
        invocationId: "call",
        mandateId: "33333333-3333-4333-8333-333333333333",
        mandateRevision: 1,
        workloadType: "code.version",
        workloadId: "version",
      };
      const confirmed: RequestAuthority = { ...authority, credentialKind: "invocation", actor: { ...authority.actor, delegation } };
      for (const app of Object.values(apps)) {
        expect(await canUseApp(confirmed, app)).toBe(true);
        expect(await canUseApp({ ...confirmed, credentialKind: "api_key" }, app)).toBe(false);
        expect(
          await canUseApp({ ...confirmed, actor: { ...confirmed.actor, delegation: { ...delegation, workloadType: "other" } } }, app),
        ).toBe(false);
      }
    });
  });

  test("no resolver asks the database more often than before", async () => {
    const shares = [...Object.values(entries.group), ...Object.values(entries.public)];
    const subjects = SORTS.map((sort) => subjectOf(sort, accounts[sort], userId));
    const principals = SORTS.map((sort) => ({ type: "service_account" as const, serviceAccountId: accounts[sort] }));
    const meter = await meterSql();
    try {
      const count = async (run: () => Promise<unknown>) => (await meter.during(run)).length;
      const [subject] = subjects;
      if (!subject) throw new Error("fixture");
      expect({
        single: await count(() => getEffectivePermission({ accessIds: shares, subject })),
        many: await count(() => getEffectivePermissions({ accessIds: shares, subjects })),
        member: await count(() => getMemberPermission({ accessIds: shares, subject })),
        readers: await count(() => resolveResourceReaders(principals)),
      }).toEqual({ single: 1, many: 1, member: 1, readers: 2 });
    } finally {
      await meter.close();
    }
  });
});
