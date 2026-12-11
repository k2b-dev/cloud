import { expect, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { sql } from "../../runtime/clients";
import { type AccessSubject, getEffectivePermission, getEffectivePermissions, requirePermission, resolvePermissionSet } from "../index";

databaseSuite()("PermissionSet entry snapshots", () => {
  test("all account kinds use canonical grants, ceilings, exact keys and transaction state", async () => {
    const rollback = new Error("rollback permission-set fixture");
    const meter = await meterSql();
    try {
      await expect(
        sql.begin(async (tx) => {
          const [user] = await tx<{ id: string }[]>`INSERT INTO auth.users(uid, provider, profile)
          VALUES ('permission-set-person', 'local', 'user') RETURNING id`;
          if (!user) throw new Error("Missing fixture person");
          const [group] = await tx<{ id: string }[]>`INSERT INTO auth.groups(cn, name, provider)
          VALUES ('permission-set-group', 'Fixture', 'local') RETURNING id`;
          if (!group) throw new Error("Missing fixture group");
          await tx`INSERT INTO auth.user_groups_v2(user_id, group_id) VALUES (${user.id}::uuid, ${group.id}::uuid)`;
          const [audience, publicGrant, groupGrant] = await tx<
            { id: string }[]
          >`INSERT INTO auth.access(authenticated_only, group_id, permission)
          VALUES (true, null, 'read'), (false, null, 'read'), (false, ${group.id}::uuid, 'write') RETURNING id`;
          if (!audience || !publicGrant || !groupGrant) throw new Error("Missing fixture grants");
          const subjects: (AccessSubject | null)[] = [{ type: "user", userId: user.id }, null];
          let codeSubject: AccessSubject | null = null;
          for (const kind of ["agent", "standalone", "code", "resource_bound", "user_delegated"] as const) {
            const [account] = await tx<{ id: string }[]>`INSERT INTO auth.service_accounts
            (name, kind, app_id, resource_type, resource_id, delegated_user_id)
            VALUES (${`permission-set-${kind}`}, ${kind}, ${kind === "resource_bound" ? "fixture" : null},
              ${kind === "resource_bound" ? "document" : null}, ${kind === "resource_bound" ? "one" : null},
              ${kind === "user_delegated" ? user.id : null}::uuid) RETURNING id`;
            if (!account) throw new Error("Missing fixture account");
            const subject: AccessSubject =
              kind === "user_delegated"
                ? { type: "user", userId: user.id, delegatedByServiceAccountId: account.id }
                : { type: "service_account", serviceAccountId: account.id };
            subjects.push(subject);
            if (kind === "code") codeSubject = subject;
            if (kind === "agent" || kind === "standalone") {
              await tx`INSERT INTO auth.service_account_groups(service_account_id, group_id) VALUES (${account.id}::uuid, ${group.id}::uuid)`;
            }
            const [direct] = await tx<{ id: string }[]>`INSERT INTO auth.access(service_account_id, permission)
            VALUES (${account.id}::uuid, 'write') RETURNING id`;
            if (!direct) throw new Error("Missing direct grant");
            const resolved = await resolvePermissionSet(
              { accessSubject: subject, db: tx, ceiling: "read" },
              { exact: [direct.id], other: [] },
            );
            if (!resolved.ok) throw new Error(resolved.error.message);
            expect(resolved.data.levels).toEqual({ exact: kind === "user_delegated" ? "none" : "read", other: "none" });
            expect(Object.isFrozen(resolved.data.subject)).toBe(true);
          }
          const grants = { group: [groupGrant.id], public: [publicGrant.id], people: [audience.id], missing: [] };
          for (const subject of subjects) {
            const resolved = await resolvePermissionSet({ accessSubject: subject, db: tx }, grants);
            if (!resolved.ok) throw new Error(resolved.error.message);
            const expected = await Promise.all(
              Object.values(grants).map((accessIds) => getEffectivePermission({ accessIds, subject }, tx)),
            );
            expect(Object.values(resolved.data.levels)).toEqual(expected);
          }
          const subject: AccessSubject = { type: "user", userId: user.id };
          const mixedStatements = await meter.during(async () => {
            expect(
              await getEffectivePermissions(
                {
                  resources: [
                    { subject, accessIds: [audience.id] },
                    { subject: codeSubject, accessIds: [publicGrant.id] },
                    { subject: null, accessIds: [publicGrant.id] },
                    { subject, accessIds: [] },
                    { subject, accessIds: [groupGrant.id] },
                  ],
                },
                tx,
              ),
            ).toEqual(["read", "none", "read", "none", "write"]);
          });
          expect(mixedStatements).toHaveLength(1);
          const many = Object.fromEntries(
            Array.from({ length: 64 }, (_, index): readonly [string, readonly string[]] => [`document-${index}`, [groupGrant.id]]),
          );
          for (const resources of [{ one: [groupGrant.id] }, many]) {
            const statements = await meter.during(async () => {
              const result = await resolvePermissionSet({ accessSubject: subject, db: tx }, resources);
              if (!result.ok) throw new Error(result.error.message);
              expect(Object.values(result.data.levels).every((level) => level === "write")).toBe(true);
            });
            expect(statements).toHaveLength(1);
          }
          const before = await resolvePermissionSet(
            { accessSubject: subject, db: tx },
            { one: sql`SELECT id FROM auth.access WHERE id=${groupGrant.id}::uuid` },
          );
          if (!before.ok) throw new Error(before.error.message);
          await tx`DELETE FROM auth.access WHERE id=${groupGrant.id}::uuid`;
          expect(requirePermission(before.data, "one", "write").ok).toBe(true);
          const after = await resolvePermissionSet({ accessSubject: subject, db: tx }, { one: [groupGrant.id] });
          expect(after).toMatchObject({ ok: true, data: { levels: { one: "none" } } });
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      await meter.close();
    }
  });
});
