import { registerSettings, toLegacySettingDefs } from "@k2b/cloud/services/settings/defaults";
import { initializePlatform } from "../../../../../../../packages/cloud/src/start";
import { reconcileCodeJobs } from "../runner-jobs";
import { createCodeRunnerRoutes } from "../runner-routes";
import { CODE_SETTINGS } from "../settings";
import { sweepFilePieces } from "./piece-steps";

// One Core process: the runner routes and the part of the recovery that ends jobs and removes their files.
registerSettings(toLegacySettingDefs(CODE_SETTINGS));
await initializePlatform({ appId: "core", source: "env" });
const router = createCodeRunnerRoutes();
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => router.fetch(request) });
console.log(`port ${server.port}`);
while (true) {
  await reconcileCodeJobs();
  await sweepFilePieces();
  await Bun.sleep(100);
}
