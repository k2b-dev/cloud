import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { settleBackgroundIndexBuilds } from "@k2b/cloud/services/concurrent-index";
import { MIGRATION_LOCK_WAIT_MS } from "@k2b/cloud/services/migration-ddl";
import { SQL } from "bun";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, requireDatabaseUrl } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { SIDEBAR_FIRST_ROWS, SIDEBAR_PAGE_SIZE } from "../lib/sidebar-tree";
import { migrate } from "../migrate";
import { searchPaginated } from "./attachments";
import { listIds } from "./favorites";
import { listPages, nextPages, type PageListSort } from "./page-list";
import { loadSidebarTree } from "./sidebar-tree";
import { firstRootWindow, levelWindow, readLevel, revealNote } from "./tree-levels";

// The notes list against real Postgres, including the total and the statement budget for each page shape.
const suite = databaseSuite();
suite("the notes list's pages", () => {
  const notebookId = crypto.randomUUID();
  const other = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const day = (n: number) => new Date(Date.UTC(2026, 10, n, 9));
  // title, created, updated, tags, favorite of the person, text
  const notes: [string, number, number, string[], boolean, string][] = [
    ["Beta", 1, 9, ["lager"], true, "Regal 4B prüfen"],
    ["alpha", 2, 3, ["lager", "team"], false, "Schlüssel verteilen"],
    ["Gamma", 3, 5, [], true, "Messe Leipzig"],
    ["Delta", 4, 4, ["team"], false, "Stand 4B aufbauen"],
  ];

  beforeAll(async () => {
    await migrate();
    expect(await settleBackgroundIndexBuilds()).toBeTrue();
    const indexes = await sql`SELECT indexrelid FROM pg_index
      WHERE indexrelid IN ('notebooks.idx_notes_title_trgm'::regclass, 'notebooks.idx_notes_content_trgm'::regclass)
        AND indisvalid AND indisready`;
    expect(indexes).toHaveLength(2);
    await sql`INSERT INTO auth.users (id, uid, display_name, provider, profile)
      VALUES (${userId}::uuid, ${`page-list-${userId}`}, 'Ada Renz', 'local', 'user')`;
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebookId}::uuid, ${testShortId()}, 'List')`;
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${other}::uuid, ${testShortId()}, 'Other')`;
    for (const [title, created, updated, tags, favorite, text] of notes) {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO notebooks.notes (short_id, notebook_id, title, content_md, created_at, updated_at)
        VALUES (${testShortId()}, ${notebookId}::uuid, ${title}, ${text}, ${day(created)}, ${day(updated)})
        RETURNING id`;
      for (const tag of tags)
        await sql`INSERT INTO notebooks.note_tags (note_id, notebook_id, tag) VALUES (${row!.id}::uuid, ${notebookId}::uuid, ${tag})`;
      if (favorite)
        await sql`INSERT INTO notebooks.note_favorites (user_id, notebook_id, note_id)
          VALUES (${userId}::uuid, ${notebookId}::uuid, ${row!.id}::uuid)`;
    }
    // another notebook's note with the same tag and text stays out of every list
    const [stray] = await sql<{ id: string }[]>`
      INSERT INTO notebooks.notes (short_id, notebook_id, title, content_md, created_at, updated_at)
      VALUES (${testShortId()}, ${other}::uuid, 'Stray', 'Regal 4B', ${day(9)}, ${day(9)})
      RETURNING id`;
    await sql`INSERT INTO notebooks.note_tags (note_id, notebook_id, tag) VALUES (${stray!.id}::uuid, ${other}::uuid, 'lager')`;
  });
  afterAll(async () => {
    await sql`DELETE FROM notebooks.notebooks WHERE id IN (${notebookId}::uuid, ${other}::uuid)`;
    await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  const list = (options: {
    favorite?: boolean;
    tag?: string;
    search?: string;
    sort?: PageListSort;
    direction?: "asc" | "desc";
    offset?: number;
    limit?: number;
  }) =>
    listPages({
      notebookId,
      userId,
      favorite: options.favorite,
      tag: options.tag ?? null,
      search: options.search ?? null,
      sort: options.sort ?? "title",
      direction: options.direction,
      offset: options.offset ?? 0,
      limit: options.limit ?? 50,
    });
  const titles = (page: Awaited<ReturnType<typeof listPages>>) => page.items.map((item) => item.title);

  test("the notes table scrolls one window at a time without repeating the search count", async () => {
    const params = {
      notebookId,
      userId,
      sort: "title" as const,
      direction: "asc" as const,
      tag: null,
      favorite: undefined,
      search: "4B",
      limit: 1,
    };
    const meter = await meterSql();
    try {
      const reads = await meter.during(async () => {
        const first = await nextPages({ ...params, offset: 0 });
        const last = await nextPages({ ...params, offset: 1 });
        expect(first.items.map((item) => item.title)).toEqual(["Beta"]);
        expect(first.hasMore).toBe(true);
        expect(last.items.map((item) => item.title)).toEqual(["Delta"]);
        expect(last.hasMore).toBe(false);
      });
      expect(reads).toHaveLength(2);
    } finally {
      await meter.close();
    }
  });

  test("a second start can read notes while the previous start builds a search index", async () => {
    const builder = new SQL(requireDatabaseUrl(), { max: 1 });
    let restart: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await builder`BEGIN`.simple();
      await builder`LOCK TABLE notebooks.notes IN SHARE UPDATE EXCLUSIVE MODE`.simple();
      restart = migrate();
      await Promise.race([
        restart,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Restart waited for the search index")), MIGRATION_LOCK_WAIT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      await builder`ROLLBACK`.simple();
      await builder.close();
      await restart;
      expect(await settleBackgroundIndexBuilds()).toBeTrue();
    }
  });

  test("one lookup returns only this person's favorites in the loaded rows, even with overlapping windows", async () => {
    const rows = (await list({})).items;
    const beta = rows.find((row) => row.title === "Beta")!.shortId;
    const shortIds = [rows[0]!.shortId, beta, beta];
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect((await listIds({ notebookId, userId, shortIds })).map((row) => row.noteId)).toEqual([beta]);
        expect(await listIds({ notebookId, userId, shortIds: [] })).toEqual([]);
      });
      expect(statements).toHaveLength(1);
      expect(await listIds({ notebookId: other, userId, shortIds })).toEqual([]);
      expect(await listIds({ notebookId, userId: other, shortIds })).toEqual([]);
      expect(await listIds({ notebookId, userId })).toHaveLength(2);
    } finally {
      await meter.close();
    }
  });

  test("a search reads %, _ and \\ as text, not as wildcards (#1907)", async () => {
    // "4_" would match "4B" and "%" every note if they were wildcards; no note holds them as text.
    for (const search of ["%", "4_", "\\"]) expect({ search, total: (await list({ search })).total }).toEqual({ search, total: 0 });
  });

  test("each filter and the search narrow the notebook's notes, and the count follows them", async () => {
    expect(await list({})).toMatchObject({ total: 4 });
    expect(titles(await list({}))).toEqual(["alpha", "Beta", "Delta", "Gamma"]);

    const favorites = await list({ favorite: true });
    expect([titles(favorites), favorites.total]).toEqual([["Beta", "Gamma"], 2]);
    const others = await list({ favorite: false });
    expect([titles(others), others.total]).toEqual([["alpha", "Delta"], 2]);

    // a tag matches whatever case the address writes it in
    const tagged = await list({ tag: "Lager" });
    expect([titles(tagged), tagged.total]).toEqual([["alpha", "Beta"], 2]);
    expect(tagged.items.find((item) => item.title === "alpha")?.tags).toEqual(["lager", "team"]);

    // the search reads titles and text, case-insensitive
    const found = await list({ search: " 4b " });
    expect([titles(found), found.total]).toEqual([["Beta", "Delta"], 2]);
    expect(titles(await list({ search: "ALPHA" }))).toEqual(["alpha"]);

    // filters combine
    const combined = await list({ favorite: true, tag: "lager", search: "regal" });
    expect([titles(combined), combined.total]).toEqual([["Beta"], 1]);
    expect(await list({ favorite: false, tag: "team", search: "messe" })).toEqual({ items: [], total: 0 });
  });

  test("each order sorts the whole list, and a page counts all matches", async () => {
    expect(titles(await list({ sort: "updated" }))).toEqual(["Beta", "Gamma", "Delta", "alpha"]);
    expect(titles(await list({ sort: "created" }))).toEqual(["Delta", "Gamma", "alpha", "Beta"]);
    expect(titles(await list({ sort: "title" }))).toEqual(["alpha", "Beta", "Delta", "Gamma"]);

    const second = await list({ sort: "updated", offset: 2, limit: 2 });
    expect([titles(second), second.total]).toEqual([["Delta", "alpha"], 4]);
    expect(await list({ offset: 4, limit: 2 })).toEqual({ items: [], total: 4 });
  });

  test("a row names the page it stands under and whether pages stand under it, for its menu", async () => {
    const tree = crypto.randomUUID();
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${tree}::uuid, ${testShortId()}, 'Tree')`;
    try {
      const parentShortId = testShortId();
      const [parent] = await sql<{ id: string }[]>`
        INSERT INTO notebooks.notes (short_id, notebook_id, title, created_at, updated_at)
        VALUES (${parentShortId}, ${tree}::uuid, 'Lager', ${day(1)}, ${day(1)}) RETURNING id`;
      await sql`INSERT INTO notebooks.notes (short_id, notebook_id, parent_id, title, created_at, updated_at)
        VALUES (${testShortId()}, ${tree}::uuid, ${parent!.id}::uuid, 'Regal', ${day(2)}, ${day(2)})`;
      const page = await listPages({
        notebookId: tree,
        userId,
        favorite: undefined,
        tag: null,
        search: null,
        sort: "title",
        offset: 0,
        limit: 50,
      });
      expect(page.items.map((item) => [item.title, item.parentId, item.hasChildren])).toEqual([
        ["Lager", null, true],
        ["Regal", parentShortId, false],
      ]);
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${tree}::uuid`;
    }
  });

  test("type and source filter before pagination and a shared file has a single, matching source", async () => {
    const [file] = await sql<
      { id: string }[]
    >`INSERT INTO notebooks.attachments (short_id, notebook_id, filename, mime_type, size_bytes, kind, content)
        VALUES (${testShortId()}, ${notebookId}, 'export.xlsx', 'application/octet-stream', 1, 'file', ${new Uint8Array([1])}) RETURNING id`;
    const meter = await meterSql();
    try {
      await sql`INSERT INTO notebooks.note_attachments (notebook_id,note_id,attachment_id)
        SELECT notebook_id,id,${file!.id} FROM notebooks.notes WHERE notebook_id=${notebookId} AND title IN ('Beta','Delta')`;
      const pagination = { limit: 1, offset: 0 };
      const statements = await meter.during(async () => {
        const result = await searchPaginated({ notebookId, type: "sheet", search: "delta", pagination });
        expect(result).toMatchObject({ total: 1, items: [{ filename: "export.xlsx", source: { title: "Delta" } }] });
      });
      expect(statements).toHaveLength(2);
      expect(await searchPaginated({ notebookId, type: "pdf", pagination })).toEqual({ items: [], total: 0 });
      expect(await searchPaginated({ notebookId, type: "image", pagination })).toEqual({ items: [], total: 0 });
      expect(await searchPaginated({ notebookId, search: "%", pagination })).toEqual({ items: [], total: 0 });
      expect(await searchPaginated({ notebookId, pagination })).toMatchObject({ total: 1, items: [{ source: { title: "Beta" } }] });
      expect(await searchPaginated({ notebookId: other, pagination })).toEqual({ items: [], total: 0 });
      const files = await list({ sort: "attachments", limit: 2 });
      expect(files.items.map((note) => [note.title, note.attachmentCount])).toEqual([
        ["Beta", 1],
        ["Delta", 1],
      ]);
      expect((await list({ sort: "attachments", direction: "asc", limit: 1 })).items[0]?.attachmentCount).toBe(0);
    } finally {
      await meter.close();
      await sql`DELETE FROM notebooks.attachments WHERE id=${file!.id}`;
    }
  });

  test("editor order uses the last contributor across pages and puts unknown editors last", async () => {
    const second = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id,uid,display_name,provider,profile)
      VALUES (${second},${"page-list-" + second},'Zoe','local','user')`;
    try {
      for (const [title, actor, at] of [
        ["Beta", userId, 1],
        ["Beta", second, 3],
        ["Gamma", userId, 2],
      ] as const) {
        await sql`INSERT INTO notebooks.activity_events (notebook_id,note_id,actor_kind,actor_id,action,created_at,last_occurred_at)
          SELECT notebook_id,id,'user',${actor},'note.edited',${day(at)},${day(at)} FROM notebooks.notes
          WHERE notebook_id=${notebookId} AND title=${title}`;
      }
      expect(titles(await list({ sort: "editor", limit: 2 }))).toEqual(["Gamma", "Beta"]);
      const page = await list({ sort: "editor", direction: "desc", limit: 1 });
      expect(page.items[0]?.editors[0]?.name).toBe("Zoe");
      expect(titles(await list({ sort: "editor", direction: "desc", offset: 1, limit: 1 }))).toEqual(["Gamma"]);
    } finally {
      await sql`DELETE FROM notebooks.activity_events WHERE notebook_id=${notebookId}`;
      await sql`DELETE FROM auth.users WHERE id=${second}`;
    }
  });

  test.each([SIDEBAR_FIRST_ROWS + 1, SIDEBAR_PAGE_SIZE + 1])(
    "a notebook with %i top-level notes opens just the first window with the home page first",
    async (total) => {
      const id = crypto.randomUUID();
      await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${id},${testShortId()},'Chapters')`;
      const meter = await meterSql();
      try {
        const ids = Array.from({ length: total }, () => testShortId());
        await sql`INSERT INTO notebooks.notes(short_id, notebook_id, title, created_at, updated_at)
        SELECT short_id, ${id}::uuid, 'Kapitel ' || n, ${day(1)}, ${day(1)}
        FROM unnest(${sql.array(ids, "TEXT")}) WITH ORDINALITY notes(short_id, n)`;
        const [home] = await sql<{ id: string }[]>`SELECT id FROM notebooks.notes WHERE notebook_id=${id} AND short_id=${ids.at(-1)!}`;
        await sql`INSERT INTO notebooks.notes(short_id,notebook_id,parent_id,title,created_at,updated_at)
        VALUES (${testShortId()},${id},${home!.id},'Appendix',${day(1)},${day(1)})`;
        const statements = await meter.during(async () => {
          const tree = await loadSidebarTree({
            notebookId: id,
            locale: "de",
            sort: "title",
            homepageId: home!.id,
            selectedNoteId: null,
            showsTrash: true,
          });
          expect(tree.total).toBe(total + 1);
          expect(tree.levels[0]?.total).toBe(total);
          expect(tree.levels[0]?.items.map((item) => item.title)).toEqual([
            `Kapitel ${total}`,
            ...Array.from({ length: SIDEBAR_FIRST_ROWS - 1 }, (_, i) => "Kapitel " + (i + 1)),
          ]);
          expect(tree.levels[0]?.items[0]?.hasChildren).toBe(true);
        });
        expect(statements).toHaveLength(3);
      } finally {
        await meter.close();
        await sql`DELETE FROM notebooks.notebooks WHERE id=${id}`;
      }
    },
  );

  test("the first and selected windows agree with the full tree across languages, ties and manual order", async () => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${id},${testShortId()},'Index')`;
    try {
      const titles = Array.from(
        { length: SIDEBAR_PAGE_SIZE + 3 },
        (_, i) => ["Öl", "Äpfel", "Apfel", " Note 2 ", "Note 10", "Note 2", "Zug"][i % 7]!,
      );
      const ids = titles.map(() => testShortId());
      await sql`INSERT INTO notebooks.notes(short_id, notebook_id, title, position, created_at, updated_at)
        SELECT short_id, ${id}::uuid, title, CASE WHEN n % 3 = 0 THEN 1 ELSE 0 END, ${day(1)}, ${day(1)}
        FROM unnest(${sql.array(ids, "TEXT")}, ${sql.array(titles, "TEXT")}) WITH ORDINALITY notes(short_id, title, n)`;
      const [home] = await sql<{ id: string }[]>`SELECT id FROM notebooks.notes WHERE notebook_id=${id} AND short_id=${ids[5]!}`;
      for (const locale of ["de", "sv"]) {
        for (const homepageId of [null, home!.id]) {
          const params = { notebookId: id, locale, homepageId, sort: "title" as const };
          const level = await readLevel({ ...params, parentId: null });
          const window = await firstRootWindow(params);
          expect(window.total).toBe(titles.length);
          expect(window.items).toEqual(level.slice(0, SIDEBAR_FIRST_ROWS));
          for (const index of [0, SIDEBAR_FIRST_ROWS - 1, SIDEBAR_FIRST_ROWS, SIDEBAR_FIRST_ROWS + 1, level.length - 1]) {
            const noteId = level[index]!.id;
            const selected = await revealNote({ ...params, noteId });
            expect(selected.levels).toEqual([levelWindow(null, level, { around: noteId, limit: SIDEBAR_FIRST_ROWS })]);
          }
        }
      }
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id=${id}`;
    }
  });

  test("the dated root window includes the old home page and breaks sub-millisecond ties like the full tree", async () => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${id},${testShortId()},'Dates')`;
    const meter = await meterSql();
    try {
      const [home] = await sql<{ id: string }[]>`INSERT INTO notebooks.notes(short_id, notebook_id, title, created_at, updated_at)
        VALUES (${testShortId()}, ${id}, 'Home', ${day(1)}, ${day(1)}) RETURNING id`;
      await sql`INSERT INTO notebooks.notes(short_id,notebook_id,parent_id,title,created_at,updated_at)
        VALUES (${testShortId()},${id},${home!.id},'Child',${day(4)},${day(4)})`;
      const root = { notebookId: id, locale: "de", homepageId: home!.id };
      const small = await firstRootWindow({ ...root, sort: "created" });
      expect(small.total).toBe(1);
      expect(small.items[0]?.hasChildren).toBe(true);
      const ids = Array.from({ length: SIDEBAR_PAGE_SIZE }, () => testShortId());
      await sql`INSERT INTO notebooks.notes(short_id, notebook_id, title, created_at, updated_at)
        SELECT short_id, ${id}::uuid, 'Tag ' || (n % 11),
          ${day(2)}::timestamptz + n * interval '1 microsecond',
          CASE WHEN n = 1 THEN ${day(3)}::timestamptz ELSE ${day(2)}::timestamptz - n * interval '1 microsecond' END
        FROM unnest(${sql.array(ids, "TEXT")}) WITH ORDINALITY notes(short_id, n)`;
      for (const sort of ["created", "updated"] as const) {
        for (const homepageId of [null, home!.id]) {
          const params = { ...root, homepageId, sort };
          const level = await readLevel({ ...params, parentId: null });
          const statements = await meter.during(async () => {
            const window = await firstRootWindow(params);
            expect(window.total).toBe(ids.length + 1);
            expect(window.items).toEqual(level.slice(0, SIDEBAR_FIRST_ROWS));
          });
          expect(statements).toHaveLength(2);
        }
      }
    } finally {
      await meter.close();
      await sql`DELETE FROM notebooks.notebooks WHERE id=${id}`;
    }
  });

  test("a short page includes the total without searching twice, even if the first page is empty", async () => {
    const meter = await meterSql();
    try {
      for (const options of [
        {},
        { favorite: true },
        { favorite: false, tag: "team" },
        { search: "4b", sort: "created" as const },
        { search: "missing" },
      ]) {
        const statements = await meter.during(() => list(options));
        expect(statements).toHaveLength(1);
      }
      expect(await meter.during(() => list({ limit: 1 }))).toHaveLength(2);
      for (const [offset, limit, length, statementsExpected] of [
        [0, 1, 1, 5],
        [0, 2, 2, 5],
        [1, 2, 1, 1],
        [2, 1, 0, 5],
        [9, 1, 0, 5],
      ] as const) {
        const statements = await meter.during(async () => {
          const page = await list({ search: "4b", offset, limit });
          expect(page.total).toBe(2);
          expect(page.items).toHaveLength(length);
        });
        expect(statements).toHaveLength(statementsExpected);
        if (statementsExpected === 5) {
          expect(statements[1]).toMatch(/^BEGIN/i);
          expect(statements[2]).toBe("SET LOCAL plan_cache_mode = force_custom_plan");
          expect(statements[3]).toMatch(/^SELECT COUNT/i);
          expect(statements[4]).toMatch(/^COMMIT/i);
        }
      }
    } finally {
      await meter.close();
    }
  });
});
