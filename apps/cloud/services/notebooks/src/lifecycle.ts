import type { AppLifecycle } from "@k2b/cloud/contracts";
import { requireIdentityAccessEvents } from "@k2b/cloud/events";
import { notebooksCapabilities } from "./capabilities";
import { migrate } from "./migrate";
import { notebooksService, reindexRuntime, snapshotRuntime, yjsSnapshotWorker } from "./service";
import { snapshotAllowlist } from "./service/backup";
import { prepareNoteRestoreLocks } from "./service/notes";
import { takeOverNotebookAccounts } from "./service/service-accounts";
import { workspaceOutbox } from "./service/workspace-events";
import { drainNotebookConnections } from "./ws";

export const notebooksLifecycle: AppLifecycle = {
  setup: async () => {
    await migrate();
    await takeOverNotebookAccounts(notebooksCapabilities);
  },
  start: async () => {
    await prepareNoteRestoreLocks();
    await requireIdentityAccessEvents();
    await snapshotAllowlist();
    await yjsSnapshotWorker.start();
    try {
      await reindexRuntime.start();
      await snapshotRuntime.start();
      workspaceOutbox.start();
    } catch (error) {
      await snapshotRuntime.stop();
      await reindexRuntime.stop();
      await yjsSnapshotWorker.stop();
      throw error;
    }
  },
  stop: async () => {
    await drainNotebookConnections();
    await snapshotRuntime.stop();
    await reindexRuntime.stop();
    await yjsSnapshotWorker.stop();
    await workspaceOutbox.notify();
    await workspaceOutbox.stop();
    await notebooksService.note.annotations.close();
  },
};
