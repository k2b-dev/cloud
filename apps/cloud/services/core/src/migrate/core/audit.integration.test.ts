import { afterAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { audit } from "@k2b/cloud/services";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { migrate } from "./audit";

if (testInfra.database) {
  const database = await useMigratedDatabase("audit_columns");
  afterAll(() => database.drop());
}

/** The table and, where TimescaleDB runs, every chunk of it: name and file. A rewritten table gets a new file. */
const files = async () =>
  (
    await sql<{ name: string; file: string }[]>`
      SELECT c.oid::regclass::text AS name, pg_relation_filenode(c.oid)::text AS file FROM pg_class c
      WHERE c.oid = 'audit.events'::regclass OR c.oid IN (SELECT inhrelid FROM pg_inherits WHERE inhparent = 'audit.events'::regclass)
      ORDER BY 1`
  ).map((row) => ({ ...row }));
/** `xmin` changes when anything writes a row, also with the same values. */
const rows = async () =>
  (
    await sql<{ written: string; row: string }[]>`
      SELECT xmin::text AS written, (to_jsonb(event) - 'actor_account_kind' - 'actor_account_id')::text AS row
      FROM audit.events event ORDER BY id`
  ).map((row) => ({ ...row }));

databaseSuite()("the columns for the acting account", () => {
  test("a table from before keeps its files and its rows, and its entries read as before", async () => {
    // The table as the release before leaves it, with entries of several months.
    await sql`ALTER TABLE audit.events DROP COLUMN actor_account_kind, DROP COLUMN actor_account_id`.simple();
    await sql`INSERT INTO audit.events(created_at, action, outcome, actor_user_id, actor_uid, actor_provider, actor_roles, metadata)
      SELECT '2026-03-01T08:00:00Z'::timestamptz + n * interval '9 days', 'test.audit.before', 'allowed',
        '10000000-0000-4000-8000-000000000001'::uuid, 'anna', 'local', '{user}', jsonb_build_object('n', n)
      FROM generate_series(1, 30) n`;
    const before = { files: await files(), rows: await rows() };
    const [extension] = await sql<{ installed: boolean }[]>`
      SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname = 'timescaledb') AS installed`;
    if (extension?.installed) expect(before.files.length).toBeGreaterThan(5);

    await migrate();
    expect({ files: await files(), rows: await rows() }).toEqual(before);

    const { items } = await audit.list({ filter: { action: "test.audit.before" }, pagination: { page: 1, perPage: 1 } });
    expect(items).toEqual([
      {
        id: items[0]!.id,
        createdAt: "2026-11-26T08:00:00.000Z",
        action: "test.audit.before",
        outcome: "allowed",
        actor: { userId: "10000000-0000-4000-8000-000000000001", uid: "anna", provider: "local", roles: ["user"] },
        target: { type: null, id: null, label: null, provider: null },
        reason: null,
        errorCode: null,
        errorMessage: null,
        requestId: null,
        metadata: { n: 30 },
      },
    ]);
    // A second start changes nothing, and new entries still find a place.
    await migrate();
    expect((await files()).map(({ file }) => file)).toEqual(before.files.map(({ file }) => file));
    await audit.record({ action: "test.audit.after", outcome: "allowed" });
    expect((await audit.list({ filter: { action: "test.audit.after" } })).items).toHaveLength(1);
  });
});
