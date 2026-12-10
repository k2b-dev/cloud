import { sql } from "@k2b/cloud";
import type { AccountSourceTakeoverError, SourcePreview, SourceSyncResult, SourceTakeoverStarter } from "@k2b/cloud/contracts";
import { accountSource, audit, createRuntimeTaskTracker, logger, withBoundedTransaction } from "@k2b/cloud/services";
import { SOURCE_CALL_BUDGET_MS } from "@k2b/cloud/services/account-source/budget";
import { TAKEOVER_CALL_MAX_MS, TAKEOVER_MAX_BUDGET_MS } from "@k2b/cloud/services/account-source/takeover-budget";
import { type DirectoryRead, readSourceSnapshot } from "./snapshot";
import { accountSyncRuntime } from "./sync";

const log = logger("freeipa:source-switch");
const switchTasks = createRuntimeTaskTracker();

export const sourceSwitchRuntime = {
  start: () => switchTasks.open(),
  stop: async () => {
    switchTasks.close();
    await switchTasks.drain();
  },
};

export class SourceSwitchUnavailable extends Error {
  constructor(message = "Takeovers are paused while the application drains. Retry after it resumes.") {
    super(message);
  }
}

/** At most this many attempts: each retry follows a passing reason, which a quiet maintenance window makes rare. */
export const SWITCH_ATTEMPTS = 3;

/**
 * How long a run holds its switch without renewing it: the longest takeover call (check, attempt, using up the ticket,
 * each with its recovery) and a margin. A run renews it before every step; another start may take over a switch only
 * after it ended.
 */
export const SWITCH_LEASE_MS = TAKEOVER_CALL_MAX_MS + 10_000;

export type SourceSwitch = {
  id: string;
  state: "running" | "switched" | "failed";
  attempt: number;
  /** Why it failed: a code of Core's refusal, or `window_not_quiet`, `ticket_required`, `directory_unavailable`. */
  reason: string | null;
  /** The last passing reason before `window_not_quiet`. */
  lastReason: string | null;
  /** Core's words for a refusal: for `too_large_for_one_attempt` the numbers and the reason. */
  message: string | null;
  report: { result: SourceSyncResult; fingerprint: string } | null;
  /**
   * Why the first sync after the takeover did not start; the takeover itself committed. Starting a takeover again
   * without a ticket finishes it: it starts the first sync.
   */
  syncError: string | null;
  createdAt: string;
};

/** Every write of a running switch is a compare-and-set on its lease: a run that lost it stops. */
export type SwitchStore = {
  renew: (id: string, owner: string) => Promise<boolean>;
  attempt: (id: string, owner: string, attempt: number, lastReason: string | null) => Promise<boolean>;
  finish: (id: string, owner: string, report: SourceSwitch["report"]) => Promise<boolean>;
  fail: (id: string, owner: string, failure: { reason: string; lastReason: string | null; message: string | null }) => Promise<boolean>;
  /** A switched run whose first sync did not start; it holds no lease any more. */
  syncFailed: (id: string, message: string) => Promise<void>;
};

export type SwitchDeps = {
  source: Pick<typeof accountSource, "status" | "reserveTakeover" | "takeOverSource">;
  read: (observedAt: string) => Promise<DirectoryRead>;
  store: SwitchStore;
  wait: (ms: number) => Promise<void>;
  /** The first sync as the owner: it stores the directory facts and settles accounts the snapshot left out. */
  sync: () => Promise<unknown>;
  audit: (outcome: "allowed" | "denied", metadata: Record<string, unknown>) => Promise<void>;
};

const passing = (error: AccountSourceTakeoverError) =>
  error.code === "changed_after_read" || (error.code === "account_source_unavailable" && error.status === 503);

/**
 * One run of a takeover: reserve, read the directory, let Core take it over in one transaction. A passing refusal
 * (`account_source_unavailable` 503, `changed_after_read`) waits the longest attempt's budget and starts again, at most
 * `SWITCH_ATTEMPTS` times; anything else ends the run. Without a ticket a run reserves nothing: it only finishes a
 * takeover Core already committed, also after a restart, and starts the first sync. The ticket lives in this call only.
 */
export const runSourceSwitch = async (
  deps: SwitchDeps,
  run: { id: string; owner: string; ticket: string | null; startedBy: SourceTakeoverStarter | null },
): Promise<void> => {
  const { id, owner, ticket } = run;
  const finish = async (report: SourceSwitch["report"]) => {
    if (!(await deps.store.finish(id, owner, report))) return;
    try {
      await deps.sync();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error("The first sync after the takeover did not start", { switch: id, error: message });
      await deps.store.syncFailed(id, message);
    }
  };
  const fail = async (reason: string, lastReason: string | null, message: string | null) => {
    if (!(await deps.store.fail(id, owner, { reason, lastReason, message }))) return;
    await deps.audit("denied", { switch: id, reason, lastReason });
  };
  if (!ticket) {
    if (!(await deps.store.attempt(id, owner, 1, null))) return;
    const status = await deps.source.status();
    if (!status.ok) return fail(status.error.code, null, status.error.message);
    return status.data.owned ? finish(null) : fail("ticket_required", null, null);
  }
  let lastReason: string | null = null;
  for (let attempt = 1; attempt <= SWITCH_ATTEMPTS; attempt++) {
    if (!(await deps.store.attempt(id, owner, attempt, lastReason))) return;
    const reserved = await deps.source.reserveTakeover();
    if (!reserved.ok) {
      if (reserved.error.status === 503) {
        lastReason = reserved.error.code;
        if (!(await deps.store.renew(id, owner))) return;
        await deps.wait(TAKEOVER_MAX_BUDGET_MS);
        continue;
      }
      return fail(reserved.error.code, lastReason, reserved.error.message);
    }
    if (reserved.data.switched) return finish(null);
    let read: DirectoryRead;
    try {
      read = await deps.read(reserved.data.observedAt);
    } catch (error) {
      return fail("directory_unavailable", lastReason, error instanceof Error ? error.message : String(error));
    }
    if (!(await deps.store.renew(id, owner))) return;
    const taken = await deps.source.takeOverSource(
      {
        generation: reserved.data.generation,
        observedAt: reserved.data.observedAt,
        accounts: read.accounts,
        groups: read.groups,
        memberships: read.memberships,
        knownNames: read.knownNames,
        idRanges: read.idRanges,
        ticket,
      },
      run.startedBy,
    );
    if (taken.ok) {
      if (taken.data.outcome === "already_switched") return finish(null);
      await deps.audit("allowed", { switch: id, attempt, fingerprint: taken.data.fingerprint });
      return finish({ result: taken.data.result, fingerprint: taken.data.fingerprint });
    }
    if (!passing(taken.error)) return fail(taken.error.code, lastReason, taken.error.message);
    lastReason = taken.error.code;
    log.info("A takeover attempt met a passing refusal", { switch: id, attempt, code: taken.error.code });
    if (attempt === SWITCH_ATTEMPTS) break;
    if (!(await deps.store.renew(id, owner))) return;
    // The run knows the snapshot, not what Core counts (removed accounts, deleted groups): the longest budget covers both.
    await deps.wait(TAKEOVER_MAX_BUDGET_MS);
  }
  return fail("window_not_quiet", lastReason, null);
};

/** The lease's compare-and-set: this run still holds the running switch. */
const held = (id: string, owner: string) => sql`id = ${id}::uuid AND lease_owner = ${owner}::uuid AND state = 'running'`;
const leaseUntil = () => sql`clock_timestamp() + ${SWITCH_LEASE_MS} * interval '1 millisecond'`;

export const switchStore: SwitchStore = {
  renew: async (id, owner) =>
    (await sql`UPDATE freeipa.source_switches SET lease_until = ${leaseUntil()}, updated_at = now() WHERE ${held(id, owner)} RETURNING id`)
      .length > 0,
  attempt: async (id, owner, attempt, lastReason) =>
    (
      await sql`UPDATE freeipa.source_switches SET attempt = ${attempt}, last_reason = ${lastReason}, lease_until = ${leaseUntil()},
          updated_at = now()
        WHERE ${held(id, owner)} RETURNING id`
    ).length > 0,
  finish: async (id, owner, report) =>
    (
      await sql`UPDATE freeipa.source_switches SET state = 'switched', report = ${report === null ? null : JSON.stringify(report)}::text::jsonb,
          lease_owner = NULL, lease_until = NULL, updated_at = now()
        WHERE ${held(id, owner)} RETURNING id`
    ).length > 0,
  fail: async (id, owner, failure) =>
    (
      await sql`UPDATE freeipa.source_switches SET state = 'failed', reason = ${failure.reason}, last_reason = ${failure.lastReason},
          message = ${failure.message}, lease_owner = NULL, lease_until = NULL, updated_at = now()
        WHERE ${held(id, owner)} RETURNING id`
    ).length > 0,
  syncFailed: async (id, message) => {
    await sql`UPDATE freeipa.source_switches SET sync_error = ${message}, updated_at = now() WHERE id = ${id}::uuid AND state = 'switched'`;
  },
};

type SwitchRow = {
  id: string;
  state: SourceSwitch["state"];
  attempt: number;
  reason: string | null;
  last_reason: string | null;
  message: string | null;
  report: SourceSwitch["report"];
  sync_error: string | null;
  created_at: string;
};

const switchOf = (row: SwitchRow): SourceSwitch => ({
  id: row.id,
  state: row.state,
  attempt: row.attempt,
  reason: row.reason,
  lastReason: row.last_reason,
  message: row.message,
  report: row.report,
  syncError: row.sync_error,
  createdAt: row.created_at,
});

const columns = () => sql`id, state, attempt, reason, last_reason, message, report, sync_error,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at`;

export const readSourceSwitch = async (id: string): Promise<SourceSwitch | null> => {
  const [row] = await sql<SwitchRow[]>`SELECT ${columns()} FROM freeipa.source_switches WHERE id = ${id}::uuid`;
  return row ? switchOf(row) : null;
};

/**
 * Starts a switch for this run, or takes over a running one whose lease ended, as `owner`. Null while another run
 * holds a running switch: one switch of the source runs at a time.
 */
export const claimSourceSwitch = async (owner: string, startedBy: SourceTakeoverStarter | null): Promise<SourceSwitch | null> => {
  const unavailable = () => new SourceSwitchUnavailable("The takeover could not start within its database budget. Retry shortly.");
  try {
    return await withBoundedTransaction(
      sql,
      {
        budgetMs: SOURCE_CALL_BUDGET_MS,
        errors: {
          unavailable,
          expired: unavailable,
          forbidden: () => new Error("A takeover claim used an unsupported database method"),
        },
      },
      async (tx) => {
        const userId = startedBy?.userId ?? null;
        const serviceAccountId = startedBy?.serviceAccountId ?? null;
        const [expired] = await tx<SwitchRow[]>`UPDATE freeipa.source_switches SET lease_owner = ${owner}::uuid,
        lease_until = ${leaseUntil()}, started_by = ${userId}::uuid, started_by_service_account = ${serviceAccountId}::uuid,
        updated_at = now()
      WHERE state = 'running' AND lease_until < clock_timestamp() RETURNING ${columns()}`;
        if (expired) return switchOf(expired);
        const [created] = await tx<SwitchRow[]>`INSERT INTO freeipa.source_switches
        (state, lease_owner, lease_until, started_by, started_by_service_account)
      VALUES ('running', ${owner}::uuid, ${leaseUntil()}, ${userId}::uuid, ${serviceAccountId}::uuid)
      ON CONFLICT (source) WHERE state = 'running' DO NOTHING RETURNING ${columns()}`;
        return created ? switchOf(created) : null;
      },
    );
  } catch (error) {
    if (
      (error instanceof DOMException && error.name === "TimeoutError") ||
      (error instanceof Error && "errno" in error && (error.errno === "55P03" || error.errno === "57014" || error.errno === "40P01"))
    )
      throw unavailable();
    throw error;
  }
};

/** The preview of a takeover for the directory as it is now: what changes, the fingerprint, and the size limit. */
export const previewSourceSwitch = async (
  deps: { source: Pick<typeof accountSource, "preview">; read: (observedAt: string) => Promise<DirectoryRead> },
  observedAt: string,
): Promise<{ ok: true; preview: SourcePreview; skipped: DirectoryRead["skipped"] } | { ok: false; code: string; message: string }> => {
  const read = await deps.read(observedAt);
  const preview = await deps.source.preview({ accounts: read.accounts, groups: read.groups, memberships: read.memberships });
  if (!preview.ok) return { ok: false, code: preview.error.code, message: preview.error.message };
  return { ok: true, preview: preview.data, skipped: read.skipped };
};

/** The audit record of a run's end, with who started it as Core records it; Core records the takeover itself. */
export const auditSourceSwitch =
  (startedBy: SourceTakeoverStarter | null) => async (outcome: "allowed" | "denied", metadata: Record<string, unknown>) => {
    await audit.record({
      action: "freeipa.source.switch",
      outcome,
      ...(startedBy?.userId ? { actor: { userId: startedBy.userId } } : {}),
      target: { type: "account_source", id: "freeipa" },
      // Only a takeover an agent started names a service account, as Core's audit does.
      metadata: {
        ...(startedBy?.serviceAccountId ? { actorKind: "service_account", serviceAccountId: startedBy.serviceAccountId } : {}),
        ...metadata,
      },
    });
  };

/**
 * Starts the takeover in this process and answers at once with the switch to follow; null while another run holds
 * the running switch. A closed or quiesced runtime refuses new starts before claiming. Accepted claims and runs drain
 * together. A run that fails unexpectedly leaves the switch failed, so its state never stays silent.
 */
export const startSourceSwitch = async (ticket: string | null, startedBy: SourceTakeoverStarter | null): Promise<SourceSwitch | null> => {
  const started = Promise.withResolvers<SourceSwitch | null>();
  // Admission includes the claim, so maintenance cannot leave a claimed run outside its drain.
  const task = switchTasks.run(async () => {
    const owner = crypto.randomUUID();
    const claimed = await claimSourceSwitch(owner, startedBy);
    started.resolve(claimed);
    if (!claimed) return;
    const deps: SwitchDeps = {
      source: accountSource,
      read: (observedAt) => readSourceSnapshot(observedAt),
      store: switchStore,
      wait: (ms) => Bun.sleep(ms),
      sync: () => accountSyncRuntime.submit(`switch:${claimed.id}`),
      audit: auditSourceSwitch(startedBy),
    };
    try {
      await runSourceSwitch(deps, { id: claimed.id, owner, ticket, startedBy });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error("The takeover run failed", { switch: claimed.id, error: message });
      await switchStore.fail(claimed.id, owner, { reason: "unavailable", lastReason: null, message });
    }
  });
  if (!task) throw new SourceSwitchUnavailable();
  void task.catch((error: unknown) => {
    started.reject(error);
    log.error("The takeover task failed", { error: error instanceof Error ? error.message : String(error) });
  });
  return started.promise;
};
