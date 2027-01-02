import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { newShortId } from "./lib/short-id";
import { backfillClaimAssignees, migrateAssigneePrincipals } from "./migrate";
import { setAssignees, update } from "./service/items";
import { read } from "./service/task-work";

const suite = databaseSuite();
const CLAIMED_AT = "2026-10-01T09:00:00.000Z";

suite("Spaces assignee migration", () => {
  test("converges old user-only tables without changing rows and is a no-op on a second start", async () => {
    const schema = `assignee_migration_${crypto.randomUUID().replaceAll("-", "")}`;
    const userIds = [crypto.randomUUID(), crypto.randomUUID()];
    const accountId = crypto.randomUUID();
    const ownerIds = [crypto.randomUUID(), crypto.randomUUID()];
    try {
      for (const userId of userIds) {
        await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
          VALUES (${userId}::uuid, ${`assignee-migration-${userId}`}, 'local', 'user', 'Existing assignee')`;
      }
      await sql`INSERT INTO auth.service_accounts (id, name, kind) VALUES (${accountId}::uuid, ${`Migration agent ${accountId}`}, 'agent')`;
      await sql.unsafe(`CREATE SCHEMA ${schema}`).simple();
      await sql.unsafe(`CREATE TABLE ${schema}.owners (id UUID PRIMARY KEY)`).simple();
      for (const id of ownerIds) await sql.unsafe(`INSERT INTO ${schema}.owners VALUES ($1::uuid)`, [id]);

      // Running the full app migration against shared tables would disrupt parallel suites. These isolated tables
      // reproduce the old shape and run the exact convergence helper called by migrate(), including both FKs.
      for (const table of ["item_assignees", "item_template_assignees"] as const) {
        const ownerColumn = table === "item_assignees" ? "item_id" : "template_id";
        const relation = `${schema}.${table}`;
        await sql
          .unsafe(`CREATE TABLE ${relation} (
          ${ownerColumn} UUID NOT NULL REFERENCES ${schema}.owners(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
          PRIMARY KEY (${ownerColumn}, user_id)
        )`)
          .simple();
        for (const userId of userIds) {
          for (const ownerId of ownerIds) {
            await sql.unsafe(`INSERT INTO ${relation} VALUES ($1::uuid, $2::uuid)`, [ownerId, userId]);
          }
        }
        const originalRows = await sql.unsafe(`SELECT ${ownerColumn}, user_id, xmin::text, ctid::text FROM ${relation}
          ORDER BY ${ownerColumn}, user_id`);
        await migrateAssigneePrincipals({ table, schema });
        expect(
          await sql.unsafe(`SELECT ${ownerColumn}, user_id, xmin::text, ctid::text FROM ${relation}
            ORDER BY ${ownerColumn}, user_id`),
        ).toEqual(originalRows);
        const constraints = () => sql<{ oid: number; conname: string; contype: string; definition: string }[]>`
          SELECT oid, conname, contype, pg_get_constraintdef(oid) AS definition
          FROM pg_constraint WHERE conrelid = ${relation}::regclass ORDER BY conname
        `;
        const firstConstraints = await constraints();
        expect(firstConstraints.filter((row) => row.contype === "p")).toEqual([]);
        expect(
          firstConstraints
            .filter((row) => row.contype === "u")
            .map((row) => row.conname)
            .sort(),
        ).toEqual([`${table}_user_key`, `${table}_service_account_key`].sort());
        expect(firstConstraints.find((row) => row.conname === `${table}_principal_check`)?.definition).toContain("num_nonnulls");
        expect(firstConstraints.filter((row) => row.contype === "f")).toHaveLength(3);
        expect(firstConstraints.filter((row) => row.contype === "f").every((row) => row.definition.includes("ON DELETE CASCADE"))).toBe(
          true,
        );
        const indexes = () => sql<{ indexname: string; indexdef: string }[]>`
          SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = ${schema} AND tablename = ${table} ORDER BY indexname
        `;
        const firstIndexes = await indexes();
        expect(firstIndexes.some((index) => index.indexname === `idx_${table}_service_account`)).toBe(true);
        await migrateAssigneePrincipals({ table, schema });
        expect(await constraints()).toEqual(firstConstraints);
        expect(await indexes()).toEqual(firstIndexes);
        expect(
          await sql.unsafe(`SELECT ${ownerColumn}, user_id, xmin::text, ctid::text FROM ${relation}
            ORDER BY ${ownerColumn}, user_id`),
        ).toEqual(originalRows);

        await sql.unsafe(`INSERT INTO ${relation} (${ownerColumn}, service_account_id) VALUES ($1::uuid, $2::uuid)`, [
          ownerIds[0]!,
          accountId,
        ]);
        // Bun runs a query when it is awaited; awaiting it inside the callback makes the rejection observable.
        const rejects = (query: string, params: string[]) =>
          expect(
            (async () => {
              await sql.unsafe(query, params);
            })(),
          ).rejects.toThrow();
        await rejects(`INSERT INTO ${relation} (${ownerColumn}, service_account_id) VALUES ($1::uuid, $2::uuid)`, [
          ownerIds[0]!,
          accountId,
        ]);
        await rejects(`INSERT INTO ${relation} (${ownerColumn}, user_id) VALUES ($1::uuid, $2::uuid)`, [ownerIds[0]!, userIds[0]!]);
        await rejects(`INSERT INTO ${relation} (${ownerColumn}) VALUES ($1::uuid)`, [ownerIds[0]!]);
        await rejects(`INSERT INTO ${relation} (${ownerColumn}, user_id, service_account_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`, [
          ownerIds[0]!,
          userIds[0]!,
          accountId,
        ]);
      }
      for (const id of userIds) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
      for (const table of ["item_assignees", "item_template_assignees"]) {
        expect(await sql.unsafe<Record<string, unknown>[]>(`SELECT * FROM ${schema}.${table}`)).toEqual([]);
      }
    } finally {
      await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).simple();
      for (const id of userIds) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
    }
  });

  /** A Space with `count` open tasks, and everything that the test needs around them. */
  const board = async (count: number) => {
    const spaceId = crypto.randomUUID();
    const personId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
      VALUES (${personId}::uuid, ${`assignee-backfill-${personId}`}, 'local', 'user', 'Person with programs')`;
    await sql`INSERT INTO spaces.spaces (id, short_id, name) VALUES (${spaceId}::uuid, ${newShortId()}, 'Assignee backfill')`;
    const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name)
      VALUES (${newShortId()}, ${spaceId}::uuid, 'Open') RETURNING id`;
    const items = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title)
      SELECT short_id, ${spaceId}::uuid, ${column!.id}::uuid, 'Claimed before'
      FROM jsonb_array_elements_text(${Array.from({ length: count }, newShortId)}::jsonb) AS listed(short_id) RETURNING id`;
    const accounts: string[] = [];
    return {
      spaceId,
      personId,
      items: items.map((item) => item.id),
      account: async (values: { status?: "active" | "disabled"; agent?: true; ownerId?: string } = {}) => {
        const id = crypto.randomUUID();
        accounts.push(id);
        await sql`INSERT INTO auth.service_accounts (id, name, kind, status, delegated_user_id)
          VALUES (${id}::uuid, ${`Backfill ${id}`}, ${values.agent ? "agent" : "user_delegated"}, ${values.status ?? "active"},
            ${values.agent ? null : (values.ownerId ?? personId)}::uuid)`;
        return id;
      },
      claim: async (itemId: string, accountId: string) => {
        const claim = { id: crypto.randomUUID(), actor: { kind: "service_account", id: accountId }, claimedAt: CLAIMED_AT };
        await sql`INSERT INTO spaces.task_work (item_id, claim) VALUES (${itemId}::uuid, ${claim}::jsonb)`;
        return claim.id;
      },
      /** For each task, in order, who is assigned: `person`, or the ID of the account. */
      assigned: async () => {
        const rows = await sql<{ item_id: string; user_id: string | null; service_account_id: string | null }[]>`
          SELECT ia.item_id, ia.user_id, ia.service_account_id FROM spaces.item_assignees ia
          JOIN spaces.items i ON i.id = ia.item_id WHERE i.space_id = ${spaceId}::uuid`;
        return items.map(({ id }) =>
          rows
            .filter((row) => row.item_id === id)
            .map((row) => (row.user_id === personId ? "person" : (row.service_account_id ?? row.user_id))),
        );
      },
      drop: async () => {
        await sql`DELETE FROM events.outbox WHERE app_id = 'spaces' AND ordering_key = ${spaceId}`;
        await sql`DELETE FROM spaces.spaces WHERE id = ${spaceId}::uuid`;
        for (const id of accounts) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
        await sql`DELETE FROM auth.users WHERE id = ${personId}::uuid`;
      },
    };
  };

  test("a start assigns whoever holds a claim: an account for itself, and the person for a program with all their rights", async () => {
    const f = await board(8);
    try {
      const agent = await f.account({ agent: true });
      const program = await f.account();
      const disabled = await f.account({ status: "disabled" });
      const deleted = await f.account();
      const [ofAgent, ofProgram, ofDisabled, ofDeleted, ofNobody, malformed, completed, assigned] = f.items as [string, ...string[]];
      await f.claim(ofAgent, agent);
      await f.claim(ofProgram!, program);
      await f.claim(ofDisabled!, disabled);
      await f.claim(ofDeleted!, deleted);
      await f.claim(ofNobody!, crypto.randomUUID());
      await f.claim(malformed!, "not-a-uuid");
      await f.claim(completed!, program);
      await f.claim(assigned!, program);
      await sql`DELETE FROM auth.service_accounts WHERE id = ${deleted}::uuid`;
      await sql`UPDATE spaces.items SET completed_at = ${CLAIMED_AT}::timestamptz WHERE id = ${completed!}::uuid`;
      await sql`INSERT INTO spaces.item_assignees (item_id, user_id) VALUES (${assigned!}::uuid, ${f.personId}::uuid)`;
      const effects = async () => {
        const [row] = await sql<{ events: number; entries: number }[]>`SELECT
          (SELECT count(*)::int FROM events.outbox WHERE app_id = 'spaces' AND ordering_key = ${f.spaceId}) AS events,
          (SELECT count(*)::int FROM spaces.activity_events WHERE space_id = ${f.spaceId}::uuid) AS entries`;
        return row;
      };
      const before = await effects();
      // Two starts at once add one row, and a later start adds nothing.
      await Promise.all([backfillClaimAssignees(), backfillClaimAssignees()]);
      const expected = [[agent], ["person"], ["person"], [], [], [], [], ["person"]];
      expect(await f.assigned()).toEqual(expected);
      expect(await backfillClaimAssignees()).toBe(0);
      expect(await f.assigned()).toEqual(expected);
      expect(await effects()).toEqual(before);
    } finally {
      await f.drop();
    }
  });

  test("whoever takes the person off a task that their program holds ends the claim, and no start brings them back", async () => {
    const f = await board(2);
    try {
      const program = await f.account();
      const actor = { kind: "user" as const, id: crypto.randomUUID() };
      const claims = [await f.claim(f.items[0]!, program), await f.claim(f.items[1]!, program)];
      await backfillClaimAssignees();
      expect(await f.assigned()).toEqual([["person"], ["person"]]);
      // Without the claim it saw, a change of the assignees does not end the claim of somebody else.
      expect(await setAssignees({ id: f.items[0]!, userIds: [], actor })).toMatchObject({ ok: false, status: 409 });
      expect(await setAssignees({ id: f.items[0]!, userIds: [], actor, claimId: claims[0]!, force: true })).toMatchObject({ ok: true });
      expect(
        await update({ id: f.items[1]!, data: { removeAssigneeIds: [f.personId], claimId: claims[1]!, force: true }, actor }),
      ).toMatchObject({ ok: true });
      for (const itemId of f.items) expect((await read(itemId)).claim).toBeNull();
      await backfillClaimAssignees();
      expect(await f.assigned()).toEqual([[], []]);
    } finally {
      await f.drop();
    }
  });
});
