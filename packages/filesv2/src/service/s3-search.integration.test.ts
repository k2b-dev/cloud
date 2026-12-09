import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { FilegateError, type ListingOptions } from "@k2b/filegate";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { assertPrivateDatabase } from "../../test/private-database";
import { migrateS3Store } from "../data/s3-store-migration";
import { S3RootClient } from "./s3-root";

const failure = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof FilegateError)) throw new Error(`Expected a FilegateError, got ${String(error)}`);
  return { status: error.status, code: error.code };
};

type Fixture = { path: string; directory?: boolean; size?: number; modified?: string };

const suite = suiteFor("database");
suite("Files S3 search against Postgres", () => {
  beforeAll(async () => {
    await assertPrivateDatabase();
    await sql`CREATE SCHEMA IF NOT EXISTS filesv2`.simple();
    await migrateS3Store();
  });
  let root: S3RootClient;
  beforeEach(() => {
    root = new S3RootClient(`s3-${crypto.randomUUID()}`);
  });
  /** Search reads rows only, so entries need no objects; parents become folders. */
  const put = async (...fixtures: Fixture[]) => {
    const rows = new Map<string, Fixture>();
    for (const fixture of fixtures) {
      const parts = fixture.path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const folder = parts.slice(0, i).join("/");
        if (!rows.has(folder)) rows.set(folder, { path: folder, directory: true });
      }
      rows.set(fixture.path, fixture);
    }
    for (const row of rows.values())
      await sql`
        INSERT INTO filesv2.s3_entries (root, path, parent, directory, size, revision_id, modified)
        VALUES (${root.name}, ${row.path}, ${row.path.split("/").slice(0, -1).join("/")}, ${!!row.directory}, ${row.size ?? 0},
          ${row.directory ? null : crypto.randomUUID()}, ${new Date(row.modified ?? "2026-12-01T00:00:00Z")})
        ON CONFLICT (root, path) DO NOTHING`;
  };
  const all = async (q: string, options: ListingOptions & { path?: string }) => {
    const paths: string[] = [];
    for (let after: string | undefined; ; ) {
      const page = await root.search(q, { ...options, after });
      paths.push(...page.items.map((item) => item.path));
      if (!page.next) return paths;
      after = page.next;
    }
  };

  test("loose hits count only while nothing matches exactly or with a typo, in every sort and order", async () => {
    await put({ path: "scope/a-t1a2t3a.ods", size: 1 }, { path: "scope/z-t1a2t3a.ods", size: 2 }, { path: "outside/tata" });
    for (const sort of ["path", "name", "size", "modified"] as const)
      for (const order of ["asc", "desc"] as const) {
        const loose = ["scope/a-t1a2t3a.ods", "scope/z-t1a2t3a.ods"];
        expect(await all("tata", { path: "scope", match: "fuzzy", sort, order, limit: 1 })).toEqual(
          order === "desc" ? loose.toReversed() : loose,
        );
      }
    await put({ path: "scope/m-taxa" });
    expect(await all("tata", { path: "scope", match: "fuzzy", limit: 1 })).toEqual(["scope/m-taxa"]);
    // Relevance keeps every tier, best first.
    expect(await all("tata", { path: "scope", match: "fuzzy", sort: "relevance" })).toEqual([
      "scope/m-taxa",
      "scope/a-t1a2t3a.ods",
      "scope/z-t1a2t3a.ods",
    ]);
    // Exact matching knows no loose tier.
    expect(await all("tata", { path: "scope" })).toEqual([]);
  });

  test("a page carries the total, the truncation and highlights of the name or of the path below the base", async () => {
    await put({ path: "docs/Rechnungen/2026/scan01.pdf" }, { path: "docs/other/2026/scan02.pdf" }, { path: "docs/Müller.pdf" });
    const byName = await root.search("muller", { path: "docs" });
    expect(byName).toMatchObject({ total: 1, truncated: false, matches: [[[0, 6]]] });
    expect(byName.items.map((item) => item.path)).toEqual(["docs/Müller.pdf"]);
    const byPath = await root.search("rechnung 2026", { path: "docs", in: "path", type: "files" });
    expect(byPath.items.map((item) => item.path)).toEqual(["docs/Rechnungen/2026/scan01.pdf"]);
    expect(byPath.matches).toEqual([
      [
        [0, 8],
        [11, 15],
      ],
    ]);
    expect((await root.search("rechnung 2026", { path: "docs" })).items).toEqual([]);
    expect((await root.search("docs scan01", { path: "docs", in: "path" })).items).toEqual([]);
    // Without words there is nothing to highlight.
    expect(await root.search("", { path: "docs", type: "directories", sort: "name" })).toMatchObject({ total: 4, truncated: false });
    expect((await root.search("", { path: "docs", type: "directories" })).matches).toBeUndefined();
  });

  test("relevance keeps the best 1000 hits and counts all of them", async () => {
    await put({ path: "folder", directory: true });
    await sql`
      INSERT INTO filesv2.s3_entries (root, path, parent, directory, revision_id)
      SELECT ${root.name}, 'folder/report-' || lpad(n::text, 4, '0') || '.pdf', 'folder', false, gen_random_uuid()
      FROM generate_series(0, 1004) n`;
    await put({ path: "folder/report.pdf" });
    const first = await root.search("report", { path: "folder", sort: "relevance", limit: 1000 });
    expect(first).toMatchObject({ total: 1006, truncated: true });
    expect(first.items).toHaveLength(1000);
    expect(first.next).toBeUndefined();
    expect(first.items.slice(0, 2).map((item) => item.path)).toEqual(["folder/report.pdf", "folder/report-0000.pdf"]);
    expect(await failure(root.search("report", { path: "folder", sort: "relevance", maxEntries: 999 }))).toEqual({
      status: 413,
      code: "limit_exceeded",
    });
    expect(await failure(root.search("report", { path: "folder", maxEntries: 1005 }))).toEqual({ status: 413, code: "limit_exceeded" });
    expect(await root.search("report", { path: "folder", maxEntries: 1006, limit: 1 })).toMatchObject({ total: 1006, truncated: false });
  });

  test("filters select before matching: extensions, sizes and times exclude what they cannot describe", async () => {
    await put(
      { path: "a/notes.PDF", size: 10, modified: "2026-01-01T00:00:00Z" },
      { path: "a/scan.txt", size: 20, modified: "2026-02-01T00:00:00Z" },
      { path: "a/report.pdf", size: 30, modified: "2026-03-01T00:00:00Z" },
      { path: "a/folder.pdf", directory: true },
      { path: "a/.pdf", size: 5 },
    );
    const paths = (options: ListingOptions) => all("", { path: "a", ...options });
    expect(await paths({ ext: " pdf , TXT" })).toEqual(["a/notes.PDF", "a/report.pdf", "a/scan.txt"]);
    expect(await paths({ minSize: 20 })).toEqual(["a/report.pdf", "a/scan.txt"]);
    expect(await paths({ maxSize: 20, sort: "size", order: "desc" })).toEqual(["a/scan.txt", "a/notes.PDF", "a/.pdf"]);
    expect(await paths({ modifiedAfter: "2026-02-01T00:00:00Z", modifiedBefore: "2026-03-01T00:00:00Z" })).toEqual(["a/scan.txt"]);
    expect(await paths({ type: "directories" })).toEqual(["a/folder.pdf"]);
    for (const options of [
      { ext: "p.df" },
      { ext: "pdf," },
      { minSize: 2, maxSize: 1 },
      { modifiedAfter: "never" },
      { limit: 0 },
      { sort: "random" },
    ])
      expect(await failure(root.search("", { path: "a", ...(options as ListingOptions) }))).toEqual({
        status: 400,
        code: "invalid_argument",
      });
  });

  test("continuations page one selection and refuse a changed one", async () => {
    await put({ path: "c/report-1" }, { path: "c/report-2" }, { path: "c/report-3" });
    const first = await root.search("report", { path: "c", limit: 2 });
    expect(first.items.map((item) => item.path)).toEqual(["c/report-1", "c/report-2"]);
    const second = await root.search("report", { path: "c", limit: 2, after: first.next });
    expect([second.items.map((item) => item.path), second.next]).toEqual([["c/report-3"], undefined]);
    expect(await failure(root.search("other", { path: "c", limit: 2, after: first.next }))).toEqual({
      status: 409,
      code: "cursor_invalid",
    });
    expect(await failure(root.search("report", { path: "c", limit: 2, after: "garbage" }))).toEqual({
      status: 409,
      code: "cursor_invalid",
    });
    await put({ path: "c/report-0" });
    expect(await failure(root.search("report", { path: "c", limit: 2, after: first.next }))).toEqual({
      status: 409,
      code: "cursor_invalid",
    });
  });

  test("the base must be a folder; relevance needs words; a query has at most eight", async () => {
    await put({ path: "f/file.txt" });
    expect(await failure(root.search("x", { path: "missing" }))).toEqual({ status: 404, code: "not_found" });
    expect(await failure(root.search("x", { path: "f/file.txt" }))).toEqual({ status: 400, code: "invalid_argument" });
    expect(await failure(root.search("", { sort: "relevance" }))).toEqual({ status: 400, code: "invalid_argument" });
    expect(await failure(root.search("a b c d e f g h i"))).toEqual({ status: 400, code: "invalid_argument" });
    expect((await root.search("file")).items.map((item) => item.path)).toEqual(["f/file.txt"]);
  });

  test("one page costs a fixed number of statements while the subtree fits one scan batch", async () => {
    const statements: number[] = [];
    for (const count of [3, 30]) {
      root = new S3RootClient(`s3-${crypto.randomUUID()}`);
      await put(...Array.from({ length: count }, (_, i) => ({ path: `m/file-${i}.txt` })));
      const meter = await meterSql();
      try {
        statements.push((await meter.during(() => root.search("file", { path: "m", match: "fuzzy", limit: 10 }))).length);
      } finally {
        await meter.close();
      }
    }
    expect(statements).toEqual([2, 2]);
  });
});
