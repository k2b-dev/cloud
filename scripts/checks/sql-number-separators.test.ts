import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rule, sourceFindings } from "./sql-number-separators";

/** `line number` of every finding in one source, written as lines. */
const found = (...lines: string[]): string[] =>
  sourceFindings("fixture.ts", lines.join("\n")).map((finding) => `${finding.line} ${finding.message.split('"')[1]}`);

test("reports the two numbers that stopped the nightly run on PostgreSQL 15", () => {
  expect(
    found(
      "await sql`INSERT INTO logging.trace_spans (trace_id, span_id, name, source, status, started_at, ended_at, duration_ms)",
      "  SELECT md5('stopped-' || i), 'span', 'routine', ${source}, 'ok', now(), now() - (30_000 - i) * INTERVAL '1 second', 1",
      "  FROM generate_series(1, 25_000) i`;",
    ),
  ).toEqual(["2 30_000", "3 25_000"]);
});

test("says what to write instead, with file and line", () => {
  expect(sourceFindings("fixture.ts", "await sql`SELECT 1_000_000`;")).toEqual([
    {
      file: "fixture.ts",
      line: 1,
      message: '"1_000_000" in SQL text: PostgreSQL reads digit separators only from version 16 on. Write 1000000',
    },
  ]);
});

test("allows what is JavaScript", () => {
  expect(found("await sql`SELECT ${30_000}, ${rows.slice(0, 1_000).map((row) => ({ limit: 2_000 }))}`;")).toEqual([]);
  expect(found("await sql`SELECT ${`(${1_000},0)`}::tid`;", "const ms = 30_000; // sql`LIMIT 30_000`", "/* sql`LIMIT 1_000` */")).toEqual(
    [],
  );
});

test("reads a template to its end, past nested templates and objects", () => {
  expect(
    found(
      "await sql<Array<{ id: string }>>`SELECT id FROM t",
      "  WHERE ${all ? sql`TRUE` : sql`size > ${fn({ a: { b: 1 } })}",
      "    AND size < 2_000`}",
      "  LIMIT 3_000`;",
    ),
  ).toEqual(["4 3_000", "3 2_000"]);
});

test("counts the lines of a substitution", () => {
  expect(found("sql`SELECT ${[", "  1,", "]} LIMIT 1_000`;")).toEqual(["3 1_000"]);
});

test("reads every connection name and unsafe text", () => {
  expect(found("await tx`SELECT 1_000`;", "await db<Row[]>`SELECT 2_000`;")).toEqual(["1 1_000", "2 2_000"]);
  expect(found('await sql.unsafe("SELECT\\n1_000");', "await tx.unsafe(`SELECT ${column}", "  LIMIT 2_000`);")).toEqual([
    "1 1_000",
    "3 2_000",
  ]);
});

test("reports every way to write a number", () => {
  expect(found("sql`SELECT 0x_1F, 0b1_0, 0o7_0, 1_000.5, .5_0, 1e1_0, $$ SELECT 4_000 $$`;")).toEqual(
    ["0x_1F", "0b1_0", "0o7_0", "1_000.5", ".5_0", "1e1_0", "4_000"].map((number) => `1 ${number}`),
  );
});

test("takes no name, parameter, quoted text or comment of SQL for a number", () => {
  expect(found("sql`SELECT * FROM idx_2024_001, t1_2.col_3 WHERE a = $1_000 AND b = v2_1`;")).toEqual([]);
  expect(found("sql`SELECT '$1_000', 'it''s 1_000', \"col 1_000\" -- at most 1_000", "  /* or 2_000 */ FROM t`;")).toEqual([]);
  expect(found("sql`SELECT * FROM run_${year}_001 WHERE name = '${prefix}-1_000'`;")).toEqual([]);
  expect(found("sql.unsafe('SELECT \\'1_000\\'');")).toEqual([]);
});

test("leaves templates of other languages and plain strings alone", () => {
  expect(found("String.raw`1_000`;", "await $`sleep 1_000`;", "module.html`<p>1_000</p>`;", 'const note = "SELECT 1_000";')).toEqual([]);
});

test("walks the sources and .sql files of the repository", async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "sql-number-separators-"));
  try {
    mkdirSync(join(workspaceRoot, "apps"));
    writeFileSync(join(workspaceRoot, "apps", "schema.sql"), "-- 1_000\nSELECT 2_000;\n");
    writeFileSync(join(workspaceRoot, "apps", "query.ts"), "await sql`SELECT 3_000`;\n");
    const findings = await rule.run({ workspaceRoot, fix: false, flags: new Set() });
    expect(findings.map(({ file = "", line }) => `${file.slice(workspaceRoot.length + 1)}:${line}`).sort()).toEqual([
      "apps/query.ts:1",
      "apps/schema.sql:2",
    ]);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
