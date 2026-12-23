import { expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import type { CapabilityActionDefinition } from "@k2b/cloud/contracts";
import { resolveCapabilityResourceReader } from "@k2b/cloud/contracts/capabilities";
import { gridsCapabilities } from "./capabilities";

test("declares bases and their current tables and records without reusing retired types", () => {
  const manifest = compileCapabilityManifest("grids", gridsCapabilities);
  expect(Object.keys(gridsCapabilities.types)).toEqual(["base", "base-table", "base-record"]);
  expect(gridsCapabilities.types.base.pages).toEqual(["/app/grids/:id"]);
  expect(manifest.types.find((t) => t.localId === "base")?.assistant).toEqual({ provider: "base.context", tools: [], skills: [] });
  expect(gridsCapabilities.code.pages).toEqual({ base: "/app/grids/{id}/-/automationen" });
  expect("discussions" in gridsCapabilities).toBe(false);
  expect(Object.fromEntries(manifest.actions.map((action) => [action.localId, action.target]))).toEqual({
    "record.create": "base",
    "record.update": "base",
    "record.finalize": "base",
    "file.upload": "base",
  });
  // The new Grids reuses some of the old Grids' IDs (`base.read`, `record.*`); everything else of the old Grids is gone.
  expect(manifest.queries.map((query) => query.localId).sort()).toEqual([
    "base-record.read",
    "base-table.read",
    "base.context",
    "base.managers",
    "base.read",
    "base.readable",
    "base.search",
    "code.owner.lookup",
    "code.owner.read",
    "record.next-number",
    "record.read",
    "records.list",
  ]);
  for (const event of Object.values(gridsCapabilities.events)) expect(event.subject).toBe("base");
});

test("what the old Grids left behind reads as gone in Core: no reader for its types, a base of the old Grids not found", async () => {
  // Core reads every stored reference through the type's reader: recent searches, /open links, Code owners and names,
  // AI and Spaces references. Without one it shows nothing or "not available", never an error.
  const manifest = compileCapabilityManifest("grids", gridsCapabilities);
  for (const type of ["table", "view", "record", "document"])
    expect(resolveCapabilityResourceReader(manifest, { type: `grids.${type}`, id: "AbC123" })).toBeNull();
  expect(resolveCapabilityResourceReader(manifest, { type: "grids.base", id: crypto.randomUUID() })?.localId).toBe("base.read");
  // An old base shares the type but has a short ID: the reader answers not found, without asking the database, so Core
  // shows it as gone instead of failing on invalid input.
  const read = gridsCapabilities.queries["base.read"];
  expect(read.input.safeParse({ id: "AbC123" }).success).toBe(true);
  const answer = await read.run({ id: "AbC123" }, {} as never);
  expect(answer.ok ? "found" : answer.error.code).toBe("NOT_FOUND");
  // Chat finds discussions only through a declared role: a chat about an old record answers "not found".
  expect(manifest.discussions).toBeUndefined();
  expect(manifest.code?.owners).toEqual(["base"]);
});

// Core reads every Code owner of a page in one batch; an owner of the old Grids (a short ID) must not reach the
// database's uuid cast, or the whole Code overview fails for new Code too.
test("code owners of the old Grids are left out of the batch before any read", async () => {
  const caller = { actor: { kind: "user", user: { id: "u1" } }, accessSubject: { type: "user", userId: "u1" } };
  const answer = await gridsCapabilities.queries["code.owner.read"].run(
    {
      owners: [
        { type: "grids.base", id: "AbC123" },
        { type: "grids.base", id: "Tbl001" },
      ],
    },
    caller as never,
  );
  expect(answer).toEqual({ ok: true, data: { data: { items: [] } } });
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

test("IDs the old Grids used with another meaning declare revision 2, which pauses what was approved for them", () => {
  const manifest = compileCapabilityManifest("grids", gridsCapabilities);
  const revised = [...manifest.queries, ...manifest.actions]
    .filter((operation) => operation.revision !== undefined)
    .map((operation) => [operation.localId, operation.revision]);
  expect(Object.fromEntries(revised)).toEqual({
    "base.read": 2,
    "base.search": 2,
    "record.read": 2,
    "record.create": 2,
    "record.update": 2,
  });
});
