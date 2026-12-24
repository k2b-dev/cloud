import { beforeAll } from "bun:test";
import { sql } from "@k2b/cloud";
import { createAppEventTestHarness, installLiveOutbox } from "@k2b/cloud/events/testing";
import { initializeTestPlatform, testInfra } from "../../../../../scripts/fixtures/test-infra";

// Directly mounted routers still represent Grids, including credential scope prefixes.
await initializeTestPlatform("grids");

beforeAll(async () => {
  if (!testInfra.database) return;
  const { gridsCapabilities } = await import("../src/capabilities");
  createAppEventTestHarness("grids", gridsCapabilities);
  await installLiveOutbox(sql);
});
