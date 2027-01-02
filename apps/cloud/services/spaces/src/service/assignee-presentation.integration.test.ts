import { afterAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { ServiceAccountOwnerWord } from "@k2b/cloud/contracts";
import { toPgUuidArray } from "@k2b/cloud/services";
import { ACCESS_BASIS_ROWS_SETTING } from "@k2b/cloud/services/access-basis";
import { giveOldCodeAccountName, insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import type { StoredSort } from "../../../../../../scripts/fixtures/service-account-facts";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { listSpaceAccess } from "./access";
import * as templates from "./item-templates";
import * as items from "./items";

if (testInfra.database) {
  const database = await useMigratedDatabase("spaces_assignee");
  afterAll(() => database.drop());
}

const suite = databaseSuite();

suite("Space assignee presentation", () => {
  test("exact selected IDs keep both machine kinds beyond the first page, through items and templates, without widening visibility", async () => {
    const suffix = crypto.randomUUID();
    const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name)
      VALUES (${newShortId()}, 'Assignee presentation') RETURNING id`;
    const users = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      SELECT ${suffix} || '-' || n, 'local', 'user', 'Aardvark ' || n FROM generate_series(1, 101) n RETURNING id`;
    const accounts = await sql<{ id: string; kind: "standalone" | "agent"; name: string }[]>`INSERT INTO auth.service_accounts (name, kind)
      VALUES (${`Zebra service ${suffix}`}, 'standalone'), (${`Zebra agent ${suffix}`}, 'agent'), (${`Outside ${suffix}`}, 'agent') RETURNING id, kind, name`;
    const eligible = accounts.slice(0, 2);
    const grants = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
      SELECT id, 'write' FROM unnest(${toPgUuidArray(users.map((user) => user.id))}::uuid[]) id RETURNING id`;
    grants.push(
      ...(await sql<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
      SELECT id, 'write' FROM unnest(${toPgUuidArray(eligible.map((account) => account.id))}::uuid[]) id RETURNING id`),
    );
    await sql`INSERT INTO spaces.space_access (space_id, access_id)
      SELECT ${space!.id}::uuid, id FROM unnest(${toPgUuidArray(grants.map((grant) => grant.id))}::uuid[]) id`;
    try {
      const firstPage = await items.listAssignableUsers({ spaceId: space!.id, limit: 100 });
      expect(firstPage).toHaveLength(100);
      expect(firstPage.some((entry) => entry.kind === "service_account")).toBe(false);
      const exact = await items.listAssignableUsers({ spaceId: space!.id, ids: accounts.map((account) => account.id), limit: 100 });
      expect(exact).toHaveLength(2);
      for (const account of eligible)
        expect(exact).toContainEqual(
          expect.objectContaining({
            id: account.id,
            kind: "service_account",
            serviceAccountOwner: "organization",
            serviceAccountKind: account.kind,
            displayName: account.name,
          }),
        );
      expect(exact.some((entry) => entry.id === accounts[2]!.id)).toBe(false);
      expect(await items.listAssignableUsers({ spaceId: space!.id, ids: [], limit: 100 })).toEqual([]);
      const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name, rank)
        VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024) RETURNING id`;
      const [item] = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title)
        VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Assigned work') RETURNING id`;
      const [template] = await sql<{ id: string }[]>`INSERT INTO spaces.item_templates (short_id, space_id, kind, name)
        VALUES (${newShortId()}, ${space!.id}::uuid, 'task', 'Assigned default') RETURNING id`;
      for (const account of eligible) {
        await sql`INSERT INTO spaces.item_assignees (item_id, service_account_id) VALUES (${item!.id}::uuid, ${account.id}::uuid)`;
        await sql`INSERT INTO spaces.item_template_assignees (template_id, service_account_id) VALUES (${template!.id}::uuid, ${account.id}::uuid)`;
      }
      const detail = await items.get({ id: item!.id });
      const list = await items.list({ spaceId: space!.id });
      const defaults = await templates.get({ id: template!.id });
      for (const assignees of [detail?.assignees, list[0]?.assignees, defaults?.assignees]) {
        expect(assignees).toHaveLength(2);
        for (const account of eligible)
          expect(assignees).toContainEqual(
            expect.objectContaining({
              id: account.id,
              kind: "service_account",
              serviceAccountOwner: "organization",
              serviceAccountKind: account.kind,
              displayName: account.name,
            }),
          );
      }
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}::uuid`;
      await sql`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(grants.map((grant) => grant.id))}::uuid[])`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(accounts.map((account) => account.id))}::uuid[])`;
      await sql`DELETE FROM auth.users WHERE id = ANY(${toPgUuidArray(users.map((user) => user.id))}::uuid[])`;
    }
  });

  test("only accounts of the organization and of the Space are offered, and every answer says whose an assigned one is", async () => {
    const [anna] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`assignee-${crypto.randomUUID()}`}, 'local', 'user', 'Anna Muster') RETURNING id`;
    const [shortId, elsewhere] = [newShortId(), newShortId()];
    const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name) VALUES (${shortId}, 'Garden') RETURNING id`;
    const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name, rank)
      VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024) RETURNING id`;
    const [item] = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title)
      VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Water the beds') RETURNING id`;
    const account = async (kind: string, facts: { person?: string; type?: string; id?: string } = {}) => {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts
          (name, kind, delegated_user_id, app_id, resource_type, resource_id)
        VALUES (${`Account ${crypto.randomUUID()}`}, ${kind}, ${facts.person ?? null}::uuid, ${facts.type ? "spaces" : null},
          ${facts.type ?? null}, ${facts.id ?? null}) RETURNING id`;
      return row!.id;
    };
    const ownOfAnna = async () => {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, owned_by_user_id, account_access)
        VALUES ('Own', ${anna!.id}::uuid, 'own') RETURNING id`;
      return row!.id;
    };
    const code = async (options: { gone?: boolean; withoutOwner?: boolean } = {}) => {
      const { id } = await insertCodeAccount(`spaces.space:${options.gone ? shortId : elsewhere}${options.withoutOwner ? "-old" : ""}`);
      if (options.withoutOwner) await giveOldCodeAccountName(id);
      // What is left when the Code is deleted.
      if (options.gone)
        await sql.begin(async (tx) => {
          await tx`SET LOCAL session_replication_role = replica`;
          await tx`UPDATE auth.service_accounts SET managed_by_app = NULL, managed_for_type = NULL, managed_for_id = NULL
            WHERE id = ${id}::uuid`;
        });
      return id;
    };
    const sorts: { sort: string; id: string; offered: boolean; owner: ServiceAccountOwnerWord; kind?: StoredSort }[] = [
      { sort: "standalone", id: await account("standalone"), offered: true, owner: "organization", kind: "standalone" },
      { sort: "agent", id: await account("agent"), offered: true, owner: "organization", kind: "agent" },
      {
        sort: "of the Space",
        id: await account("resource_bound", { type: "space", id: shortId }),
        offered: true,
        owner: "object",
        kind: "resource_bound",
      },
      {
        sort: "of another Space",
        id: await account("resource_bound", { type: "space", id: elsewhere }),
        offered: false,
        owner: "object",
        kind: "resource_bound",
      },
      {
        sort: "an app signs in with it",
        id: await account("resource_bound", { type: "cloud.app", id: "spaces" }),
        offered: false,
        owner: "object",
        kind: "resource_bound",
      },
      {
        sort: "with all rights of a person",
        id: await account("user_delegated", { person: anna!.id }),
        offered: false,
        owner: "person",
        kind: "user_delegated",
      },
      // No older kind describes it.
      { sort: "of a person, with rights of its own", id: await ownOfAnna(), offered: false, owner: "person" },
      { sort: "of a Code", id: await code(), offered: false, owner: "code", kind: "code" },
      { sort: "of a Code of the Space that is gone", id: await code({ gone: true }), offered: false, owner: "code", kind: "code" },
      {
        sort: "of a Code that is gone, without an owner",
        id: await code({ gone: true, withoutOwner: true }),
        offered: false,
        owner: "code",
        kind: "code",
      },
    ];
    // Anna manages the Space, and only through that can her own account get access to it.
    const [ofAnna] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
      VALUES (${anna!.id}::uuid, 'admin') RETURNING id`;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${ofAnna!.id}::uuid)`;
    for (const { id, kind } of sorts) {
      const [grant] = await sql.begin(async (tx) => {
        await tx`SELECT set_config(${ACCESS_BASIS_ROWS_SETTING}, ${toPgUuidArray([ofAnna!.id])}, true)`;
        return tx<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission, basis_id)
          VALUES (${id}::uuid, 'read', ${kind ? null : ofAnna!.id}::uuid) RETURNING id`;
      });
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${grant!.id}::uuid)`;
      await sql`INSERT INTO spaces.item_assignees (item_id, service_account_id) VALUES (${item!.id}::uuid, ${id}::uuid)`;
    }
    const offered = await items.listAssignableUsers({ spaceId: space!.id, limit: 100 });
    const assigned = (await items.get({ id: item!.id }))?.assignees;
    const shown = (await items.list({ spaceId: space!.id }))[0]?.assignees;
    const entries = await listSpaceAccess(space!.id);
    for (const { sort, id, owner, kind, ...row } of sorts) {
      const found = offered.find((entry) => entry.id === id);
      expect({ sort, offered: found !== undefined }).toEqual({ sort, offered: row.offered });
      const inAccess = entries.find(({ principal }) => principal.type === "service_account" && principal.serviceAccountId === id);
      for (const entry of [
        ...(found ? [found] : []),
        assigned?.find((one) => one.id === id),
        shown?.find((one) => one.id === id),
        inAccess,
      ])
        expect({ sort, owner: entry?.serviceAccountOwner, kind: entry?.serviceAccountKind }).toEqual({ sort, owner, kind });
    }
  });
});
