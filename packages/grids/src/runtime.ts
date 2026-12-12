import { createRuntimeLifecycle, stopRuntimeResources } from "@k2b/cloud/services";
import { stopBoundedQueryPool } from "./v2/bounded-query";
import { startV2Changes, stopV2Changes } from "./v2/changes";
import { startV2Destructions, stopV2Destructions } from "./v2/destruction-jobs";
import { startV2FileSweep, stopV2FileSweep } from "./v2/file-sweep";
import { startV2OrphanSweep, stopV2OrphanSweep } from "./v2/orphan-sweep";
import { getQuerySettings } from "./v2/query-settings";
import { installRetentionGuards } from "./v2/retention-guard";
import { startV2Transfers, stopV2Transfers } from "./v2/transfer-jobs";

/** Background work only: maintenance quiesce stops and starts it while requests keep being answered. */
const background = createRuntimeLifecycle({
  start: async () => {
    await getQuerySettings();
    await startV2Changes();
    await startV2OrphanSweep();
    await startV2FileSweep();
    await startV2Transfers();
    await startV2Destructions();
  },
  stop: () => stopRuntimeResources([stopV2Changes, stopV2OrphanSweep, stopV2FileSweep, stopV2Transfers, stopV2Destructions]),
});

/** The Grids process runtime: its background work, and at process stop also the read-query pool that serves requests. */
export const gridsRuntime = {
  start: async () => {
    installRetentionGuards();
    await background.start();
  },
  stop: () => stopRuntimeResources([background.stop, stopBoundedQueryPool]),
};
