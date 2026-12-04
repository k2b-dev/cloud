import { createRuntimeLifecycle, stopRuntimeResources } from "@k2b/cloud/services";
import { stopBoundedQueryPool } from "./service/bounded-query";
import { startControlledDestructionJobs, stopControlledDestructionJobs } from "./service/controlled-destruction";
import { startEvidenceExportJobs, stopEvidenceExportJobs } from "./service/evidence-exports";
import { startFieldIndexMaintenance, stopFieldIndexMaintenance } from "./service/field-index-maintenance";
import { getQuerySettings } from "./service/query-settings";
import { startRecordEventOutbox, stopRecordEventOutbox } from "./service/record-event-outbox";
import { startExternalRecordOperationRetention, stopExternalRecordOperationRetention } from "./service/record-external-identity";
import { startWorkflowRuntime, stopWorkflowRuntime } from "./service/workflow-runtime";
import { startV2Changes, stopV2Changes } from "./v2/changes";
import { startV2FileSweep, stopV2FileSweep } from "./v2/file-sweep";
import { startV2OrphanSweep, stopV2OrphanSweep } from "./v2/orphan-sweep";
import { retentionBackupHoldGuard, retentionPurgeGuard, retentionSchemaHoldGuard } from "./v2/retention-guard";
import { startV2Transfers, stopV2Transfers } from "./v2/transfer-jobs";
import { installPurgeGuard, installRecordPurgeGuard, installSchemaHoldGuard } from "./v2/trash-contracts";

/** Background work only: maintenance quiesce stops and starts it while requests keep being answered. */
const background = createRuntimeLifecycle({
  start: async () => {
    await getQuerySettings();
    await startControlledDestructionJobs();
    await startEvidenceExportJobs();
    await startExternalRecordOperationRetention();
    await startWorkflowRuntime();
    await startRecordEventOutbox();
    await startV2Changes();
    await startV2OrphanSweep();
    await startV2FileSweep();
    await startV2Transfers();
    startFieldIndexMaintenance();
  },
  stop: () =>
    stopRuntimeResources([
      stopFieldIndexMaintenance,
      stopRecordEventOutbox,
      stopV2Changes,
      stopV2OrphanSweep,
      stopV2FileSweep,
      stopV2Transfers,
      stopWorkflowRuntime,
      stopExternalRecordOperationRetention,
      stopControlledDestructionJobs,
      stopEvidenceExportJobs,
    ]),
});

/** The Grids process runtime: its background work, and at process stop also the read-query pool that serves requests. */
export const gridsRuntime = {
  start: async () => {
    installSchemaHoldGuard(retentionSchemaHoldGuard);
    installPurgeGuard(retentionBackupHoldGuard);
    installRecordPurgeGuard(retentionPurgeGuard);
    await background.start();
  },
  stop: () => stopRuntimeResources([background.stop, stopBoundedQueryPool]),
};
