import { lazySync } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import type { Worker } from "@k2b/sync";
import { app } from "../config";
import { GridsBase } from "../engine/base";
import type { BaseStore } from "../engine/store";
import { getMaxFileSizeBytes } from "../service/file-limits";
import { fileSweepBasePage } from "./bases";
import { PlatformHost } from "./platform-store";

/** Twice the upload claim's 24-hour window: unfinished drafts have a full extra day to save. */
const FILE_GRACE_MS = 48 * 60 * 60 * 1000;
const actor = { id: "system:grids-file-sweep" };
const log = logger("grids:v2-file-sweep");
const scheduler = lazySync((sync) => sync.scheduler({ id: "grids:v2-file-sweep" }));
let worker: Worker | undefined;
let stopping: AbortController | undefined;

type SweepContext = { signal: AbortSignal; heartbeat(): Promise<void> };

/** One base at a time; each engine turn uses its default hash page and the installation's file-size byte budget. */
export async function sweepBaseFiles(store: BaseStore, context: SweepContext, input: { olderThan: string; maxBytes: number }) {
  context.signal.throwIfAborted();
  const base = await GridsBase.open(store, () => new Date().toISOString());
  // A byte-limited turn can be shorter than the hash page, so only zero means the staging backlog is empty.
  while (!context.signal.aborted) {
    const removed = await base.sweepStagedFiles(actor, input);
    await context.heartbeat();
    if (!removed) break;
  }
  let after: string | undefined;
  do {
    context.signal.throwIfAborted();
    const page = await base.collectUnusedFiles(actor, { ...input, after });
    after = page.after ?? undefined;
    await context.heartbeat();
  } while (after);
}

/** A serial, paginated pass. A broken or concurrently restored base keeps its files until the next hourly pass. */
export async function sweepV2Files(context: SweepContext, now = new Date()): Promise<void> {
  context.signal.throwIfAborted();
  const maxBytes = await getMaxFileSizeBytes();
  const input = { maxBytes, olderThan: new Date(now.getTime() - FILE_GRACE_MS).toISOString() };
  // Opening existing objects needs no quota lookup; no create/import is performed by maintenance.
  const host = new PlatformHost(async () => Number(await app.settings.get("grids.v2_base_bytes")));
  let after: string | undefined;
  while (!context.signal.aborted) {
    const page = await fileSweepBasePage(after, context.signal);
    if (!page.length) return;
    for (const entry of page) {
      context.signal.throwIfAborted();
      try {
        await sweepBaseFiles(await host.open(entry.object, context.signal), context, input);
      } catch (error) {
        context.signal.throwIfAborted();
        log.warn("Grids attachment cleanup failed; the next scheduled pass tries this base again", {
          baseId: entry.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      after = entry.id;
      await context.heartbeat();
    }
  }
}

export async function startV2FileSweep(): Promise<void> {
  if (worker) return;
  const controller = new AbortController();
  stopping = controller;
  await scheduler().create({
    id: "grids:v2-files:cleanup",
    cron: "41 * * * *",
    timezone: "UTC",
    misfire: "latest",
    meta: { appId: "grids", family: "maintenance", label: "Unused base attachments" },
    process: (context) =>
      sweepV2Files({
        signal: AbortSignal.any([controller.signal, context.signal]),
        heartbeat: () => context.heartbeat(),
      }),
  });
  worker = await scheduler().process({ concurrency: 1 });
}

export async function stopV2FileSweep(): Promise<void> {
  const current = worker;
  current?.stop();
  stopping?.abort();
  await current?.drain({ timeoutMs: 30_000 });
  worker = undefined;
  stopping = undefined;
}
