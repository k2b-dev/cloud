import { expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import type { CapabilityActionDefinition } from "@k2b/cloud/contracts";
import { resolveCapabilityResourceReader } from "@k2b/cloud/contracts/capabilities";
import { gridsCapabilities } from "./capabilities";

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

test("base.search has a new meaning: revision 2 pauses what was approved for the old Grids' base.search", () => {
  const manifest = compileCapabilityManifest("grids", gridsCapabilities);
  expect(manifest.queries.find((query) => query.localId === "base.search")?.revision).toBe(2);
});
