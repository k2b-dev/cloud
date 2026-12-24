import { expect, spyOn } from "bun:test";
import { startProcessSync } from "@k2b/cloud";
import type { CloudLifecycleContext } from "@k2b/cloud/contracts";
import * as events from "@k2b/cloud/events";
import { logger } from "@k2b/cloud/services";
import { parseNetworkAllowlist } from "@k2b/cloud/shared";
import { getProcessNats } from "../../../../../scripts/fixtures/platform";
import { initializeTestPlatform, testFor, testSyncNamespace } from "../../../../../scripts/fixtures/test-infra";
import { notebooksLifecycle } from "./lifecycle";
import { reindexRuntime, snapshotRuntime, yjsSnapshotWorker } from "./service";
import * as backup from "./service/backup";
import { workspaceOutbox } from "./service/workspace-events";

const integration = testFor("nats");

/** Keep workers idle; measure real startup and mutex provisioning only. */
const fixture = async () => {
  const namespace = process.env.SYNC_NAMESPACE;
  process.env.SYNC_NAMESPACE = testSyncNamespace("notebooks-start");
  await initializeTestPlatform("notebooks");
  const processSync = await startProcessSync({ application: "notebooks" });
  const connection = getProcessNats();
  const mutexes = new Map<string, ReturnType<typeof processSync.sync.mutex>>();
  const declareMutex = processSync.sync.mutex.bind(processSync.sync);
  const declarations = spyOn(processSync.sync, "mutex").mockImplementation((options) => {
    const handle = declareMutex(options);
    mutexes.set(options.id, handle);
    return handle;
  });
  const starts = [
    spyOn(events, "requireIdentityAccessEvents").mockResolvedValue(),
    spyOn(backup, "snapshotAllowlist").mockResolvedValue(parseNetworkAllowlist([])),
    spyOn(yjsSnapshotWorker, "start").mockResolvedValue(),
    spyOn(reindexRuntime, "start").mockResolvedValue(),
    spyOn(snapshotRuntime, "start").mockResolvedValue(),
    spyOn(workspaceOutbox, "start").mockImplementation(() => {}),
  ];
  const notify = spyOn(workspaceOutbox, "notify").mockResolvedValue();
  const context: CloudLifecycleContext = {
    sync: processSync.sync,
    logger,
    runtime: { apps: [] },
    settings: {
      async get() {
        throw new Error("unexpected_settings_read");
      },
      async set() {
        throw new Error("unexpected_settings_write");
      },
    },
  };
  return {
    connection,
    mutexes,
    context,
    starts,
    async stop() {
      try {
        await notebooksLifecycle.stop?.(context);
      } finally {
        declarations.mockRestore();
        notify.mockRestore();
        for (const start of starts) start.mockRestore();
        try {
          await processSync.stop();
        } finally {
          if (namespace === undefined) delete process.env.SYNC_NAMESPACE;
          else process.env.SYNC_NAMESPACE = namespace;
          await initializeTestPlatform("notebooks");
        }
      }
    },
  };
};

integration("Notebooks startup provisions the restore mutex before its first acquisition", async () => {
  const f = await fixture();
  const creates: string[] = [];
  const request = f.connection.request.bind(f.connection);
  const meter = spyOn(f.connection, "request").mockImplementation((subject, data, options) => {
    if (subject.startsWith("$JS.API.STREAM.CREATE.")) creates.push(subject);
    return request(subject, data, options);
  });
  try {
    await notebooksLifecycle.start?.(f.context);
    const startupCreates = [...creates];
    creates.length = 0;
    expect([...f.mutexes.keys()]).toEqual(["notebooks:note-restore"]);
    for (const handle of f.mutexes.values()) {
      expect(await handle.withLock({ resource: "first-restore" }, async () => "restored")).toBe("restored");
    }
    expect(creates).toEqual([]);
    expect(startupCreates).toHaveLength(1);
  } finally {
    meter.mockRestore();
    await f.stop();
  }
});

integration("Notebooks startup rejects restore mutex provisioning failure before starting workers", async () => {
  const f = await fixture();
  const unavailable = new Error("notebooks_mutex_provisioning_unavailable");
  const request = f.connection.request.bind(f.connection);
  const refuse = spyOn(f.connection, "request").mockImplementation((subject, data, options) => {
    if (subject.startsWith("$JS.API.STREAM.CREATE.")) return Promise.reject(unavailable);
    return request(subject, data, options);
  });
  try {
    await expect(notebooksLifecycle.start?.(f.context)).rejects.toBe(unavailable);
    for (const start of f.starts) expect(start).not.toHaveBeenCalled();
  } finally {
    refuse.mockRestore();
    await f.stop();
  }
});
