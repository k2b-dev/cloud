import { lazySync } from "@k2b/cloud";
import type { SourceRemovedAccount } from "@k2b/cloud/contracts";
import { accountSource, logger, trace } from "@k2b/cloud/services";
import type { Worker } from "@k2b/sync";
import { corePendingRuntime } from "../groups/pending";
import { directoryVersion, type SyncFacts, storeSyncFacts } from "./linux";
import { type DirectoryRead, type DirectoryUsers, readSourceSnapshot, SnapshotRefused, type SourceSnapshot } from "./snapshot";

const log = logger("freeipa:accounts");

/** Core refused the snapshot as a whole (destruction limits, invalid input); the next scheduled run tries again. */
export class AccountSyncRefused extends Error {}

export type AccountSyncOutcome =
  | { outcome: "skipped"; reason: "not_declared" | "not_owner" | "stale_generation" | "directory_changed" }
  | {
      outcome: "applied";
      generation: number;
      accounts: { created: number; updated: number; removed: number; skipped: number };
      groups: { created: number; updated: number; deleted: number };
      conflicts: number;
      skipped: SourceSnapshot["skipped"];
      left: LeaveOutcome;
    };

export type AccountSyncDeps = {
  source: Pick<typeof accountSource, "status" | "sync" | "removed" | "settle">;
  read: (observedAt: string, signal?: AbortSignal) => Promise<DirectoryRead>;
  /** Keeps the snapshot's Linux identities and group facts once Core applied it; an older generation never replaces a newer one. */
  storeFacts: (generation: number, facts: SyncFacts, version: string) => Promise<boolean | void>;
  version: () => Promise<string>;
  resync: () => Promise<unknown>;
  schedulePending: () => Promise<unknown>;
};

/** What became of the accounts the snapshot left out. */
export type LeaveOutcome = { returned: number; purged: number; held: number; refused: number };

type TransitionPolicy = DirectoryRead["transitionPolicy"];

/** The account's profile as a Core account under the rule, as Core's own FreeIPA sync decides it. */
export const returnProfile = (policy: Exclude<TransitionPolicy, "delete">, current: "user" | "guest"): "user" | "guest" =>
  policy === "demote_to_local" ? current : policy === "demote_to_local_user" ? "user" : "guest";

/**
 * Settles the accounts Core holds as removed after the full snapshot of `generation`, by the operator's rule: each
 * returns to Core or is deleted, with the reason `expired` when its directory account expired, else `out_of_scope`.
 * An account whose directory user is locked, or cannot be carried, keeps waiting, so a move to Core never undoes a
 * lock. Core applies a settlement only while the account is still removed and no newer snapshot was applied; a
 * refusal for one account leaves it for the next run. Every page is visited, so waiting accounts never hide later ones.
 */
export const settleLeftAccounts = async (
  source: AccountSyncDeps["source"],
  read: Pick<DirectoryRead, "held" | "expired" | "transitionPolicy"> & { generation: number },
  signal?: AbortSignal,
): Promise<LeaveOutcome> => {
  const outcome: LeaveOutcome = { returned: 0, purged: 0, held: 0, refused: 0 };
  const named = (users: DirectoryUsers) => {
    const ids = new Set(users.externalIds);
    const handles = new Set(users.handles);
    // An account Core never bound to an entry matches it by username, as a snapshot does.
    return (account: SourceRemovedAccount) => (account.externalId === null ? handles.has(account.handle) : ids.has(account.externalId));
  };
  const isHeld = named(read.held);
  const isExpired = named(read.expired);
  const policy = read.transitionPolicy;
  let after: string | undefined;
  do {
    const page = await source.removed(after ? { after } : {});
    if (!page.ok) {
      if (page.error.code === "account_source_not_owner") return outcome;
      throw new Error(`Core could not list the removed accounts: ${page.error.message}`);
    }
    for (const account of page.data.accounts) {
      signal?.throwIfAborted();
      if (isHeld(account)) {
        outcome.held += 1;
        continue;
      }
      const settled = {
        account: account.account,
        generation: read.generation,
        reason: isExpired(account) ? ("expired" as const) : ("out_of_scope" as const),
      };
      const result = await source.settle(
        policy === "delete"
          ? { action: "purge", ...settled }
          : { action: "return", ...settled, profile: returnProfile(policy, account.profile) },
      );
      if (result.ok) {
        if (policy === "delete") outcome.purged += 1;
        else outcome.returned += 1;
        continue;
      }
      const { code, message } = result.error;
      // A newer snapshot or a lost source decides from here on.
      if (code === "account_source_not_owner" || code === "stale_generation") return outcome;
      if (code === "account_source_unavailable") throw new Error(`Core could not settle a removed account: ${message}`);
      // A conflict such as a Core account with the same email: the account stays removed and the next run tries again.
      outcome.refused += 1;
      log.warn("Core kept a removed FreeIPA account", { account: account.account, code });
    }
    after = page.data.next ?? undefined;
  } while (after);
  return outcome;
};

/**
 * One full sync of FreeIPA accounts into Core. It reads the directory only while this application owns the
 * account source; until the operator's switch, Core's own FreeIPA sync stays the only writer and this run skips.
 * Generation and observation time come from Core before the read, on one clock for every replica, so a run that asked
 * later always wins over an older one that ends late, also when replica clocks disagree.
 */
export const syncAccounts = async (deps: AccountSyncDeps, signal?: AbortSignal): Promise<AccountSyncOutcome> => {
  const version = await deps.version();
  const status = await deps.source.status();
  if (!status.ok) {
    if (status.error.code === "account_source_not_declared") return { outcome: "skipped", reason: "not_declared" };
    throw new Error(`Core could not report the account source: ${status.error.message}`);
  }
  if (!status.data.owned || !status.data.next) return { outcome: "skipped", reason: "not_owner" };

  const { generation, observedAt } = status.data.next;
  const { skipped, held, expired, transitionPolicy, linux, unixGroups, directory, ...snapshot } = await deps
    .read(observedAt, signal)
    .catch((error: unknown) => {
      if (signal?.aborted || error instanceof SnapshotRefused) throw error;
      // FreeIPA unreachable or an incomplete list: routine, like the host sync.
      throw new AccountSyncRefused(`FreeIPA could not deliver a snapshot: ${error instanceof Error ? error.message : String(error)}`);
    });
  const result = await deps.source.sync({ generation, observedAt, final: true, ...snapshot });
  if (!result.ok) {
    const { code, message } = result.error;
    if (code === "account_source_not_owner" || code === "stale_generation")
      return { outcome: "skipped", reason: code === "stale_generation" ? code : "not_owner" };
    if (code === "account_source_unavailable") throw new Error(`Core could not store the account sync: ${message}`);
    throw new AccountSyncRefused(`Core refused the account sync (${code}): ${message}`);
  }
  const stored = await deps.storeFacts(
    generation,
    { identities: linux, groups: unixGroups, memberships: snapshot.memberships, directory, accounts: snapshot.accounts },
    version,
  );
  if (stored === false) {
    await deps.resync();
    return { outcome: "skipped", reason: "directory_changed" };
  }
  await deps.schedulePending();
  if (skipped.length) log.warn("FreeIPA entries Core cannot carry were skipped", { count: skipped.length, entries: skipped.slice(0, 20) });
  if (result.data.conflicts.length) log.warn("Core did not apply some FreeIPA entries", { count: result.data.conflicts.length });
  // Only a full run changes who is in scope; a single change never returns or deletes an account.
  const left = await settleLeftAccounts(deps.source, { held, expired, transitionPolicy, generation }, signal);
  return {
    outcome: "applied",
    generation,
    accounts: result.data.accounts,
    groups: result.data.groups,
    conflicts: result.data.conflicts.length,
    skipped,
    left,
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
          () =>
            syncAccounts(
              {
                source: accountSource,
                read: readSourceSnapshot,
                storeFacts: storeSyncFacts,
                version: directoryVersion,
                resync: () => accountSyncRuntime.submit(`changed:${crypto.randomUUID()}`),
                schedulePending: corePendingRuntime.submit,
              },
              context.signal,
            ),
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
