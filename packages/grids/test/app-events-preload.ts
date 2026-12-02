import { beforeAll } from "bun:test";
import { sql } from "@k2b/cloud";
import { createAppEventTestHarness, installLiveOutbox } from "@k2b/cloud/events/testing";
import { initializeTestPlatform, testInfra } from "../../../scripts/fixtures/test-infra";

// Offline query compilation still needs native SQL fragments, pointed at the fixture's closed loopback port.
if (!Object.values(testInfra).some(Boolean)) await initializeTestPlatform("grids");

beforeAll(async () => {
  if (!testInfra.database) return;
  const { gridsCapabilities } = await import("../src/capabilities");
  createAppEventTestHarness("grids", gridsCapabilities);
  await installLiveOutbox(sql);
});
