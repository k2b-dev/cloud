import { lazySync } from "@k2b/cloud";
import type { AppLifecycle } from "@k2b/cloud/contracts";
import { trace } from "@k2b/cloud/services";
import { migrate } from "./migrate";
import { sweepContents } from "./service/contents";
import { maintainStorages } from "./service/maintenance";

const ID = "files-storages";
type Run = { signal: AbortSignal; heartbeat: () => Promise<unknown> };
/** One schedule each for the whole installation, however many processes run it. */
const schedules = [
  {
    id: ID,
    family: "files:storages",
    label: "Files deleted storages",
    cron: "20 3 * * *",
    run: (run: Run) => maintainStorages({ now: new Date(), ...run }),
  },
  {
    id: "files-contents",
    family: "files:contents",
    label: "Files deleted contents",
    cron: "*/5 * * * *",
    run: (run: Run) => sweepContents(run),
  },
];
const scheduler = lazySync((sync) =>
  sync.scheduler({ id: ID, delivery: { ackWaitMs: 60_000, maxAttempts: 3, backoffMs: [5_000, 15_000] } }),
);
let worker: Awaited<ReturnType<ReturnType<typeof scheduler>["process"]>> | undefined;

export const filesLifecycle: AppLifecycle = {
  setup: migrate,
  async start() {
    for (const { id, family, label, cron, run } of schedules)
      await scheduler().create({
        id,
        cron,
        timezone: "UTC",
        misfire: "latest",
        meta: { appId: "files", family, source: id, label },
        async process(context) {
          await trace.withSpan<Record<string, number>>(
            { spanKey: trace.syncSpanKey("scheduler", id, context.runId), name: label, source: id, appId: "files", category: "schedule" },
            () => run({ signal: context.signal, heartbeat: () => context.heartbeat() }),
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
