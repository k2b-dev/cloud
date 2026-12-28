import { expect, spyOn } from "bun:test";
import { startProcessSync } from "@k2b/cloud";
import type { CloudLifecycleContext } from "@k2b/cloud/contracts";
import { logger, previews } from "@k2b/cloud/services";
import { settleBackgroundIndexBuilds } from "@k2b/cloud/services/concurrent-index";
import { getProcessNats } from "../../../../../scripts/fixtures/platform";
import { initializeTestPlatform, testFor, testSyncNamespace } from "../../../../../scripts/fixtures/test-infra";
import { withRootLock, withUploadLock } from "./data/operations";
import { filesLifecycle } from "./lifecycle";
import { maintenanceScheduler } from "./maintenance-schedule";

const integration = testFor("nats");

/** Keep maintenance jobs idle: this suite measures startup and request-lock provisioning, not SQL maintenance. */
const fixture = async () => {
  const namespace = process.env.SYNC_NAMESPACE;
  process.env.SYNC_NAMESPACE = testSyncNamespace("files-start");
  await initializeTestPlatform("filesv2");
  const processSync = await startProcessSync({ application: "filesv2" });
  const connection = getProcessNats();
  const reader = spyOn(previews, "reader").mockImplementation(() => {});
  const scheduler = maintenanceScheduler();
  const schedule = spyOn(scheduler, "create").mockResolvedValue({ created: true, updated: false });
  const worker = spyOn(scheduler, "process").mockResolvedValue({
    active: 0,
    capacity: 1,
    stop() {},
    async drain() {},
    async [Symbol.asyncDispose]() {},
  });
  const run = spyOn(scheduler, "runNow").mockResolvedValue({ runId: "startup-test" });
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
    context,
    schedule,
    worker,
    async stop() {
      try {
        await filesLifecycle.stop?.(context);
      } finally {
        reader.mockRestore();
        schedule.mockRestore();
        worker.mockRestore();
        run.mockRestore();
        try {
          await processSync.stop();
        } finally {
          if (namespace === undefined) delete process.env.SYNC_NAMESPACE;
          else process.env.SYNC_NAMESPACE = namespace;
          await initializeTestPlatform("filesv2");
        }
      }
    },
  };
};

integration("Files startup provisions the mutex before the first root or upload request", async () => {
  const f = await fixture();
  const creates: string[] = [];
  const request = f.connection.request.bind(f.connection);
  const meter = spyOn(f.connection, "request").mockImplementation((subject, data, options) => {
    if (subject.startsWith("$JS.API.STREAM.CREATE.")) creates.push(subject);
    return request(subject, data, options);
  });
  try {
    await filesLifecycle.start?.(f.context);
    // An index build that startup leaves running opens a lock of its own beside the first requests. It belongs to the
    // migration; ended here, it always shows in the count, not only when it is slow.
    expect(await settleBackgroundIndexBuilds()).toBe(true);
    const startupCreates = [...creates];
    creates.length = 0;
    expect(await withRootLock("first-root", async () => "root")).toBe("root");
    expect(await withRootLock("first-waiting-root", async () => "waiting", new AbortController().signal)).toBe("waiting");
    expect(await withUploadLock("first-upload", async () => "upload")).toBe("upload");
    expect(creates).toEqual([]);
    expect(startupCreates).toHaveLength(1);
  } finally {
    meter.mockRestore();
    await f.stop();
  }
});

integration("Files startup rejects mutex provisioning failure before starting maintenance", async () => {
  const f = await fixture();
  const unavailable = new Error("files_mutex_provisioning_unavailable");
  const request = f.connection.request.bind(f.connection);
  const refuse = spyOn(f.connection, "request").mockImplementation((subject, data, options) => {
    if (subject.startsWith("$JS.API.STREAM.CREATE.")) return Promise.reject(unavailable);
    return request(subject, data, options);
  });
  try {
    await expect(filesLifecycle.start?.(f.context)).rejects.toBe(unavailable);
    expect(f.schedule).not.toHaveBeenCalled();
    expect(f.worker).not.toHaveBeenCalled();
  } finally {
    refuse.mockRestore();
    await f.stop();
  }
});
