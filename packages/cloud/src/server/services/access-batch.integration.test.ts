import { expect, test } from "bun:test";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { sql } from "../../runtime/clients";
import { toPgUuidArray } from "../../services/postgres";
import { type AccessSubject, getEffectivePermission, getEffectivePermissions } from "../index";

databaseSuite()("Batched access grants", () => {
  test("direct, public, audience and group grants agree for mixed subjects in one statement", async () => {
    const accounts: string[] = [];
    const grants: string[] = [];
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid, provider, profile)
      VALUES ('batched-grant-person', 'local', 'user') RETURNING id`;
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn, name, provider)
      VALUES ('batched-grant-group', 'Fixture', 'local') RETURNING id`;
    if (!user || !group) throw new Error("Missing fixture principal");
    const meter = await meterSql();
    try {
      await sql`INSERT INTO auth.user_groups_v2(user_id, group_id) VALUES (${user.id}::uuid, ${group.id}::uuid)`;
      const rows = await sql<{ id: string }[]>`INSERT INTO auth.access(authenticated_only, group_id, permission)
        VALUES (true, null, 'read'), (false, null, 'read'), (false, ${group.id}::uuid, 'write') RETURNING id`;
      grants.push(...rows.map((row) => row.id));
      const [audience, publicGrant, groupGrant] = rows;
      if (!audience || !publicGrant || !groupGrant) throw new Error("Missing fixture grants");
      const subjects: (AccessSubject | null)[] = [{ type: "user", userId: user.id }, null];
      let codeSubject: AccessSubject | null = null;
      for (const kind of ["agent", "standalone", "code", "resource_bound", "user_delegated"] as const) {
        const [account] =
          kind === "code"
            ? [await insertCodeAccount("demo.item:batched-grant")]
            : await sql<{ id: string }[]>`INSERT INTO auth.service_accounts
          (name, kind, app_id, resource_type, resource_id, delegated_user_id)
          VALUES (${`batched-grant-${kind}`}, ${kind}, ${kind === "resource_bound" ? "fixture" : null},
            ${kind === "resource_bound" ? "document" : null}, ${kind === "resource_bound" ? "one" : null},
            ${kind === "user_delegated" ? user.id : null}::uuid) RETURNING id`;
        if (!account) throw new Error("Missing fixture account");
        accounts.push(account.id);
        const subject: AccessSubject =
          kind === "user_delegated"
            ? { type: "user", userId: user.id, delegatedByServiceAccountId: account.id }
            : { type: "service_account", serviceAccountId: account.id };
        subjects.push(subject);
        if (kind === "code") codeSubject = subject;
        if (kind === "agent" || kind === "standalone") {
          await sql`INSERT INTO auth.service_account_groups(service_account_id, group_id) VALUES (${account.id}::uuid, ${group.id}::uuid)`;
        }
        const [direct] = await sql<{ id: string }[]>`INSERT INTO auth.access(service_account_id, permission)
          VALUES (${account.id}::uuid, 'write') RETURNING id`;
        if (!direct) throw new Error("Missing direct grant");
        grants.push(direct.id);
        expect(
          await getEffectivePermissions({
            resources: [
              { subject, accessIds: [direct.id] },
              { subject, accessIds: [] },
            ],
          }),
        ).toEqual([kind === "user_delegated" ? "none" : "write", "none"]);
      }
      const resources = subjects.flatMap((subject) =>
        [[groupGrant.id], [publicGrant.id], [audience.id], []].map((accessIds) => ({ subject, accessIds })),
      );
      const expected = await Promise.all(resources.map((resource) => getEffectivePermission(resource)));
      expect(
        await meter.during(async () => {
          expect(await getEffectivePermissions({ resources })).toEqual(expected);
        }),
      ).toHaveLength(1);
      const subject: AccessSubject = { type: "user", userId: user.id };
      const mixedStatements = await meter.during(async () => {
        expect(
          await getEffectivePermissions({
            resources: [
              { subject, accessIds: [audience.id] },
              { subject: codeSubject, accessIds: [publicGrant.id] },
              { subject: null, accessIds: [publicGrant.id] },
              { subject, accessIds: [] },
              { subject, accessIds: [groupGrant.id] },
            ],
          }),
        ).toEqual(["read", "read", "read", "none", "write"]);
      });
      expect(mixedStatements).toHaveLength(1);
      await sql`DELETE FROM auth.access WHERE id=${groupGrant.id}::uuid`;
      expect(await getEffectivePermissions({ subjects: [subject], accessIds: [groupGrant.id] })).toEqual(["none"]);
    } finally {
      await meter.close();
      await sql`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(grants)}::uuid[])`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(accounts)}::uuid[])`;
      await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id = ${group.id}::uuid`;
    }
  });
});
