import { expect, test } from "bun:test";
import { unwrap } from "@k2b/stdlib";
import { measureSingleConnectionSql } from "../../../../../scripts/fixtures/single-connection-sql";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { person } from "../../_internal/define-app.test-fixture";
import { sql } from "../../runtime/clients";
import {
  authorizedId,
  createPermissionContext,
  defineFactLoader,
  defineFamily,
  defineRule,
  getEffectivePermissions,
  grantRule,
  type PermissionLevel,
  type RequestAuthority,
} from "../index";

const authority = (): RequestAuthority => ({
  actor: { kind: "user", user: person },
  accessSubject: { type: "user", userId: person.id },
  credentialKind: "session",
  scopes: [],
});

databaseSuite()("permission context SQL budgets", () => {
  test("a protected write and its permission check share one connection and roll back together", async () => {
    const id = "00000000-0000-4000-8000-000000000003";
    const rule = grantRule({ name: "single-connection.book", accessIds: (id) => [id] });
    const rollback = new Error("rollback");
    const statements = await measureSingleConnectionSql(async () => {
      await expect(
        sql.begin(async (tx) => {
          await tx`INSERT INTO auth.access(id, permission) VALUES (${id}::uuid, 'write')`;
          const context = createPermissionContext(authority(), { db: tx });
          const proof = unwrap(await context.require(rule, id, "write"));
          const rows = await tx`UPDATE auth.access SET permission = 'read'
          WHERE id = ${authorizedId(proof, rule, "write")}::uuid RETURNING id`;
          expect(rows).toHaveLength(1);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      expect(await sql`SELECT id FROM auth.access WHERE id = ${id}::uuid`).toHaveLength(0);
    });
    expect(statements).toHaveLength(6);
  });
  test("resource accounts need explicit binding even with public and direct grants", async () => {
    const id = "00000000-0000-4000-8000-000000000004";
    const other = "00000000-0000-4000-8000-000000000005";
    await sql.begin(async (tx) => {
      const [account] = await tx<{ id: string }[]>`INSERT INTO auth.service_accounts(name, kind, app_id, resource_type, resource_id)
        VALUES ('permission-context-binding', 'resource_bound', 'inventory', 'document', ${id}) RETURNING id`;
      if (!account) throw new Error("Missing fixture account");
      const grants = await tx<{ id: string }[]>`INSERT INTO auth.access(service_account_id, permission)
        VALUES (null, 'read'), (${account.id}::uuid, 'read') RETURNING id`;
      const context = createPermissionContext(
        {
          actor: {
            kind: "service_account",
            delegatedUser: null,
            scopes: ["read"],
            serviceAccount: {
              id: account.id,
              name: "Inventory",
              owner: { kind: "resource", ref: { type: "inventory.document", id: id } },
              access: "own",
              managedBy: null,
              status: "active",
              appId: "inventory",
              resourceType: "document",
              resourceId: id,
              createdAt: "2026-01-01T00:00:00.000Z",
              createdBy: null,
            },
          },
          accessSubject: { type: "service_account", serviceAccountId: account.id },
          credentialKind: "api_key",
          scopes: ["read"],
        },
        { db: tx },
      );
      expect(grants).toHaveLength(2);
      for (const grant of grants) {
        const accessIds = () => [grant.id];
        const closed = grantRule({ name: "inventory.default", accessIds });
        const resource = (type: string) =>
          grantRule({
            name: "inventory.resource",
            accessIds,
            binding: ({ actor }, target) =>
              actor.kind === "service_account" &&
              actor.serviceAccount.appId === "inventory" &&
              actor.serviceAccount.resourceType === type &&
              actor.serviceAccount.resourceId === target,
          });
        const document = resource("document");
        expect((await context.require(closed, id, "read")).ok).toBe(false);
        expect((await context.require(resource("register"), id, "read")).ok).toBe(false);
        expect((await context.require(document, other, "read")).ok).toBe(false);
        expect((await context.require(document, id, "read")).ok).toBe(true);
        await tx`DELETE FROM auth.access WHERE id = ${grant.id}::uuid`;
      }
      await tx`DELETE FROM auth.service_accounts WHERE id = ${account.id}::uuid`;
    });
  });
  test("services, families, known lists, concurrency, denials and retry retain their statement budgets", async () => {
    const meter = await meterSql();
    const grants = await sql<{ id: string }[]>`INSERT INTO auth.access(permission) SELECT 'read' FROM generate_series(1, 10) RETURNING id`;
    const ids = grants.map(({ id }) => id);
    const id = ids[0]!;
    const rule = grantRule({ name: "budget.book", accessIds: (id) => sql`SELECT id FROM auth.access WHERE id = ${id}::uuid` });
    try {
      const context = createPermissionContext(authority());
      const service = async () => {
        for (let i = 0; i < 5; i++) expect((await context.require(rule, id, "read")).ok).toBe(true);
      };
      expect(
        await meter.during(async () => {
          await service();
          await service();
        }),
      ).toHaveLength(1);
      const family = defineFamily({
        name: "budget.family",
        members: ["a", "b", "c", "d", "e", "f"],
        load: async (scope, db) => {
          const values = await getEffectivePermissions(
            { resources: ids.slice(0, 6).map((id) => ({ subject: scope.accessSubject, accessIds: [id] })) },
            db,
          );
          return { a: values[0]!, b: values[1]!, c: values[2]!, d: values[3]!, e: values[4]!, f: values[5]! };
        },
      });
      expect(
        await meter.during(async () => {
          for (const member of ["f", "b", "d", "a", "c", "e"] as const)
            expect((await context.require(family, member, "read")).ok).toBe(true);
        }),
      ).toHaveLength(1);
      const listed = createPermissionContext(authority());
      expect(
        await meter.during(async () => {
          const values = unwrap(await listed.requireMany(rule, ids, "read"));
          expect(values.map((value) => authorizedId(value, rule, "read"))).toEqual(ids);
        }),
      ).toHaveLength(1);
      expect(await meter.during(() => listed.require(rule, id, "read"))).toHaveLength(0);
      const parallel = createPermissionContext(authority());
      expect(await meter.during(() => Promise.all(Array.from({ length: 10 }, () => parallel.require(rule, id, "read"))))).toHaveLength(1);
      const denied = createPermissionContext(authority());
      const missing = "00000000-0000-4000-8000-000000000001";
      expect(
        await meter.during(async () => {
          expect((await denied.require(rule, missing, "read")).ok).toBe(false);
        }),
      ).toHaveLength(1);
      expect(await meter.during(() => denied.require(rule, missing, "write"))).toHaveLength(0);
      let failed = false;
      const loader = defineFactLoader<string, PermissionLevel>({
        name: "budget.retry",
        load: async (scope, targets, db) => {
          if (!failed) {
            failed = true;
            await db`SELECT 1 / 0`;
          }
          const values = await getEffectivePermissions(
            { resources: targets.map((id) => ({ subject: scope.accessSubject, accessIds: [id] })) },
            db,
          );
          return new Map(targets.map((id, index) => [id, values[index]!]));
        },
      });
      const retry = defineRule({ name: "budget.retry", loader, decide: (level) => level });
      expect(
        await meter.during(async () => {
          await expect(context.require(retry, id, "read")).rejects.toThrow();
        }),
      ).toHaveLength(1);
      expect(
        await meter.during(async () => {
          expect((await context.require(retry, id, "read")).ok).toBe(true);
        }),
      ).toHaveLength(1);
    } finally {
      await sql`DELETE FROM auth.access WHERE id = ANY(${`{${ids.join(",")}}`}::uuid[])`;
      await meter.close();
    }
  });

  test("register grants and conditional area grants share one statement per rule and batch", async () => {
    const ids = [
      "00000000-0000-4000-8000-000000000011",
      "00000000-0000-4000-8000-000000000012",
      "00000000-0000-4000-8000-000000000013",
      "00000000-0000-4000-8000-000000000014",
    ] as const;
    const register = grantRule({
      name: "inventory.register",
      accessIds: (id) => sql`SELECT access_id FROM register_access WHERE register_id = ${id}::uuid
        UNION ALL SELECT access_id FROM area_access WHERE area = 'sales'
          AND EXISTS (SELECT 1 FROM registers WHERE id = ${id}::uuid AND active AND is_default)`,
    });
    const ledger = grantRule({
      name: "inventory.ledger",
      accessIds: (id) => sql`SELECT access_id FROM register_access WHERE register_id = ${id}::uuid
        UNION ALL SELECT access_id FROM area_access WHERE area = 'ledger'
          AND EXISTS (SELECT 1 FROM registers WHERE id = ${id}::uuid)`,
    });
    const meter = await meterSql();
    try {
      await sql.begin(async (tx) => {
        await tx`CREATE TEMP TABLE registers (id uuid, active boolean, is_default boolean) ON COMMIT DROP`;
        await tx`CREATE TEMP TABLE register_access (register_id uuid, access_id uuid) ON COMMIT DROP`;
        await tx`CREATE TEMP TABLE area_access (area text, access_id uuid) ON COMMIT DROP`;
        await tx`INSERT INTO registers VALUES (${ids[0]}, true, true), (${ids[1]}, true, false),
          (${ids[2]}, false, true), (${ids[3]}, false, false)`;
        const [sales, accounts, direct] = await tx<{ id: string }[]>`INSERT INTO auth.access(permission)
          VALUES ('read'), ('write'), ('read') RETURNING id`;
        if (!sales || !accounts || !direct) throw new Error("Missing register grants");
        await tx`INSERT INTO area_access VALUES ('sales', ${sales.id}), ('ledger', ${accounts.id})`;
        await tx`INSERT INTO register_access VALUES (${ids[3]}, ${direct.id})`;
        const context = createPermissionContext(authority(), { db: tx });
        expect(
          await meter.during(async () => {
            expect((await context.requireMany(register, ids, "read")).ok).toBe(false);
          }),
        ).toHaveLength(1);
        expect(
          await meter.during(async () => {
            expect(await Promise.all(ids.map((id) => context.level(register, id)))).toEqual(["read", "none", "none", "read"]);
          }),
        ).toHaveLength(0);
        expect(
          await meter.during(async () => {
            const proofs = unwrap(await context.requireMany(ledger, ids, "write"));
            expect(proofs.map((proof) => authorizedId(proof, ledger, "write"))).toEqual([...ids]);
          }),
        ).toHaveLength(1);
        await tx`DELETE FROM auth.access WHERE id IN (${sales.id}::uuid, ${accounts.id}::uuid, ${direct.id}::uuid)`;
      });
    } finally {
      await meter.close();
    }
  });

  test("transaction contexts read uncommitted changes, refresh after self-mutation and do not leak through rollback", async () => {
    const id = "00000000-0000-4000-8000-000000000002";
    const rule = grantRule({ name: "transaction.book", accessIds: (id) => sql`SELECT id FROM auth.access WHERE id = ${id}::uuid` });
    const rollback = new Error("rollback");
    await expect(
      sql.begin(async (tx) => {
        await tx`INSERT INTO auth.access(id, permission) VALUES (${id}::uuid, 'read')`;
        const context = createPermissionContext(authority(), { db: tx });
        expect(await context.level(rule, id)).toBe("read");
        expect(await createPermissionContext(authority()).level(rule, id)).toBe("none");
        await tx`UPDATE auth.access SET permission = 'write' WHERE id = ${id}::uuid`;
        expect(await context.level(rule, id)).toBe("read");
        expect(await createPermissionContext(authority(), { db: tx }).level(rule, id)).toBe("write");
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await createPermissionContext(authority()).level(rule, id)).toBe("none");
  });
});
