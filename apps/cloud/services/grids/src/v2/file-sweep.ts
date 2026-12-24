import { lazySync } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import type { Worker } from "@k2b/sync";
import { app } from "../config";
import { GridsBase } from "../engine/base";
import { FILE_STAGING_IDLE_MS, FILE_SWEEP_ACTOR, FileMaintenanceBudgetError } from "../engine/files";
import { type BaseStore, GridsDbError } from "../engine/store";
import { migrateRetainedFiles, sweepAttachmentAreas } from "./attachment-maintenance";
import { fileSweepBasePage, fileSweepStart } from "./bases";
import { sweepFileUploads } from "./file-capabilities";
import { getMaxFileSizeBytes } from "./file-limits";
import { PlatformHost } from "./platform-store";

const actor = FILE_SWEEP_ACTOR;
const log = logger("grids:v2-file-sweep");
export const fileSweepScheduler = lazySync((sync) => sync.scheduler({ id: "grids:v2-file-sweep" }));
let worker: Worker | undefined;
let stopping: AbortController | undefined;
let lifecycle = Promise.resolve();
/** Start and stop are one ordered transition, including a stop requested during broker provisioning. */
const transition = (run: () => Promise<void>) => {
  const next = lifecycle.then(run);
  lifecycle = next.catch(() => {});
  return next;
};

type SweepContext = { signal: AbortSignal; heartbeat(): Promise<void> };

/** One base at a time; each engine turn uses its default hash page and the installation's file-size byte budget. */
export async function sweepBaseFiles(store: BaseStore, context: SweepContext, input: { olderThan: string; maxBytes: number }) {
  context.signal.throwIfAborted();
  const base = await GridsBase.open(store, () => new Date().toISOString());
  let maxBytes = input.maxBytes;
  const turn = async <T>(run: (bytes: number) => Promise<T>): Promise<T> => {
    try {
      return await run(maxBytes);
    } catch (error) {
      if (!(error instanceof FileMaintenanceBudgetError) || error.requiredBytes <= maxBytes) throw error;
      context.signal.throwIfAborted();
      // These bytes already exist in this base. New-base quotas must not strand them after a settings change.
      maxBytes = error.requiredBytes;
      return run(maxBytes);
    }
  };
  // A byte-limited turn can be shorter than the hash page, so only zero means the staging backlog is empty.
  while (!context.signal.aborted) {
    const removed = await turn((bytes) => base.sweepStagedFiles(actor, { olderThan: input.olderThan, maxBytes: bytes }));
    await context.heartbeat();
    if (!removed) break;
  }
  let after: string | undefined;
  do {
    context.signal.throwIfAborted();
    const page = await turn((bytes) => base.collectUnusedFiles(actor, { olderThan: input.olderThan, maxBytes: bytes, after }));
    after = page.after ?? undefined;
    await context.heartbeat();
  } while (after);
}

/** A serial, paginated pass. A broken or concurrently restored base keeps its files until the next hourly pass. */
export async function sweepV2Files(context: SweepContext, now = new Date(), slot = now): Promise<void> {
  context.signal.throwIfAborted();
  while (await sweepFileUploads(now)) {
    await context.heartbeat();
    context.signal.throwIfAborted();
  }
  const maxBytes = await getMaxFileSizeBytes();
  const input = { maxBytes, olderThan: new Date(now.getTime() - FILE_STAGING_IDLE_MS).toISOString() };
  // Opening existing objects needs no quota lookup; no create/import is performed by maintenance.
  const host = new PlatformHost(async () => Number(await app.settings.get("grids.base_bytes")));
  const start = await fileSweepStart(slot, context.signal);
  const ranges = [{ after: start, through: undefined }, ...(start ? [{ after: undefined, through: start }] : [])];
  for (const range of ranges) {
    let after = range.after;
    while (!context.signal.aborted) {
      const page = await fileSweepBasePage(after, context.signal, range.through);
      if (!page.length) break;
      for (const entry of page) {
        context.signal.throwIfAborted();
        try {
          const store = await host.open(entry.object, context.signal);
          if (entry.migrate) await migrateRetainedFiles(host, entry.id, context);
          await sweepBaseFiles(store, context, input);
        } catch (error) {
          context.signal.throwIfAborted();
          log.warn("Grids attachment cleanup failed; the next scheduled pass tries this base again", {
            baseId: entry.id,
            code: error instanceof GridsDbError ? error.code : "unavailable",
            error: error instanceof Error ? error.message : String(error),
          });
        }
        after = entry.id;
        await context.heartbeat();
      }
      if (after === range.through) break;
    }
  }
  context.signal.throwIfAborted();
  await sweepAttachmentAreas(host, new Date(input.olderThan), context);
}

export const startV2FileSweep = (): Promise<void> =>
  transition(async () => {
    if (worker) return;
    const controller = new AbortController();
    stopping = controller;
    await fileSweepScheduler().create({
      id: "grids:v2-files:cleanup",
      cron: "41 * * * *",
      timezone: "UTC",
      misfire: "latest",
      meta: { appId: "grids", family: "maintenance", label: "Unused base attachments" },
      process: (context) =>
        sweepV2Files(
          {
            signal: AbortSignal.any([controller.signal, context.signal]),
            heartbeat: () => context.heartbeat(),
          },
          new Date(),
          context.slot,
        ),
    });
    worker = await fileSweepScheduler().process({ concurrency: 1 });
  });

export const stopV2FileSweep = (): Promise<void> =>
  transition(async () => {
    const current = worker;
    current?.stop();
    stopping?.abort();
    await current?.drain({ timeoutMs: 30_000 });
    worker = undefined;
    stopping = undefined;
  });
