import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { toPgTextArray } from "@k2b/cloud/services";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../scripts/fixtures/authorization-preload";
import { editorPage, shownIn } from "../lib/drawn.fixture";
import { randomNote } from "../lib/random-note.fixture";
import { listBacklinks } from "./links";
import { reindexNoteRefs } from "./note-refs";

const suite = suiteFor("database", "nats", "valkey");

suite("Linked by", () => {
  test("a saved note is listed at exactly the notes its text draws a link to", async () => {
    const notebook = crypto.randomUUID();
    const fresh = new Map<string, string>();
    const idFor = (name: string) => fresh.get(name) ?? fresh.set(name, testShortId()).get(name)!;
    const texts = Array.from({ length: 40 }, (_, index) => randomNote(index + 1).replace(/N\d{5}/g, (name) => idFor(`${index} ${name}`)));
    // The two cells with one backtick each once took the links of the row out of "Linked by".
    const table = `| Who\`s | Where | What\`s |\n| --- | --- | --- |\n| Ada\`s | [Plan](note://${idFor("table")}) | Ben\`s |`;
    // A link that names its address by a word keeps its entry, also in a cell.
    const named = `| Who |\n| --- |\n| [the plan][p] |\n\n[p]: note://${idFor("named")}`;
    const add = async (shortId: string, contentMd: string) => {
      const id = crypto.randomUUID();
      await sql`INSERT INTO notebooks.notes (id, short_id, notebook_id, title, content_md)
        VALUES (${id}::uuid, ${shortId}, ${notebook}::uuid, ${shortId}, ${contentMd})`;
      return id;
    };
    try {
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebook}::uuid, ${testShortId()}, 'Linked by')`;
      const targets = new Map<string, string>();
      for (const shortId of fresh.values()) targets.set(shortId, await add(shortId, "# Target"));
      for (const text of [...texts, table, named]) {
        const noteId = await add(testShortId(), text);
        await reindexNoteRefs({ noteId, notebookId: notebook, contentMd: text });
        const stored = await sql<{ short_id: string }[]>`
          SELECT target.short_id FROM notebooks.note_links link
          JOIN notebooks.notes target ON target.id = link.target_note_id
          WHERE link.source_note_id = ${noteId}::uuid AND target.short_id = ANY(${toPgTextArray([...fresh.values()])}::text[])`;
        const { links } = await shownIn(editorPage(text));
        expect([text, stored.map((row) => row.short_id).toSorted()]).toEqual([text, links.toSorted()]);
      }
      const linked = await listBacklinks({ noteId: targets.get(fresh.get("table")!)!, userId: null, bypassAccess: true, limit: 10 });
      expect(linked.items.map(({ sentence }) => sentence)).toEqual(["Ada`s Plan Ben`s"]);
      const byWord = await listBacklinks({ noteId: targets.get(fresh.get("named")!)!, userId: null, bypassAccess: true, limit: 10 });
      expect(byWord.items.map(({ sentence }) => sentence)).toEqual([null]);
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebook}::uuid`;
    }
  }, 60_000);
});
