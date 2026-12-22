import { lazySync, sql } from "@k2b/cloud";

// These handles only retire registrations owned by the removed Mail product.
// Never call process() or reconcile(): queued work must not be admitted again.
const schedules = lazySync((sync) =>
  sync.scheduler({ id: "mail:workflow-schedules", delivery: { maxAttempts: 5, backoffMs: [5_000, 20_000, 60_000, 120_000] } }),
);
const summaryRecovery = lazySync((sync) => sync.scheduler({ id: "mail:conversation-summary-recovery" }));
const backfills = lazySync((sync) =>
  sync.pump<unknown, never, { key: string }>({
    id: "mail:incoming-automation-backfill",
    retention: { terminalMs: 30 * 24 * 60 * 60 * 1_000 },
    batchSize: 100,
    retry: { maxAttempts: 3, backoffMs: [1_000, 2_000, 4_000] },
    pull: async () => {
      throw new Error("Mail rule backfills are retired");
    },
    dispatch: async () => {
      throw new Error("Mail rule backfills are retired");
    },
  }),
);

type RetiredScheduler = { list(): Promise<ReadonlyArray<{ id: string }>>; delete(input: { id: string }): Promise<unknown> };
const pendingByScheduler = new WeakMap<RetiredScheduler, Set<string>>();

export const retireMailRuleSchedules = async (scheduler: RetiredScheduler = schedules(), signal?: AbortSignal): Promise<void> => {
  let pending = pendingByScheduler.get(scheduler);
  if (!pending) {
    pending = new Set();
    pendingByScheduler.set(scheduler, pending);
  }
  for (const schedule of await scheduler.list()) {
    if (!schedule.id.startsWith("mail:workflow-schedule:")) throw new Error("Unexpected retired Mail schedule registration");
    pending.add(schedule.id);
  }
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
      `Retired Mail schedule cleanup failed: ${failures.map((error) => error.message).join("; ")}; retrying`,
    );
  signal?.throwIfAborted();
};

type Backfill = { id: string; automation_id: string; operation_id: string };
const readBackfills = (after: string): Promise<Backfill[]> => sql<Backfill[]>`
  SELECT id::text, target_id AS automation_id, metadata->>'operationId' AS operation_id
  FROM mail.activity_events WHERE action = 'incoming_automation.backfill.start' AND id > ${after}::bigint
  ORDER BY id LIMIT 100
`;

const retireMailSchedules = async (_scheduler?: RetiredScheduler, signal?: AbortSignal) => {
  await retireMailRuleSchedules(undefined, signal);
  signal?.throwIfAborted();
  const id = "mail:conversation-summary-recovery";
  const scheduler = summaryRecovery();
  if ((await scheduler.list()).some((entry) => entry.id === id)) await scheduler.delete({ id });
};

/** Each retry reads at most one history page, preserving successful cancellation progress. */
export const createMailRuleBrokerRetirement = ({
  retireSchedules = retireMailSchedules,
  read = readBackfills,
  cancel = (key: string) => backfills().cancel({ key }),
}: {
  retireSchedules?: (scheduler?: RetiredScheduler, signal?: AbortSignal) => Promise<void>;
  read?: (after: string) => Promise<Backfill[]>;
  cancel?: (key: string) => Promise<unknown>;
} = {}) => {
  let after = "0";
  let schedulesDone = false;
  let backfillsDone = false;
  return async (signal?: AbortSignal): Promise<boolean> => {
    signal?.throwIfAborted();
    const failures: unknown[] = [];
    if (!schedulesDone) {
      try {
        await retireSchedules(undefined, signal);
        schedulesDone = true;
      } catch (error) {
        if (!signal?.aborted || error !== signal.reason) failures.push(error);
      }
    }
    // Schedule cleanup must not prevent independent pump cancellation.
    if (!backfillsDone) {
      try {
        signal?.throwIfAborted();
        const rows = await read(after);
        for (const row of rows) {
          signal?.throwIfAborted();
          if (!row.automation_id || !row.operation_id) throw new Error("Retired Mail backfill is missing its operation identity");
          await cancel(`${row.automation_id}:${row.operation_id}`);
          after = row.id;
        }
        backfillsDone = rows.length < 100;
      } catch (error) {
        if (!signal?.aborted || error !== signal.reason) failures.push(error);
      }
    }
    if (failures.length)
      throw new AggregateError(failures, failures.map((error) => (error instanceof Error ? error.message : String(error))).join("; "));
    signal?.throwIfAborted();
    return schedulesDone && backfillsDone;
  };
};
