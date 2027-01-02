import { afterAll, beforeAll, expect, test } from "bun:test";
import { settleBackgroundIndexBuilds } from "@k2b/cloud/services/concurrent-index";
import { SQL } from "bun";
import { databaseSuite, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "./migrate";

const suite = databaseSuite();

suite("the update that makes a template a note", () => {
  let db: SQL;
  let disposable: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    disposable = await useMigratedDatabase("notebooks_templates");
    db = new SQL(disposable.url);
  }, 60_000);
  afterAll(async () => {
    await db?.close();
    await disposable?.drop();
  });

  test("adds two columns with their indexes and rewrites no note and no template from before", async () => {
    await migrate();
    // The tables as they were before; the indexes go with their columns.
    await db`ALTER TABLE notebooks.notes DROP COLUMN is_template, DROP COLUMN template_target_id`.simple();
    const [notebook] = await db<{ id: string }[]>`INSERT INTO notebooks.notebooks (short_id, name) VALUES ('book01', 'Trips') RETURNING id`;
    await db`INSERT INTO notebooks.notes (short_id, notebook_id, title, content_md, position)
      SELECT 'note0' || i, ${notebook!.id}::uuid, 'Note ' || i, '# Note ' || i, i FROM generate_series(1, 3) i`;
    await db`INSERT INTO notebooks.page_templates (short_id, notebook_id, name, content_md)
      VALUES ('templ1', ${notebook!.id}::uuid, 'Meeting', '# Meeting {{date}}'), ('templ2', ${notebook!.id}::uuid, 'Report', 'By {{author}}')`;
    // xmin names the transaction that wrote a row last.
    const state = async () => ({
      notes: [
        ...(await db`SELECT to_jsonb(n) - 'is_template' - 'template_target_id' AS row, n.xmin::text AS written FROM notebooks.notes n ORDER BY id`),
      ],
      templates: [...(await db`SELECT to_jsonb(p) AS row, p.xmin::text AS written FROM notebooks.page_templates p ORDER BY id`)],
    });
    const before = await state();
    expect([before.notes.length, before.templates.length]).toEqual([3, 2]);

    for (const _ of ["the update", "the next start"]) {
      await migrate();
      expect(await settleBackgroundIndexBuilds()).toBeTrue();
      expect(await state()).toEqual(before);
    }
    expect([...(await db`SELECT DISTINCT is_template, template_target_id FROM notebooks.notes`)]).toEqual([
      { is_template: false, template_target_id: null },
    ]);
    const indexes = await db<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
      WHERE c.relnamespace = 'notebooks'::regnamespace AND c.relname LIKE 'idx_notes_template%' AND i.indisvalid ORDER BY 1`;
    expect(indexes.map((index) => index.relname)).toEqual(["idx_notes_template", "idx_notes_template_target"]);
  }, 60_000);
});
