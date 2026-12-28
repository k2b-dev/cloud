import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";

const database = testInfra.database ? await useMigratedDatabase("notebooks_reads") : undefined;
const { otherPeoplesEntries } = await import("../../../../../../scripts/fixtures/access-plans");
const { listWithPermission } = await import("./notebooks");
const { searchAcross } = await import("./search");
setDefaultTimeout(60_000);
afterAll(() => database?.drop());

databaseSuite()("What the lists of Notebooks read", () => {
  test("only the entries that lead to the reader, however many other people have", async () => {
    const [person] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile) VALUES (${crypto.randomUUID()}, 'local', 'user') RETURNING id`;
    const notebooks = await sql<{ id: string }[]>`
      INSERT INTO notebooks.notebooks (short_id, name) SELECT lpad(to_hex(n), 6, '0'), 'Notebook ' || n FROM generate_series(1, 1000) n RETURNING id`;
    await sql`INSERT INTO notebooks.notes (notebook_id, short_id, title, content_md)
      SELECT id, lpad(to_hex(row_number() OVER ()), 6, '0'), 'Note ' || n, 'Fern' FROM notebooks.notebooks CROSS JOIN generate_series(1, 10) n`;
    await sql`ANALYZE notebooks.notebooks, notebooks.notes`;
    const [entry] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${person!.id}::uuid, 'read') RETURNING id`;
    await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebooks[7]!.id}::uuid, ${entry!.id}::uuid)`;

    const page = () => listWithPermission({ userId: person!.id, pagination: { limit: 50, offset: 0 } });
    const search = () => searchAcross({ userId: person!.id, filters: { query: "Note" }, pagination: { page: 1, perPage: 20, offset: 0 } });
    const others = await otherPeoplesEntries();
    try {
      await others.share({ table: "notebooks.notebook_access", column: "notebook_id", ids: notebooks.map((notebook) => notebook.id) });
      expect(await others.wholeReads(page)).toEqual([]);
      expect(await others.wholeReads(() => listWithPermission({ userId: person!.id }))).toEqual([]);
      expect(await others.wholeReads(search)).toEqual([]);
      expect((await search()).total).toBe(10);
      expect((await page()).items.map((notebook) => notebook.id)).toEqual([notebooks[7]!.id]);
    } finally {
      await others.close();
    }
  });
});
