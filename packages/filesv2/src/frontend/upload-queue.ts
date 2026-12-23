import { protectUnsavedInput, type UnsavedInputOptions } from "@k2b/ssr/nav";
import { createSignal, onCleanup, batch as together } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { createUploadRetryBudget, nextUploadRetry, sleepUploadRetry } from "../upload-retry";
import { UploadTransferError } from "../upload-transfer";
import { hearDownloadStarts, leavesForDownload } from "./downloads";
import {
  appendFiles,
  cancelBatch,
  createBatch,
  failGroup,
  finishRow,
  nextRow,
  phaseRow,
  reportProgress,
  retryRows,
  settleBatch,
  startRow,
  type UploadAnnouncement,
  type UploadBatch,
  type UploadTarget,
  waitRow,
} from "./upload-batch";

import { createUploadEstimate } from "./upload-estimate";

export const FINISHING_NOTICE_DELAY_MS = 1_000;

export type UploadItem = { file: File; path: string };
export type UploadOutcome = { status: "uploaded"; path: string } | { status: "skipped" } | { status: "cancel" };

/** What one kind of upload (a storage folder, a public inbox) does with its files; the queue owns order and state. */
export type UploadAdapter<G> = {
  /** Runs once before the first file of a group, again after a failure; folders are created here. */
  prepare?: (group: G, signal: AbortSignal) => Promise<void>;
  upload: (
    group: G,
    item: UploadItem,
    options: {
      signal: AbortSignal;
      onProgress: (bytes: number) => void;
      onPhase: (phase: "finishing" | null) => void;
      /** Cloud answered this attempt, so the network is back; a new try after a busy or silent server waits for progress. */
      alive: () => void;
    },
  ) => Promise<UploadOutcome>;
  /** The short reason a failed row shows. */
  reason: (error: unknown) => string;
  /**
   * Asks before a way out of the page that would stop running uploads; `true` leaves. A closed tab or a reload asks
   * the browser's own question instead.
   */
  confirmLeave: UnsavedInputOptions["confirm"];
};

export type UploadQueue<G> = {
  batch: UploadBatch;
  remainingSeconds: () => number | null;
  add: (group: G, target: UploadTarget, items: readonly UploadItem[]) => void;
  cancel: () => void;
  retry: (ids?: readonly number[]) => void;
  /** Forgets a batch that is no longer running. */
  close: () => void;
  listen: (listener: (announcement: UploadAnnouncement) => void) => () => void;
  /** Hears each finished upload's group while the queue still runs. */
  onStored: (listener: (group: G) => void) => () => void;
  /** Once the queue drains, hears each group that created or uploaded something since, with its last uploaded path. */
  onSettled: (listener: (group: G, last: string | null) => void) => () => void;
};

/** Offline browsers wait for a useful event; an online hint alone still needs a successful attempt. */
function waitForNetwork(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      window.removeEventListener("online", finish);
      document.removeEventListener("visibilitychange", visible);
      resolve();
    };
    const visible = () => {
      if (document.visibilityState === "visible" && navigator.onLine !== false) finish();
    };
    signal.addEventListener("abort", finish, { once: true });
    window.addEventListener("online", finish);
    document.addEventListener("visibilitychange", visible);
    if (navigator.onLine !== false)
      timer = setTimeout(() => {
        if (navigator.onLine !== false) finish();
      }, delay);
  });
}

/*
 * Files upload one at a time in the order they were added; files added meanwhile join the same batch. The batch
 * lives as long as its owner, not the folder view, so navigating or opening the editor does not stop it. Byte
 * progress reaches the store at most once per animation frame.
 */
export function createUploadQueue<G>(adapter: UploadAdapter<G>): UploadQueue<G> {
  const estimate = createUploadEstimate();
  const [remainingSeconds, setRemainingSeconds] = createSignal<number | null>(null);
  const [batch, setBatch] = createStore<UploadBatch>(createBatch());
  let groups: { value: G; prepared: boolean; changed: boolean; last: string | null }[] = [];
  let items: UploadItem[] = [];
  const listeners = new Set<(announcement: UploadAnnouncement) => void>();
  const storedListeners = new Set<(group: G) => void>();
  const settledListeners = new Set<(group: G, last: string | null) => void>();
  let controller: AbortController | null = null;
  let running = false;
  let disposed = false;
  // Closing starts a new batch; an upload of the old one that is still unwinding must not touch it.
  let generation = 0;

  const apply = (transition: (draft: UploadBatch) => UploadAnnouncement | null | void, of = generation) => {
    if (disposed || of !== generation) return;
    let announcement: UploadAnnouncement | null | void = null;
    setBatch(
      produce((draft) => {
        announcement = transition(draft);
      }),
    );
    if (announcement) for (const listener of listeners) listener(announcement);
  };

  const run = async () => {
    if (running) return;
    running = true;
    try {
      for (let id = nextRow(batch); id !== null && !disposed; id = nextRow(batch)) {
        const row = batch.rows[id]!;
        const group = groups[row.group]!;
        const request = new AbortController();
        const turn = generation;
        controller = request;
        apply((draft) => startRow(draft, id!));
        let frame = 0;
        let latest = 0;
        const stale = () => request.signal.aborted || disposed || turn !== generation;
        const budget = createUploadRetryBudget();
        let finishingTimer: ReturnType<typeof setTimeout> | undefined;
        const clearFinishing = () => {
          clearTimeout(finishingTimer);
          finishingTimer = undefined;
        };
        request.signal.addEventListener("abort", clearFinishing);
        let attempt = 0;
        let attempting = false;
        let answered = false;
        const clearWait = (only?: "network") => {
          const wait = batch.rows[id!]?.wait;
          if (stale() || !attempting || !wait || (only && wait !== only)) return;
          apply((draft) => waitRow(draft, id!, "retrying"), turn);
        };
        const alive = () => {
          if (stale() || !attempting) return;
          answered = true;
          budget.probes = 0;
          clearWait("network");
        };
        const onProgress = (bytes: number) => {
          if (stale() || !attempting) return;
          // A new transfer is no longer finishing; only a shown notice costs a store update.
          clearFinishing();
          if (batch.rows[id!]?.phase) apply((draft) => phaseRow(draft, id!, null), turn);
          budget.probes = 0;
          clearWait();
          latest = bytes;
          const remaining = Math.max(0, batch.totalBytes - batch.doneBytes - batch.failedBytes - bytes);
          const seconds = estimate.progress(bytes, remaining, performance.now());
          if (seconds !== null) setRemainingSeconds(seconds);
          if (frame) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            if (!stale()) apply((draft) => reportProgress(draft, id!, latest), turn);
          });
        };
        try {
          while (!stale()) {
            const current = ++attempt;
            estimate.start(performance.now());
            attempting = true;
            answered = false;
            apply((draft) => phaseRow(draft, id!, null), turn);
            const active = () => !stale() && attempting && current === attempt;
            try {
              if (!group.prepared) {
                await adapter.prepare?.(group.value, request.signal);
                if (stale()) break;
                group.prepared = true;
                group.changed = true;
              }
              const outcome = await adapter.upload(group.value, items[id]!, {
                signal: request.signal,
                onProgress: (bytes) => {
                  if (active()) onProgress(bytes);
                },
                alive: () => {
                  if (active()) alive();
                },
                onPhase: (phase) => {
                  if (!active()) return;
                  // Flush transferred bytes before the notice, including in a background tab.
                  if (frame) {
                    cancelAnimationFrame(frame);
                    frame = 0;
                    apply((draft) => reportProgress(draft, id!, latest), turn);
                  }
                  clearFinishing();
                  if (phase === null) {
                    apply((draft) => phaseRow(draft, id!, null), turn);
                    return;
                  }
                  finishingTimer = setTimeout(() => {
                    finishingTimer = undefined;
                    if (active()) apply((draft) => phaseRow(draft, id!, phase), turn);
                  }, FINISHING_NOTICE_DELAY_MS);
                },
              });
              if (stale()) break;
              if (outcome.status === "cancel") {
                cancel();
                break;
              }
              if (outcome.status === "uploaded") {
                group.changed = true;
                group.last = outcome.path;
                for (const listener of storedListeners) listener(group.value);
              }
              apply((draft) => finishRow(draft, id!, { status: outcome.status === "uploaded" ? "success" : "skipped" }), turn);
              break;
            } catch (error) {
              if (stale()) break;
              attempting = false;
              estimate.reset();
              setRemainingSeconds(null);
              clearFinishing();
              apply((draft) => phaseRow(draft, id!, null), turn);
              const pause = navigator.onLine === false || (error instanceof UploadTransferError && error.kind === "network" && !answered);
              const retry = nextUploadRetry(error, budget, pause);
              if (!retry) {
                const reason = adapter.reason(error);
                apply((draft) => {
                  const said = finishRow(draft, id!, { status: "failed", reason });
                  if (!group.prepared) failGroup(draft, row.group, reason);
                  return said;
                }, turn);
                break;
              }
              const wait = retry.kind === "network" && !pause ? "stalled" : retry.kind;
              apply((draft) => waitRow(draft, id!, wait), turn);
              await (wait === "network" ? waitForNetwork(retry.delay, request.signal) : sleepUploadRetry(retry.delay, request.signal));
              if (stale()) break;
              if (wait !== "network") apply((draft) => waitRow(draft, id!, "retrying"), turn);
            }
          }
        } finally {
          attempting = false;
          clearFinishing();
          request.signal.removeEventListener("abort", clearFinishing);
          if (frame) cancelAnimationFrame(frame);
          if (controller === request) controller = null;
        }
      }
    } finally {
      running = false;
    }
    if (disposed) return;
    apply(settleBatch);
    for (const group of groups) {
      if (!group.changed) continue;
      group.changed = false;
      for (const listener of settledListeners) listener(group.value, group.last);
    }
  };

  const cancel = () => {
    controller?.abort();
    apply(cancelBatch);
  };
  const close = () => {
    if (batch.phase === "running") return;
    generation++;
    // A cancelled upload may still be unwinding; groups it changed are still heard once the queue drains.
    groups = groups.filter((group) => group.changed);
    items = [];
    setBatch(createBatch());
    estimate.reset();
    setRemainingSeconds(null);
  };

  // The queue ends with its page, and the files with it: only finished ones are safe to leave.
  const stopHearing = hearDownloadStarts();
  protectUnsavedInput({
    dirty: () => batch.rows.length > 0 && batch.phase === "running" && !leavesForDownload(),
    confirm: adapter.confirmLeave,
  });
  onCleanup(() => {
    disposed = true;
    stopHearing();
    controller?.abort();
  });

  return {
    batch,
    remainingSeconds,
    add: (group, target, added) => {
      if (!added.length) return;
      if (batch.phase !== "running") {
        estimate.reset();
        setRemainingSeconds(null);
      }
      // Files after a cancel start a new batch: the cancelled files stay out of its totals. One update, so the panel stays.
      together(() => {
        if (batch.phase === "cancelled") close();
        const index = groups.push({ value: group, prepared: false, changed: false, last: null }) - 1;
        items = [...items, ...added];
        apply((draft) =>
          appendFiles(
            draft,
            target,
            index,
            added.map((item) => ({ path: item.path, size: item.file.size })),
          ),
        );
      });
      void run();
    },
    cancel,
    retry: (ids) => {
      estimate.reset();
      setRemainingSeconds(null);
      apply((draft) => retryRows(draft, ids));
      void run();
    },
    close,
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onStored: (listener) => {
      storedListeners.add(listener);
      return () => storedListeners.delete(listener);
    },
    onSettled: (listener) => {
      settledListeners.add(listener);
      return () => settledListeners.delete(listener);
    },
  };
}
