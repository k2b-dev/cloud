import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { bindView, blocksText, validateBlocks } from "@k2b/cloud/blocks";
import { RECENT_NOTES_LIMIT, recentNotesView } from "./recent-notes-view";
import type { RecentNote } from "./service/notes";

beforeEach(() => setSystemTime(new Date("2026-12-02T10:00:00Z")));
afterEach(() => setSystemTime());

const note = (index: number, change: Partial<RecentNote> = {}): RecentNote => ({
  id: `note-${index}`,
  shortId: `n${index}`,
  notebookId: "notebook",
  notebookShortId: "nb1",
  title: `Note ${index}`,
  updatedAt: "2026-12-01T09:00:00Z",
  notebookIcon: "ti-notebook",
  notebookName: "Workshop",
  ...change,
});
const context = { appId: "notebooks", appPrefixes: ["/app/notebooks"] };
const options = { locale: "de", timeZone: "Europe/Berlin" };

test("the answer fills its tile's rows and stands in results, search previews and tiles", () => {
  for (const size of ["medium", "large"] as const) {
    const notes = Array.from({ length: RECENT_NOTES_LIMIT[size] }, (_, index) => note(index));
    const view = recentNotesView(notes, options);
    const blocks = bindView(view, []).blocks;
    expect(validateBlocks(blocks, "widget", { ...context, widgetSize: size })).toHaveLength(1);
    for (const host of ["result", "preview"] as const) expect(() => validateBlocks(blocks, host, context)).not.toThrow();
  }
});

test("a row names the note, its notebook, when it changed, and leads to it", () => {
  const blocks = bindView(recentNotesView([note(1)], options), []).blocks;
  expect(blocks[0]).toMatchObject({
    kind: "List",
    items: [{ title: "Note 1", notebook: "Workshop", sign: "ti ti-notebook", href: "/app/notebooks/nb1/notes/n1" }],
  });
  expect(blocksText(blocks, options)).toBe("Note 1 · Workshop · gestern · /app/notebooks/nb1/notes/n1");
});

test("a note without a title, an unusual sign and long names still make a valid row", () => {
  const view = recentNotesView(
    [note(1, { title: "", notebookIcon: null }), note(2, { title: "x".repeat(500), notebookName: "y".repeat(500), notebookIcon: "<b>" })],
    options,
  );
  const blocks = bindView(view, []).blocks;
  expect(() => validateBlocks(blocks, "widget", { ...context, widgetSize: "medium" })).not.toThrow();
  expect(blocks[0]).toMatchObject({ items: [{ title: "(ohne Titel)", sign: "ti ti-file-text" }, { sign: "ti ti-file-text" }] });
});

test("without notes the answer says so in the reader's language", () => {
  for (const [locale, words] of [
    ["de", "Noch keine Notizen. Erstelle ein Notizbuch, um zu beginnen."],
    ["en", "No notes yet. Create a notebook to get started."],
  ] as const) {
    const blocks = bindView(recentNotesView([], { ...options, locale }), []).blocks;
    expect(() => validateBlocks(blocks, "widget", { ...context, widgetSize: "large" })).not.toThrow();
    expect(blocksText(blocks, { locale })).toBe(words);
  }
});
