import { afterAll, beforeAll, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { toPgUuidArray } from "@k2b/cloud/services";
import { testFor, testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { migrate } from "../migrate";
import { listAdmin } from "./spaces";

// A search reads %, _ and \ as text (#1907): "50%" finds the Space named with it, not every Space that goes on after 50.
const postgresTest = testFor("database");
const token = crypto.randomUUID();
const names = [`${token} 50% done`, `${token} 50 done`, `${token} 5x0 done`];
const ids = names.map(() => crypto.randomUUID());

beforeAll(async () => {
  if (!testInfra.database) return;
  await migrate();
  for (const [index, name] of names.entries())
    await sql`INSERT INTO spaces.spaces (id, short_id, name) VALUES (${ids[index]!}::uuid, ${testShortId()}, ${name})`;
}, 30_000);
afterAll(async () => {
  if (testInfra.database) await sql`DELETE FROM spaces.spaces WHERE id = ANY(${toPgUuidArray(ids)}::uuid[])`;
});

postgresTest("a Space search reads %, _ and \\ as text, not as wildcards", async () => {
  const found = async (search: string) =>
    (await listAdmin({ search, pagination: { limit: 10, offset: 0 } })).items.map((space) => space.name).sort();
  expect(await found(`${token} 50%`)).toEqual([`${token} 50% done`]);
  expect(await found(`${token} 5_0`)).toEqual([]);
  expect(await found(`${token} 50\\`)).toEqual([]);
  expect(await found(`${token} 50`)).toEqual([`${token} 50 done`, `${token} 50% done`]);
});
