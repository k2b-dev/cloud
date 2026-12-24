import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../scripts/fixtures/authorization-preload";
import { getLatestVersionBefore } from "./notes";

const suite = suiteFor("database", "nats", "valkey");
const identity = () => ({ id: crypto.randomUUID(), shortId: testShortId() });

// Details v2, direction B: a heading carries a dot when its section changed since yesterday. The panel reads the text
// of the newest version older than a day once when it opens and compares in the browser; the times here are fixed.
suite("a note's text from before a time", () => {
  test("is the newest version before it, read in one statement; a note without one that old has none", async () => {
    const notebook = identity();
    const note = identity();
    const versions = [
      { at: "2026-10-14T08:00:00.000Z", text: "# Wareneingang\n\n## Ablauf\n\nAlt" },
      { at: "2026-10-15T07:00:00.000Z", text: "# Wareneingang\n\n## Ablauf\n\nGestern" },
      { at: "2026-10-15T20:00:00.000Z", text: "# Wareneingang\n\n## Ablauf\n\nHeute" },
    ];
    try {
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebook.id}::uuid, ${notebook.shortId}, 'Lager')`;
      await sql`INSERT INTO notebooks.notes (id, short_id, notebook_id, title, content_md)
        VALUES (${note.id}::uuid, ${note.shortId}, ${notebook.id}::uuid, 'Wareneingang', ${versions[2]!.text})`;
      for (const version of versions)
        await sql`INSERT INTO notebooks.note_versions (note_id, yjs_snapshot, content_md, created_at)
          VALUES (${note.id}::uuid, '\\x00'::bytea, ${version.text}, ${version.at}::timestamptz)`;

      const meter = await meterSql();
      try {
        let found!: Awaited<ReturnType<typeof getLatestVersionBefore>>;
        // a day before 2026-10-16T08:00
        const statements = await meter.during(async () => {
          found = await getLatestVersionBefore({ noteId: note.id, before: new Date("2026-10-15T08:00:00.000Z") });
        });
        expect(statements).toHaveLength(1);
        expect(found).toEqual({ createdAt: "2026-10-15T07:00:00.000Z", contentMd: versions[1]!.text });
      } finally {
        await meter.close();
      }
      // before the first version there is nothing to compare with
      expect(await getLatestVersionBefore({ noteId: note.id, before: new Date("2026-10-14T08:00:00.000Z") })).toBeNull();
      expect(await getLatestVersionBefore({ noteId: crypto.randomUUID(), before: new Date("2026-10-16T08:00:00.000Z") })).toBeNull();
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebook.id}::uuid`;
    }
  });
});
