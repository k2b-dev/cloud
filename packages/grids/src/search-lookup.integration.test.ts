import { beforeAll, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, UniversalSearchDataSchema, UserSchema } from "@k2b/cloud/contracts";
import { meterSql } from "../../../scripts/fixtures/sql-meter";
import { testFor, testInfra } from "../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../scripts/fixtures/test-short-id";
import { gridsCapabilities } from "./capabilities";
import { migrate } from "./migrate";

const postgresTest = testFor("database");
beforeAll(async () => {
  if (testInfra.database) await migrate();
}, 30_000);

postgresTest("recent bases use the search view, omit deleted/revoked refs and keep a fixed SQL budget", async () => {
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
  const context: CapabilityExecutionContext = {
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId },
    user,
    locale: "en",
    requestId: "lookup-test",
    origin: "app",
    signal: new AbortController().signal,
  };
  const ids = Array.from({ length: 20 }, () => ({ id: crypto.randomUUID(), shortId: testShortId(), accessId: crypto.randomUUID() }));
  try {
    await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${userId}::uuid, ${user.uid}, 'local', 'user')`;
    for (const entry of ids) {
      await sql`INSERT INTO grids.bases (id, short_id, name) VALUES (${entry.id}::uuid, ${entry.shortId}, 'Lookup base')`;
      await sql`INSERT INTO auth.access (id, user_id, permission) VALUES (${entry.accessId}::uuid, ${userId}::uuid, 'read')`;
      await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${entry.id}::uuid, ${entry.accessId}::uuid)`;
    }
    const query = gridsCapabilities.queries["base.search"];
    expect(query.universalSearch.lookup).toBe(true);
    const read = async (count: number) => {
      const result = await query.run(
        { query: "ignored", tags: [], limit: count, refs: ids.slice(0, count).map((entry) => ({ type: "grids.base", id: entry.shortId })) },
        context,
      );
      if (!result.ok) throw new Error("Search lookup failed");
      return UniversalSearchDataSchema.parse(result.data.data);
    };
    const meter = await meterSql();
    try {
      expect(await meter.during(() => read(1))).toHaveLength(2);
      expect(await meter.during(() => read(20))).toHaveLength(2);
    } finally {
      await meter.close();
    }
    const found = await query.run({ query: ids[0]!.shortId, tags: [], limit: 1 }, context);
    if (!found.ok) throw new Error("Search failed");
    expect(await read(1)).toEqual(found.data.data);
    await sql`UPDATE grids.bases SET deleted_at = '2026-01-01T00:00:00Z' WHERE id = ${ids[0]!.id}::uuid`;
    await sql`DELETE FROM auth.access WHERE id = ${ids[1]!.accessId}::uuid`;
    const remaining = await read(20);
    expect(remaining).toHaveLength(18);
    expect(remaining.map((row) => row.ref.id)).not.toContain(ids[0]!.shortId);
    expect(remaining.map((row) => row.ref.id)).not.toContain(ids[1]!.shortId);
  } finally {
    for (const entry of ids) {
      await sql`DELETE FROM grids.bases WHERE id = ${entry.id}::uuid`;
      await sql`DELETE FROM auth.access WHERE id = ${entry.accessId}::uuid`;
    }
    await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  }
});
