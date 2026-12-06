import { expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { gridsCapabilities } from "./capabilities";
import { BASE_READS, baseLevelFor } from "./frontend/v2/code/access";
import { v2Paths } from "./frontend/v2/paths";

// Core links a base's Code to the page the manifest declares (version cards, the history of what the Code changed, the
// account's page): for a Grids v2 base that is its page "Automationen". "Give access" there proposes the level the
// refused operation needs.

const manifest = compileCapabilityManifest("grids", gridsCapabilities);

test("a v2 base's Code has its page Automationen in the manifest, where Core links it", () => {
  expect(manifest.code).toEqual({
    owners: ["v2_base"],
    ownerRead: "code.owner.read",
    ownerLookup: "code.owner.lookup",
    pages: { v2_base: v2Paths.automations("{id}") },
  });
  expect(v2Paths.automations("{id}")).toBe("/app/grids/v2/{id}/-/automationen");
});

test("a refused Query at a base proposes Read, a refused Action Edit, as the manifest declares them", () => {
  const at = <T extends { localId: string; target?: string }>(operations: T[]) =>
    operations
      .filter((operation) => operation.target === "v2_base")
      .map((operation) => `grids.${operation.localId}`)
      .sort();
  expect([...BASE_READS].sort()).toEqual(at(manifest.queries));
  for (const action of at(manifest.actions)) expect(baseLevelFor(action)).toBe("write");
  for (const query of BASE_READS) expect(baseLevelFor(query)).toBe("read");
});
