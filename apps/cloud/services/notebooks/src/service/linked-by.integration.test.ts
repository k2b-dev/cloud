import { expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { toPgTextArray } from "@k2b/cloud/services";
import * as editor from "@k2b/editor/markdown/static";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../scripts/fixtures/authorization-preload";
import { editorPage, shownIn } from "../lib/drawn.fixture";
import { drawnInEditor, partsOf } from "../lib/drawn-parts";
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
        const { links } = await shownIn(editorPage(text), partsOf(drawnInEditor(text)));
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

  test("a hundred notes that name the note many times are read one by one, and the server answers others in between", async () => {
    const notebook = crypto.randomUUID();
    const target = { id: crypto.randomUUID(), shortId: testShortId() };
    const address = `note://${target.shortId}`;
    const named = Array.from({ length: 60 }, (_, index) => `${address} Words of day ${index}. ${"More words. ".repeat(20)}`);
    const real = `The real [Price list](${address}) here`;
    const texts = [
      `- Log\n${named.map((words) => `  - ${words}\n`).join("")}  - ${real}`,
      `${named.map((words) => `> ${words}\n>\n`).join("")}> ${real}`,
    ];
    // How many signs are drawn in one go, before the server comes to anything else.
    const drawn = new Map<number, number>();
    let turn = 0;
    let running = true;
    const others = () => {
      turn++;
      if (running) setImmediate(others);
    };
    const { staticState } = editor;
    const draw = spyOn(editor, "staticState").mockImplementation((doc, extensions) => {
      drawn.set(turn, (drawn.get(turn) ?? 0) + doc.length);
      return staticState(doc, extensions);
    });
    try {
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebook}::uuid, ${testShortId()}, 'Many')`;
      await sql`INSERT INTO notebooks.notes (id, short_id, notebook_id, title, content_md)
        VALUES (${target.id}::uuid, ${target.shortId}, ${notebook}::uuid, 'Price list', '# Price list')`;
      const ids = Array.from({ length: 100 }, () => crypto.randomUUID());
      const shortIds = ids.map(() => testShortId());
      await sql`
        INSERT INTO notebooks.notes (id, short_id, notebook_id, title, content_md)
        SELECT note.id, note.short_id, ${notebook}::uuid, 'Log', CASE WHEN note.place % 2 = 0 THEN ${texts[0]!} ELSE ${texts[1]!} END
        FROM unnest(${toPgTextArray(ids)}::uuid[], ${toPgTextArray(shortIds)}::text[]) WITH ORDINALITY AS note(id, short_id, place)`;
      await sql`INSERT INTO notebooks.note_links (source_note_id, target_note_id)
        SELECT id, ${target.id}::uuid FROM unnest(${toPgTextArray(ids)}::uuid[]) AS source(id)`;
      others();
      const linked = await listBacklinks({ noteId: target.id, userId: null, bypassAccess: true, limit: 100 });
      expect(linked.items.map(({ sentence }) => sentence)).toEqual(Array(100).fill("The real Price list here"));
      expect(drawn.size).toBe(100);
      expect(Math.max(...drawn.values())).toBeLessThan(1.25 * Math.max(...texts.map((text) => text.length)));
    } finally {
      running = false;
      draw.mockRestore();
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebook}::uuid`;
    }
  }, 60_000);
});
