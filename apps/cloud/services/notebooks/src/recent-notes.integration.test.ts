import { afterAll, beforeAll, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, DashboardWidgetSize, User } from "@k2b/cloud/contracts";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { testFor, testInfra } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { timingUser } from "../../../../../scripts/fixtures/widget-timing";
import { notebooksCapabilities } from "./capabilities";
import { migrate } from "./migrate";
import { withAuthority } from "./permissions.test-fixture";

// What the recent notes tile costs and shows: one bounded read, whatever the number of notebooks and notes.
const databaseTest = testFor("database");
const NOTES_EACH = 6;
let user: User;
let stranger: User;
const notebookIds: string[] = [];
const grantIds: string[] = [];

beforeAll(async () => {
  if (!testInfra.database) return;
  await migrate();
  user = await timingUser();
  stranger = await timingUser();
  for (const [name, creatorId] of [
    ["Werkstatt", user.id],
    ["Abrechnung", user.id],
    ["Archiv", user.id],
    ["Fremd", stranger.id],
  ] as const) {
    const notebookId = crypto.randomUUID();
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebookId}::uuid, ${testShortId()}, ${name})`;
    notebookIds.push(notebookId);
    const [grant] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${creatorId}::uuid, 'read') RETURNING id`;
    grantIds.push(grant!.id);
    await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebookId}::uuid, ${grant!.id}::uuid)`;
    for (let index = 1; index <= NOTES_EACH; index++)
      await sql`INSERT INTO notebooks.notes (short_id, notebook_id, title, position, updated_at)
        VALUES (${testShortId()}, ${notebookId}::uuid, ${`${name} ${index}`}, ${index}, now() - make_interval(hours => ${index}))`;
  }
}, 30_000);

afterAll(async () => {
  if (!testInfra.database) return;
  for (const id of notebookIds) await sql`DELETE FROM notebooks.notebooks WHERE id = ${id}::uuid`;
  for (const id of grantIds) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
  await sql`DELETE FROM auth.users WHERE id IN (${user.id}::uuid, ${stranger.id}::uuid)`;
});

const context = (size?: DashboardWidgetSize, reader = user): CapabilityExecutionContext =>
  withAuthority({
    actor: { kind: "user", user: reader },
    accessSubject: { type: "user", userId: reader.id },
    user: reader,
    locale: "de",
    requestId: "recent-notes",
    origin: "http",
    signal: new AbortController().signal,
    ...(size ? { widget: { size } } : {}),
  });
const read = async (size?: DashboardWidgetSize, reader = user) => {
  const result = await notebooksCapabilities.queries.recent.run({}, context(size, reader));
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

databaseTest("each tile reads the person's own notes, as many as it shows, newest first", async () => {
  expect((await read("medium")).data.map(({ title }) => title)).toHaveLength(2);
  const large = (await read("large")).data;
  expect(large).toHaveLength(5);
  expect((await read()).data).toHaveLength(5);
  expect([...large].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))).toEqual(large);
  expect(large.some(({ notebook }) => notebook === "Fremd")).toBe(false);
  expect((await read("large", stranger)).data.every(({ notebook }) => notebook === "Fremd")).toBe(true);
});

databaseTest("the tile's read costs the same few statements for one notebook and for many", async () => {
  const meter = await meterSql();
  try {
    // the time zone setting is read once for the page; the notes are one statement
    await read("large");
    const statements = await meter.during(() => read("large"));
    expect(statements.filter((statement) => statement.startsWith("SELECT nt.id, nt.short_id"))).toHaveLength(1);
    expect(statements.length).toBeLessThanOrEqual(RECENT_STATEMENTS);
    const other = await meter.during(() => read("large", stranger));
    expect(other.length).toBe(statements.length);
  } finally {
    await meter.close();
  }
});

/** The notes, and the time zone setting when its cache is cold. */
const RECENT_STATEMENTS = 2;
