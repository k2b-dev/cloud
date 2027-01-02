import { expect, test } from "bun:test";
import { join } from "node:path";

/**
 * Notes in the trash and templates stay out because every reader starts from `liveNotes()`. This test fails when a statement reads the
 * table itself, or a table that is filled from notes, in a place nobody has looked at yet.
 *
 * It failed for your change? Read `liveNotes()` instead of `notebooks.notes`, and join it where you read a table that is
 * filled from notes. Only when a note in the trash or a template has to take part, or the statement is no reader, raise the number
 * here and say why.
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

test("only the named places read the table of notes without leaving out the trash", async () => {
  expect(await count(/notebooks\.notes\b/g)).toEqual(
    expected({
      "service/live-notes.ts": [4, "the one place that leaves out the trash and templates"],
      "service/page-templates.ts": [4, "writes templates, and looks for other users of their files"],
      "service/activity.ts": [1, "records nothing for a template"],
      "service/trash.ts": [17, "the trash itself"],
      "service/notes.ts": [
        23,
        "writes, and the text, versions and log position of one note, so words typed before a deletion are still stored",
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
  // Each of these reads was checked: it joins liveNotes(), or it belongs to one note that was found through it.
  const derived = /notebooks\.(?:note_links|note_tags|note_favorites|note_attachments|note_comments|annotations|activity_events)\b/g;
  expect(await count(derived)).toEqual(
    expected({
      "service/live-notes.ts": [1, "whether only notes in the trash or templates use a file"],
      "service/page-templates.ts": [2, "the files of one template, and whether a note uses them too"],
      "service/activity.ts": [8, "joins liveNotes(); the rest writes events or belongs to one of them"],
      "service/annotation-count.ts": [1, "belongs to one note that was read before"],
      "service/annotations.ts": [17, "every route first finds the note through liveNotes()"],
      "service/attachments.ts": [4, "joins liveNotes(); the rest writes"],
      "service/comments.ts": [6, "joins liveNotes() or belongs to one note that was read before"],
      "service/favorites.ts": [4, "joins liveNotes(); the rest writes"],
      "service/links.ts": [10, "joins liveNotes() at both ends; the rest writes"],
      "service/note-query.ts": [6, "conditions on a row of liveNotes()"],
      "service/notebooks.ts": [5, "joins liveNotes(), or reads only when a notebook changed"],
      "service/notes.ts": [1, "belongs to a version of one note"],
      "service/page-list.ts": [8, "starts from liveNotes()"],
      "service/search.ts": [1, "a condition on a row of liveNotes()"],
      "service/tags.ts": [6, "joins liveNotes(); the rest writes"],
      "service/tree-levels.ts": [3, "joins liveNotes()"],
      "lib/short-id.ts": [3, "a public ID is never given twice"],
    }),
  );
});

test("only the named places find a template beside the notes", async () => {
  // Each works on one note whose address or row it was given, and whoever opens one asks for the right to write first.
  expect(await count(/openNotes\(\)|\btemplate: true\b/g)).toEqual(
    expected({
      "service/notes.ts": [16, "one note after its caller found it: its text, lock, versions and the answer to a write"],
      "service/page-templates.ts": [4, "the templates themselves"],
      "service/activity.ts": [2, "what happened in one note, asked for by its address"],
      "service/annotations.ts": [2, "the annotations of one note; a template asks for the right to write"],
      "service/comments.ts": [1, "the comments of one note that was read before"],
      "api/index.ts": [2, "one note by its address, only for a person who may write"],
      "ws.ts": [2, "the live text of one note; a template asks for the right to write"],
    }),
  );
});
