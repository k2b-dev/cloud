/** Select the final test target before importing application data code. */
import { closePlatformClients } from "../../packages/cloud/src/runtime/clients";
import { bindConnections, connections, hasConnections } from "../../packages/cloud/src/runtime/connections";

export const initializeTestPlatform = async (appId = hasConnections() ? connections().appId : "integration-test"): Promise<void> => {
  await closePlatformClients();
  bindConnections(undefined);
  const { initializePlatform } = await import("../../packages/cloud/src/start");
  await initializePlatform({ appId, source: "env" });
};

export { connectNats } from "../../packages/cloud/src/_internal/nats-connection";
export { bindProcessApplicationId, clearProcessApplicationId } from "../../packages/cloud/src/_internal/process-identity";
export { getProcessNats } from "../../packages/cloud/src/_internal/process-sync";
export { bindPlatformClients } from "../../packages/cloud/src/runtime/clients";
export { stubConnections } from "../../packages/cloud/src/runtime/connections.test-fixture";
export { requestSql, withRequestSql } from "../../packages/cloud/src/runtime/request-sql";
export { switchSourceOwner } from "../../packages/cloud/src/services/account-source/owner";
export { processQuiesce } from "../../packages/cloud/src/services/runtime-quiesce";
