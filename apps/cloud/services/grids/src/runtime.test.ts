import { afterEach, expect, type Mock, spyOn, test } from "bun:test";
import { processQuiesce } from "@k2b/cloud/services/runtime-quiesce";
import { gridsRuntime } from "./runtime";
import * as boundedQuery from "./v2/bounded-query";
import * as changes from "./v2/changes";
import * as destructions from "./v2/destruction-jobs";
import * as fileSweep from "./v2/file-sweep";
import * as orphans from "./v2/orphan-sweep";
import * as querySettings from "./v2/query-settings";
import { retentionBaseGuard, retentionPurgeGuard, retentionSchemaHoldGuard } from "./v2/retention-guard";
import * as transfers from "./v2/transfer-jobs";
import * as trashContracts from "./v2/trash-contracts";

const spies: Mock<(...args: never[]) => unknown>[] = [];
const stub = <T extends object>(module: T, name: keyof T & string) => {
  const spy = spyOn(module, name as never).mockImplementation((async () => undefined) as never);
  spies.push(spy as never);
  return spy;
};

afterEach(async () => {
  await processQuiesce.resume();
  await gridsRuntime.stop();
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test("maintenance quiesce stops the background work of Grids but keeps the read-query pool", async () => {
  const installSchemaGuard = stub(trashContracts, "installSchemaHoldGuard");
  const installBackupGuard = stub(trashContracts, "installPurgeGuard");
  const installRecordGuard = stub(trashContracts, "installRecordPurgeGuard");
  stub(querySettings, "getQuerySettings");
  for (const [module, names] of [
    [changes, ["startV2Changes", "stopV2Changes"]],
    [orphans, ["startV2OrphanSweep", "stopV2OrphanSweep"]],
  ] as const)
    for (const name of names) stub(module as Record<string, unknown>, name);
  const startFiles = stub(fileSweep, "startV2FileSweep");
  const stopFiles = stub(fileSweep, "stopV2FileSweep");
  const startTransfers = stub(transfers, "startV2Transfers");
  const stopTransfers = stub(transfers, "stopV2Transfers");
  const startDestructions = stub(destructions, "startV2Destructions");
  const stopDestructions = stub(destructions, "stopV2Destructions");
  const stopPool = stub(boundedQuery, "stopBoundedQueryPool");

  await gridsRuntime.start();
  expect(installSchemaGuard).toHaveBeenCalledWith(retentionSchemaHoldGuard);
  expect(installBackupGuard).toHaveBeenCalledTimes(1);
  expect(installBackupGuard).toHaveBeenCalledWith(retentionBaseGuard);
  expect(installRecordGuard).toHaveBeenCalledWith(retentionPurgeGuard);
  expect(startTransfers).toHaveBeenCalledTimes(1);
  expect(startDestructions).toHaveBeenCalledTimes(1);
  expect(startFiles).toHaveBeenCalledTimes(1);
  expect(await processQuiesce.quiesce()).toEqual([]);
  expect(stopTransfers).toHaveBeenCalledTimes(1);
  expect(stopDestructions).toHaveBeenCalledTimes(1);
  expect(stopFiles).toHaveBeenCalledTimes(1);
  expect(stopPool).not.toHaveBeenCalled();
  expect(await processQuiesce.resume()).toEqual([]);
  expect(startTransfers).toHaveBeenCalledTimes(2);
  expect(startDestructions).toHaveBeenCalledTimes(2);
  expect(startFiles).toHaveBeenCalledTimes(2);

  await gridsRuntime.stop();
  expect(stopTransfers).toHaveBeenCalledTimes(2);
  expect(stopDestructions).toHaveBeenCalledTimes(2);
  expect(stopFiles).toHaveBeenCalledTimes(2);
  expect(stopPool).toHaveBeenCalledTimes(1);
});
