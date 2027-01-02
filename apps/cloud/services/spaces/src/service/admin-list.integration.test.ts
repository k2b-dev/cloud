import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { spacesService } from ".";
import { spacesPublicResources } from "./public-resources";

const suite = databaseSuite();
const DAY = 86_400_000;
const now = new Date("2026-11-30T10:40:00Z");

/**
 * `/admin/spaces` reads one page with a fixed number of statements, whatever the page holds: the page, its count, the
 * figures of the views, the page's activity (open items, last change, the first faces) and the public IDs.
 */
suite("The Spaces administration reads its page in a fixed number of statements", () => {
  const tag = `admin-list-${newShortId()}`;
  const users = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const accessIds = users.map(() => crypto.randomUUID());
  const spaceIds: string[] = [];

  beforeAll(async () => {
    for (const [index, id] of users.entries())
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
        VALUES (${id}::uuid, ${`${tag}-${index}`}, 'local', 'user', ${`Person ${String.fromCharCode(65 + index)} ${tag}`})`;
    for (const [index, name] of ["Werkstatt", "Altes Lager", "Einkauf"].entries()) {
      const [space] = await sql<{ id: string }[]>`
        INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, ${`${tag} ${name}`}) RETURNING id`;
      spaceIds[index] = space!.id;
    }
    // Werkstatt: four people, three open items and one done; Altes Lager: nobody, no items; Einkauf: one person
    for (const [index, user] of users.entries()) {
      await sql`INSERT INTO auth.access (id, user_id, permission) VALUES (${accessIds[index]!}::uuid, ${user}::uuid, 'write')`;
      await sql`INSERT INTO spaces.space_access (space_id, access_id)
        VALUES (${index === 3 ? spaceIds[2]! : spaceIds[0]!}::uuid, ${accessIds[index]!}::uuid)`;
    }
    const [column] = await sql<{ id: string }[]>`
      INSERT INTO spaces.columns (short_id, space_id, name) VALUES (${newShortId()}, ${spaceIds[0]!}::uuid, 'Offen') RETURNING id`;
    for (const done of [false, false, false, true])
      await sql`INSERT INTO spaces.items (short_id, space_id, column_id, title, completed_at, updated_at)
        VALUES (${newShortId()}, ${spaceIds[0]!}::uuid, ${column!.id}::uuid, 'Aufgabe', ${done ? new Date() : null},
          ${new Date("2026-11-29T09:00:00Z")})`;
    // Werkstatt: four changes in the window by two people; Einkauf: one change 60 days ago; Altes Lager: none
    for (const [space, actor, count, at] of [
      [spaceIds[0]!, users[0]!, 3, new Date(now.getTime() - 2 * DAY)],
      [spaceIds[0]!, users[1]!, 1, new Date(now.getTime() - DAY)],
      [spaceIds[2]!, users[3]!, 1, new Date(now.getTime() - 60 * DAY)],
    ] as const)
      await sql`INSERT INTO spaces.activity_events (space_id, actor_kind, actor_id, action, occurrence_count, created_at, last_occurred_at)
        VALUES (${space}::uuid, 'user', ${actor}::uuid, 'item.updated', ${count}, ${at}, ${at})`;
  }, 120_000);

  afterAll(async () => {
    await sql`DELETE FROM spaces.spaces WHERE id = ANY(${spaceIds}::uuid[])`;
    await sql`DELETE FROM auth.access WHERE id = ANY(${accessIds}::uuid[])`;
    await sql`DELETE FROM auth.users WHERE id = ANY(${users}::uuid[])`;
  });

  const read = async (view?: "noaccess" | "quiet") => {
    const [list, summary] = await Promise.all([
      spacesService.space.admin.list({ pagination: { page: 1, perPage: 100 }, filter: { query: tag, view }, now }),
      spacesService.space.admin.summary({ filter: { query: tag }, now }),
    ]);
    const [activity] = await Promise.all([
      spacesService.space.admin.activity({ spaceIds: list.items.map((space) => space.id), now }),
      spacesPublicResources.projectSpaces(list.items),
    ]);
    return { list, summary, activity };
  };

  test("every Space with its open items, changes, last change and first three faces; the views keep the exceptions", async () => {
    const all = await read();
    expect(all.list.items.map((space) => space.name.replace(`${tag} `, ""))).toEqual(["Altes Lager", "Einkauf", "Werkstatt"]);
    expect(all.summary).toMatchObject({ total: 3, orphaned: 1, active: 1 });
    const werkstatt = all.activity.find((entry) => entry.spaceId === spaceIds[0]);
    expect(werkstatt).toMatchObject({ openItems: 3, changes: 4, lastChangeAt: new Date(now.getTime() - DAY).toISOString() });
    expect(werkstatt?.access.map((principal) => principal.name.split(" ")[1])).toEqual(["A", "B", "C"]);
    expect(all.activity.find((entry) => entry.spaceId === spaceIds[1])).toMatchObject({
      openItems: 0,
      changes: 0,
      lastChangeAt: null,
      access: [],
    });
    expect(all.activity.find((entry) => entry.spaceId === spaceIds[2])).toMatchObject({ changes: 0 });

    const nobody = await read("noaccess");
    expect(nobody.list.items.map((space) => space.id)).toEqual([spaceIds[1]!]);
    expect(nobody.list.total).toBe(1);
    const quiet = await read("quiet");
    expect(quiet.list.items.map((space) => space.id)).toEqual([spaceIds[1]!, spaceIds[2]!]);
    expect(quiet.list.total).toBe(2);
  });

  test("the open Space names who wrote in it in the window, most changes first", async () => {
    const writers = await spacesService.space.admin.writers({ spaceId: spaceIds[0]!, now, locale: "en" });
    expect(writers.map((writer) => [writer.name.split(" ")[1], writer.changes])).toEqual([
      ["A", 3],
      ["B", 1],
    ]);
    expect(await spacesService.space.admin.writers({ spaceId: spaceIds[2]!, now, locale: "en" })).toEqual([]);
  });

  test("the page costs five statements: page, count, figures, activity and public IDs", async () => {
    await read();
    const meter = await meterSql();
    try {
      const statements = await meter.during(() => read());
      expect(statements).toHaveLength(5);
    } finally {
      await meter.close();
    }
  });
});
