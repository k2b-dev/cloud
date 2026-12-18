import { protectUnsavedInput } from "@k2b/ssr/nav";
import { createEffect, createSignal } from "solid-js";
import { percent } from "./upload-batch";
import { useUploadMessages } from "./upload-messages";
import type { UploadQueue } from "./upload-queue";

/** Both the public inbox and the workspace lose the local queue when their page goes away. */
export function useUploadStatus<G>(queue: UploadQueue<G>) {
  const u = useUploadMessages();
  const batch = queue.batch;
  protectUnsavedInput({
    dirty: () => batch.phase === "running" && batch.rows.length > 0,
    confirm: () => window.confirm(u().leave),
  });
  // Once a long transfer has shown a time, keep it through the last ten seconds.
  const [long, setLong] = createSignal(false);
  createEffect(() => {
    if (batch.phase !== "running") setLong(false);
    else if ((queue.remainingSeconds() ?? 0) >= 10) setLong(true);
  });
  return () => {
    const count = batch.count || !batch.skipped ? u().count({ done: batch.done, count: batch.count }) : u().allExist(batch.skipped);
    if (batch.phase !== "running") return count;
    const active = batch.active === null ? null : batch.rows[batch.active];
    const seconds = queue.remainingSeconds();
    const status = active?.wait
      ? u().wait(active.wait)
      : active?.phase
        ? u().finishing
        : long() && seconds
          ? u().remainingTime(seconds)
          : "";
    return [u().percent(percent(batch)), count, status].filter(Boolean).join(" · ");
  };
}
