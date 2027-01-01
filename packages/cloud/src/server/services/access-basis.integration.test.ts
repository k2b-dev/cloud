import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Result } from "@k2b/stdlib";
import type { SQL, SQLQuery } from "bun";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import type { PermissionLevel } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { ACCESS_BASIS_INHERITED_ROWS_SETTING, ACCESS_BASIS_ROWS_SETTING } from "../../services/access-basis";
import { resolveResourceReaders } from "../../services/identity/resource-readers";
import { toPgUuidArray } from "../../services/postgres";
import { lockAccountChange } from "../../services/service-account-credentials";
import { serviceAccounts } from "../../services/service-accounts";
import {
  AccessMutationBusyError,
  type AccessSubject,
  accessAtRest,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  buildAccessServiceAccountCondition,
  createAccess,
  deleteAccess,
  getAccess,
  getEffectivePermission,
  getEffectivePermissions,
  getMemberPermission,
  lockAccessMutationAuthority,
  renewAccess,
  updateAccess,
} from "./access";

if (testInfra.database) {
  const database = await useMigratedDatabase("access_basis");
  afterAll(() => database.drop());
}

const LEVELS = ["none", "read", "write", "admin"] as const satisfies readonly PermissionLevel[];
type Target = { userId?: string; groupId?: string; serviceAccountId?: string; authenticated?: true };
/** An object of an app: the entries given to it, and the folder whose entries it inherits. */
type Thing = { ids: string[]; folder?: Thing };
/** All entries that apply to it now. */
const entriesOf = (thing: Thing): string[] => [...thing.ids, ...(thing.folder ? entriesOf(thing.folder) : [])];
const resourceOf = (thing: Thing) => ({ own: thing.ids, inherited: thing.folder ? entriesOf(thing.folder) : null });
/** What an app passes to a condition in SQL: only one whose objects inherit entries names them. */
const inheritedColumns = (thing: Thing) =>
  thing.folder
    ? { resourceAccessIds: sql`SELECT entry.id FROM auth.access entry WHERE entry.id = ANY(${toPgUuidArray(entriesOf(thing))}::uuid[])` }
    : {};

const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The fixture row is missing");
  return id;
};
let count = 0;
const addUser = async (profile: "user" | "guest" = "user") =>
  idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`basis-person-${++count}`}, 'local', ${profile}, 'Example Person') RETURNING id`,
  );
const addGroup = async () => {
  const name = `basis-group-${++count}`;
  return idOf(await sql`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`);
};
const join = (userId: string, groupId: string) =>
  sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${userId}::uuid, ${groupId}::uuid) ON CONFLICT DO NOTHING`;
const leave = (userId: string, groupId: string) =>
  sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${userId}::uuid AND group_id = ${groupId}::uuid`;
const nest = (parentId: string, childId: string) =>
  sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parentId}::uuid, ${childId}::uuid)`;
const unnest = (parentId: string, childId: string) =>
  sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id = ${parentId}::uuid AND child_group_id = ${childId}::uuid`;
const addAccount = async (userId: string) => {
  const created = await serviceAccounts.createOwnOfPerson({ name: `Program ${++count}`, userId, createdBy: userId });
  if (!created.ok) throw new Error(created.error.message);
  return created.data.id;
};
const share = async (thing: Thing, target: Target, permission: PermissionLevel) => {
  const id = idOf(
    await sql`INSERT INTO auth.access (user_id, group_id, service_account_id, authenticated_only, permission)
      VALUES (${target.userId ?? null}::uuid, ${target.groupId ?? null}::uuid, ${target.serviceAccountId ?? null}::uuid,
        ${target.authenticated ?? false}, ${permission}) RETURNING id`,
  );
  thing.ids.push(id);
  return id;
};
const setLevel = (id: string, permission: PermissionLevel) => sql`UPDATE auth.access SET permission = ${permission} WHERE id = ${id}::uuid`;
const byPerson = (userId: string): AccessSubject => ({ type: "user", userId });
/** What the person passes who adds an account at the object: which entries apply to it, and who asks. */
const askedBy = (userId: string, thing: Thing) => ({ resourceAccess: resourceOf(thing), requestedBy: byPerson(userId) });
const ownerOf = async (accountId: string) =>
  idOf(await sql`SELECT owned_by_user_id AS id FROM auth.service_accounts WHERE id = ${accountId}::uuid`);
/** The owner of the account adds it. */
const add = async (thing: Thing, accountId: string, permission: PermissionLevel = "write") => {
  const granted = await createAccess({
    principal: { type: "service_account", serviceAccountId: accountId },
    permission,
    ...askedBy(await ownerOf(accountId), thing),
  });
  if (granted.ok) thing.ids.push(granted.data.id);
  return granted;
};
const added = async (thing: Thing, accountId: string, permission: PermissionLevel = "write") => {
  const granted = await add(thing, accountId, permission);
  if (!granted.ok) throw new Error(granted.error.message);
  return granted.data.id;
};
const basisOf = async (id: string) => {
  const [row] = await sql<{ basis_id: string | null }[]>`SELECT basis_id FROM auth.access WHERE id = ${id}::uuid`;
  return row?.basis_id;
};
const subjectOf = (accountId: string): AccessSubject => ({ type: "service_account", serviceAccountId: accountId });
const columns = () => ({
  userId: sql`a.user_id`,
  groupId: sql`a.group_id`,
  serviceAccountId: sql`a.service_account_id`,
  authenticatedOnly: sql`a.authenticated_only`,
  basisId: sql`a.basis_id`,
  basisInherited: sql`a.basis_inherited`,
  permission: sql`a.permission`,
});

/** The level of the account at the object, from every way that Cloud answers it. They have to agree. */
const levelOf = async (thing: Thing, accountId: string, note = ""): Promise<PermissionLevel> => {
  const subject = subjectOf(accountId);
  const accessIds = entriesOf(thing);
  const ids = sql`${toPgUuidArray(accessIds)}::uuid[]`;
  const row = { ...columns(), ...inheritedColumns(thing) };
  const single = await getEffectivePermission({ accessIds, subject });
  const [joined] = await sql<{ level: PermissionLevel }[]>`
    SELECT COALESCE(MAX(${buildAccessPrincipalPermission({ subject, columns: row })}), 'none')::text AS level FROM auth.access a
    WHERE a.id = ANY(${ids}) AND ${buildAccessPrincipalCondition({ subject, columns: row })}`;
  const [direct] = await sql<{ level: PermissionLevel }[]>`
    SELECT COALESCE(MAX(a.permission), 'none')::text AS level FROM auth.service_accounts sa JOIN auth.access a ON a.id = ANY(${ids})
    WHERE sa.id = ${accountId}::uuid AND ${buildAccessServiceAccountCondition({ serviceAccountId: sql`sa.id`, columns: row })}`;
  const readers = await resolveResourceReaders([{ type: "service_account", serviceAccountId: accountId }]);
  expect(
    {
      many: await getEffectivePermissions({ resources: [{ subject, accessIds }] }),
      selected: await getEffectivePermissions({
        resources: [{ subject, accessIds: sql`SELECT id FROM auth.access WHERE id = ANY(${ids})` }],
      }),
      subjects: await getEffectivePermissions({ accessIds, subjects: [subject] }),
      readers: await getEffectivePermissions({ accessIds, subjects: readers.map((reader) => reader.subject) }),
      member: await getMemberPermission({ accessIds, subject }),
      joined: joined?.level,
      direct: direct?.level,
    },
    note,
  ).toEqual({
    many: [single],
    selected: [single],
    subjects: [single],
    readers: readers.map(() => single),
    member: single,
    joined: single,
    direct: single,
  });
  return single;
};
const refused = (run: Promise<unknown>, message: string) =>
  expect(run).rejects.toMatchObject({ errno: "23514", message: expect.stringContaining(message) });

databaseSuite()("the basis of a grant to an account of a person", () => {
  test("the person has to manage the object through a share", async () => {
    const person = await addUser();
    const account = await addAccount(person);
    const thing: Thing = { ids: [] };
    const denied = { ok: false, error: { code: "ACCOUNT_OWNER_DOES_NOT_MANAGE", status: 403 } };
    // Nobody shared it with them, as for an administrator of the installation.
    expect(await add(thing, account)).toMatchObject(denied);
    await share(thing, {}, "admin");
    const own = await share(thing, { userId: person }, "write");
    expect(await add(thing, account)).toMatchObject(denied);
    await setLevel(own, "admin");
    expect(await add(thing, account, "admin")).toMatchObject({ ok: false, error: { status: 400 } });
    // An app that does not name its entries yet gets a clear answer.
    expect(await createAccess({ principal: { type: "service_account", serviceAccountId: account }, permission: "read" })).toMatchObject({
      ok: false,
      error: { code: "ACCOUNT_NOT_AVAILABLE", status: 403 },
    });
    const id = await added(thing, account, "read");
    expect(await basisOf(id)).toBe(own);
    expect((await updateAccess({ id, permission: "admin" })).ok).toBe(false);
    expect((await updateAccess({ id, permission: "write" })).ok).toBe(true);
    const active = await getAccess({ id });
    expect([active?.permission, active?.atRest]).toEqual(["write", undefined]);
  });

  describe("who adds the account", () => {
    const allRightsOf = async (userId: string) => {
      const created = await serviceAccounts.createUserDelegated({
        name: `Personal ${++count}`,
        delegatedUserId: userId,
        createdBy: userId,
      });
      if (!created.ok) throw new Error(created.error.message);
      return created.data.id;
    };
    const disabledOf = async (userId: string) => {
      const id = await addAccount(userId);
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${id}::uuid`;
      return id;
    };
    /** Two people who both manage the object, directly or through the folder above it. */
    const shared = async (inFolder: boolean) => {
      const [anna, ben] = [await addUser(), await addUser()];
      const above: Thing = { ids: [] };
      const thing: Thing = inFolder ? { ids: [], folder: above } : above;
      for (const userId of [anna, ben]) await share(above, { userId }, "admin");
      return { anna, ben, thing };
    };
    const notAvailable = { ok: false, error: { code: "ACCOUNT_NOT_AVAILABLE", status: 403 } };

    test.each([false, true])("only the person who owns it, and everybody else gets one answer (through a folder: %p)", async (inFolder) => {
      const { anna, ben, thing } = await shared(inFolder);
      const [account, bens] = [await addAccount(anna), await addAccount(ben)];
      const organization = idOf(
        await sql`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Organization ${++count}`}, 'agent') RETURNING id`,
      );
      const [disabled, allRights, unknown] = [await disabledOf(anna), await allRightsOf(anna), crypto.randomUUID()];
      const ask = (serviceAccountId: string, requestedBy: AccessSubject | null, permission: PermissionLevel = "read") =>
        createAccess({
          principal: { type: "service_account", serviceAccountId },
          permission,
          resourceAccess: resourceOf(thing),
          requestedBy,
        });

      const answer = await ask(unknown, byPerson(ben));
      expect(answer).toMatchObject(notAvailable);
      for (const permission of ["read", "write", "admin"] as const) {
        for (const id of [account, disabled, allRights, unknown]) expect(await ask(id, byPerson(ben), permission)).toEqual(answer);
        for (const id of [bens, disabled, unknown]) expect(await ask(id, byPerson(anna), permission)).toEqual(answer);
        // No program with rights of its own adds it, also not the account itself, and no work of the application.
        for (const nobody of [subjectOf(account), subjectOf(bens), subjectOf(organization), null])
          expect(await ask(account, nobody, permission)).toEqual(answer);
      }
      // An application that does not say who asks learns no more.
      for (const serviceAccountId of [account, allRights, disabled, unknown])
        expect(await createAccess({ principal: { type: "service_account", serviceAccountId }, permission: "read" })).toEqual(answer);
      expect(await sql`SELECT 1 FROM auth.access WHERE service_account_id IN ${sql([account, bens, disabled, allRights])}`).toHaveLength(0);

      expect(await ask(allRights, byPerson(anna))).toMatchObject({ ok: false, error: { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON" } });
      expect(await ask(account, byPerson(anna), "admin")).toMatchObject({ ok: false, error: { code: "BAD_INPUT", status: 400 } });
      const granted = await ask(account, byPerson(anna), "write");
      if (!granted.ok) throw new Error(granted.error.message);
      thing.ids.push(granted.data.id);
      expect(await levelOf(thing, account)).toBe("write");
      // Everybody who manages the object still adds an account of the organization.
      expect(await ask(organization, byPerson(ben))).toMatchObject({ ok: true });
      expect(await ask(organization, null)).toMatchObject({ ok: true });
    });

    test("gives the same answer as for an account that does not exist", async () => {
      const { anna, ben, thing } = await shared(false);
      const account = await addAccount(anna);
      const grant = (serviceAccountId: string, person: string) =>
        sql.begin(async (tx) => {
          await tx`SET LOCAL lock_timeout = '2s'`;
          const principal = { type: "service_account" as const, serviceAccountId };
          if (!(await lockAccessMutationAuthority({ subject: byPerson(person), principal }, tx))) throw new Error("Not allowed to act");
          return createAccess({ principal, permission: "read", ...askedBy(person, thing) }, tx);
        });
      const answer = await grant(crypto.randomUUID(), ben);
      expect(answer).toMatchObject(notAvailable);
      for (const change of [
        (tx: SQL) => tx`UPDATE auth.users SET display_name = display_name WHERE id = ${anna}::uuid`,
        (tx: SQL) => tx`UPDATE auth.service_accounts SET name = name WHERE id = ${account}::uuid`,
      ])
        await sql.begin(async (changing) => {
          await change(changing);
          for (const id of [account, account.toUpperCase(), crypto.randomUUID()]) expect(await grant(id, ben)).toEqual(answer);
          await expect(grant(account, anna)).rejects.toBeInstanceOf(AccessMutationBusyError);
          // A change of the account itself keeps it, whoever makes the change.
          for (const deletes of [false, true])
            for (const person of [anna, ben])
              await expect(sql.begin((tx) => lockAccountChange(tx, byPerson(person), account, { deletes }))).rejects.toBeInstanceOf(
                AccessMutationBusyError,
              );
        });
      expect(await grant(account, anna)).toMatchObject({ ok: true });
    });

    test("an entry at rest is renewed only by the person who owns the account; others change or remove it", async () => {
      const { anna, ben, thing } = await shared(false);
      const account = await addAccount(anna);
      const id = await added(thing, account, "write");
      const renew = (requestedBy: AccessSubject | null, db: SQL = sql) =>
        renewAccess({ id, permission: "read", resourceAccess: resourceOf(thing), requestedBy }, db);
      // Whoever reads the list sees that it counts, so this says nothing new.
      expect(await renew(byPerson(ben))).toMatchObject({ ok: false, error: { status: 409 } });
      const entry = idOf(
        await sql`SELECT id FROM auth.access WHERE user_id = ${anna}::uuid AND id = ANY(${toPgUuidArray(thing.ids)}::uuid[])`,
      );
      await setLevel(entry, "read");
      const group = await addGroup();
      await join(anna, group);
      await share(thing, { groupId: group }, "admin");

      const answer = await renew(byPerson(ben));
      expect(answer).toMatchObject(notAvailable);
      for (const nobody of [subjectOf(account), null]) expect(await renew(nobody)).toEqual(answer);
      await sql.begin(async (changing) => {
        await changing`UPDATE auth.service_accounts SET name = name WHERE id = ${account}::uuid`;
        const renewed = sql.begin(async (tx) => {
          await tx`SET LOCAL lock_timeout = '2s'`;
          return renew(byPerson(ben), tx);
        });
        expect(await renewed).toEqual(answer);
      });
      expect(await getAccess({ id })).toMatchObject({ permission: "write", atRest: true });
      expect(await updateAccess({ id, permission: "read" })).toMatchObject({ ok: true });
      expect(await getAccess({ id })).toMatchObject({ permission: "read", atRest: true });

      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account}::uuid`;
      expect(await renew(byPerson(anna))).toEqual(answer);
      await sql`UPDATE auth.service_accounts SET status = 'active' WHERE id = ${account}::uuid`;
      expect(await renew(byPerson(anna))).toMatchObject({ ok: true });
      expect(await levelOf(thing, account)).toBe("read");
      expect(await deleteAccess({ id })).toMatchObject({ ok: true });
    });
  });

  test("their own share comes before one of a group, and that before one for all signed-in people", async () => {
    const person = await addUser();
    const account = await addAccount(person);
    const group = await addGroup();
    await join(person, group);
    const thing: Thing = { ids: [] };
    const everyone = await share(thing, { authenticated: true }, "admin");
    const byGroup = await share(thing, { groupId: group }, "admin");
    const own = await share(thing, { userId: person }, "admin");
    for (const basis of [own, byGroup, everyone]) {
      const id = await added(thing, account);
      expect(await basisOf(id)).toBe(basis);
      expect(await levelOf(thing, account)).toBe("write");
      await sql`DELETE FROM auth.access WHERE id = ${basis}::uuid`;
      // It went together with its basis, although another way to manage the object is left.
      expect(await getAccess({ id })).toBeNull();
      expect(await levelOf(thing, account)).toBe("none");
    }
    expect(await add(thing, account)).toMatchObject({ ok: false, error: { code: "ACCOUNT_OWNER_DOES_NOT_MANAGE" } });
  });

  type Case = { person: string; group: string; child: string; own: string; byGroup: string; byChild: string; everyone: string };
  type Change = { by: keyof Case; end: (at: Case) => Promise<unknown>; back?: (at: Case) => Promise<unknown> };
  const changes: Record<string, Change> = {
    "the person is removed": { by: "own", end: ({ own }) => deleteAccess({ id: own }) },
    "the level is lowered to the level of the account": {
      by: "own",
      end: ({ own }) => updateAccess({ id: own, permission: "write" }),
      back: ({ own }) => updateAccess({ id: own, permission: "admin" }),
    },
    "the level becomes none, as for a share of a part": {
      by: "own",
      end: ({ own }) => setLevel(own, "none"),
      back: ({ own }) => setLevel(own, "admin"),
    },
    "the person leaves the group": {
      by: "byGroup",
      end: ({ person, group }) => leave(person, group),
      back: ({ person, group }) => join(person, group),
    },
    "the level of the group is lowered": {
      by: "byGroup",
      end: ({ byGroup }) => setLevel(byGroup, "write"),
      back: ({ byGroup }) => setLevel(byGroup, "admin"),
    },
    "the group is removed from the object": { by: "byGroup", end: ({ byGroup }) => deleteAccess({ id: byGroup }) },
    "the group is deleted": { by: "byGroup", end: ({ group }) => sql`DELETE FROM auth.groups WHERE id = ${group}::uuid` },
    "the person leaves the nested group": {
      by: "byChild",
      end: ({ person, child }) => leave(person, child),
      back: ({ person, child }) => join(person, child),
    },
    "the nested group leaves its group": {
      by: "byChild",
      end: ({ group, child }) => unnest(group, child),
      back: ({ group, child }) => nest(group, child),
    },
    "the person is locked": {
      by: "own",
      end: ({ person }) => sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`,
      back: ({ person }) => sql`UPDATE auth.users SET status = 'active' WHERE id = ${person}::uuid`,
    },
    "the account of the person expires": {
      by: "byGroup",
      end: ({ person }) => sql`UPDATE auth.users SET account_expires = '2020-01-01T00:00:00Z' WHERE id = ${person}::uuid`,
      back: ({ person }) => sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${person}::uuid`,
    },
    "all signed-in people may no longer manage": {
      by: "everyone",
      end: ({ everyone }) => setLevel(everyone, "write"),
      back: ({ everyone }) => setLevel(everyone, "admin"),
    },
  };
  test.each(Object.keys(changes))("after %s nothing counts, and going back works", async (name) => {
    const change = changes[name];
    if (!change) throw new Error("fixture");
    const person = await addUser();
    const account = await addAccount(person);
    const [group, child] = [await addGroup(), await addGroup()];
    const thing: Thing = { ids: [] };
    const at: Case = { person, group, child, own: "", byGroup: "", byChild: "", everyone: "" };
    if (change.by === "own") at.own = await share(thing, { userId: person }, "admin");
    else if (change.by === "everyone") at.everyone = await share(thing, { authenticated: true }, "admin");
    else {
      at.byGroup = at.byChild = await share(thing, { groupId: group }, "admin");
      if (change.by === "byChild") await nest(group, child);
      await join(person, change.by === "byChild" ? child : group);
    }
    const id = await added(thing, account);
    expect(await levelOf(thing, account)).toBe("write");
    await change.end(at);
    expect(await levelOf(thing, account, name)).toBe("none");
    if (!change.back) return expect(await getAccess({ id })).toBeNull();
    expect(await getAccess({ id })).toMatchObject({ permission: "write", atRest: true });
    await change.back(at);
    expect(await levelOf(thing, account, name)).toBe("write");
    const active = await getAccess({ id });
    expect([active?.permission, active?.atRest]).toEqual(["write", undefined]);
  });

  test("with two ways to manage, only the one that is the basis decides", async () => {
    const person = await addUser();
    const account = await addAccount(person);
    const group = await addGroup();
    await join(person, group);
    const thing: Thing = { ids: [] };
    const own = await share(thing, { userId: person }, "admin");
    const byGroup = await share(thing, { groupId: group }, "admin");
    const id = await added(thing, account);
    expect(await basisOf(id)).toBe(own);
    await setLevel(byGroup, "read");
    expect(await levelOf(thing, account)).toBe("write");
    // It counts, so adding the account again is a conflict and changes nothing.
    const renew = () => renewAccess({ id, permission: "read", ...askedBy(person, thing) });
    expect(await renew()).toMatchObject({ ok: false, error: { status: 409 } });
    await setLevel(own, "write");
    expect(await levelOf(thing, account)).toBe("none");
    expect(await renew()).toMatchObject({ ok: false, error: { code: "ACCOUNT_OWNER_DOES_NOT_MANAGE" } });
    await setLevel(byGroup, "admin");
    expect(await levelOf(thing, account)).toBe("none");
    // The person adds it again and now manages through the group: a new basis instead of "exists already".
    expect(await renew()).toMatchObject({ ok: true });
    expect(await basisOf(id)).toBe(byGroup);
    expect(await levelOf(thing, account)).toBe("read");
    await deleteAccess({ id: own });
    expect(await levelOf(thing, account)).toBe("read");
    await deleteAccess({ id: byGroup });
    expect(await getAccess({ id })).toBeNull();
  });

  test("groups, all signed-in people and an old membership give the account nothing; what is public it may read", async () => {
    const person = await addUser();
    const account = await addAccount(person);
    const group = await addGroup();
    await join(person, group);
    // The database lets nobody add such an account to a group. If a row got there anyway, it gives nothing.
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${account}::uuid, ${group}::uuid)`.catch(
      () => null,
    );
    const subject = subjectOf(account);
    for (const target of [{ userId: person }, { groupId: group }, { authenticated: true }] satisfies Target[]) {
      const thing: Thing = { ids: [] };
      await share(thing, target, "admin");
      expect(await levelOf(thing, account)).toBe("none");
    }
    const open: Thing = { ids: [] };
    for (const [level, expected] of [
      ["read", "read"],
      ["admin", "read"],
    ] as const) {
      const id = await share(open, {}, level);
      expect(await getEffectivePermission({ accessIds: [id], subject })).toBe(expected);
      expect(await getEffectivePermissions({ accessIds: [id], subjects: [subject] })).toEqual([expected]);
      expect(await getMemberPermission({ accessIds: [id], subject })).toBe("none");
    }
  });

  test("an inherited basis counts only while it applies to the object", async () => {
    const person = await addUser();
    const account = await addAccount(person);
    const [mine, foreign]: [Thing, Thing] = [{ ids: [] }, { ids: [] }];
    const above = await share(mine, { userId: person }, "admin");
    await share(foreign, { userId: await addUser() }, "admin");
    const thing: Thing = { ids: [], folder: mine };
    const id = await added(thing, account);
    expect(await basisOf(id)).toBe(above);
    const atRest = async (resource?: Parameters<typeof accessAtRest>[0]) => {
      const [row] = await sql<{ rest: boolean }[]>`SELECT ${accessAtRest(resource)} AS rest FROM auth.access a WHERE a.id = ${id}::uuid`;
      return row?.rest;
    };
    const unaware = { serviceAccountId: account, columns: columns() };
    /** An app that inherits entries and forgot to say which: it refuses, wherever the object is. */
    const forgotten = () =>
      sql`SELECT 1 FROM auth.access a WHERE a.id = ${id}::uuid AND (${buildAccessServiceAccountCondition(unaware)}
        OR ${buildAccessPrincipalCondition({ subject: subjectOf(account), columns: columns() })})`;
    for (const [folder, level] of [
      [mine, "write"],
      [foreign, "none"],
      [mine, "write"],
      [undefined, "none"],
    ] as const) {
      thing.folder = folder;
      expect(await levelOf(thing, account)).toBe(level);
      expect(await atRest({ resourceAccessIds: sql`${toPgUuidArray(entriesOf(thing))}::uuid[]` })).toBe(level === "none");
      expect((await getAccess({ id, resourceAccessIds: entriesOf(thing) }))?.atRest).toBe(level === "none" ? true : undefined);
      expect(await forgotten()).toHaveLength(0);
      expect(await atRest()).toBe(true);
    }

    // In the other folder the person adds it again once they manage it there.
    thing.folder = foreign;
    const renew = () => renewAccess({ id, permission: "read", ...askedBy(person, thing) });
    expect(await renew()).toMatchObject({ ok: false, error: { code: "ACCOUNT_OWNER_DOES_NOT_MANAGE" } });
    const there = await share(foreign, { userId: person }, "admin");
    expect(await levelOf(thing, account)).toBe("none");
    expect(await renew()).toMatchObject({ ok: true });
    expect(await basisOf(id)).toBe(there);
    expect(await levelOf(thing, account)).toBe("read");
    expect(await renew()).toMatchObject({ ok: false, error: { status: 409 } });
  });

  test("a basis at the object comes before an inherited one and moves with the object", async () => {
    const person = await addUser();
    const account = await addAccount(person);
    const group = await addGroup();
    await join(person, group);
    const thing: Thing = { ids: [], folder: { ids: [] } };
    if (thing.folder) await share(thing.folder, { userId: person }, "admin");
    const here = await share(thing, { groupId: group }, "admin");
    const id = await added(thing, account);
    expect(await basisOf(id)).toBe(here);
    thing.folder = { ids: [] };
    expect(await levelOf(thing, account)).toBe("write");
    // An app that knows nothing of folders passes nothing more and gets the same answer.
    expect(await levelOf({ ids: thing.ids }, account)).toBe("write");
    expect((await getAccess({ id }))?.atRest).toBeUndefined();
  });

  describe("a wrong basis", () => {
    const wrong = async () => {
      const person = await addUser();
      const stranger = await addUser();
      const account = await addAccount(person);
      const [here, elsewhere]: [Thing, Thing] = [{ ids: [] }, { ids: [] }];
      const organization = idOf(
        await sql`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Organization ${++count}`}, 'standalone') RETURNING id`,
      );
      const foreignGroup = await addGroup();
      await join(stranger, foreignGroup);
      const own = await share(elsewhere, { userId: person }, "admin");
      const first = await added(elsewhere, account);
      return {
        person,
        account,
        here,
        /** What the person cannot use as a basis here, although each of them is a row at some object. */
        rows: {
          "of another person": await share(here, { userId: stranger }, "admin"),
          "of a group they are not in": await share(here, { groupId: foreignGroup }, "admin"),
          "of an account": await share(here, { serviceAccountId: organization }, "admin"),
          "that is public": await share(here, {}, "admin"),
          "with a lower level": await share(here, { userId: person }, "write"),
          "that has a basis itself": first,
        },
        otherObject: own,
      };
    };

    test("is refused by the function", async () => {
      const { person, account, here, rows, otherObject } = await wrong();
      const requestedBy = byPerson(person);
      const principal = { type: "service_account" as const, serviceAccountId: account };
      for (const [name, id] of Object.entries(rows))
        expect(
          await createAccess({ principal, permission: "read", resourceAccess: { own: [id], inherited: null }, requestedBy }),
          name,
        ).toMatchObject({
          ok: false,
          error: { code: "ACCOUNT_OWNER_DOES_NOT_MANAGE" },
        });
      // The person manages the other object. Its entry is not one of this object, so it does not help here.
      expect(here.ids).not.toContain(otherObject);
      expect(await createAccess({ principal, permission: "read", ...askedBy(person, here) })).toMatchObject({ ok: false });
    });

    test("is refused by the database, also when somebody writes it by hand", async () => {
      const { person, account, here, rows, otherObject } = await wrong();
      const insert = (basis: string | null, permission = "read", named?: string[]) =>
        sql.begin(async (tx) => {
          if (named) await tx`SELECT set_config(${ACCESS_BASIS_ROWS_SETTING}, ${toPgUuidArray(named)}, true)`;
          return tx`INSERT INTO auth.access (service_account_id, permission, basis_id)
            VALUES (${account}::uuid, ${permission}, ${basis}::uuid) RETURNING id`;
        });
      await refused(insert(null), "needs a basis");
      await refused(insert(otherObject), "not named as a grant of the same object");
      await refused(insert(otherObject, "read", here.ids), "not named as a grant of the same object");
      await refused(insert(otherObject, "admin", [otherObject]), "cannot receive admin");
      for (const id of Object.values(rows)) await refused(insert(id, "read", [id]), "does not manage the object");
      await expect(insert(crypto.randomUUID(), "read", [otherObject])).rejects.toMatchObject({ errno: "23514" });

      // Only such an account has a basis.
      const group = await addGroup();
      const code = (await insertCodeAccount(`demo.item:${crypto.randomUUID()}`)).id;
      for (const [column, id] of [
        ["user_id", person],
        ["group_id", group],
        ["service_account_id", code],
      ] as const)
        await refused(
          sql`INSERT INTO auth.access (${sql(column)}, permission, basis_id) VALUES (${id}::uuid, 'read', ${otherObject}::uuid)`.execute(),
          "Only a grant to an account of a person",
        );
      await refused(
        sql`INSERT INTO auth.access (authenticated_only, permission, basis_id) VALUES (true, 'read', ${otherObject}::uuid)`.execute(),
        "Only a grant to an account of a person",
      );
    });

    test("cannot be put under a grant that exists", async () => {
      const { person, account, rows, otherObject } = await wrong();
      const thing: Thing = { ids: [] };
      await share(thing, { userId: person }, "admin");
      const id = await added(thing, account);
      const change = (set: SQLQuery) => sql`UPDATE auth.access SET ${set} WHERE id = ${id}::uuid`.execute();
      await refused(change(sql`basis_id = ${otherObject}::uuid`), "not named");
      await refused(change(sql`basis_id = ${rows["of another person"]}::uuid`), "not named");
      await refused(change(sql`basis_id = NULL`), "needs a basis");
      await refused(change(sql`permission = 'admin'`), "cannot receive admin");
      const other = await addAccount(person);
      await refused(change(sql`service_account_id = ${other}::uuid`), "not named");
      // The account keeps its owner and whose rights it uses while it has a grant.
      const stranger = await addUser();
      await refused(
        sql`UPDATE auth.service_accounts SET owned_by_user_id = ${stranger}::uuid WHERE id = ${account}::uuid`.execute(),
        "keeps its owner",
      );
      expect(await levelOf(thing, account)).toBe("write");
    });

    test("cannot hide that it is inherited", async () => {
      const person = await addUser();
      const account = await addAccount(person);
      const folder: Thing = { ids: [] };
      const above = await share(folder, { userId: person }, "admin");
      const inherited = async (id: string) =>
        (await sql<{ basis_inherited: boolean }[]>`SELECT basis_inherited FROM auth.access WHERE id = ${id}::uuid`)[0]?.basis_inherited;
      const byHand = idOf(
        await sql.begin(async (tx) => {
          await tx`SELECT set_config(${ACCESS_BASIS_INHERITED_ROWS_SETTING}, ${toPgUuidArray([above])}, true)`;
          return tx`INSERT INTO auth.access (service_account_id, permission, basis_id, basis_inherited)
            VALUES (${account}::uuid, 'read', ${above}::uuid, false) RETURNING id`;
        }),
      );
      expect(await inherited(byHand)).toBe(true);
      await sql`UPDATE auth.access SET basis_inherited = false WHERE id = ${byHand}::uuid`;
      expect(await inherited(byHand)).toBe(true);
      expect(await levelOf({ ids: [byHand], folder }, account)).toBe("read");
      expect(await levelOf({ ids: [byHand] }, account)).toBe("none");
    });

    test("the names of one grant do not help the next one in the same transaction", async () => {
      const person = await addUser();
      const account = await addAccount(person);
      const thing: Thing = { ids: [] };
      const own = await share(thing, { userId: person }, "admin");
      await refused(
        sql.begin(async (tx) => {
          const granted = await createAccess(
            { principal: { type: "service_account", serviceAccountId: account }, permission: "read", ...askedBy(person, thing) },
            tx,
          );
          expect(granted.ok).toBe(true);
          await tx`INSERT INTO auth.access (service_account_id, permission, basis_id) VALUES (${account}::uuid, 'write', ${own}::uuid)`;
        }),
        "not named",
      );
      expect(await levelOf(thing, account)).toBe("none");
    });
  });

  describe("at the same moment", () => {
    const setup = async () => {
      const person = await addUser();
      const account = await addAccount(person);
      const group = await addGroup();
      await join(person, group);
      const thing: Thing = { ids: [] };
      return { person, account, group, thing };
    };
    /** Holds the change open until the grant waits for it or is written. */
    const raceWith = async <T>(change: (tx: SQL) => Promise<unknown>, grant: () => Promise<T>): Promise<T> => {
      const changed = Promise.withResolvers<void>();
      const commit = Promise.withResolvers<void>();
      const losing = sql.begin(async (tx) => {
        await change(tx);
        changed.resolve();
        await commit.promise;
      });
      await changed.promise;
      const adding = grant();
      const waiting = async () => {
        const [row] = await sql<{ blocked: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock') AS blocked`;
        return row?.blocked === true;
      };
      let done = false;
      const settled = () => {
        done = true;
      };
      adding.then(settled, settled);
      while (!done && !(await waiting())) await Bun.sleep(5);
      commit.resolve();
      await losing;
      return adding;
    };
    const race = (change: (tx: SQL) => Promise<unknown>, thing: Thing, account: string) => raceWith(change, () => add(thing, account));

    test("the person is removed or lowered while they add the account", async () => {
      for (const change of [
        (id: string) => (tx: SQL) => tx`DELETE FROM auth.access WHERE id = ${id}::uuid`,
        (id: string) => (tx: SQL) => tx`UPDATE auth.access SET permission = 'write' WHERE id = ${id}::uuid`,
      ]) {
        const { person, account, thing } = await setup();
        const own = await share(thing, { userId: person }, "admin");
        expect(await race(change(own), thing, account)).toMatchObject({ ok: false, error: { code: "ACCOUNT_OWNER_DOES_NOT_MANAGE" } });
        expect(await levelOf(thing, account)).toBe("none");
      }
    });

    // Each write at an object of its own, with an account that is new there or has a grant at rest.
    type Write = (db: SQL) => Promise<Result<unknown>>;
    const writes: Record<
      "createAccess" | "renewAccess",
      (person: string, account: string, thing: Thing) => Promise<{ own: string; write: Write }>
    > = {
      createAccess: async (person, account, thing) => {
        const own = await share(thing, { userId: person }, "admin");
        return {
          own,
          write: (db) =>
            createAccess(
              { principal: { type: "service_account", serviceAccountId: account }, permission: "write", ...askedBy(person, thing) },
              db,
            ),
        };
      },
      renewAccess: async (person, account, thing) => {
        const old = await share(thing, { userId: person }, "admin");
        const id = await added(thing, account, "read");
        await setLevel(old, "read");
        const own = await share(thing, { userId: person }, "admin");
        return { own, write: (db) => renewAccess({ id, permission: "write", ...askedBy(person, thing) }, db) };
      },
    };
    const losses = {
      deleted: (id: string) => (tx: SQL) => tx`DELETE FROM auth.access WHERE id = ${id}::uuid`,
      lowered: (id: string) => (tx: SQL) => tx`UPDATE auth.access SET permission = 'write' WHERE id = ${id}::uuid`,
    };
    const grantsOf = (account: string) =>
      sql<{ id: string; permission: string; basis_id: string | null }[]>`SELECT id, permission, basis_id FROM auth.access
        WHERE service_account_id = ${account}::uuid ORDER BY id`;

    test.each(Object.keys(writes) as (keyof typeof writes)[])("%s: the loss comes first, so nothing is written", async (name) => {
      for (const loss of Object.values(losses)) {
        const { person, account, thing } = await setup();
        const { own, write } = await writes[name](person, account, thing);
        const before = await grantsOf(account);
        expect(await raceWith(loss(own), () => write(sql))).toMatchObject({
          ok: false,
          error: { code: "ACCOUNT_OWNER_DOES_NOT_MANAGE", status: 403 },
        });
        expect(await grantsOf(account)).toEqual(before);
        expect(await levelOf(thing, account)).toBe("none");
      }
    });

    test.each(Object.keys(writes) as (keyof typeof writes)[])("%s: the loss waits for the grant and ends it", async (name) => {
      for (const [kind, loss] of Object.entries(losses)) {
        const { person, account, thing } = await setup();
        const { own, write } = await writes[name](person, account, thing);
        let granted: Result<unknown> | undefined;
        // The grant is written and not committed yet when the person loses the object.
        await raceWith(
          async (tx) => {
            granted = await write(tx);
          },
          () => sql.begin((tx) => loss(own)(tx)),
        );
        expect(granted).toMatchObject({ ok: true });
        const [grant, ...others] = await grantsOf(account);
        expect(others).toEqual([]);
        // A basis that is gone takes its grant with it; one that is only lower leaves it at rest.
        if (kind === "deleted") expect(grant).toBeUndefined();
        else {
          expect(grant).toMatchObject({ permission: "write", basis_id: own });
          thing.ids.push(grant!.id);
          expect(await getAccess({ id: grant!.id })).toMatchObject({ atRest: true });
        }
        thing.ids = thing.ids.filter((id) => id !== own || kind !== "deleted");
        expect(await levelOf(thing, account)).toBe("none");
      }
    });

    test.each(Object.keys(writes) as (keyof typeof writes)[])("%s: another failure of the database keeps its own error", async (name) => {
      await sql`CREATE OR REPLACE FUNCTION fail_grants_in_test() RETURNS trigger AS $$ BEGIN
        IF current_setting('test.fail_grants', true) = 'on' THEN
          RAISE EXCEPTION 'another rule' USING ERRCODE = '23514', CONSTRAINT = 'another_rule';
        END IF;
        RETURN NEW; END $$ LANGUAGE plpgsql`;
      await sql`CREATE OR REPLACE TRIGGER zz_fail_grants_in_test BEFORE INSERT OR UPDATE ON auth.access
        FOR EACH ROW EXECUTE FUNCTION fail_grants_in_test()`;
      try {
        const { person, account, thing } = await setup();
        const { own, write } = await writes[name](person, account, thing);
        const before = await grantsOf(account);
        await expect(
          sql.begin(async (tx) => {
            await tx`SET LOCAL test.fail_grants = 'on'`;
            return write(tx);
          }),
        ).rejects.toMatchObject({ errno: "23514", constraint: "another_rule" });
        // Somebody else holds the entry of the person until the write has given up. `raceWith()` would let go of it as soon as
        // the write waits, and then the write can still succeed.
        await sql.begin(async (holder) => {
          await holder`UPDATE auth.access SET permission = permission WHERE id = ${own}::uuid`;
          await expect(
            sql.begin(async (tx) => {
              await tx`SET LOCAL lock_timeout = '1ms'`;
              return write(tx);
            }),
          ).rejects.toMatchObject({ errno: "55P03" });
        });
        // A transaction with an older view cannot lock the entry that has changed since.
        await expect(
          sql.begin("ISOLATION LEVEL REPEATABLE READ", async (tx) => {
            await tx`SELECT 1 FROM auth.access LIMIT 1`;
            await sql`UPDATE auth.access SET permission = permission WHERE id = ${own}::uuid`;
            return write(tx);
          }),
        ).rejects.toMatchObject({ errno: "40001" });
        expect(await grantsOf(account)).toEqual(before);
      } finally {
        await sql`DROP TRIGGER zz_fail_grants_in_test ON auth.access`;
        await sql`DROP FUNCTION fail_grants_in_test()`;
      }
    });

    test("a refusal of the database itself is the same answer and leaves the transaction of the app usable", async () => {
      const answer = { ok: false, error: { code: "ACCOUNT_OWNER_DOES_NOT_MANAGE", status: 403 } };
      for (const again of [false, true]) {
        const { person, account, group, thing } = await setup();
        let atRest: string | undefined;
        if (again) {
          const own = await share(thing, { userId: person }, "admin");
          atRest = await added(thing, account);
          await setLevel(own, "write");
        }
        const byGroup = await share(thing, { groupId: group }, "admin");
        const asked = askedBy(person, thing);
        const write = async (db: SQL) =>
          atRest
            ? renewAccess({ id: atRest, permission: "write", ...asked }, db)
            : createAccess({ principal: { type: "service_account", serviceAccountId: account }, permission: "write", ...asked }, db);
        // The write waits for the entry of the group, finds it unchanged and still sees the person in the group. Only the
        // rule of the database, which looks again, sees that they have left.
        const leave = async (tx: SQL) => {
          await tx`UPDATE auth.access SET permission = permission WHERE id = ${byGroup}::uuid`;
          await tx`DELETE FROM auth.user_groups_v2 WHERE user_id = ${person}::uuid AND group_id = ${group}::uuid`;
        };
        expect(await raceWith(leave, () => write(sql))).toMatchObject(answer);
        await join(person, group);
        const inTransaction = await raceWith(leave, () =>
          sql.begin(async (tx) => {
            const refused = await write(tx);
            const [after] = await tx`SELECT 1 AS works`;
            return { refused, after };
          }),
        );
        expect(inTransaction).toMatchObject({ refused: answer, after: { works: 1 } });
        expect(await levelOf(thing, account)).toBe("none");
      }
    });

    test("the person leaves the group while they add the account: the grant exists and does not count", async () => {
      const { person, account, group, thing } = await setup();
      await share(thing, { groupId: group }, "admin");
      const granted = await race(
        (tx) => tx`DELETE FROM auth.user_groups_v2 WHERE user_id = ${person}::uuid AND group_id = ${group}::uuid`,
        thing,
        account,
      );
      expect(await levelOf(thing, account)).toBe("none");
      if (granted.ok) expect(await getAccess({ id: granted.data.id })).toMatchObject({ atRest: true });
    });
  });

  test("a locked, expired or deleted person takes the account out of the readers and stops its changes", async () => {
    const person = await addUser();
    const account = await addAccount(person);
    const thing: Thing = { ids: [] };
    await share(thing, { userId: person }, "admin");
    await added(thing, account);
    const reads = async () => (await resolveResourceReaders([{ type: "service_account", serviceAccountId: account }])).length === 1;
    const mayChange = () => sql.begin((tx) => lockAccessMutationAuthority({ subject: subjectOf(account) }, tx));
    const states = [
      [sql`status = 'locked'`, sql`status = 'active'`],
      [sql`account_expires = '2020-01-01T00:00:00Z'`, sql`account_expires = NULL`],
    ] as const;
    expect([await reads(), await mayChange()]).toEqual([true, true]);
    for (const [end, back] of states) {
      await sql`UPDATE auth.users SET ${end} WHERE id = ${person}::uuid`;
      expect([await reads(), await mayChange()]).toEqual([false, false]);
      await sql`UPDATE auth.users SET ${back} WHERE id = ${person}::uuid`;
      expect([await reads(), await mayChange()]).toEqual([true, true]);
    }
    await sql`DELETE FROM auth.users WHERE id = ${person}::uuid`;
    expect(await serviceAccounts.get({ id: account })).toBeNull();
    expect([await reads(), await mayChange()]).toEqual([false, false]);
    expect(await levelOf(thing, account)).toBe("none");
  });

  test("after any number of random changes the account has nothing where its owner does not manage", async () => {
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
    const people = await Promise.all(Array.from({ length: 5 }, () => addUser()));
    const groups: string[] = [];
    for (let index = 0; index < 6; index++) groups.push(await addGroup());
    const accounts = await Promise.all([...people, ...people].map(async (person) => ({ person, id: await addAccount(person) })));
    const folders: Thing[] = Array.from({ length: 4 }, () => ({ ids: [] }));
    const items = Array.from({ length: 8 }, (_, index): Thing => ({ ids: [], folder: folders[index % folders.length] }));
    const things = [...folders, ...items];
    const grants: { thing: Thing; id: string; account: string }[] = [];
    const shares: string[] = [];
    let counted = 0;
    let resting = 0;
    const check = async () => {
      const pairs = accounts.flatMap((account) => things.map((thing) => ({ account, thing })));
      const subjects = accounts.flatMap((account): AccessSubject[] => [subjectOf(account.id), { type: "user", userId: account.person }]);
      const answers = await Promise.all(things.map((thing) => getEffectivePermissions({ accessIds: entriesOf(thing), subjects })));
      const levels = pairs.map(({ account, thing }) => answers[things.indexOf(thing)]?.[accounts.indexOf(account) * 2] ?? "admin");
      const owners = pairs.map(({ account, thing }) => answers[things.indexOf(thing)]?.[accounts.indexOf(account) * 2 + 1]);
      for (const [index, level] of levels.entries()) {
        expect(level).not.toBe("admin");
        if (level === "none") continue;
        counted++;
        expect(owners[index]).toBe("admin");
      }
      const left = new Set((await sql<{ id: string }[]>`SELECT id FROM auth.access WHERE basis_id IS NOT NULL`).map((row) => row.id));
      const levelAt = (grant: (typeof grants)[number]) =>
        levels[pairs.findIndex((pair) => pair.thing === grant.thing && pair.account.id === grant.account)];
      if (grants.some((grant) => left.has(grant.id) && levelAt(grant) === "none")) resting++;
      const { account, thing } = pick(pairs);
      await levelOf(thing, account.id);
    };
    const changes = [
      async () => {
        const target = pick<Target>([{ userId: pick(people) }, { groupId: pick(groups) }, { groupId: pick(groups) }]);
        shares.push(await share(pick(things), target, pick(["admin", "admin", "write"] as const)));
      },
      async () => {
        const [thing, account] = [pick(things), pick(accounts)];
        const granted = await add(thing, account.id, pick(["read", "write"] as const));
        if (granted.ok) grants.push({ thing, id: granted.data.id, account: account.id });
      },
      async () => {
        const grant = grants.length ? pick(grants) : null;
        if (grant) await renewAccess({ id: grant.id, permission: "write", ...askedBy(await ownerOf(grant.account), grant.thing) });
      },
      async () => shares.length && setLevel(pick(shares), pick(LEVELS)),
      async () => shares.length && random(3) === 0 && sql`DELETE FROM auth.access WHERE id = ${pick(shares)}::uuid`,
      async () => {
        pick(items).folder = folders[random(folders.length + 1)];
      },
      async () => join(pick(people), pick(groups)),
      async () => leave(pick(people), pick(groups)),
      async () => {
        const child = 1 + random(groups.length - 1);
        const [parent, inner] = [groups[random(child)], groups[child]];
        if (!parent || !inner) return;
        // Parents come before their children, so the graph has no circle.
        if (random(2))
          await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id)
          VALUES (${parent}::uuid, ${inner}::uuid) ON CONFLICT DO NOTHING`;
        else await unnest(parent, inner);
      },
    ];
    for (let step = 0; step < 400; step++) {
      await pick([...changes, changes[0], changes[1], changes[1]].flatMap((change) => (change ? [change] : [])))();
      if (step % 4 === 3) await check();
    }
    // The run met both: grants that count, and grants at rest.
    expect(counted).toBeGreaterThan(100);
    expect(resting).toBeGreaterThan(10);
  }, 120_000);

  test("such an account has no kind, and the database takes no other form without one", async () => {
    const person = await addUser();
    const account = await serviceAccounts.get({ id: await addAccount(person) });
    expect(account).toMatchObject({
      kind: null,
      owner: { kind: "person", userId: person },
      access: "own",
      managedBy: null,
      delegatedUserId: null,
      appId: null,
      resourceType: null,
      resourceId: null,
    });
    const insert = (fields: Record<string, unknown>) =>
      sql`INSERT INTO auth.service_accounts ${sql({ name: `Form ${++count}`, ...fields })}`.execute();
    const own = { kind: null, owned_by_user_id: person, account_access: "own" };
    await insert(own);
    for (const wrong of [
      { kind: null },
      { kind: null, account_access: "own" },
      { kind: null, owned_by_user_id: person, account_access: "owner" },
      { ...own, delegated_user_id: person },
      { ...own, app_id: "demo", resource_type: "item", resource_id: "1" },
      { ...own, managed_by_app: "core" },
      { kind: "standalone", owned_by_user_id: person, account_access: "own" },
      { kind: "agent", owned_by_user_id: person, account_access: "own" },
      { kind: "user_delegated", delegated_user_id: person, owned_by_user_id: person, account_access: "own" },
    ])
      await expect(insert(wrong), JSON.stringify(wrong)).rejects.toMatchObject({ errno: "23514" });
  });

  describe("a grant without a basis", () => {
    const addAccountOf = async (fields: Record<string, unknown>) =>
      idOf(await sql`INSERT INTO auth.service_accounts ${sql({ name: `Account ${++count}`, ...fields })} RETURNING id`);
    const kinds: Record<string, () => Promise<string>> = {
      "an account of an object": () =>
        addAccountOf({ kind: "resource_bound", app_id: "demo", resource_type: "item", resource_id: `item-${++count}` }),
      "an account of the organization": () => addAccountOf({ kind: "standalone" }),
      "the account of a Code": async () => (await insertCodeAccount(`demo.item:${crypto.randomUUID()}`)).id,
    };

    test("gives an account of a person with rights of its own nothing", async () => {
      const person = await addUser();
      const account = await addAccount(person);
      const thing: Thing = { ids: [] };
      await share(thing, { userId: person }, "admin");
      // The database refuses such a row, so the test writes it past the rules.
      const id = await sql.begin(async (tx) => {
        await tx`ALTER TABLE auth.access DISABLE TRIGGER USER`.simple();
        const [row] = await tx<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
          VALUES (${account}::uuid, 'write') RETURNING id`;
        await tx`ALTER TABLE auth.access ENABLE TRIGGER USER`.simple();
        return idOf(row ? [row] : []);
      });
      thing.ids.push(id);
      expect(await levelOf(thing, account)).toBe("none");
      expect(await levelOf({ ids: [id], folder: { ids: thing.ids } }, account)).toBe("none");
      expect(await getAccess({ id })).toMatchObject({ permission: "write", atRest: true });
      expect(await getAccess({ id, resourceAccessIds: thing.ids })).toMatchObject({ atRest: true });
      // It gets one the usual way.
      expect(await renewAccess({ id, permission: "read", ...askedBy(person, thing) })).toMatchObject({ ok: true });
      expect(await levelOf(thing, account)).toBe("read");
      expect((await getAccess({ id }))?.atRest).toBeUndefined();
      // A query that says that no entry has a basis gets no more out of the same rows.
      const forgotten = { ...columns(), basisId: sql`NULL::uuid` };
      expect(
        await sql`SELECT 1 FROM auth.access a WHERE a.id = ${id}::uuid
          AND (${buildAccessPrincipalCondition({ subject: subjectOf(account), columns: forgotten })}
            OR ${buildAccessServiceAccountCondition({ serviceAccountId: account, columns: forgotten })})`,
      ).toHaveLength(0);
    });

    test.each(Object.keys(kinds))("counts for %s", async (kind) => {
      const account = await kinds[kind]?.();
      if (!account) throw new Error("fixture");
      for (const level of ["read", "write"] as const) {
        const thing: Thing = { ids: [] };
        const id = await share(thing, { serviceAccountId: account }, level);
        expect(await levelOf(thing, account)).toBe(level);
        expect((await getAccess({ id }))?.atRest).toBeUndefined();
      }
    });

    test("gives the account with which an app signs in nothing", async () => {
      const app = `demo-${++count}`;
      const account = await addAccountOf({ kind: "resource_bound", app_id: app, resource_type: "cloud.app", resource_id: app });
      for (const level of ["read", "write"] as const) {
        const thing: Thing = { ids: [] };
        const id = await share(thing, { serviceAccountId: account }, level);
        expect(await levelOf(thing, account)).toBe("none");
        expect(await getAccess({ id })).toMatchObject({ permission: level, atRest: true });
      }
    });

    test("counts for an account with all rights of its person", async () => {
      const account = await addAccountOf({ kind: "user_delegated", delegated_user_id: await addUser() });
      const thing: Thing = { ids: [] };
      const id = await share(thing, { serviceAccountId: account }, "write");
      const subject = subjectOf(account);
      expect(await getEffectivePermission({ accessIds: thing.ids, subject })).toBe("write");
      expect(await getEffectivePermissions({ accessIds: thing.ids, subjects: [subject] })).toEqual(["write"]);
      expect((await getAccess({ id }))?.atRest).toBeUndefined();
    });

    test("counts for a person, a group and everybody", async () => {
      const person = await addUser();
      const group = await addGroup();
      await join(person, group);
      for (const target of [{ userId: person }, { groupId: group }, { authenticated: true }, {}] satisfies Target[]) {
        const thing: Thing = { ids: [] };
        const id = await share(thing, target, "write");
        expect(await getEffectivePermission({ accessIds: thing.ids, subject: { type: "user", userId: person } })).toBe("write");
        expect((await getAccess({ id }))?.atRest).toBeUndefined();
      }
    });
  });

  describe("cost", () => {
    beforeAll(async () => {
      await sql`ANALYZE auth.access`;
    });
    test("no resolver asks the database more often for such an account", async () => {
      const person = await addUser();
      const account = await addAccount(person);
      const things: Thing[] = [];
      for (let index = 0; index < 3; index++) {
        const thing: Thing = { ids: [] };
        await share(thing, { userId: person }, "admin");
        await added(thing, account);
        things.push(thing);
      }
      const [thing] = things;
      if (!thing) throw new Error("fixture");
      const subject = subjectOf(account);
      const meter = await meterSql();
      try {
        const statements = async (run: () => Promise<unknown>) => (await meter.during(run)).length;
        expect({
          single: await statements(() => getEffectivePermission({ accessIds: thing.ids, subject })),
          many: await statements(() => getEffectivePermissions({ resources: things.map((entry) => ({ subject, accessIds: entry.ids })) })),
          member: await statements(() => getMemberPermission({ accessIds: thing.ids, subject })),
          readers: await statements(() => resolveResourceReaders([{ type: "service_account", serviceAccountId: account }])),
        }).toEqual({ single: 1, many: 1, member: 1, readers: 2 });
      } finally {
        await meter.close();
      }
    });
    test("a batch of readers asks about a basis once for each account it belongs to, and never for a person", async () => {
      const thing: Thing = { ids: [] };
      const people = await Promise.all(Array.from({ length: 5 }, () => addUser()));
      const accounts: string[] = [];
      for (const person of people) {
        await share(thing, { userId: person }, "admin");
        accounts.push(await addAccount(person));
      }
      for (const account of accounts) await added(thing, account);
      const subjects = [...people.map((userId): AccessSubject => ({ type: "user", userId })), ...accounts.map(subjectOf)];
      const calls = await sql.begin(async (tx) => {
        await tx`SET LOCAL track_functions = 'pl'`;
        await getEffectivePermissions({ accessIds: thing.ids, subjects }, tx);
        const [row] = await tx<{ calls: number }[]>`SELECT calls::int AS calls FROM pg_stat_xact_user_functions
          WHERE schemaname = 'auth' AND funcname = 'access_basis_counts'`;
        return row?.calls;
      });
      expect(calls).toBe(accounts.length);
    });
    test("a check loads the account of a grant without a basis by its key, and no account for anybody else", async () => {
      const organization = async () =>
        idOf(await sql`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Reader ${++count}`}, 'standalone') RETURNING id`);
      const accounts: string[] = [];
      const people: string[] = [];
      for (let index = 0; index < 5; index++) {
        accounts.push(await organization());
        people.push(await addUser());
      }
      const [account] = accounts;
      if (!account) throw new Error("fixture");
      // Enough accounts that PostgreSQL would notice if it had to read all of them.
      await sql.begin(async (tx) => {
        await tx`ALTER TABLE auth.service_accounts DISABLE TRIGGER USER`.simple();
        await tx`INSERT INTO auth.service_accounts (name, kind, account_access)
          SELECT 'Many ' || n, 'standalone', 'own' FROM generate_series(1, 10000) n`;
        await tx`ALTER TABLE auth.service_accounts ENABLE TRIGGER USER`.simple();
      });
      await sql`ANALYZE auth.service_accounts`.simple();
      const thing: Thing = { ids: [] };
      const three: Thing = { ids: [] };
      const ofPeople: Thing = { ids: [] };
      for (const serviceAccountId of accounts) await share(thing, { serviceAccountId }, "write");
      for (const level of ["read", "write", "read"] as const) await share(three, { serviceAccountId: account }, level);
      for (const userId of people) await share(ofPeople, { userId }, "write");

      type Plan = {
        Alias?: string;
        "Relation Name"?: string;
        "Index Name"?: string;
        "Actual Rows": number;
        "Actual Loops": number;
        Plans?: Plan[];
      };
      const nodes = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(nodes)];
      /**
       * The accounts that the statement of `run` loads, and how. From its plan, by name: the question for the groups of an
       * account may load it too, and whether it does depends on the statistics that PostgreSQL has at that moment.
       */
      const accountsLoaded = async (run: (db: SQL) => Promise<unknown>, by?: "basis_free") => {
        let plan: Plan | undefined;
        const explained = new Proxy(sql, {
          apply: async (target, _receiver, statement) => {
            const [row] = await target<
              { "QUERY PLAN": { Plan: Plan }[] }[]
            >`EXPLAIN (ANALYZE, FORMAT JSON) ${Reflect.apply(target, undefined, statement)}`;
            plan = row?.["QUERY PLAN"][0]?.Plan;
            return [];
          },
        });
        await run(explained);
        if (!plan) throw new Error("no plan");
        const loads = nodes(plan).filter(
          (node) => node["Relation Name"] === "service_accounts" && node["Actual Loops"] > 0 && (!by || node.Alias === by),
        );
        return loads.map((node) => ({ by: node["Index Name"], loaded: node["Actual Rows"] * node["Actual Loops"] }));
      };
      const list = (entry: Thing) => (db: SQL) =>
        db`SELECT a.id, ${accessAtRest()} AS at_rest FROM auth.access a WHERE a.id = ANY(${toPgUuidArray(entry.ids)}::uuid[])`;
      const persons = people.map((userId): AccessSubject => ({ type: "user", userId }));
      const [person] = persons;
      if (!person) throw new Error("fixture");
      expect({
        // Three grants to one account.
        single: await accountsLoaded(
          (db) => getEffectivePermission({ accessIds: three.ids, subject: subjectOf(account) }, db),
          "basis_free",
        ),
        batch: await accountsLoaded(
          (db) => getEffectivePermissions({ accessIds: thing.ids, subjects: accounts.map(subjectOf) }, db),
          "basis_free",
        ),
        list: await accountsLoaded(list(thing), "basis_free"),
        singlePerson: await accountsLoaded((db) => getEffectivePermission({ accessIds: ofPeople.ids, subject: person }, db)),
        batchOfPeople: await accountsLoaded((db) => getEffectivePermissions({ accessIds: ofPeople.ids, subjects: persons }, db)),
        listOfPeople: await accountsLoaded(list(ofPeople)),
      }).toEqual({
        single: [{ by: "service_accounts_pkey", loaded: 1 }],
        batch: [{ by: "service_accounts_pkey", loaded: accounts.length }],
        list: [{ by: "service_accounts_pkey", loaded: accounts.length }],
        singlePerson: [],
        batchOfPeople: [],
        listOfPeople: [],
      });

      const meter = await meterSql();
      try {
        const statements = async (run: () => Promise<unknown>) => (await meter.during(run)).length;
        for (const [ids, subjects] of [
          [thing.ids, accounts.map(subjectOf)],
          [ofPeople.ids, persons],
        ] as const)
          expect([
            await statements(() => getEffectivePermission({ accessIds: ids, subject: subjects[0] ?? null })),
            await statements(() => getEffectivePermissions({ accessIds: ids, subjects })),
            await statements(() => getAccess({ id: ids[0] ?? "" })),
          ]).toEqual([1, 1, 1]);
      } finally {
        await meter.close();
      }
    });
  });
});
