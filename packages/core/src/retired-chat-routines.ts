import { lazySync } from "@k2b/cloud";

// Match the old resource declaration exactly. No process, cron or occurrence worker is installed.
const retiredScheduler = lazySync((sync) => sync.scheduler({ id: "core-ai-chat-tasks", delivery: { maxAttempts: 1 } }));
type RetiredScheduler = { list(): Promise<ReadonlyArray<{ id: string }>>; delete(input: { id: string }): Promise<unknown> };
const pendingByScheduler = new WeakMap<RetiredScheduler, Set<string>>();

/** Delete durable broker timers on every restart, including the former recovery timer. */
export async function retireChatTaskSchedules(scheduler: RetiredScheduler = retiredScheduler(), signal?: AbortSignal): Promise<void> {
  let pending = pendingByScheduler.get(scheduler);
  if (!pending) {
    pending = new Set();
    pendingByScheduler.set(scheduler, pending);
  }
  for (const schedule of await scheduler.list()) pending.add(schedule.id);
  // Sync can remove the definition before cleanup rejects. Keep its exact ID
  // until cleanup succeeds, even when the next list no longer contains it.
  const failures: Error[] = [];
  for (const id of pending) {
    if (signal?.aborted) break;
    try {
      await scheduler.delete({ id });
      pending.delete(id);
    } catch (error) {
      failures.push(new Error(`${id}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
    }
  }
  if (failures.length)
    throw new AggregateError(
      failures,
      `Retired chat schedule cleanup failed: ${failures.map((error) => error.message).join("; ")}; retrying`,
    );
  signal?.throwIfAborted();
}
