import { afterAll, beforeAll, describe, expect, setDefaultTimeout } from "bun:test";
import { sql } from "@k2b/cloud";
import { assertResourceOpenLink } from "@k2b/cloud/capabilities/testing";
import { type CapabilityExecutionContext, UniversalSearchDataSchema, UniversalSearchInputSchema, type User } from "@k2b/cloud/contracts";
import { createAccess } from "@k2b/cloud/server";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { gridsCapabilities } from "../capabilities";

// Global search reaches Grids through base.search: a base its reader may read, found by part of its name, and the
// lookup of recent bases, where references of the old Grids drop out quietly.
const postgresTest = testFor("database");
if (testInfra.database) setDefaultTimeout(60_000);

const person = (id: string, name: string): User => ({
  id,
  uid: `grids-search-${id}`,
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: name,
  sn: "Search",
  displayName: `${name} Search`,
  mail: null,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
});
const contextOf = (user: User): CapabilityExecutionContext => ({
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  user,
  locale: "de",
  requestId: "grids-search",
  origin: "app",
  signal: new AbortController().signal,
});

describe("global search finds Grids bases", () => {
  const anna = person(crypto.randomUUID(), "Anna");
  const ben = person(crypto.randomUUID(), "Ben");
  /** A base Anna may read, as the base pages create it: the directory row and one grant. */
  const baseOf = async (name: string, reader: User, deleted = false) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO grids.v2_bases (name, created_by, deleted_at) VALUES (${name}, ${reader.id}::uuid, ${deleted ? new Date() : null})
      RETURNING id::text AS id`;
    const grant = await createAccess({ principal: { type: "user", userId: reader.id }, permission: "read" }, sql);
    if (!grant.ok) throw new Error(grant.error.message);
    await sql`INSERT INTO grids.v2_base_access (base_id, access_id) VALUES (${row!.id}::uuid, ${grant.data.id}::uuid)`;
    return row!.id;
  };
  /** The query as Core's search calls it: input checked against the declared schema, data against the result schema. */
  const search = async (user: User, input: Record<string, unknown>) => {
    const query = gridsCapabilities.queries["base.search"];
    const result = await query.run(UniversalSearchInputSchema.parse({ tags: [], limit: 10, ...input }), contextOf(user));
    if (!result.ok) throw new Error("base.search failed");
    return UniversalSearchDataSchema.parse(result.data.data);
  };

  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
  beforeAll(async () => {
    if (!testInfra.database) return;
    database = await useMigratedDatabase("grids_v2_search");
    for (const user of [anna, ben])
      await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user')`;
  });
  afterAll(async () => {
    await database?.drop();
  });

  postgresTest("a base its reader may read, by part of its name, in one statement, opening its page", async () => {
    const werkstatt = await baseOf("Werkstatt Rechnungen", anna);
    await baseOf("Werkstatt Archiv", anna, true);
    await baseOf("Werkstatt Ben", ben);
    const meter = await meterSql();
    let found: Awaited<ReturnType<typeof search>> = [];
    try {
      expect(
        await meter.during(async () => {
          found = await search(anna, { query: "werkstatt", tags: ["grid"] });
        }),
      ).toHaveLength(1);
    } finally {
      await meter.close();
    }
    expect(found.map((view) => view.title)).toEqual(["Werkstatt Rechnungen"]);
    expect(found[0]).toMatchObject({ ref: { type: "grids.v2_base", id: werkstatt }, tag: "grid" });
    expect(found[0]?.location).toBeUndefined();
    expect(found[0]?.links).toEqual([{ rel: "open", href: `/app/grids/${werkstatt}` }]);
    assertResourceOpenLink({ links: found[0]?.links ?? [] });
    expect(await search(ben, { query: "Rechnungen" })).toEqual([]);
  });

  postgresTest("recent searches: bases of the old Grids drop out quietly beside a base of the new Grids", async () => {
    const lager = await baseOf("Lager", anna);
    const found = await search(anna, {
      query: "ignored",
      refs: [
        { type: "grids.base", id: "AbC123" },
        { type: "grids.record", id: "Rec001" },
        { type: "grids.v2_base", id: lager },
        { type: "grids.v2_base", id: crypto.randomUUID() },
      ],
    });
    expect(found.map((view) => view.ref)).toEqual([{ type: "grids.v2_base", id: lager }]);
    expect(await search(anna, { query: "", refs: [{ type: "grids.base", id: "AbC123" }] })).toEqual([]);
  });
});
