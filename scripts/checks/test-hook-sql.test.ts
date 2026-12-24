import { expect, test } from "bun:test";
import { workspaceRoot } from "../workspace";
import { findUnguardedHookSql, rule } from "./test-hook-sql";

const file = (...lines: string[]) => ['import { sql } from "@k2b/cloud";', ...lines].join("\n");

test("a top-level hook that closes or queries the platform sql without a guard is named by its line", () => {
  // apps/cloud/services/spaces/src/migrate.integration.test.ts before this rule: the close ran although every test skipped.
  expect(findUnguardedHookSql(file("afterAll(async () => {", "  await sql.close();", "  await database?.drop();", "});"))).toEqual([3]);
  expect(findUnguardedHookSql(file("afterEach(async () => {", "  await sql`DELETE FROM app.items`;", "}, 30_000);"))).toEqual([3]);
  expect(findUnguardedHookSql(file("afterAll(() => sql.close());"))).toEqual([2]);
  // A guard after the use protects nothing.
  expect(
    findUnguardedHookSql(file("afterAll(async () => {", "  await sql.close();", "  if (database) await database.drop();", "});")),
  ).toEqual([3]);
});

test("a guarded hook, a hook in a gated suite and a file without the platform sql pass", () => {
  for (const source of [
    file("afterAll(async () => {", "  if (!database) return;", "  await sql.close();", "});"),
    file("afterAll(async () => {", "  if (database) {", "    await sql.close();", "  }", "});"),
    file("afterAll(async () => { if (database) await sql.close(); });"),
    file("afterEach(async () => {", "  for (const id of created.splice(0)) await sql`DELETE FROM app.items WHERE id = ${id}`;", "});"),
    file("databaseSuite()('items', () => {", "  afterAll(async () => {", "    await sql.close();", "  });", "});"),
    // the hook has ended before the test body uses sql
    file("beforeAll(() => setup());", 'test("reads", async () => {', "  await sql`SELECT 1`;", "});"),
    'import { SQL } from "bun";\nafterAll(async () => {\n  await sql.close();\n});',
  ])
    expect(findUnguardedHookSql(source)).toEqual([]);
});

test("the repository passes the rule", async () => {
  expect(await rule.run({ workspaceRoot, fix: false, flags: new Set() })).toEqual([]);
});
