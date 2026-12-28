import { lazySync } from "@k2b/cloud";
import type { AppLifecycle } from "@k2b/cloud/contracts";
import { trace } from "@k2b/cloud/services";
import { migrate } from "./migrate";
import { maintainStorages } from "./service/maintenance";

const ID = "files-storages";
const LABEL = "Files deleted storages";
const scheduler = lazySync((sync) =>
  sync.scheduler({ id: ID, delivery: { ackWaitMs: 60_000, maxAttempts: 3, backoffMs: [5_000, 15_000] } }),
);
let worker: Awaited<ReturnType<ReturnType<typeof scheduler>["process"]>> | undefined;

export const filesLifecycle: AppLifecycle = {
  setup: migrate,
  async start() {
    // One schedule for the whole installation, however many processes run it.
    await scheduler().create({
      id: ID,
      cron: "20 3 * * *",
      timezone: "UTC",
      misfire: "latest",
      meta: { appId: "files", family: "files:storages", source: ID, label: LABEL },
      async process(context) {
        await trace.withSpan(
          { spanKey: trace.syncSpanKey("scheduler", ID, context.runId), name: LABEL, source: ID, appId: "files", category: "schedule" },
          () => maintainStorages({ now: new Date(), signal: context.signal, heartbeat: () => context.heartbeat() }),
          { summarize: (result) => result },
        );
      },
    });
    worker ??= await scheduler().process();
  },
  async stop() {
    const current = worker;
    worker = undefined;
    current?.stop();
    await current?.drain();
  },
};
