import { expect, test } from "bun:test";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { sql } from "../../runtime/clients";
import { toPgUuidArray } from "../../services/postgres";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "../request-timeout";
import {
  AccessMutationBusyError,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  createAccess,
  getEffectivePermission,
  getEffectivePermissions,
  lockAccessMutationAuthority,
  updateAccess,
} from "./access";

const suite = databaseSuite();
suite("Code accounts in normal grants", () => {
  test("platform and database refuse Manage on create and update", async () => {
    const account = await insertCodeAccount(`demo.item:principal-${crypto.randomUUID()}`);
    const principal = { type: "service_account" as const, serviceAccountId: account.id };
    try {
      expect(await createAccess({ principal, permission: "admin" })).toMatchObject({ ok: false, error: { status: 400 } });
      await expect(
        sql`INSERT INTO auth.access (service_account_id, permission)
        VALUES (${account.id}::uuid, 'admin')`.execute(),
      ).rejects.toMatchObject({ errno: "23514" });
      const created = await createAccess({ principal, permission: "read" });
      if (!created.ok) throw new Error(created.error.message);
      expect((await updateAccess({ id: created.data.id, permission: "write" })).ok).toBe(true);
      expect((await updateAccess({ id: created.data.id, permission: "read" })).ok).toBe(true);
      expect(await updateAccess({ id: created.data.id, permission: "admin" })).toMatchObject({ ok: false, error: { status: 400 } });
      await expect(sql`UPDATE auth.access SET permission = 'admin' WHERE id = ${created.data.id}::uuid`.execute()).rejects.toMatchObject({
        errno: "23514",
      });
      expect(await getEffectivePermission({ accessIds: [created.data.id], subject: principal })).toBe("read");
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
    }
  });

  test("single, batched and joined resolvers ignore group and authenticated grants and only read what is public", async () => {
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider)
      VALUES (${`code:demo.item:inherits-nothing-${crypto.randomUUID()}`}, 'Fixture', 'local') RETURNING id`;
    if (!group) throw new Error("Missing fixture");
    // Nobody can add Code to a group, but a row left over from before must not count either.
    const account = await insertCodeAccount(`demo.item:inherits-nothing-${crypto.randomUUID()}`, { groupId: group.id });
    const subject = { type: "service_account" as const, serviceAccountId: account.id };
    const ids: string[] = [];
    try {
      for (const principal of [
        { type: "group" as const, groupId: group.id },
        { type: "authenticated" as const },
        { type: "public" as const },
      ]) {
        const grant = await createAccess({ principal, permission: "admin" });
        if (!grant.ok) throw new Error(grant.error.message);
        ids.push(grant.data.id);
        expect(await getEffectivePermission({ accessIds: [grant.data.id], subject })).toBe(principal.type === "public" ? "read" : "none");
      }
      expect(await getEffectivePermission({ accessIds: ids, subject })).toBe("read");
      expect(await getEffectivePermissions({ accessIds: ids, subjects: [subject] })).toEqual(["read"]);
      const columns = {
        userId: sql`a.user_id`,
        groupId: sql`a.group_id`,
        serviceAccountId: sql`a.service_account_id`,
        authenticatedOnly: sql`a.authenticated_only`,
        basisId: sql`a.basis_id`,
        basisInherited: sql`a.basis_inherited`,
      };
      // A query that does not know the cap for Code gives it nothing public instead of the full level of the entry.
      const condition = buildAccessPrincipalCondition({ subject, columns });
      const fixtureRow = sql`a.id = ANY(${toPgUuidArray(ids)}::uuid[])`;
      expect(await sql`SELECT id FROM auth.access a WHERE ${fixtureRow} AND ${condition}`).toHaveLength(0);
      const capped = { ...columns, permission: sql`a.permission` };
      expect(
        await sql<
          { id: string; permission: string }[]
        >`SELECT id, ${buildAccessPrincipalPermission({ subject, columns: capped })} AS permission
          FROM auth.access a WHERE ${fixtureRow} AND ${buildAccessPrincipalCondition({ subject, columns: capped })}`,
      ).toEqual([{ id: ids[2]!, permission: "read" }]);
      const direct = await createAccess({ principal: subject, permission: "write" });
      if (!direct.ok) throw new Error(direct.error.message);
      ids.push(direct.data.id);
      expect(await getEffectivePermission({ accessIds: ids, subject })).toBe("write");
      expect(await getEffectivePermissions({ accessIds: ids, subjects: [subject] })).toEqual(["write"]);
      expect(await sql<{ id: string }[]>`SELECT id FROM auth.access a WHERE ${condition}`).toEqual([{ id: direct.data.id }]);
    } finally {
      for (const id of ids) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id = ${group.id}::uuid`;
    }
  });

  test("identity contention and exhausted directory waits return a retryable conflict", async () => {
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile)
      VALUES (${`code-manager-busy-${crypto.randomUUID()}`}, 'local', 'user') RETURNING id`;
    if (!person) throw new Error("Missing manager");
    try {
      for (const conflict of ["directory_lock_timeout", "directory_statement_timeout", "person"] as const) {
        await sql.begin(async (writer) => {
          if (conflict !== "person") await writer`LOCK TABLE auth.user_groups_v2 IN ROW EXCLUSIVE MODE`;
          else await writer`SELECT id FROM auth.users WHERE id = ${person.id}::uuid FOR UPDATE`;
          let failure: unknown;
          const started = performance.now();
          try {
            await sql.begin(async (tx) => {
              // The helper must retain the caller's tighter wait budget.
              if (conflict === "directory_statement_timeout") await tx`SET LOCAL statement_timeout = '25ms'`;
              else await tx`SET LOCAL lock_timeout = '25ms'`;
              return lockAccessMutationAuthority({ subject: { type: "user", userId: person.id } }, tx);
            });
          } catch (error) {
            failure = error;
          }
          expect(performance.now() - started).toBeLessThan((REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 2);
          expect(failure).toBeInstanceOf(AccessMutationBusyError);
          if (!(failure instanceof AccessMutationBusyError)) throw new Error("Missing busy error");
          const response = failure.getResponse();
          expect(response.status).toBe(409);
          expect(await response.json()).toMatchObject({ code: "CONFLICT", retryable: true });
        });
      }
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${person.id}::uuid`;
    }
  });

  test("directory maintenance exceeding half the request budget returns a retryable conflict", async () => {
    await sql.begin(async (writer) => {
      await writer`LOCK TABLE auth.groups IN SHARE UPDATE EXCLUSIVE MODE`;
      const started = performance.now();
      await expect(sql.begin((tx) => lockAccessMutationAuthority({ subject: null }, tx))).rejects.toBeInstanceOf(AccessMutationBusyError);
      expect(performance.now() - started).toBeGreaterThanOrEqual((REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 2);
      expect(performance.now() - started).toBeLessThan(REQUEST_IDLE_TIMEOUT_SECONDS * 1000);
    });
  });

  test("grant transactions require a current READ COMMITTED snapshot", async () => {
    for (const isolation of ["REPEATABLE READ", "SERIALIZABLE"]) {
      await expect(sql.begin(`ISOLATION LEVEL ${isolation}`, (tx) => lockAccessMutationAuthority({ subject: null }, tx))).rejects.toThrow(
        "Access mutations require a READ COMMITTED transaction",
      );
    }
  });

  test("a completed directory wait restores the caller's statement timeout", async () => {
    const writer = await sql.reserve();
    let pending: Promise<void> | undefined;
    try {
      await writer`BEGIN`;
      await writer`LOCK TABLE auth.groups IN SHARE UPDATE EXCLUSIVE MODE`;
      const [backend] = await writer<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      let settled = false;
      pending = sql.begin(async (tx) => {
        await tx`SET LOCAL statement_timeout = '8s'`;
        expect(await lockAccessMutationAuthority({ subject: null }, tx)).toBe(true);
        expect((await tx`SELECT current_setting('statement_timeout') AS timeout`)[0].timeout).toBe("8s");
      });
      void pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      const deadline = performance.now() + (REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 2;
      for (;;) {
        if (settled) throw new Error("Grant returned before its directory blocker committed");
        const [blocked] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND ${backend!.pid} = ANY(pg_blocking_pids(pid))) AS waiting`;
        if (blocked?.waiting) break;
        if (performance.now() >= deadline) throw new Error("Grant did not wait for directory maintenance");
        await Bun.sleep(10);
      }
      await writer`COMMIT`;
      await pending;
    } finally {
      await writer`ROLLBACK`;
      writer.release();
      await pending?.catch(() => {});
    }
  });

  test("the common mutation lock refuses an expired manager and holds directory authority until commit", async () => {
    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`code-manager-lock-${crypto.randomUUID()}`}, 'local', 'user', 'Manager') RETURNING id`;
    if (!person) throw new Error("Missing person");
    const subject = { type: "user" as const, userId: person.id };
    try {
      await sql.begin(async (tx) => {
        expect(await lockAccessMutationAuthority({ subject }, tx)).toBe(true);
        await expect(
          sql.begin(async (other) => {
            await other`LOCK TABLE auth.user_groups_v2 IN ROW EXCLUSIVE MODE NOWAIT`;
          }),
        ).rejects.toMatchObject({ errno: "55P03" });
        await expect(
          sql.begin(async (other) => {
            await other`SELECT id FROM auth.users WHERE id = ${person.id}::uuid FOR UPDATE NOWAIT`;
          }),
        ).rejects.toMatchObject({ errno: "55P03" });
      });
      await sql`UPDATE auth.users SET account_expires = '2000-01-01T00:00:00Z' WHERE id = ${person.id}::uuid`;
      expect(await sql.begin((tx) => lockAccessMutationAuthority({ subject }, tx))).toBe(false);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${person.id}::uuid`;
    }
  });
});
