import { beforeAll, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, UniversalSearchDataSchema, UserSchema } from "@k2b/cloud/contracts";
import { withAuthority } from "@/permissions.test-fixture";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { testFor, testInfra } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { spacesCapabilities } from "./capabilities";
import { migrate } from "./migrate";

const postgresTest = testFor("database");
beforeAll(async () => {
  if (testInfra.database) await migrate();
}, 30_000);

postgresTest(
  "one lookup describes Spaces, tasks and events with search places and bounded SQL, excluding deleted/revoked refs",
  async () => {
    const userId = crypto.randomUUID();
    const user = UserSchema.parse({
      id: userId,
      uid: `lookup-${userId}`,
      provider: "local",
      profile: "user",
      roles: ["user"],
      displayName: "Search reader",
      givenname: "Search",
      sn: "Reader",
      mail: null,
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    });
    const context: CapabilityExecutionContext = withAuthority({
      actor: { kind: "user", user },
      accessSubject: { type: "user", userId },
      user,
      locale: "en",
      requestId: "lookup-test",
      origin: "app",
      signal: new AbortController().signal,
    });
    const spaceId = crypto.randomUUID();
    const shortId = testShortId();
    const accessId = crypto.randomUUID();
    const columnId = crypto.randomUUID();
    const items = Array.from({ length: 19 }, () => ({ id: crypto.randomUUID(), shortId: testShortId() }));
    const refs = [{ type: "spaces.space", id: shortId }, ...items.map((item) => ({ type: "spaces.item", id: item.shortId }))];
    try {
      await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${user.uid}, 'local', 'user')`;
      await sql`INSERT INTO spaces.spaces (id, short_id, name) VALUES (${spaceId}::uuid, ${shortId}, 'Project planning')`;
      await sql`INSERT INTO auth.access (id, user_id, permission) VALUES (${accessId}::uuid, ${userId}::uuid, 'read')`;
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${accessId}::uuid)`;
      await sql`INSERT INTO spaces.columns (id, short_id, space_id, name) VALUES (${columnId}::uuid, ${testShortId()}, ${spaceId}::uuid, 'Open')`;
      for (const [index, item] of items.entries())
        await sql`INSERT INTO spaces.items (id, short_id, space_id, column_id, title, starts_at, ends_at) VALUES (${item.id}::uuid, ${item.shortId}, ${spaceId}::uuid, ${columnId}::uuid, 'Planning', ${index === 0 ? "2026-01-01T10:00:00Z" : null}::timestamptz, ${index === 0 ? "2026-01-01T11:00:00Z" : null}::timestamptz)`;
      const query = spacesCapabilities.queries["space.search"];
      expect(query.universalSearch.lookup).toBe(true);
      const read = async (count: number) => {
        const result = await query.run(
          {
            query: "ignored",
            tags: ["todo"],
            scope: { type: "spaces.space", id: testShortId() },
            limit: count,
            refs: refs.slice(0, count),
          },
          context,
        );
        if (!result.ok) throw new Error(result.error.message);
        return UniversalSearchDataSchema.parse(result.data.data);
      };
      const meter = await meterSql();
      try {
        expect(await meter.during(() => read(2))).toHaveLength(9);
        expect(await meter.during(() => read(20))).toHaveLength(9);
        const readRefs = (requested: typeof refs) => query.run({ query: "", tags: [], limit: requested.length, refs: requested }, context);
        expect(await meter.during(() => readRefs(refs.filter((ref) => ref.type === "spaces.space")))).toHaveLength(3);
        expect(await meter.during(() => readRefs(refs.filter((ref) => ref.type === "spaces.item")))).toHaveLength(6);
        const foreign = [
          { type: "other.item", id: items[0]!.shortId },
          { type: "spaces.foreign", id: items[0]!.shortId },
        ];
        expect(await meter.during(() => readRefs(foreign))).toHaveLength(0);
        expect(await readRefs(foreign)).toMatchObject({ ok: true, data: { data: [] } });
      } finally {
        await meter.close();
      }
      const rows = await read(20);
      expect(rows).toHaveLength(20);
      const found = await spacesCapabilities.queries["item.search"].run({ query: "", tags: [], limit: 100 }, context);
      if (!found.ok) throw new Error(found.error.message);
      expect(rows.filter((row) => row.ref.type === "spaces.item")).toEqual(found.data.data);
      expect(rows.find((row) => row.ref.type === "spaces.item")?.location).toBe("Project planning");
      expect(rows.find((row) => row.ref.id === items[0]!.shortId)?.tag).toBe("event");
      expect(rows.find((row) => row.ref.id === items[1]!.shortId)?.tag).toBe("task");
      await sql`DELETE FROM spaces.items WHERE id = ${items[0]!.id}::uuid`;
      expect(await read(20)).toHaveLength(19);
      await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
      expect(await read(20)).toEqual([]);
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id = ${spaceId}::uuid`;
      await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  },
);
