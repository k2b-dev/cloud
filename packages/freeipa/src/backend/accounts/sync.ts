import { lazySync } from "@k2b/cloud";
import { accountSource, logger, trace } from "@k2b/cloud/services";
import type { Worker } from "@k2b/sync";
import { readSourceSnapshot, SnapshotRefused, type SourceSnapshot } from "./snapshot";

const log = logger("freeipa:accounts");

/** Core refused the snapshot as a whole (destruction limits, invalid input); the next scheduled run tries again. */
export class AccountSyncRefused extends Error {}

export type AccountSyncOutcome =
  | { outcome: "skipped"; reason: "not_declared" | "not_owner" | "stale_generation" }
  | {
      outcome: "applied";
      generation: number;
      accounts: { created: number; updated: number; removed: number; skipped: number };
      groups: { created: number; updated: number; deleted: number };
      conflicts: number;
      skipped: SourceSnapshot["skipped"];
    };

export type AccountSyncDeps = {
  source: Pick<typeof accountSource, "status" | "sync">;
  read: (signal?: AbortSignal) => Promise<SourceSnapshot>;
  now: () => Date;
};

/**
 * One full sync of FreeIPA accounts into Core. It reads the directory only while this application owns the
 * account source; until the operator's switch, Core's own FreeIPA sync stays the only writer and this run skips.
 * The generation is the start time, so a run that started later always wins over an older one that ends late.
 */
export const syncAccounts = async (deps: AccountSyncDeps, signal?: AbortSignal): Promise<AccountSyncOutcome> => {
  const status = await deps.source.status();
  if (!status.ok) {
    if (status.error.code === "account_source_not_declared") return { outcome: "skipped", reason: "not_declared" };
    throw new Error(`Core could not report the account source: ${status.error.message}`);
  }
  if (!status.data.owned) return { outcome: "skipped", reason: "not_owner" };

  const observedAt = deps.now();
  const generation = Math.max(status.data.generation + 1, observedAt.getTime());
  const { skipped, ...snapshot } = await deps.read(signal).catch((error: unknown) => {
    if (signal?.aborted || error instanceof SnapshotRefused) throw error;
    // FreeIPA unreachable or an incomplete list: routine, like the host sync.
    throw new AccountSyncRefused(`FreeIPA could not deliver a snapshot: ${error instanceof Error ? error.message : String(error)}`);
  });
  const result = await deps.source.sync({ generation, observedAt: observedAt.toISOString(), final: true, ...snapshot });
  if (!result.ok) {
    const { code, message } = result.error;
    if (code === "account_source_not_owner" || code === "stale_generation")
      return { outcome: "skipped", reason: code === "stale_generation" ? code : "not_owner" };
    if (code === "account_source_unavailable") throw new Error(`Core could not store the account sync: ${message}`);
    throw new AccountSyncRefused(`Core refused the account sync (${code}): ${message}`);
  }
  if (skipped.length) log.warn("FreeIPA entries Core cannot carry were skipped", { count: skipped.length, entries: skipped.slice(0, 20) });
  if (result.data.conflicts.length) log.warn("Core did not apply some FreeIPA entries", { count: result.data.conflicts.length });
  return {
    outcome: "applied",
    generation,
    accounts: result.data.accounts,
    groups: result.data.groups,
    conflicts: result.data.conflicts.length,
    skipped,
  };
};

const accountJob = lazySync((sync) =>
  sync.job<void>({
    id: "freeipa:accounts",
    delivery: { ackWaitMs: 180_000, maxAttempts: 3, backoffMs: [1_000, 2_000] },
  }),
);
let worker: Worker | undefined;

export const accountSyncRuntime = {
  start: async (): Promise<void> => {
    if (worker) return;
    worker = await accountJob().process({}, async (context) => {
      context.signal.throwIfAborted();
      await trace
        .withSpan(
          {
            spanKey: trace.syncSpanKey("job", "freeipa:accounts", context.jobId),
            name: "FreeIPA account sync",
            source: "freeipa:accounts",
            appId: "freeipa",
            category: "job",
          },
          () => syncAccounts({ source: accountSource, read: readSourceSnapshot, now: () => new Date() }, context.signal),
          { summarize: (result) => result },
        )
        .catch((error: unknown) => {
          // A refused snapshot or an unusable directory is a routine outcome: the span carries it and the next
          // scheduled run tries again. Only infrastructure failures retry and reach the dead-letter store.
          if (!(error instanceof SnapshotRefused || error instanceof AccountSyncRefused)) throw error;
          log.error("Account sync refused", { error: error.message });
        });
    });
  },
  stop: async (): Promise<void> => {
    await worker?.drain();
    worker = undefined;
  },
  submit: (key: string) => accountJob().submit({ key, input: undefined }),
};
