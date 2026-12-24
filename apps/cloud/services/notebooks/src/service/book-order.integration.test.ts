import { afterAll, beforeAll, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { testFor, testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { bookPager } from "../lib/book-pager";
import { migrate } from "../migrate";
import { type InsertedFixtureNotebook, insertFixtureNotebook, removeFixtureNotebooks } from "./large-notebook.test-fixture";
import { firstSidebarNote, loadBookNavigation, loadSidebarLevels } from "./sidebar-tree";
import { firstRootWindow, levelWindow, readLevel, revealNote } from "./tree-levels";

const postgresTest = testFor("database");
const notebookId = crypto.randomUUID();
const ids = {
  k10: crypto.randomUUID(),
  k2: crypto.randomUUID(),
  over: crypto.randomUUID(),
  flow: crypto.randomUUID(),
  hello: crypto.randomUUID(),
  solo: crypto.randomUUID(),
  start: crypto.randomUUID(),
};
let large: InsertedFixtureNotebook | undefined;

beforeAll(async () => {
  if (!testInfra.database) return;
  await migrate();
  await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebookId}::uuid, ${testShortId()}, 'Book order')`;
  for (const [id, parent, title] of [
    [ids.k10, null, "Kapitel 10"],
    [ids.k2, null, "Kapitel 2"],
    [ids.over, ids.k2, "Überblick"],
    [ids.flow, ids.k2, "Ablauf"],
    [ids.hello, null, "Willkommen"],
    [ids.solo, null, "Anhang"],
    [ids.start, ids.solo, "Start"],
  ] as const)
    await sql`INSERT INTO notebooks.notes (id, short_id, notebook_id, parent_id, title) VALUES
      (${id}::uuid, ${testShortId()}, ${notebookId}::uuid, ${parent}::uuid, ${title})`;
  large = await insertFixtureNotebook("large");
}, 120_000);

afterAll(async () => {
  if (!testInfra.database) return;
  await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebookId}::uuid`;
  await removeFixtureNotebooks();
});

const titles = async (parentId: string | null, homepageId: string | null) =>
  (await readLevel({ notebookId, parentId, sort: "title", locale: "de", homepageId, book: true })).map((entry) => entry.title);

postgresTest("Book reads the start page first, also from below another page, and lists it once", async () => {
  expect(await titles(null, null)).toEqual(["Anhang", "Kapitel 2", "Kapitel 10", "Willkommen"]);
  expect(await titles(null, ids.hello)).toEqual(["Willkommen", "Anhang", "Kapitel 2", "Kapitel 10"]);
  expect(await titles(null, ids.over)).toEqual(["Überblick", "Anhang", "Kapitel 2", "Kapitel 10", "Willkommen"]);
  expect(await titles(ids.k2, ids.over)).toEqual(["Ablauf"]);
  // A page below the start page opens on the way down from the top level, where the start page now stands.
  const way = await revealNote({ notebookId, noteId: ids.over, sort: "title", locale: "de", homepageId: ids.over, book: true });
  expect(way.expandedIds).toEqual([]);
  // The page a start page left keeps a disclosure only while it has other sub-pages.
  const root = await readLevel({ notebookId, parentId: null, sort: "title", locale: "de", homepageId: ids.start, book: true });
  expect(root.map((entry) => [entry.title, entry.hasChildren])).toEqual([
    ["Start", false],
    ["Anhang", false],
    ["Kapitel 2", true],
    ["Kapitel 10", false],
    ["Willkommen", false],
  ]);
});

postgresTest("opening a Book with a nested start page reads details only for the visible root window", async () => {
  const meter = await meterSql();
  try {
    for (const homepageId of [ids.hello, ids.start, ids.over]) {
      const params = { notebookId, sort: "title" as const, locale: "de", homepageId, book: true };
      const expected = await readLevel({ ...params, parentId: null });
      expect((await firstRootWindow(params)).items).toEqual(expected);
      expect(await firstSidebarNote(params)).toBe(expected[0]!.shortId);
      for (const noteId of [homepageId, ids.k10]) {
        const statements = await meter.during(async () => {
          const selected = await revealNote({ ...params, noteId });
          expect(selected.levels[0]!.items).toEqual(expected);
        });
        // Ancestors, ordering keys and the visible rows, even when the start page moved to the root.
        expect(statements).toHaveLength(3);
        expect(statements[1]).toStartWith('SELECT short_id AS "shortId", title, position');
      }
    }
  } finally {
    await meter.close();
  }
});

postgresTest("Book's navigation of a 20,000-page notebook is a few windows, not the tree", async () => {
  const notebook = large!;
  const navigation = await loadBookNavigation({
    notebookId: notebook.id,
    homepageId: null,
    locale: "en",
    selectedNoteId: notebook.page.id,
  });
  expect(navigation.total).toBe(20_000);
  expect(navigation.levels.reduce((sum, level) => sum + level.items.length, 0)).toBeLessThan(1000);
  expect(navigation.levels.some((level) => level.items.some((item) => item.id === notebook.page.shortId))).toBe(true);
});

postgresTest("a refresh shares ordering keys and reads details only for the open windows", async () => {
  const meter = await meterSql();
  const levels = [
    { parentId: null, offset: 1, limit: 3 },
    { parentId: ids.k2, offset: 0, limit: 2 },
    { parentId: null, offset: 0, limit: 2 },
    { parentId: ids.solo, offset: 0, limit: 100 },
    { parentId: null, offset: 123, limit: 5 },
  ];
  try {
    const names = await sql<
      { id: string; short_id: string }[]
    >`SELECT id, short_id FROM notebooks.notes WHERE notebook_id=${notebookId}::uuid`;
    const external = new Map(names.map((row) => [row.id, row.short_id]));
    for (const book of [false, true]) {
      for (const sort of ["title", "updated", "created"] as const) {
        const scope = { notebookId, locale: "de", homepageId: ids.start, sort, book };
        const expected = await Promise.all(
          levels.map(async (level) => {
            const all = await readLevel({ ...scope, parentId: level.parentId });
            const window = levelWindow(level.parentId, all, level);
            const parentId = level.parentId ? external.get(level.parentId)! : null;
            return {
              ...window,
              parentId,
              items: window.items.map(({ shortId, ...row }) => ({ ...row, id: shortId, parentId })),
            };
          }),
        );
        const statements = await meter.during(async () => {
          expect(await loadSidebarLevels({ ...scope, levels })).toEqual(expected);
        });
        // Bounded by one key scan, one detail lookup and one public parent-ID mapping.
        expect(statements).toHaveLength(3);
        expect(statements.filter((s) => s.startsWith("SELECT n.id, n.short_id,"))).toHaveLength(1);
      }
    }
  } finally {
    await meter.close();
  }
});

postgresTest("Book supplies the last sub-page of the previous chapter without opening it", async () => {
  const load = () => loadBookNavigation({ notebookId, homepageId: null, locale: "de", selectedNoteId: ids.k10 });
  const navigation = await load();
  const meter = await meterSql();
  try {
    // The count, the way down (ancestors, keys, rows), the page's own level, and one public-ID mapping; Back adds the
    // keys and the row of one level for each step into the chapter before.
    expect(await meter.during(load)).toHaveLength(6 + 2);
  } finally {
    await meter.close();
  }
  const chapter = navigation.levels[0]!.items.find((row) => row.title === "Kapitel 10")!;
  expect(navigation.expandedIds).toEqual([]);
  expect(navigation.levels).toHaveLength(1);
  expect(navigation.previousLevels[0]?.items).toHaveLength(1);
  expect(bookPager(navigation.levels, chapter.id, navigation.previousLevels)?.previous?.title).toBe("Überblick");
});
