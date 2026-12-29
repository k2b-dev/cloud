import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";

const database = testInfra.database ? await useMigratedDatabase("notebooks_reads") : undefined;
const { otherPeoplesEntries } = await import("../../../../../../scripts/fixtures/access-plans");
const { list: listActivity } = await import("./activity");
const { listBacklinks, listNoteRelations } = await import("./links");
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
    await sql`INSERT INTO notebooks.activity_events (notebook_id, note_id, actor_kind, action, created_at, last_occurred_at)
      SELECT notebook_id, id, 'system', 'note.created', '2026-12-01T09:00:00Z', '2026-12-01T09:00:00Z' FROM notebooks.notes CROSS JOIN generate_series(1, 3)`;
    // Every other note links to one of them.
    const [target] = await sql<
      { id: string }[]
    >`SELECT id FROM notebooks.notes WHERE notebook_id = ${notebooks[7]!.id}::uuid ORDER BY id LIMIT 1`;
    await sql`INSERT INTO notebooks.note_links (source_note_id, target_note_id)
      SELECT id, ${target!.id}::uuid FROM notebooks.notes WHERE id <> ${target!.id}::uuid`;
    await sql`ANALYZE notebooks.notebooks, notebooks.notes, notebooks.activity_events, notebooks.note_links`;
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
      const own = { userId: person!.id, noteId: target!.id };
      expect(await others.wholeReads(() => listActivity({ userId: person!.id }))).toEqual([]);
      expect(await others.wholeReads(() => listBacklinks({ ...own, limit: 20 }))).toEqual([]);
      const relations = () => listNoteRelations({ ...own, direction: "all", pagination: { limit: 20, offset: 0 } });
      expect(await others.wholeReads(relations)).toEqual([]);
      expect((await listBacklinks({ ...own, limit: 20 })).total).toBe(9);
      expect(await relations()).toHaveLength(9);
      expect((await search()).total).toBe(10);
      expect((await page()).items.map((notebook) => notebook.id)).toEqual([notebooks[7]!.id]);
    } finally {
      await others.close();
    }
  });
});
