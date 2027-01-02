import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { testPermissions } from "../permissions.test-fixture";
import "../../../../../../scripts/fixtures/authorization-preload";
import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { loadBookRoute } from "./book-route";

const suite = suiteFor("database", "nats", "valkey");
const timestamp = "2026-10-01T08:00:00.000Z";
const identity = () => ({ id: crypto.randomUUID(), shortId: testShortId() });

/**
 * What moving to another page in Book costs (Book port review 29.11.): the statements of one switch snapshot for a
 * reader, measured on 29.11. and pinned. Access (1), the notebook, its page count and tags, then the note with its cached grant, its open comments and its people.
 * What stands under the title adds the links in both directions (a page that names no note is not asked for the notes it links to), the activity and the version from before yesterday (4). The
 * depth of the page and the size of the notebook add none. Back / Next come from the levels Book's navigation already holds in the browser:
 * reading the navigation here cost 7 more for a page two levels down, one more for every level deeper.
 * The names and kinds of the notebook's properties are one statement, however many there are. The name and the symbol of
 * the note above are one more, read by its ID while the page's text is drawn; a page at the top needs none.
 */
const BOOK_SWITCH_STATEMENTS = 14;

suite("Book's switch route", () => {
  test("a page opened in place costs a fixed number of statements, whatever its depth", async () => {
    const notebook = identity();
    const userId = crypto.randomUUID();
    const accessId = crypto.randomUUID();
    const chapter = { ...identity(), title: "Kapitel 2", parent: null as string | null };
    const others = Array.from({ length: 6 }, (_, index) => ({
      ...identity(),
      title: `Kapitel ${index + 3}`,
      parent: null as string | null,
    }));
    const section = { ...identity(), title: "Ablauf", parent: chapter.id as string | null };
    const page = { ...identity(), title: "Werkzeuge", parent: section.id as string | null };
    const notes = [chapter, ...others, section, page];
    try {
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
        VALUES (${userId}::uuid, ${`book-route-${userId}`}, 'local', 'user', 'Ada Renz')`;
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name, created_at, updated_at)
        VALUES (${notebook.id}::uuid, ${notebook.shortId}, 'Handbuch', ${timestamp}::timestamptz, ${timestamp}::timestamptz)`;
      for (const note of notes)
        await sql`INSERT INTO notebooks.notes (id, short_id, notebook_id, parent_id, title, content_md, created_at, updated_at)
          VALUES (${note.id}::uuid, ${note.shortId}, ${notebook.id}::uuid, ${note.parent}::uuid, ${note.title},
            ${`# ${note.title}\n\nWeiter in [${chapter.title}](note://${chapter.shortId}).`}, ${timestamp}::timestamptz, ${timestamp}::timestamptz)`;
      await sql`INSERT INTO auth.access (id, user_id, permission) VALUES (${accessId}::uuid, ${userId}::uuid, 'read')`;
      await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebook.id}::uuid, ${accessId}::uuid)`;
      const params = {
        notebookId: notebook.id,
        notebookShortId: notebook.shortId,
        requestId: "book-switch",
        userId,
        locale: "de",
        origin: "http://cloud.test",
        href: `http://cloud.test/app/notebooks/${notebook.shortId}/notes/${page.shortId}`,
      };
      // one warm load first, as a reader's first page does
      expect((await loadBookRoute({ ...params, permissions: testPermissions(userId) })).kind).toBe("ok");
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          const result = await loadBookRoute({ ...params, permissions: testPermissions(userId) });
          expect(result.kind === "ok" && result.snapshot.title).toBe("Werkzeuge");
        });
        // on a change the list itself shows what the route now sends
        expect(statements.length === BOOK_SWITCH_STATEMENTS ? [] : statements).toEqual([]);
      } finally {
        await meter.close();
      }
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebook.id}::uuid`;
      await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  }, 30_000);
});
