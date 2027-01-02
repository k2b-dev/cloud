import { expect, test } from "bun:test";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { createAccess, getEffectivePermissions } from "../../server/services/access";
import { toPgUuidArray } from "../postgres";
import { accountsAppService } from "./app";
import type { AccountsActor } from "./authz";

const suite = databaseSuite();

const insertUser = async (suffix: string, label: string, profile: "user" | "guest") => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail)
    VALUES (
      ${`entity-visibility-${label}-${suffix}`},
      'local',
      ${profile},
      ${`Entity ${label}`},
      ${`entity-${label}-${suffix}@example.test`}
    )
    RETURNING id
  `;
  return row!.id;
};

const insertGroup = async (suffix: string, label: string) => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.groups (cn, provider, name, description)
    VALUES (
      ${`entity-visibility-${label}-${suffix}`},
      'local',
      ${`Entity ${label} ${suffix}`},
      ${`Entity ${label} ${suffix} group`}
    )
    RETURNING id
  `;
  return row!.id;
};

suite("accounts entity visibility (integration)", () => {
  test("limits guests to themselves and their effective groups before filtering and pagination", async () => {
    const suffix = crypto.randomUUID();
    const guestId = await insertUser(suffix, "guest", "guest");
    const fellowGuestId = await insertUser(suffix, "fellow", "guest");
    const outsideUserId = await insertUser(suffix, "outside", "user");
    const childGroupId = await insertGroup(suffix, "child");
    const parentGroupId = await insertGroup(suffix, "parent");
    const unrelatedGroupId = await insertGroup(suffix, "unrelated");
    const [serviceAccount] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES (${`Entity service ${suffix}`}, 'resource_bound', 'entity-test', 'fixture', ${suffix})
      RETURNING id
    `;

    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${guestId}::uuid, ${childGroupId}::uuid)`;
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${fellowGuestId}::uuid, ${childGroupId}::uuid)`;
    await sql`
      INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id)
      VALUES (${parentGroupId}::uuid, ${childGroupId}::uuid)
    `;

    const guestActor: AccountsActor = {
      userId: guestId,
      uid: `entity-visibility-guest-${suffix}`,
      roles: ["guest", "local", "local/guest"],
      provider: "local",
    };
    const fullUserActor: AccountsActor = {
      userId: outsideUserId,
      uid: `entity-visibility-outside-${suffix}`,
      roles: ["user", "local", "local/user"],
      provider: "local",
    };
    const cleanup = async () => {
      await sql`DELETE FROM auth.service_accounts WHERE id = ${serviceAccount!.id}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id IN (${childGroupId}::uuid, ${parentGroupId}::uuid, ${unrelatedGroupId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id IN (${guestId}::uuid, ${fellowGuestId}::uuid, ${outsideUserId}::uuid)`;
    };

    try {
      const visible = await accountsAppService.entity.list({
        actor: guestActor,
        search: suffix,
        pagination: { page: 1, perPage: 10 },
      });
      expect(visible.total).toBe(3);
      expect(
        visible.items.map((item) => (item.kind === "user" ? item.user.id : item.kind === "group" ? item.group.id : item.serviceAccount.id)),
      ).toEqual(expect.arrayContaining([childGroupId, parentGroupId, guestId]));

      const users = await accountsAppService.entity.list({ actor: guestActor, kinds: ["user"] });
      expect(users.total).toBe(1);
      expect(users.items).toMatchObject([{ kind: "user", user: { id: guestId } }]);

      const groups = await accountsAppService.entity.list({ actor: guestActor, kinds: ["group"] });
      expect(groups.total).toBe(2);
      expect(groups.items).toMatchObject([
        { kind: "group", group: { id: childGroupId } },
        { kind: "group", group: { id: parentGroupId } },
      ]);

      const secondPage = await accountsAppService.entity.list({
        actor: guestActor,
        pagination: { page: 2, perPage: 2 },
      });
      expect(secondPage.total).toBe(3);
      expect(secondPage.items).toHaveLength(1);

      const excluded = await accountsAppService.entity.list({
        actor: guestActor,
        excludeUserIds: [guestId],
        excludeGroupIds: [childGroupId],
      });
      expect(excluded.total).toBe(1);
      expect(excluded.items).toMatchObject([{ kind: "group", group: { id: parentGroupId } }]);

      const exactVisible = await accountsAppService.entity.list({
        actor: guestActor,
        userIds: [guestId, fellowGuestId],
        groupIds: [parentGroupId, unrelatedGroupId],
      });
      expect(exactVisible.total).toBe(2);
      expect(exactVisible.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "user", user: expect.objectContaining({ id: guestId }) }),
          expect.objectContaining({ kind: "group", group: expect.objectContaining({ id: parentGroupId }) }),
        ]),
      );

      const serviceAccounts = await accountsAppService.entity.list({ actor: guestActor, kinds: ["service_account"] });
      expect(serviceAccounts).toMatchObject({ total: 0, items: [] });

      expect(await accountsAppService.entity.list({ actor: guestActor, profile: "user" })).toMatchObject({
        total: 2,
        items: [{ kind: "group" }, { kind: "group" }],
      });
      expect(await accountsAppService.entity.list({ actor: guestActor, provider: "ipa" })).toMatchObject({ total: 0, items: [] });
      expect(await accountsAppService.entity.list({ actor: guestActor, search: "outside" })).toMatchObject({ total: 0, items: [] });

      await expect(
        accountsAppService.entity.list({
          actor: guestActor,
          managedByUserId: outsideUserId,
        }),
      ).rejects.toThrow("Guest accounts cannot use entity relation filters");

      const directory = await accountsAppService.entity.list({
        actor: fullUserActor,
        search: suffix,
        pagination: { page: 1, perPage: 20 },
      });
      const directoryIds = directory.items.map((item) =>
        item.kind === "user" ? item.user.id : item.kind === "group" ? item.group.id : item.serviceAccount.id,
      );
      expect(directoryIds).toEqual(
        expect.arrayContaining([guestId, fellowGuestId, outsideUserId, childGroupId, parentGroupId, unrelatedGroupId, serviceAccount!.id]),
      );
    } finally {
      await cleanup();
    }
  });

  // The shared access editor counts and lists a group grant's reach with exactly this query.
  test("lists a group's members as access resolution reaches them, and only for full accounts", async () => {
    const suffix = crypto.randomUUID();
    const directId = await insertUser(suffix, "direct", "guest");
    const nestedId = await insertUser(suffix, "nested", "user");
    const outsideId = await insertUser(suffix, "outside", "user");
    const parentGroupId = await insertGroup(suffix, "granted");
    const childGroupId = await insertGroup(suffix, "nested-team");
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${directId}::uuid, ${parentGroupId}::uuid)`;
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${nestedId}::uuid, ${childGroupId}::uuid)`;
    await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parentGroupId}::uuid, ${childGroupId}::uuid)`;
    const grant = await createAccess({ principal: { type: "group", groupId: parentGroupId }, permission: "read" });
    if (!grant.ok) throw new Error(grant.error.message);
    const actor = (userId: string, profile: "user" | "guest"): AccountsActor => ({
      userId,
      uid: `entity-visibility-${profile}-${suffix}`,
      roles: [profile, "local", `local/${profile}`],
      provider: "local",
    });

    try {
      const coverage = await accountsAppService.entity.list({
        actor: actor(outsideId, "user"),
        kinds: ["user"],
        memberOfGroupId: parentGroupId,
        recursive: true,
        pagination: { page: 1, perPage: 20 },
      });
      const covered = coverage.items.map((item) => (item.kind === "user" ? item.user.id : null));
      expect(coverage.total).toBe(2);
      expect(covered).toEqual(expect.arrayContaining([directId, nestedId]));

      const candidates = [directId, nestedId, outsideId];
      const permissions = await getEffectivePermissions({
        accessIds: [grant.data.id],
        subjects: candidates.map((userId) => ({ type: "user", userId })),
      });
      expect(candidates.filter((_, index) => permissions[index] !== "none")).toEqual(
        candidates.filter((userId) => covered.includes(userId)),
      );

      // A guest who belongs to the group still may not read who else does.
      await expect(
        accountsAppService.entity.list({
          actor: actor(directId, "guest"),
          kinds: ["user"],
          memberOfGroupId: parentGroupId,
          recursive: true,
        }),
      ).rejects.toThrow("Guest accounts cannot use entity relation filters");
    } finally {
      await sql`DELETE FROM auth.access WHERE id = ${grant.data.id}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id IN (${parentGroupId}::uuid, ${childGroupId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id IN (${directId}::uuid, ${nestedId}::uuid, ${outsideId}::uuid)`;
    }
  });
  // The group detail and list redirect a page past the end to the last page, which needs the real total there (#2033).
  test("a page past the end of members or groups still counts every match", async () => {
    const suffix = crypto.randomUUID();
    const memberIds = [
      await insertUser(suffix, "first", "user"),
      await insertUser(suffix, "second", "user"),
      await insertUser(suffix, "third", "user"),
    ];
    const groupIds = [await insertGroup(suffix, "paged-a"), await insertGroup(suffix, "paged-b"), await insertGroup(suffix, "paged-c")];
    for (const userId of memberIds)
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${userId}::uuid, ${groupIds[0]!}::uuid)`;
    const actor: AccountsActor = {
      userId: memberIds[0]!,
      uid: `entity-visibility-first-${suffix}`,
      roles: ["user", "local", "local/user"],
      provider: "local",
    };
    const members = (page: number) =>
      accountsAppService.entity.list({ actor, kinds: ["user"], memberOfGroupId: groupIds[0]!, pagination: { page, perPage: 2 } });
    const groups = (page: number) =>
      accountsAppService.group.list({ pagination: { page, perPage: 2 }, filter: { search: suffix }, scope: { mode: "all" } });

    try {
      expect(await members(2)).toMatchObject({ items: [expect.anything()], total: 3, hasNext: false });
      expect(await members(5)).toMatchObject({ items: [], total: 3, hasNext: false });
      expect(await groups(2)).toMatchObject({ items: [expect.anything()], total: 3, hasNext: false });
      expect(await groups(5)).toMatchObject({ items: [], total: 3, hasNext: false });
    } finally {
      await sql`DELETE FROM auth.groups WHERE id = ANY(${`{${groupIds.join(",")}}`}::uuid[])`;
      await sql`DELETE FROM auth.users WHERE id = ANY(${`{${memberIds.join(",")}}`}::uuid[])`;
    }
  });
});

suite("named machine principal directory lookups", () => {
  test("exact standalone and agent lookups preserve visibility and never invent group membership", async () => {
    const suffix = crypto.randomUUID();
    const userId = await insertUser(suffix, "machine-directory", "user");
    const groupId = await insertGroup(suffix, "machine-directory");
    const ids: string[] = [];
    const actor: AccountsActor = { userId, uid: `entity-visibility-machine-directory-${suffix}`, roles: ["user"], provider: "local" };
    try {
      for (const kind of ["standalone", "agent"] as const) {
        const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
          VALUES (${`Directory ${kind} ${suffix}`}, ${kind}) RETURNING id`;
        ids.push(account!.id);
        const query = { actor, kinds: ["service_account" as const], serviceAccountIds: [account!.id] };
        const exact = await accountsAppService.entity.list(query);
        expect(exact.total).toBe(1);
        expect(exact.items).toMatchObject([
          {
            kind: "service_account",
            serviceAccount: {
              id: account!.id,
              serviceAccountOwner: "organization",
              name: `Directory ${kind} ${suffix}`,
            },
          },
        ]);
        const guest = await accountsAppService.entity.list({ ...query, actor: { ...actor, roles: ["guest"] } });
        expect(guest.items).toEqual([]);
        for (const relation of [
          { memberOfGroupId: groupId },
          { managerOfGroupId: groupId },
          { parentGroupId: groupId },
          { managedByUserId: userId },
        ]) {
          expect((await accountsAppService.entity.list({ ...query, ...relation })).items).toEqual([]);
        }
      }
      expect((await accountsAppService.entity.list({ actor, serviceAccountIds: [] })).items).toEqual([]);
      const both = await accountsAppService.entity.list({ actor, serviceAccountIds: ids });
      expect(both.total).toBe(2);
      const [memberId, outsideId] = ids;
      if (!memberId || !outsideId) throw new Error("Missing named membership fixtures");
      await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id)
        VALUES (${memberId}::uuid, ${groupId}::uuid)`;
      const relation = { actor, memberOfGroupId: groupId, recursive: true, kinds: ["service_account" as const] };
      expect((await accountsAppService.entity.list(relation)).items).toMatchObject([
        { kind: "service_account", serviceAccount: { id: memberId }, relation: { direct: true } },
      ]);
      expect((await accountsAppService.entity.list({ ...relation, serviceAccountIds: [outsideId] })).items).toEqual([]);
      expect((await accountsAppService.entity.list({ ...relation, serviceAccountIds: [] })).items).toEqual([]);
      expect((await accountsAppService.entity.list({ ...relation, serviceAccountIds: [memberId] })).total).toBe(1);
    } finally {
      for (const id of ids) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id = ${groupId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});

suite("the account with which an app signs in", () => {
  test("is found only by an administrator who asks for these accounts, and other accounts of apps stay findable", async () => {
    const suffix = crypto.randomUUID();
    const app = `entity-app-${suffix.slice(0, 8)}`;
    const userId = await insertUser(suffix, "sign-in", "user");
    const ids: string[] = [];
    const add = async (name: string, resourceType: string, resourceId: string) => {
      const [account] = await sql<{ id: string }[]>`
        INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES (${`${name} ${suffix}`}, 'resource_bound', ${app}, ${resourceType}, ${resourceId})
        RETURNING id
      `;
      ids.push(account!.id);
      return account!.id;
    };
    try {
      const signIn = await add("Sign-in", "cloud.app", app);
      const others = [
        await add("Worker", "cloud.app.job", app),
        await add("Object", "note", "1"),
        await add("Other", "cloud.app", `${app}-b`),
      ];
      const person: AccountsActor = { userId, uid: `sign-in-${suffix}`, roles: ["user"], provider: "local" };
      const admin: AccountsActor = { ...person, roles: ["user", "admin"] };
      const found = async (actor: AccountsActor, filter: Partial<Parameters<typeof accountsAppService.entity.list>[0]>) => {
        const page = await accountsAppService.entity.list({ actor, kinds: ["service_account"], ...filter });
        const items = page.items.flatMap((item) => (item.kind === "service_account" ? [item.serviceAccount.id] : []));
        expect(page.total).toBe(items.length);
        return items.sort();
      };
      const all = [signIn, ...others].sort();
      others.sort();
      for (const actor of [person, admin]) {
        expect(await found(actor, { search: suffix })).toEqual(others);
        expect(await found(actor, { serviceAccountIds: all })).toEqual(others);
        expect(await found(actor, { serviceAccountIds: [signIn] })).toEqual([]);
        expect(await found(actor, { search: suffix, personalAccountAccess: "owner" })).toEqual(others);
      }
      expect(await found(person, { search: suffix, signInAccountsOfApps: true })).toEqual(others);
      expect(await found(admin, { search: suffix, signInAccountsOfApps: true })).toEqual(all);
      expect(await found(admin, { serviceAccountIds: [signIn], signInAccountsOfApps: true })).toEqual([signIn]);
      // The search of the audit log finds them without another choice.
      expect(await found(person, { search: suffix, forAuditLog: true })).toEqual(others);
      expect(await found(admin, { search: suffix, forAuditLog: true })).toEqual(all);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(ids)}::uuid[])`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});

suite("service-account directory eligibility filters", () => {
  test("filters matching machine names before totals and pagination without hiding human or direct disabled members", async () => {
    const suffix = crypto.randomUUID();
    const userId = await insertUser(suffix, "eligibility", "user");
    const groupId = await insertGroup(suffix, "eligibility");
    // A user can own only one delegated account; keep its second owner outside this search.
    const otherUserId = await insertUser(crypto.randomUUID(), "delegated-owner", "user");
    const actor: AccountsActor = { userId, uid: `entity-visibility-eligibility-${suffix}`, roles: ["user"], provider: "local" };
    const ids: string[] = [];
    const eligibleIds: string[] = [];
    let disabledId = "";
    try {
      for (const kind of ["user_delegated", "resource_bound", "standalone", "agent"] as const) {
        for (const status of ["active", "disabled"] as const) {
          const eligible = status === "active" && (kind === "standalone" || kind === "agent");
          const [account] = await sql<{ id: string }[]>`
            INSERT INTO auth.service_accounts (name, kind, status, delegated_user_id, app_id, resource_type, resource_id)
            VALUES (${`${eligible ? "90" : "00"} Member ${kind} ${status} ${suffix}`}, ${kind}, ${status},
              ${kind === "user_delegated" ? (status === "active" ? userId : otherUserId) : null}::uuid,
              ${kind === "resource_bound" ? "entity-test" : null},
              ${kind === "resource_bound" ? "fixture" : null},
              ${kind === "resource_bound" ? `${suffix}-${status}` : null})
            RETURNING id
          `;
          ids.push(account!.id);
          if (eligible) eligibleIds.push(account!.id);
          if (kind === "standalone" && status === "disabled") disabledId = account!.id;
        }
      }
      // The two personal accounts never match. Ten other ineligible name matches sort before either eligible recipient.
      for (let index = 0; index < 6; index++) {
        const [account] = await sql<{ id: string }[]>`
          INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
          VALUES (${`00 Member bound ${index} ${suffix}`}, 'resource_bound', 'entity-test', 'fixture', ${`${suffix}-${index}`})
          RETURNING id
        `;
        ids.push(account!.id);
      }
      const query = { actor, search: suffix, kinds: ["service_account" as const], provider: "local" as const };
      const eligibility = { serviceAccountOwner: "organization" as const, serviceAccountStatus: "active" as const };
      const defaults = await accountsAppService.entity.list({ ...query, pagination: { page: 1, perPage: 10 } });
      expect(defaults.total).toBe(12);
      expect(defaults.items).toHaveLength(10);
      expect(defaults.items.filter((item) => item.kind === "service_account" && item.serviceAccount.status === "disabled")).toHaveLength(3);
      expect(defaults.items.every((item) => item.kind === "service_account" && !eligibleIds.includes(item.serviceAccount.id))).toBe(true);

      const first = await accountsAppService.entity.list({ ...query, ...eligibility, pagination: { page: 1, perPage: 1 } });
      const second = await accountsAppService.entity.list({ ...query, ...eligibility, pagination: { page: 2, perPage: 1 } });
      expect(first).toMatchObject({
        total: 2,
        hasNext: true,
        items: [{ serviceAccount: { serviceAccountOwner: "organization", status: "active" } }],
      });
      expect(second).toMatchObject({
        total: 2,
        hasNext: false,
        items: [{ serviceAccount: { serviceAccountOwner: "organization", status: "active" } }],
      });
      expect((await accountsAppService.entity.list({ ...query, ...eligibility, pagination: { page: 1, perPage: 10 } })).items).toHaveLength(
        2,
      );
      expect((await accountsAppService.entity.list({ ...query, ...eligibility, serviceAccountIds: [disabledId] })).items).toEqual([]);
      // Asking for the owner finds both former kinds, and no account of an object.
      const owned = await accountsAppService.entity.list({ ...query, serviceAccountOwner: "organization" });
      expect(owned.total).toBe(4);
      const words = owned.items.map((item) => item.kind === "service_account" && item.serviceAccount.serviceAccountOwner);
      expect(words).toEqual(Array(4).fill("organization"));
      expect((await accountsAppService.entity.list({ ...query, ...eligibility, serviceAccountIds: eligibleIds })).total).toBe(2);
      expect((await accountsAppService.entity.list({ ...query, ...eligibility, excludeServiceAccountIds: eligibleIds })).items).toEqual([]);
      expect((await accountsAppService.entity.list({ ...query, serviceAccountStatus: "disabled" })).total).toBe(3);
      expect((await accountsAppService.entity.list({ ...query, ...eligibility, provider: "ipa" })).items).toEqual([]);

      const mixed = await accountsAppService.entity.list({ actor, search: suffix, ...eligibility });
      expect(mixed.total).toBe(4);
      expect(mixed.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "user", user: expect.objectContaining({ id: userId }) }),
          expect.objectContaining({ kind: "group", group: expect.objectContaining({ id: groupId }) }),
        ]),
      );
      expect((await accountsAppService.entity.list({ ...query, ...eligibility, actor: { ...actor, roles: ["guest"] } })).items).toEqual([]);

      await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id)
        VALUES (${disabledId}::uuid, ${groupId}::uuid)`;
      const relation = { actor, memberOfGroupId: groupId, kinds: ["service_account" as const] };
      expect((await accountsAppService.entity.list(relation)).items).toMatchObject([
        { serviceAccount: { id: disabledId, status: "disabled" }, relation: { direct: true } },
      ]);
      expect((await accountsAppService.entity.list({ ...relation, ...eligibility })).items).toEqual([]);
      expect((await accountsAppService.entity.list({ ...relation, recursive: true })).items).toEqual([]);
    } finally {
      for (const id of ids) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id = ${groupId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id IN (${userId}::uuid, ${otherUserId}::uuid)`;
    }
  });
});

suite("the accounts that an administrator looks up", () => {
  test("asking for the personal accounts of people finds exactly what the four older kinds found", async () => {
    const suffix = crypto.randomUUID();
    const userId = await insertUser(suffix, "lookup", "user");
    const actor: AccountsActor = { userId, uid: `entity-visibility-lookup-${suffix}`, roles: ["user"], provider: "local" };
    const admin: AccountsActor = { ...actor, roles: ["user", "admin"] };
    const app = `entity-lookup-${suffix.slice(0, 8)}`;
    try {
      await sql`INSERT INTO auth.service_accounts (name, kind, delegated_user_id, app_id, resource_type, resource_id) VALUES
        (${`Standalone ${suffix}`}, 'standalone', NULL, NULL, NULL, NULL),
        (${`Agent ${suffix}`}, 'agent', NULL, NULL, NULL, NULL),
        (${`Program ${suffix}`}, 'user_delegated', ${userId}::uuid, NULL, NULL, NULL),
        (${`Object ${suffix}`}, 'resource_bound', NULL, ${app}, 'fixture', ${suffix}),
        (${`Sign-in ${suffix}`}, 'resource_bound', NULL, ${app}, 'cloud.app', ${app})`;
      await sql`INSERT INTO auth.service_accounts (name, kind, account_access, owned_by_user_id)
        VALUES (${`Own ${suffix}`}, NULL, 'own', ${userId}::uuid)`;
      await insertCodeAccount(`demo.item:${suffix}`, { title: `Code ${suffix}` });

      const found = async (who: AccountsActor, filter: Partial<Parameters<typeof accountsAppService.entity.list>[0]>) => {
        const page = await accountsAppService.entity.list({ actor: who, kinds: ["service_account"], search: suffix, ...filter });
        const names = page.items.flatMap((item) => (item.kind === "service_account" ? [item.serviceAccount.name] : []));
        expect(page.total).toBe(names.length);
        return names.map((name) => name.replace(` ${suffix}`, "")).sort();
      };
      // What the choice of these four kinds gave, read from the stored column.
      const older = await sql<{ name: string }[]>`SELECT name FROM auth.service_accounts
        WHERE name LIKE ${`%${suffix}`} AND kind IN ('user_delegated', 'resource_bound', 'standalone', 'agent')`;
      const all = older.map((row) => row.name.replace(` ${suffix}`, "")).sort();
      expect(all).toEqual(["Agent", "Object", "Program", "Sign-in", "Standalone"]);

      const asked = { personalAccountAccess: "owner" as const };
      // The audit log also asks for the accounts with which apps sign in, the page of a service account does not.
      expect(await found(admin, { ...asked, signInAccountsOfApps: true })).toEqual(all);
      expect(await found(admin, asked)).toEqual(all.filter((name) => name !== "Sign-in"));
      // Nobody else gets an account of a person this way, and without the filter an administrator does not either.
      expect(await found(actor, { ...asked, signInAccountsOfApps: true })).toEqual(["Agent", "Object", "Standalone"]);
      expect(await found(admin, {})).toEqual(["Agent", "Object", "Own", "Standalone"]);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE name LIKE ${`%${suffix}%`}`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});

suite("Code handle directory filtering", () => {
  test("never finds Code by a name, a UUID, a prefix, or without admitted target context", async () => {
    const handle = "code-7k2q9m4xwt";
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,handle,title,status)
      VALUES('code:app:a2-fixture','code',${handle},'Werkstatt','active') RETURNING id`;
    const { list } = await import("./entities");
    try {
      const access = await createAccess({ principal: { type: "service_account", serviceAccountId: account!.id }, permission: "read" });
      if (!access.ok) throw new Error(access.error.message);
      const accessId = access.data.id;
      await sql`UPDATE auth.service_accounts SET status='disabled' WHERE id=${account!.id}::uuid`;
      for (const search of ["Werkstatt", "a2-fixture", "code-7k2", account!.id, handle]) {
        const result = await list({ visibility: { type: "directory" }, ownAccountsOf: null, search, kinds: ["service_account"] });
        expect(result.items.some((item) => item.kind === "service_account" && item.serviceAccount.id === account!.id)).toBe(false);
      }
      const result = await list({
        visibility: { type: "directory" },
        ownAccountsOf: null,
        search: handle,
        codeAccountHandle: handle,
        locale: "de",
      });
      const found = result.items.find((item) => item.kind === "service_account" && item.serviceAccount.id === account!.id);
      expect(found).toMatchObject({
        kind: "service_account",
        serviceAccount: {
          id: account!.id,
          serviceAccountOwner: "code",
          handle,
          name: "Code von Werkstatt",
          status: "disabled",
          description: "Dienstkonto einer App · deaktiviert",
        },
      });
      expect(
        (
          await list({
            visibility: { type: "directory" },
            ownAccountsOf: null,
            search: handle,
            codeAccountHandle: handle,
            serviceAccountStatus: "active",
          })
        ).items,
      ).toEqual([]);
      expect(
        (
          await list({
            visibility: { type: "directory" },
            ownAccountsOf: null,
            search: handle,
            codeAccountHandle: handle,
            serviceAccountStatus: "disabled",
          })
        ).items,
      ).toHaveLength(1);
      const [storedGrant] = await sql`SELECT service_account_id FROM auth.access WHERE id=${accessId}::uuid`;
      expect(storedGrant?.service_account_id).toBe(account!.id);
      const guest = await list({
        visibility: { type: "self_and_effective_groups", userId: account!.id },
        ownAccountsOf: null,
        search: handle,
        codeAccountHandle: handle,
      });
      expect(guest.items.some((item) => item.kind === "service_account" && item.serviceAccount.id === account!.id)).toBe(true);
      const noAdmission = await list({
        visibility: { type: "self_and_effective_groups", userId: account!.id },
        ownAccountsOf: null,
        search: handle,
      });
      expect(noAdmission.items).toEqual([]);
      await sql`DELETE FROM auth.service_accounts WHERE id=${account!.id}::uuid`;
      expect(
        (await list({ visibility: { type: "directory" }, ownAccountsOf: null, search: handle, codeAccountHandle: handle })).items,
      ).toEqual([]);
      expect(await sql`SELECT id FROM auth.access WHERE id=${accessId}::uuid`).toHaveLength(0);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id=${account!.id}::uuid`;
    }
  });
});

suite("the order of an exact Code handle", () => {
  test("the account of the Code comes first, before more than one page of accounts named after its handle", async () => {
    const handle = "code-9h3n5p7r2t";
    const names = Array.from({ length: 25 }, (_, index) => `${String(index).padStart(2, "0")} copy of ${handle}`);
    const { list } = await import("./entities");
    try {
      const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,handle,title,status)
        VALUES('code:app:order-fixture','code',${handle},'Workshop','active') RETURNING id`;
      for (const name of names) await sql`INSERT INTO auth.service_accounts(name,kind,status) VALUES(${name},'standalone','active')`;
      const page = async (number: number, admitted: boolean) => {
        const found = await list({
          visibility: { type: "directory" },
          ownAccountsOf: null,
          search: handle,
          ...(admitted ? { codeAccountHandle: handle } : {}),
          kinds: ["service_account"],
          page: number,
          perPage: 20,
        });
        return {
          total: found.total,
          names: found.items.map((item) =>
            item.kind !== "service_account" ? "" : item.serviceAccount.id === account!.id ? "the Code" : item.serviceAccount.name,
          ),
        };
      };
      expect(await page(1, true)).toEqual({ total: 26, names: ["the Code", ...names.slice(0, 19)] });
      expect(await page(2, true)).toEqual({ total: 26, names: names.slice(19) });
      // Without the admitted handle, the order is the one of every other search, and the Code is not found.
      expect(await page(1, false)).toEqual({ total: 25, names: names.slice(0, 20) });
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE handle = ${handle} OR name LIKE ${`%copy of ${handle}`}`;
    }
  });
});

suite("resource Code titles in exact handle lookup", () => {
  test("only admitted target-manager context returns the resource title and Kennung", async () => {
    const handle = "code-1a2b3c4d5e";
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind,handle,title,status)
      VALUES('code:demo.item:private-owner','code',${handle},'Private resource title','active') RETURNING id`;
    const { list } = await import("./entities");
    try {
      for (const search of [handle, "Private resource title", "code-1a2b", account!.id]) {
        const result = await list({
          visibility: { type: "directory" },
          ownAccountsOf: null,
          search,
          kinds: ["service_account"],
          locale: "de",
        });
        expect(JSON.stringify(result)).not.toContain("Private resource title");
        expect(result.items.some((item) => item.kind === "service_account" && item.serviceAccount.id === account!.id)).toBe(false);
      }
      const managed = await list({
        visibility: { type: "directory" },
        ownAccountsOf: null,
        search: handle,
        codeAccountHandle: handle,
        kinds: ["service_account"],
        locale: "de",
      });
      expect(managed.items).toContainEqual(
        expect.objectContaining({
          kind: "service_account",
          serviceAccount: expect.objectContaining({ id: account!.id, name: "Code von Private resource title", handle }),
        }),
      );
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id=${account!.id}::uuid`;
    }
  });
});
