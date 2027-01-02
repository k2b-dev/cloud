import { afterEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { PermissionLevel, Principal } from "@k2b/cloud/server";
import { insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { inLockOrder } from "../../../../../../scripts/fixtures/lock-order";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { machineScope, userScope } from "./access.test-fixture";
import { authorizeBase, baseLevel, listBaseIdsVisibleTo } from "./access-control";
import { checkBaseCreation, getBase, grantBaseAccess, revokeBaseAccess, updateBaseAccess } from "./base-management";
import { baseNav } from "./base-nav";
import { seedActiveBaseStore } from "./base-store.test-fixture";

const suite = databaseSuite();
const created = { bases: [] as string[], users: [] as string[], groups: [] as string[], agents: [] as string[] };

afterEach(async () => {
  for (const baseId of created.bases.splice(0)) {
    await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM pulse.base_access WHERE base_id = ${baseId}::uuid)`;
    await sql`DELETE FROM pulse.bases WHERE id = ${baseId}::uuid`;
  }
  for (const id of created.agents.splice(0)) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
  for (const id of created.groups.splice(0)) await sql`DELETE FROM auth.groups WHERE id = ${id}::uuid`;
  for (const id of created.users.splice(0)) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
});

const insertBase = async (): Promise<string> => {
  const id = crypto.randomUUID();
  await sql`INSERT INTO pulse.bases (id, short_id, name) VALUES (${id}::uuid, ${newShortId()}, 'Pulse last manager')`;
  await seedActiveBaseStore(id);
  created.bases.push(id);
  return id;
};

const insertUser = async (): Promise<string> => {
  const suffix = crypto.randomUUID();
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail)
    VALUES (${`pulse-manager-${suffix}`}, 'local', 'user', 'Pulse manager', ${`pulse-manager-${suffix}@example.test`})
    RETURNING id
  `;
  created.users.push(row!.id);
  return row!.id;
};

/** Grants directly, as base creation does for its first manager. */
const bind = async (baseId: string, principal: Principal, permission: PermissionLevel): Promise<string> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, group_id, permission)
    VALUES (
      ${principal.type === "user" ? principal.userId : null}::uuid,
      ${principal.type === "group" ? principal.groupId : null}::uuid,
      ${permission}::auth.permission_level
    )
    RETURNING id
  `;
  await sql`INSERT INTO pulse.base_access (base_id, access_id) VALUES (${baseId}::uuid, ${row!.id}::uuid)`;
  return row!.id;
};

/** Holds the base row and the grants the changes write. */
const holdBase = (baseId: string) => async (holder: typeof sql) => {
  await holder`SELECT id FROM pulse.bases WHERE id = ${baseId}::uuid FOR UPDATE`;
  await holder`SELECT access_id FROM pulse.base_access ba JOIN auth.access a ON a.id = ba.access_id WHERE ba.base_id = ${baseId}::uuid FOR UPDATE OF a`;
};

const expectLastManager = (result: { ok: boolean; error?: { code: string; status: number } }) => {
  expect(result.ok).toBe(false);
  expect(result.error).toMatchObject({ code: "LAST_MANAGER", status: 409 });
};

suite("Pulse base keeps a manager", () => {
  test("normal sharing grants Code View/Edit while base creation and Manage remain refused", async () => {
    const baseId = await insertBase(),
      userId = await insertUser(),
      accountId = crypto.randomUUID();
    await bind(baseId, { type: "user", userId }, "admin");
    await insertCodeAccount(`pulse.base:${accountId}`, { id: accountId });
    try {
      const granted = await grantBaseAccess({
        baseId,
        user: userScope(userId),
        principal: { type: "service_account", serviceAccountId: accountId },
        permission: "write",
      });
      expect(granted.ok).toBe(true);
      if (!granted.ok) throw new Error(granted.error.message);
      for (const permission of ["read", "write"] as const) {
        expect((await updateBaseAccess({ baseId, accessId: granted.data.id, user: userScope(userId), permission })).ok).toBe(true);
        const [saved] = await sql`SELECT permission FROM auth.access WHERE id = ${granted.data.id}::uuid`;
        expect(saved.permission).toBe(permission);
      }
      expect(
        (
          await checkBaseCreation({
            user: machineScope(accountId, "code", ["admin"]),
          })
        ).ok,
      ).toBe(false);
      expect(await updateBaseAccess({ baseId, accessId: granted.data.id, user: userScope(userId), permission: "admin" })).toMatchObject({
        ok: false,
        error: { status: 400 },
      });
      expect((await revokeBaseAccess({ baseId, accessId: granted.data.id, user: userScope(userId) })).ok).toBe(true);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
    }
  });

  test("an account of a person with rights of its own cannot create a base", async () => {
    const facts = { owner: { kind: "person", userId: crypto.randomUUID() }, access: "own", managedBy: null } as const;
    const own = machineScope(crypto.randomUUID(), facts, ["read", "write", "admin"]);
    expect((await checkBaseCreation({ user: own })).ok).toBe(false);
  });

  test("Code reads a public base and nothing more, also when everyone has Manage", async () => {
    const baseId = await insertBase();
    const { id } = await insertCodeAccount(`pulse.base:${baseId}`);
    created.agents.push(id);
    const [agent] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind) VALUES (${`pulse-helper-${baseId}`}, 'agent') RETURNING id`;
    created.agents.push(agent!.id);
    const code = () => machineScope(id, "code", ["admin"]);
    const helper = () => machineScope(agent!.id, "agent", ["admin"]);
    expect(await baseLevel(baseId, code())).toBe("none");
    for (const permission of ["write", "admin"] as const) {
      const open = await bind(baseId, { type: "public" }, permission);
      expect([await baseLevel(baseId, code()), await baseLevel(baseId, helper())]).toEqual(["read", permission]);
      expect((await getBase(baseId, code())).ok).toBe(true);
      expect((await authorizeBase(baseId, code(), "write")).ok).toBe(false);
      expect(await listBaseIdsVisibleTo(code())).toContain(baseId);
      // Only a manager still sees a base that is being deleted.
      await sql`UPDATE pulse.bases SET deletion_started_at = now() WHERE id = ${baseId}::uuid`;
      expect(await listBaseIdsVisibleTo(code(), { deleting: true })).not.toContain(baseId);
      expect((await listBaseIdsVisibleTo(helper(), { deleting: true })).includes(baseId)).toBe(permission === "admin");
      expect((await baseNav(code())).deleting).toEqual([]);
      await sql`UPDATE pulse.bases SET deletion_started_at = NULL WHERE id = ${baseId}::uuid`;
      await sql`DELETE FROM auth.access WHERE id = ${open}::uuid`;
    }
  });

  test("the only manager can neither lower nor remove their own access", async () => {
    const baseId = await insertBase();
    const userId = await insertUser();
    const own = await bind(baseId, { type: "user", userId }, "admin");

    expectLastManager(await updateBaseAccess({ baseId, accessId: own, user: userScope(userId), permission: "write", locale: "de" }));
    expectLastManager(await revokeBaseAccess({ baseId, accessId: own, user: userScope(userId) }));
  });

  test("a change costs the same statements, however many accounts of the organization manage the base", async () => {
    const baseId = await insertBase();
    const userId = await insertUser();
    await bind(baseId, { type: "user", userId }, "admin");
    const entry = await bind(baseId, { type: "user", userId: await insertUser() }, "read");
    const addManagers = async (count: number) => {
      for (let index = 0; index < count; index++) {
        const [account] = await sql<{ id: string }[]>`
          INSERT INTO auth.service_accounts (name, kind) VALUES (${`pulse-manager-${crypto.randomUUID()}`}, 'agent') RETURNING id`;
        created.agents.push(account!.id);
        const granted = await grantBaseAccess({
          baseId,
          user: userScope(userId),
          principal: { type: "service_account", serviceAccountId: account!.id },
          permission: "admin",
        });
        expect(granted.ok).toBe(true);
      }
    };
    const cost = async () => {
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          expect((await updateBaseAccess({ baseId, accessId: entry, user: userScope(userId), permission: "write" })).ok).toBe(true);
        });
        return statements.length;
      } finally {
        await meter.close();
      }
    };
    const none = await cost();
    await addManagers(1);
    const one = await cost();
    await addManagers(4);
    expect([one, await cost()]).toEqual([none, none]);
  });

  test("a second manager unlocks the change, and a group alone still counts", async () => {
    const baseId = await insertBase();
    const qdt = await insertUser();
    const lym = await insertUser();
    const own = await bind(baseId, { type: "user", userId: qdt }, "admin");
    const granted = await grantBaseAccess({ baseId, user: userScope(qdt), principal: { type: "user", userId: lym }, permission: "admin" });
    expect(granted.ok).toBe(true);
    expect(await getBase(baseId, userScope(qdt))).toMatchObject({ ok: true, data: { memberCount: 2 } });
    expect((await revokeBaseAccess({ baseId, accessId: own, user: userScope(qdt) })).ok).toBe(true);
    expect(await getBase(baseId, userScope(lym))).toMatchObject({ ok: true, data: { memberCount: 1 } });
    expect(await getBase(baseId, userScope(qdt))).toMatchObject({ ok: false });

    const groupBase = await insertBase();
    const [group] = await sql<{ id: string }[]>`
      INSERT INTO auth.groups (cn, provider, name) VALUES (${`pulse-manager-${crypto.randomUUID()}`}, 'local', 'Ops') RETURNING id
    `;
    created.groups.push(group!.id);
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${qdt}::uuid, ${group!.id}::uuid)`;
    const groupAccess = await bind(groupBase, { type: "group", groupId: group!.id }, "admin");
    expect(await getBase(groupBase, userScope(qdt))).toMatchObject({ ok: true, data: { memberCount: 1 } });
    expectLastManager(await revokeBaseAccess({ baseId: groupBase, accessId: groupAccess, user: userScope(qdt) }));
  });

  test("member counts include agents but exclude general and disabled grants", async () => {
    const baseId = await insertBase();
    const userId = await insertUser();
    await bind(baseId, { type: "user", userId }, "admin");
    const [agent] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts(name,kind)
      VALUES('Pulse member fixture','agent') RETURNING id`;
    created.agents.push(agent!.id);
    const [agentGrant] = await sql<{ id: string }[]>`INSERT INTO auth.access(service_account_id,permission)
      VALUES(${agent!.id}::uuid,'read') RETURNING id`;
    const [general] = await sql<{ id: string }[]>`INSERT INTO auth.access(authenticated_only,permission)
      VALUES(true,'read') RETURNING id`;
    await sql`INSERT INTO pulse.base_access(base_id,access_id)
      VALUES(${baseId}::uuid,${agentGrant!.id}::uuid),(${baseId}::uuid,${general!.id}::uuid)`;
    expect(await getBase(baseId, userScope(userId))).toMatchObject({ ok: true, data: { memberCount: 2 } });
    await sql`UPDATE auth.access SET permission='none' WHERE id=${agentGrant!.id}::uuid`;
    expect(await getBase(baseId, userScope(userId))).toMatchObject({ ok: true, data: { memberCount: 1 } });
  });

  test("of two managers lowering themselves at once, exactly one succeeds", async () => {
    const baseId = await insertBase();
    const qdt = await insertUser();
    const lym = await insertUser();
    const qdtAccess = await bind(baseId, { type: "user", userId: qdt }, "admin");
    const lymAccess = await bind(baseId, { type: "user", userId: lym }, "admin");

    const results = await inLockOrder(holdBase(baseId), [
      () => updateBaseAccess({ baseId, accessId: qdtAccess, user: userScope(qdt), permission: "read" }),
      () => revokeBaseAccess({ baseId, accessId: lymAccess, user: userScope(lym) }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expectLastManager(results.find((result) => !result.ok)!);
    const [row] = await sql<{ admins: number }[]>`
      SELECT COUNT(*)::int AS admins FROM pulse.base_access ba JOIN auth.access a ON a.id = ba.access_id
      WHERE ba.base_id = ${baseId}::uuid AND a.permission = 'admin'
    `;
    expect(row!.admins).toBe(1);
  });

  test("a manager lowered while their own change waits for the base no longer passes", async () => {
    const baseId = await insertBase();
    const [qdt, lym, kim] = [await insertUser(), await insertUser(), await insertUser()];
    await bind(baseId, { type: "user", userId: qdt }, "admin");
    const lymAccess = await bind(baseId, { type: "user", userId: lym }, "admin");
    const kimAccess = await bind(baseId, { type: "user", userId: kim }, "admin");

    const [lowered, stale] = await inLockOrder(holdBase(baseId), [
      () => updateBaseAccess({ baseId, accessId: lymAccess, user: userScope(qdt), permission: "read" }),
      () => updateBaseAccess({ baseId, accessId: kimAccess, user: userScope(lym), permission: "read" }),
    ]);
    expect(lowered!.ok).toBe(true);
    expect(stale).toMatchObject({ ok: false, error: { status: 403 } });
    const [row] = await sql<{ permission: PermissionLevel }[]>`SELECT permission FROM auth.access WHERE id = ${kimAccess}::uuid`;
    expect(row!.permission).toBe("admin");
  });
});
