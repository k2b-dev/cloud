/** Select the final test target before importing application data code. */
import {
  bindProcessApplicationId,
  clearProcessApplicationId,
  getProcessApplicationId,
} from "../../packages/cloud/src/_internal/process-identity";
import { closePlatformClients } from "../../packages/cloud/src/runtime/clients";
import { bindConnections, connections, hasConnections } from "../../packages/cloud/src/runtime/connections";
import { bindTransactionPoolGuard, hasTransactionPoolGuard } from "./transaction-pool-guard";

export const initializeTestPlatform = async (appId = hasConnections() ? connections().appId : "integration-test"): Promise<void> => {
  const guarded = hasTransactionPoolGuard();
  await closePlatformClients();
  bindConnections(undefined);
  const { initializePlatform } = await import("../../packages/cloud/src/start");
  await initializePlatform({ appId, source: "env" });
  // A test that selects another database or a meter keeps the guard its preload bound.
  if (guarded) bindTransactionPoolGuard();
};

export { connectNats } from "../../packages/cloud/src/_internal/nats-connection";
/** Prepares inside the test of another application what the functions do only in Core, such as giving a person an account. */
export const asCore = async <T>(run: () => Promise<T>): Promise<T> => {
  const appId = getProcessApplicationId();
  clearProcessApplicationId();
  bindProcessApplicationId("core");
  try {
    return await run();
  } finally {
    clearProcessApplicationId();
    if (appId) bindProcessApplicationId(appId);
  }
};

export { getProcessNats } from "../../packages/cloud/src/_internal/process-sync";
export { stubConnections } from "../../packages/cloud/src/runtime/connections.test-fixture";
export { bindProcessApplicationId, clearProcessApplicationId };
