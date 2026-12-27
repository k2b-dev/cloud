import type { AppLifecycle } from "@k2b/cloud/contracts";
import { logger, previews, trace } from "@k2b/cloud/services";
import { buildConcurrentIndexesInBackground } from "@k2b/cloud/services/concurrent-index";
import { prepareFilesLocks } from "./data/operations";
import { MAINTENANCE_ID as ID, maintenanceScheduler as scheduler } from "./maintenance-schedule";
import { migrate } from "./migrate";
import { filesService } from "./service";
import { readFilePreview } from "./service/previews";
import { sweepObjectDeletions } from "./service/s3-objects";
import { sweepS3Sessions } from "./service/s3-sessions";
import { sweepVersions, VERSION_INDEXES } from "./service/version-retention";

const log = logger("filesv2:maintenance");
let worker: Awaited<ReturnType<ReturnType<typeof scheduler>["process"]>> | undefined;

/**
 * Remove versions that no longer fit, end idle upload sessions, then delete objects whose deletion delay has passed.
 * Versions need only the database, so they do not wait for an object store that does not answer, nor it for them.
 */
const sweepS3Storage = async (input: { signal: AbortSignal; heartbeat: () => Promise<void> }) => ({
  versions: await sweepVersions(input).catch((error: unknown) => {
    log.error("Removing old versions failed; the next maintenance run continues", { error });
    return null;
  }),
  sessions: await sweepS3Sessions(input),
  deletions: await sweepObjectDeletions(input),
});

export async function runFilesMaintenance(
  input: { signal: AbortSignal; heartbeat: () => Promise<void> },
  service: Pick<typeof filesService, "maintain" | "reconcileUserHomes"> = filesService,
  sweep: (input: { signal: AbortSignal; heartbeat: () => Promise<void> }) => Promise<unknown> = sweepS3Storage,
) {
  // S3 storage needs no Filegate, so its upkeep runs first and its failure only waits for the next run.
  const objects = await sweep(input).catch((error: unknown) => {
    log.error("Files S3 upkeep failed; the next maintenance run retries it", { error });
    return null;
  });
  let maintenance: Awaited<ReturnType<typeof service.maintain>>;
  try {
    maintenance = await service.maintain(input);
  } catch (error) {
    try {
      await service.reconcileUserHomes(input);
    } catch (reconcileError) {
      log.error("Home reconciliation failed after directory maintenance failed", { error: reconcileError });
    }
    throw error;
  }
  const homes = await service.reconcileUserHomes(input);
  return { homes, ...maintenance, objects };
}

export const filesLifecycle: AppLifecycle = {
  setup: migrate,
  async start() {
    await prepareFilesLocks();
    previews.reader(readFilePreview);
    buildConcurrentIndexesInBackground(VERSION_INDEXES, { log, purpose: "file versions" });
    await scheduler().create({
      id: ID,
      cron: "* * * * *",
      timezone: "UTC",
      misfire: "latest",
      meta: { appId: "filesv2", family: "filesv2:maintenance", source: ID, label: "Files directory maintenance" },
      async process(context) {
        await trace.withSpan(
          {
            spanKey: trace.syncSpanKey("scheduler", ID, context.runId),
            name: "Files directory maintenance",
            source: ID,
            appId: "filesv2",
            category: "schedule",
          },
          async () => {
            const input = { signal: context.signal, heartbeat: () => context.heartbeat() };
            return runFilesMaintenance(input);
          },
          { summarize: (result) => result },
        );
      },
    });
    worker ??= await scheduler().process();
    try {
      await scheduler().runNow({ id: ID, requestId: crypto.randomUUID() });
    } catch (error) {
      log.error("Startup home reconciliation request failed; the periodic schedule will retry", { error });
    }
  },
  async stop() {
    const current = worker;
    worker = undefined;
    current?.stop();
    await current?.drain();
  },
};
