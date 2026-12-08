import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { assertResourceOpenLink, compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import {
  type CapabilityActionDefinition,
  type CapabilityExecutionContext,
  UniversalSearchDataSchema,
  UniversalSearchInputSchema,
  type User,
} from "@k2b/cloud/contracts";
import { resolveCapabilityResourceReader } from "@k2b/cloud/contracts/capabilities";
import { createAccess } from "@k2b/cloud/server";
import { meterSql } from "../../../scripts/fixtures/sql-meter";
import { testFor, testInfra } from "../../../scripts/fixtures/test-infra";
import { gridsCapabilities } from "./capabilities";
import { migrate } from "./migrate";

const postgresTest = testFor("database");
if (testInfra.database) setDefaultTimeout(60_000);

test("declares only the new Grids: its base as the one type, no discussions, nothing of the old Grids", () => {
  const manifest = compileCapabilityManifest("grids", gridsCapabilities);
  expect(Object.keys(gridsCapabilities.types)).toEqual(["v2_base"]);
  expect(gridsCapabilities.types.v2_base.pages).toEqual(["/app/grids/:id"]);
  expect(gridsCapabilities.code.pages).toEqual({ v2_base: "/app/grids/{id}/-/automationen" });
  expect("discussions" in gridsCapabilities).toBe(false);
  expect(Object.fromEntries(manifest.actions.map((action) => [action.localId, action.target]))).toEqual({
    "v2.record.create": "v2_base",
    "v2.record.update": "v2_base",
    "v2.record.finalize": "v2_base",
    "v2.file.upload": "v2_base",
  });
  const old = /^(base\.(list|read|containers)|table\.|view\.|record\.|records\.|gql\.|document\.|workflow\.|form\.)/;
  expect([...manifest.queries, ...manifest.actions].map((operation) => operation.localId).filter((id) => old.test(id))).toEqual([]);
  for (const event of Object.values(gridsCapabilities.events)) expect(event.subject).toBe("v2_base");
});

test("what the old Grids left behind reads as gone in Core: no reader for its types, no discussions, no Code owner", () => {
  // Core reads every stored reference through the type's reader: recent searches, /open links, Code owners and names,
  // AI and Spaces references. Without one it shows nothing or "not available", never an error.
  const manifest = compileCapabilityManifest("grids", gridsCapabilities);
  for (const type of ["base", "table", "view", "record", "document"])
    expect(resolveCapabilityResourceReader(manifest, { type: `grids.${type}`, id: "AbC123" })).toBeNull();
  expect(resolveCapabilityResourceReader(manifest, { type: "grids.v2_base", id: crypto.randomUUID() })?.localId).toBe("v2.base.read");
  // Chat finds discussions only through a declared role: a chat about an old record answers "not found".
  expect(manifest.discussions).toBeUndefined();
  expect(manifest.code?.owners).toEqual(["v2_base"]);
});

test("uses explicit policies instead of remembered approvals", () => {
  const rememberable = (Object.entries(gridsCapabilities.actions) as Array<[string, CapabilityActionDefinition]>)
    .filter(([, action]) => action.approval === "rememberable")
    .map(([localId]) => localId);
  expect(rememberable).toEqual([]);
});

test("global search reaches Grids through base.search with the grid facet, and looks up recent bases", () => {
  const manifest = compileCapabilityManifest("grids", gridsCapabilities);
  const searches = manifest.queries.filter((query) => query.universalSearch);
  expect(searches.map((query) => query.localId)).toEqual(["base.search"]);
  expect(searches[0]?.universalSearch).toMatchObject({
    lookup: true,
    tags: [expect.objectContaining({ tag: "grid", aliases: ["grids"] })],
  });
});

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
  const bases: string[] = [];
  const accesses: string[] = [];
  /** A base Anna may read, as the base pages create it: the directory row and one grant. */
  const baseOf = async (name: string, reader: User, deleted = false) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO grids.v2_bases (name, created_by, deleted_at) VALUES (${name}, ${reader.id}::uuid, ${deleted ? new Date() : null})
      RETURNING id::text AS id`;
    const grant = await createAccess({ principal: { type: "user", userId: reader.id }, permission: "read" }, sql);
    if (!grant.ok) throw new Error(grant.error.message);
    await sql`INSERT INTO grids.v2_base_access (base_id, access_id) VALUES (${row!.id}::uuid, ${grant.data.id}::uuid)`;
    bases.push(row!.id);
    accesses.push(grant.data.id);
    return row!.id;
  };
  /** The query as Core's search calls it: input checked against the declared schema, data against the result schema. */
  const search = async (user: User, input: Record<string, unknown>) => {
    const query = gridsCapabilities.queries["base.search"];
    const result = await query.run(UniversalSearchInputSchema.parse({ tags: [], limit: 10, ...input }), contextOf(user));
    if (!result.ok) throw new Error("base.search failed");
    return UniversalSearchDataSchema.parse(result.data.data);
  };

  beforeAll(async () => {
    if (!testInfra.database) return;
    await migrate();
    for (const user of [anna, ben])
      await sql`INSERT INTO auth.users (id, uid, provider, profile) VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user')`;
  });
  afterAll(async () => {
    if (!testInfra.database) return;
    await sql`DELETE FROM grids.v2_base_access WHERE base_id = ANY(${sql.array(bases, "uuid")})`;
    await sql`DELETE FROM grids.v2_bases WHERE id = ANY(${sql.array(bases, "uuid")})`;
    await sql`DELETE FROM auth.access WHERE id = ANY(${sql.array(accesses, "uuid")})`;
    await sql`DELETE FROM auth.users WHERE id = ANY(${sql.array([anna.id, ben.id], "uuid")})`;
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
    expect(found[0]).toMatchObject({ ref: { type: "grids.v2_base", id: werkstatt }, tag: "grid", location: "Grids" });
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
