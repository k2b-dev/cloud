import { beforeEach, expect, mock, test } from "bun:test";
import { natsSuite, testFor } from "../../../../../../scripts/fixtures/test-infra";

const cloudServices = await import("@k2b/cloud/services");
const cloud = await import("@k2b/cloud");
const noteRefsModule = await import("./note-refs");
const snapshotWorkerModule = await import("./yjs-snapshot-worker");

type SubmittedJob = {
  key: string;
  input?: unknown;
};

type CreatedSchedule = {
  id: string;
  cron: string;
  timezone: string;
  process: (config: { runId: string; signal?: AbortSignal; heartbeat?: () => Promise<void> }) => Promise<void>;
};

let submittedJobs: SubmittedJob[] = [];
let createdSchedules: CreatedSchedule[] = [];
let schedulerStarts = 0;
let reindexRuns = 0;
let reconcileRuns = 0;
let jobHandler:
  | ((context: { input: { trigger: "scheduler" }; signal: AbortSignal; heartbeat: () => Promise<void> }) => Promise<void>)
  | undefined;
let workerStops = 0;
let workerDrains = 0;

mock.module("@k2b/cloud/services", () => ({
  ...cloudServices,
  get: async (key: string) => {
    if (key === "app.timezone") return "Europe/Berlin";
    if (key === "notebooks.reindex_cron") return "0 */12 * * *";
    return null;
  },
  logger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
  }),
}));

const fakeWorker = {
  stop: () => {
    workerStops += 1;
  },
  drain: async () => {
    workerDrains += 1;
  },
};
const fakeSync = {
  job: () => ({
    process: async (_options: unknown, handler: typeof jobHandler) => {
      jobHandler = handler;
      return fakeWorker;
    },
    submit: async (config: SubmittedJob) => {
      submittedJobs.push(config);
      return { jobId: `job:${config.key}` };
    },
  }),
  scheduler: () => ({
    process: async () => {
      schedulerStarts += 1;
      return fakeWorker;
    },
    create: async (config: CreatedSchedule) => {
      createdSchedules.push(config);
    },
  }),
};
mock.module("@k2b/cloud", () => ({
  ...cloud,
  lazySync: (create: (sync: typeof fakeSync) => unknown) => {
    const handle = create(fakeSync);
    return () => handle;
  },
}));

mock.module("./note-refs", () => ({
  ...noteRefsModule,
  reindexAll: async () => {
    reindexRuns += 1;
    return { notebooks: 0, notes: 0, failed: 0 };
  },
}));

mock.module("./yjs-snapshot-worker", () => ({
  ...snapshotWorkerModule,
  yjsSnapshotWorker: {
    ...snapshotWorkerModule.yjsSnapshotWorker,
    reconcile: async () => {
      reconcileRuns += 1;
      return { checked: 0, queued: 0 };
    },
  },
}));

const { reindexRuntime } = await import("./reindex-scheduler");

beforeEach(async () => {
  await reindexRuntime.stop();
  submittedJobs = [];
  createdSchedules = [];
  schedulerStarts = 0;
  reindexRuns = 0;
  reconcileRuns = 0;
  workerStops = 0;
  workerDrains = 0;
});

// Binds the process Sync runtime, so it needs a real NATS target.
natsSuite()("notebook reindex runtime", () => {
  test("submits scheduled reindex work without a startup backfill", async () => {
    await reindexRuntime.start();

    expect(schedulerStarts).toBe(1);
    expect(createdSchedules.map((schedule) => [schedule.id, schedule.cron, schedule.timezone])).toEqual([
      ["notebooks:note-updates", "* * * * *", "Europe/Berlin"],
      ["notebooks:yjs-snapshot-reconcile", "0 * * * *", "Europe/Berlin"],
      ["notebooks:yjs-legacy-migration", "*/5 * * * *", "Europe/Berlin"],
      ["notebooks:reindex", "0 */12 * * *", "Europe/Berlin"],
    ]);
    expect(submittedJobs).toEqual([]);
    expect(reindexRuns).toBe(0);

    await createdSchedules.find((schedule) => schedule.id === "notebooks:reindex")!.process({ runId: "run:12345" });

    expect(submittedJobs).toContainEqual({ key: "run:12345", input: { trigger: "scheduler" } });
    expect(reindexRuns).toBe(0);
  });

  test("runs the hourly snapshot reconcile inline on its schedule", async () => {
    await reindexRuntime.start();
    const reconcile = createdSchedules.find((schedule) => schedule.id === "notebooks:yjs-snapshot-reconcile")!;

    await reconcile.process({ runId: "run:reconcile", signal: new AbortController().signal, heartbeat: async () => {} });

    expect(reconcileRuns).toBe(1);
    expect(submittedJobs).toEqual([]);
  });
});

testFor("nats")("reindex runtime executes jobs and drains both workers before restart", async () => {
  await reindexRuntime.start();
  await jobHandler!({ input: { trigger: "scheduler" }, signal: new AbortController().signal, heartbeat: async () => {} });
  expect(reindexRuns).toBe(1);
  await reindexRuntime.stop();
  expect(workerStops).toBe(2);
  expect(workerDrains).toBe(2);
  await reindexRuntime.start();
  expect(schedulerStarts).toBe(2);
});
