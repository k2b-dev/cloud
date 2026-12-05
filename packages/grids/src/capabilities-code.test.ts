import { expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { gridsCapabilities } from "./capabilities";
import { v2Paths } from "./frontend/v2/paths";

// Core links a base's Code to the page the manifest declares (version cards, the history of what the Code changed, the
// account's page): for a Grids v2 base that is its page "Automationen".

test("a v2 base's Code has its page Automationen in the manifest, where Core links it", () => {
  const manifest = compileCapabilityManifest("grids", gridsCapabilities);
  expect(manifest.code).toEqual({ owners: ["v2_base"], pages: { v2_base: v2Paths.automations("{id}") } });
  expect(v2Paths.automations("{id}")).toBe("/app/grids/v2/{id}/-/automationen");
});
