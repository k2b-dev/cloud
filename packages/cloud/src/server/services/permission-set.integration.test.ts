import { expect, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { sql } from "../../runtime/clients";
import { toPgUuidArray } from "../../services/postgres";
import { type AccessSubject, getEffectivePermission, getEffectivePermissions, requirePermission, resolvePermissionSet } from "../index";

databaseSuite()("PermissionSet entry snapshots", () => {
  test("entry-established minimums and grants share one statement under the credential ceiling", async () => {
    const [owner] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid, provider, profile)
      VALUES (${`permission-set-owner-${crypto.randomUUID()}`}, 'local', 'user') RETURNING id`;
    if (!owner) throw new Error("Missing fixture owner");
    const grants: string[] = [];
    const meter = await meterSql();
    try {
      const rows = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id, permission)
        VALUES (${owner.id}::uuid, 'read'), (${owner.id}::uuid, 'write'), (${owner.id}::uuid, 'admin') RETURNING id`;
      grants.push(...rows.map((row) => row.id));
      const [read, write, admin] = rows;
      if (!read || !write || !admin) throw new Error("Missing fixture grants");
      const accessSubject: AccessSubject = { type: "user", userId: owner.id };
      expect(
        await meter.during(async () => {
          const permissions = await resolvePermissionSet(
            { accessSubject },
            {
              owned: { atLeast: "write" },
              higherGrant: { grants: [admin.id], atLeast: "read" },
              higherMinimum: { grants: [read.id], atLeast: "write" },
              equal: { grants: [write.id], atLeast: "write" },
              denied: { atLeast: "none" },
              bare: [write.id],
              subquery: { grants: sql`SELECT id FROM auth.access WHERE id = ${admin.id}::uuid`, atLeast: "read" },
            },
          );
          for (const [key, level] of [
            ["owned", "write"],
            ["higherGrant", "admin"],
            ["higherMinimum", "write"],
            ["equal", "write"],
            ["denied", "none"],
            ["bare", "write"],
            ["subquery", "admin"],
          ] as const)
            expect(requirePermission(permissions, key, "none")).toEqual({ ok: true, data: level });
        }),
      ).toHaveLength(1);
      for (const ceiling of ["none", "read", "write", "admin"] as const) {
        expect(
          await meter.during(async () => {
            const permissions = await resolvePermissionSet(
              { accessSubject, ceiling },
              {
                owned: { atLeast: "admin" },
                shared: { grants: [admin.id], atLeast: "read" },
              },
            );
            expect(requirePermission(permissions, "owned", "none")).toEqual({ ok: true, data: ceiling });
            expect(requirePermission(permissions, "shared", "none")).toEqual({ ok: true, data: ceiling });
            if (ceiling === "read") expect(requirePermission(permissions, "owned", "write").ok).toBe(false);
          }),
        ).toHaveLength(1);
      }
      expect(
        await meter.during(async () => {
          const permissions = await resolvePermissionSet({ accessSubject }, { owned: { atLeast: "write" } });
          expect(requirePermission(permissions, "owned", "write").ok).toBe(true);
        }),
      ).toHaveLength(1);
    } finally {
      await meter.close();
      if (grants.length) await sql`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(grants)}::uuid[])`;
      await sql`DELETE FROM auth.users WHERE id = ${owner.id}::uuid`;
    }
  });

  test("all account kinds use canonical grants, ceilings, exact keys and constant statements", async () => {
    const accounts: string[] = [];
    const grants: string[] = [];
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid, provider, profile)
      VALUES ('permission-set-person', 'local', 'user') RETURNING id`;
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn, name, provider)
      VALUES ('permission-set-group', 'Fixture', 'local') RETURNING id`;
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
        const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts
          (name, kind, app_id, resource_type, resource_id, delegated_user_id)
          VALUES (${`permission-set-${kind}`}, ${kind}, ${kind === "resource_bound" ? "fixture" : null},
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
        const permissions = await resolvePermissionSet(
          { accessSubject: subject, ceiling: "read" },
          { exact: [direct.id], derived: { grants: [direct.id], atLeast: "none" }, other: [], derivedOther: { atLeast: "none" } },
        );
        expect(requirePermission(permissions, "exact", "none")).toEqual({ ok: true, data: kind === "user_delegated" ? "none" : "read" });
        expect(requirePermission(permissions, "derived", "none")).toEqual({ ok: true, data: kind === "user_delegated" ? "none" : "read" });
        expect(requirePermission(permissions, "other", "read").ok).toBe(false);
        expect(requirePermission(permissions, "derivedOther", "read").ok).toBe(false);
        for (const ceiling of ["read", "none"] as const) {
          expect(
            await meter.during(async () => {
              const capped = await resolvePermissionSet(
                { accessSubject: subject, ceiling },
                { minimum: { atLeast: "admin" }, grantedMinimum: { grants: [direct.id], atLeast: "admin" } },
              );
              for (const key of ["minimum", "grantedMinimum"] as const) {
                expect(requirePermission(capped, key, "none")).toEqual({ ok: true, data: ceiling });
                expect(requirePermission(capped, key, "write").ok).toBe(false);
              }
            }),
          ).toHaveLength(1);
        }
      }
      const resourceGrants = { group: [groupGrant.id], public: [publicGrant.id], people: [audience.id], missing: [] };
      for (const subject of subjects) {
        const permissions = await resolvePermissionSet({ accessSubject: subject }, resourceGrants);
        for (const key of ["group", "public", "people", "missing"] as const) {
          expect(requirePermission(permissions, key, "none")).toEqual({
            ok: true,
            data: await getEffectivePermission({ accessIds: resourceGrants[key], subject }),
          });
        }
        expect(
          await meter.during(async () => {
            const derived = await resolvePermissionSet(
              { accessSubject: subject },
              {
                group: { grants: resourceGrants.group, atLeast: "none" },
                public: { grants: resourceGrants.public, atLeast: "none" },
                people: { grants: resourceGrants.people, atLeast: "none" },
                missing: { atLeast: "none" },
              },
            );
            for (const key of ["group", "public", "people", "missing"] as const)
              expect(requirePermission(derived, key, "none")).toEqual(requirePermission(permissions, key, "none"));
          }),
        ).toHaveLength(1);
      }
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
        ).toEqual(["read", "none", "read", "none", "write"]);
      });
      expect(mixedStatements).toHaveLength(1);
      const oneStatement = await meter.during(async () => {
        const permissions = await resolvePermissionSet({ accessSubject: subject }, { one: [groupGrant.id] });
        expect(requirePermission(permissions, "one", "write")).toEqual({ ok: true, data: "write" });
      });
      expect(oneStatement).toHaveLength(1);
      const manyStatements = await meter.during(async () => {
        const permissions = await resolvePermissionSet(
          { accessSubject: subject },
          {
            key0: [groupGrant.id],
            key1: [groupGrant.id],
            key2: [groupGrant.id],
            key3: [groupGrant.id],
            key4: [groupGrant.id],
            key5: [groupGrant.id],
            key6: [groupGrant.id],
            key7: [groupGrant.id],
            key8: [groupGrant.id],
            key9: [groupGrant.id],
            key10: [groupGrant.id],
            key11: [groupGrant.id],
            key12: [groupGrant.id],
            key13: [groupGrant.id],
            key14: [groupGrant.id],
            key15: [groupGrant.id],
            key16: [groupGrant.id],
            key17: [groupGrant.id],
            key18: [groupGrant.id],
            key19: [groupGrant.id],
            key20: [groupGrant.id],
            key21: [groupGrant.id],
            key22: [groupGrant.id],
            key23: [groupGrant.id],
            key24: [groupGrant.id],
            key25: [groupGrant.id],
            key26: [groupGrant.id],
            key27: [groupGrant.id],
            key28: [groupGrant.id],
            key29: [groupGrant.id],
            key30: [groupGrant.id],
            key31: [groupGrant.id],
            key32: [groupGrant.id],
            key33: [groupGrant.id],
            key34: [groupGrant.id],
            key35: [groupGrant.id],
            key36: [groupGrant.id],
            key37: [groupGrant.id],
            key38: [groupGrant.id],
            key39: [groupGrant.id],
            key40: [groupGrant.id],
            key41: [groupGrant.id],
            key42: [groupGrant.id],
            key43: [groupGrant.id],
            key44: [groupGrant.id],
            key45: [groupGrant.id],
            key46: [groupGrant.id],
            key47: [groupGrant.id],
            key48: [groupGrant.id],
            key49: [groupGrant.id],
            key50: [groupGrant.id],
            key51: [groupGrant.id],
            key52: [groupGrant.id],
            key53: [groupGrant.id],
            key54: [groupGrant.id],
            key55: [groupGrant.id],
            key56: [groupGrant.id],
            key57: [groupGrant.id],
            key58: [groupGrant.id],
            key59: [groupGrant.id],
            key60: [groupGrant.id],
            key61: [groupGrant.id],
            key62: [groupGrant.id],
            key63: [groupGrant.id],
          },
        );
        expect(requirePermission(permissions, "key0", "write")).toEqual({ ok: true, data: "write" });
        expect(requirePermission(permissions, "key63", "write")).toEqual({ ok: true, data: "write" });
      });
      expect(manyStatements).toHaveLength(1);
      const before = await resolvePermissionSet(
        { accessSubject: subject },
        { one: sql`SELECT id FROM auth.access WHERE id=${groupGrant.id}::uuid` },
      );
      await sql`DELETE FROM auth.access WHERE id=${groupGrant.id}::uuid`;
      expect(requirePermission(before, "one", "write").ok).toBe(true);
      const after = await resolvePermissionSet({ accessSubject: subject }, { one: [groupGrant.id] });
      expect(requirePermission(after, "one", "read").ok).toBe(false);
    } finally {
      await meter.close();
      await sql`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(grants)}::uuid[])`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(accounts)}::uuid[])`;
      await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id = ${group.id}::uuid`;
    }
  });
});
