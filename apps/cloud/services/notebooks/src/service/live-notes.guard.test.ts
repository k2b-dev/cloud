import { expect, test } from "bun:test";
import { join } from "node:path";

/**
 * Notes in the trash stay out because every reader starts from `liveNotes()`. This test fails when a statement reads the
 * table itself, or a table that is filled from notes, in a place nobody has looked at yet.
 *
 * It failed for your change? Read `liveNotes()` instead of `notebooks.notes`, and join it where you read a table that is
 * filled from notes. Only when a note in the trash has to take part, or the statement is no reader, raise the number
 * here and say why.
 *
 * Which tables are filled from notes is read from `migrate.ts`, so a new one counts without being named here.
 */
const src = join(import.meta.dir, "..");

const files = [...new Bun.Glob("**/*.{ts,tsx}").scanSync(src)].filter(
  (file) => !/\.(?:test|test-fixture|fixture|browser-harness|browser-fixture|browser-suite)\.tsx?$/.test(file) && file !== "migrate.ts",
);

const count = async (pattern: RegExp) => {
  const found: Record<string, number> = {};
  for (const file of files) {
    const code = (await Bun.file(join(src, file)).text())
      .split("\n")
      .filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line))
      .join("\n");
    const matches = code.match(pattern)?.length ?? 0;
    if (matches > 0) found[file] = matches;
  }
  return found;
};

const expected = (places: Record<string, [count: number, why: string]>) =>
  Object.fromEntries(Object.entries(places).map(([file, [matches]]) => [file, matches]));

const migrations = () => Bun.file(join(src, "migrate.ts")).text();

/**
 * Every table whose rows belong to a note, also by way of another such table, the files that notes show, and every view
 * over one of them.
 */
const filledFromNotes = (schema: string) => {
  const references = new Map<string, string[]>();
  const add = (statement: RegExp, reference: RegExp) => {
    for (const [, table, body] of schema.matchAll(statement))
      references.set(table!, [...(references.get(table!) ?? []), ...[...body!.matchAll(reference)].map((match) => match[1]!)]);
  };
  add(/(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE) notebooks\.(\w+)([^`]*)`/g, /REFERENCES notebooks\.(\w+)/g);
  add(/addColumns\(\s*\w+,\s*"notebooks\.(\w+)",\s*\{([^}]*)\}/g, /REFERENCES notebooks\.(\w+)/g);
  add(/CREATE (?:OR REPLACE )?(?:MATERIALIZED )?VIEW (?:IF NOT EXISTS )?notebooks\.(\w+)([^`]*)`/g, /\bnotebooks\.(\w+)/g);
  // A notebook only names its home page; what belongs to a notebook does not belong to a note.
  references.delete("notebooks");
  const found = new Set(["notes", "attachments"]);
  for (let size = 0; size !== found.size; ) {
    size = found.size;
    for (const [table, targets] of references) if (targets.some((target) => found.has(target))) found.add(table);
  }
  found.delete("notes");
  return [...found].sort();
};

test("a table that gets its reference to a note later, and a view over notes, count as filled from notes", async () => {
  const schema = await migrations();
  const added = (statement: string) =>
    filledFromNotes(`${schema}\n${statement}`).filter((table) => !filledFromNotes(schema).includes(table));
  expect(
    added('await addColumns(sql, "notebooks.page_templates", { note_id: "UUID REFERENCES notebooks.notes(id) ON DELETE CASCADE" });'),
  ).toEqual(["page_templates"]);
  expect(added("await sql`CREATE VIEW notebooks.note_names AS SELECT id, title FROM notebooks.notes`.simple();")).toEqual(["note_names"]);
});

test("only the named places read the table of notes without leaving out the trash", async () => {
  expect(await count(/notebooks\.notes\b/g)).toEqual(
    expected({
      "service/live-notes.ts": [3, "the one place that leaves out the trash"],
      "service/trash.ts": [24, "the trash itself, and what an older server wrote below a note in it"],
      "service/attachments.ts": [1, "counts the notes that lose a file when it is deleted, for writers also those in the trash"],
      "service/notes.ts": [
        25,
        "writes, the notes above one in the check for a circle, and the text, versions and log position of one note, so words typed before a deletion are still stored",
      ],
      "service/links.ts": [1, "keeps links to notes in the trash, which work again after restoring"],
      "service/note-refs.ts": [1, "indexes the text of every note, so nothing is missing after restoring"],
      "service/note-properties.ts": [1, "writes the properties of one note"],
      "service/workspace-events.ts": [1, "the public ID of a note in an event, also of a deleted one"],
      "service/yjs-legacy-migration.ts": [4, "moves the stored text of every note, also in the trash"],
      "app-events.ts": [2, "writes the marks for other apps; what they are told is read from liveNotes()"],
      "lib/short-id.ts": [3, "a public ID is never given twice, not even to a note in the trash"],
      "frontend/[id]/notes/query.ts": [1, "the name of a browser setting, no statement"],
    }),
  );
});

test("only the named places read what is filled from notes", async () => {
  const tables = filledFromNotes(await migrations());
  // Without these the schema was not read as it is written now.
  expect(tables).toEqual(expect.arrayContaining(["annotation_replies", "attachments", "note_links", "note_version_contributors"]));
  // Each of these reads was checked: it joins liveNotes(), or it belongs to one note that was found through it.
  expect(await count(new RegExp(`notebooks\\.(?:${tables.join("|")})\\b`, "g"))).toEqual(
    expected({
      "service/live-notes.ts": [1, "whether only notes in the trash use a file"],
      "service/activity.ts": [8, "joins liveNotes(); the rest writes events or belongs to one of them"],
      "service/annotation-count.ts": [1, "belongs to one note that was read before"],
      "service/annotations.ts": [44, "every route first finds the note through liveNotes()"],
      "service/attachments.ts": [
        20,
        "joins liveNotes() or asks for liveAttachment(); the rest writes, or reads a file that was found that way",
      ],
      "service/comments.ts": [6, "joins liveNotes() or belongs to one note that was read before"],
      "service/favorites.ts": [4, "joins liveNotes(); the rest writes"],
      "service/links.ts": [10, "joins liveNotes() at both ends; the rest writes"],
      "service/note-query.ts": [6, "conditions on a row of liveNotes()"],
      "service/notebook-figures.ts": [1, "asks for liveAttachment()"],
      "service/notebooks.ts": [5, "joins liveNotes(), or reads only when a notebook changed"],
      "service/notes.ts": [24, "the versions of one note that was read before, and whether the cover of a note still has its file"],
      "service/page-list.ts": [8, "starts from liveNotes()"],
      "service/search.ts": [2, "conditions on a row of liveNotes()"],
      "service/tags.ts": [6, "joins liveNotes(); the rest writes"],
      "service/tree-levels.ts": [3, "joins liveNotes()"],
      "lib/short-id.ts": [6, "a public ID is never given twice"],
    }),
  );
});
