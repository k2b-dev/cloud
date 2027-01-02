import { afterAll, beforeAll, expect, spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import { Lexer } from "marked";
import { testFor, testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { migrate } from "../migrate";
import { repairNoteDataProperties } from "./note-properties";
import { reindexNotebook } from "./note-refs";

const postgresTest = testFor("database");
const notebookId = crypto.randomUUID();
const noteId = crypto.randomUUID();

beforeAll(async () => {
  if (!testInfra.database) return;
  await migrate();
  await migrate();
  await sql`
    INSERT INTO notebooks.notebooks (id, name)
    VALUES (${notebookId}::uuid, 'Property projection test')
  `;
  await sql`
    INSERT INTO notebooks.notes (id, notebook_id, title, content_md)
    VALUES (${noteId}::uuid, ${notebookId}::uuid, 'Projection', '@meta\n:::data\nstatus: draft\n:::')
  `;
});

afterAll(async () => {
  if (!testInfra.database) return;
  await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebookId}::uuid`;
});

postgresTest("migrates and repairs the JSONB projection without overwriting a concurrent save", async () => {
  const original = "@meta\n:::data\nstatus: draft\n:::";
  expect(await repairNoteDataProperties({ noteId, contentMd: original })).toBe(true);

  const [repaired] = await sql<{ data_properties: unknown }[]>`
    SELECT data_properties FROM notebooks.notes WHERE id = ${noteId}::uuid
  `;
  expect(repaired?.data_properties).toEqual({ meta: { status: "draft" } });

  const newer = "@meta\n:::data\nstatus: published\n:::";
  await sql`
    UPDATE notebooks.notes
    SET content_md = ${newer}, data_properties = ${{ meta: { status: "published" } }}::jsonb
    WHERE id = ${noteId}::uuid
  `;
  expect(await repairNoteDataProperties({ noteId, contentMd: original })).toBe(false);

  const [afterRace] = await sql<{ content_md: string; data_properties: unknown }[]>`
    SELECT content_md, data_properties FROM notebooks.notes WHERE id = ${noteId}::uuid
  `;
  expect(afterRace).toMatchObject({ content_md: newer, data_properties: { meta: { status: "published" } } });

  await sql`UPDATE notebooks.notes SET data_properties = '{}'::jsonb WHERE id = ${noteId}::uuid`;
  expect(await reindexNotebook({ notebookId })).toEqual({ notes: 1, failed: 0 });
  const [scheduledRepair] = await sql<{ content_md: string; data_properties: unknown }[]>`
    SELECT content_md, data_properties FROM notebooks.notes WHERE id = ${noteId}::uuid
  `;
  expect(scheduledRepair).toMatchObject({ content_md: newer, data_properties: { meta: { status: "published" } } });
});

postgresTest("empties the properties of a text that cannot be read, keeps the text, and computes them from it again", async () => {
  const [before] = await sql`SELECT * FROM notebooks.notes WHERE id = ${noteId}::uuid`;
  const contentMd = before?.content_md as string;
  const reader = spyOn(Lexer.prototype, "blockTokens").mockImplementation(() => {
    throw new Error("Not readable");
  });
  try {
    expect(await repairNoteDataProperties({ noteId, contentMd })).toBe(true);
  } finally {
    reader.mockRestore();
  }
  const [emptied] = await sql`SELECT * FROM notebooks.notes WHERE id = ${noteId}::uuid`;
  expect(emptied).toEqual({ ...before, data_properties: {} });

  expect(await reindexNotebook({ notebookId })).toEqual({ notes: 1, failed: 0 });
  const [computed] = await sql`SELECT * FROM notebooks.notes WHERE id = ${noteId}::uuid`;
  expect(computed).toEqual(before);
});
