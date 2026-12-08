import { randomUUID } from "node:crypto";
import type { SQL } from "bun";
import type { MutationResult } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import type { IpaCallConfig, IpaRpcResponse } from "../../server/services/freeipa/client";
import { FREEIPA_REQUEST_TIMEOUT_MS, isFreeIpaUpstreamStatus, withFreeIpaResponse } from "../../server/services/freeipa/transport";
import { type AuditActor, audit } from "../audit";
import { logger } from "../logging";
import { SOURCE_CALL_BUDGET_MS } from "./budget";
import { ACCOUNT_SOURCE_OWNED } from "./fence";

/** The directory every Core directory operation changes. */
export const DIRECTORY_SOURCE = "freeipa";

const log = logger("accounts:directory-operations");

/**
 * Bounds every lock wait of a directory operation's prepare and commit transactions by a source call's lock budget,
 * as the source's other writers do; call it first in the transaction.
 */
export const boundLockWait = async (tx: SQL): Promise<void> => {
  await tx`SELECT set_config('lock_timeout', ${`${SOURCE_CALL_BUDGET_MS}ms`}, true)`;
};

/**
 * Runs a prepare transaction bounded by `boundLockWait`: one that waited past its budget for a lock another change of
 * the same account holds answers 409 like a claimed key, not an error.
 */
export const boundedPrepare = async <T>(prepare: () => Promise<MutationResult<T>>): Promise<MutationResult<T>> => {
  try {
    return await prepare();
  } catch (error) {
    if (error instanceof Error && "errno" in error && error.errno === "55P03") return DIRECTORY_OPERATION_RUNNING;
    throw error;
  }
};

export const DIRECTORY_OPERATION_RUNNING = {
  ok: false as const,
  status: 409 as const,
  code: "DIRECTORY_OPERATION_RUNNING",
  error: "Another directory change of this account or group is still running. Try again in a moment.",
};

export const DIRECTORY_OPERATION_SUPERSEDED = {
  ok: false as const,
  status: 409 as const,
  code: "DIRECTORY_OPERATION_SUPERSEDED",
  error: "This directory change took too long and a newer one took its place. Refresh and check the result.",
};

/** One of Core's operations that changes the directory, from its claim to its commit. */
export type DirectoryOperation = {
  /**
   * Claims the operation's keys in the caller's transaction, as its last step before the commit: refused while an
   * application owns the directory's source, or while a running operation holds one of the keys. An expired operation
   * that holds one of them ends here as a whole. The claim outlives the transaction, so the directory calls run without
   * a database lock; the operation's time starts here.
   */
  claim: (tx: SQL) => Promise<MutationResult<void>>;
  /**
   * A directory RPC of this operation. Refused before the claim, after `close`, after a newer operation took the claim
   * over, and once the operation's time ended.
   */
  call: (config: Omit<IpaCallConfig, "signal">) => Promise<IpaRpcResponse>;
  /** A request to the directory's password change endpoint at `url`, the server's host name; refused as `call` is. */
  changePassword: <T>(url: string, init: BunFetchRequestInit, consume: (response: Response) => Promise<T>) => Promise<T>;
  /**
   * Removes the claim as the last statement of the transaction that commits the operation's effect. False when a newer
   * operation took the expired claim over: the caller then throws, so the transaction rolls back.
   */
  finish: (tx: SQL) => Promise<boolean>;
  /**
   * Ends the operation: no directory call follows. `commitDirectoryOperation` calls it once its transaction committed
   * with a result that is ok.
   */
  close: () => void;
  /**
   * After a commit that failed or whose answer got lost: whether the claim is still whole, so the commit rolled back
   * and the operation may undo its directory changes. Waits for a commit still running, bounded like the operation's
   * other lock waits, and throws when that wait times out: the outcome is unknown then.
   */
  stillClaimed: () => Promise<boolean>;
  /** Keeps the claim on `release`: the directory is left in a state the operation could not undo. */
  keepClaim: () => void;
  /**
   * Removes the claim after the operation gave up and undid what it changed in the directory. Keeps it when one of
   * its requests ended without a clear answer (no answer, an aborted or unreadable one, a server error): the
   * directory may have changed, so the claim stays until it expires and the next operation takes it over.
   */
  release: () => Promise<void>;
};

/** Ends the commit transaction of an operation with its result: the transaction rolls back and the claim stays. */
class OperationRefused<T> extends Error {
  constructor(readonly result: MutationResult<T>) {
    super("Directory operation refused its commit");
  }
}

/**
 * The only way Core changes the directory (the `directory-operations` check enforces it). An operation claims its keys
 * (`account:<id>`, `group:<id>`, `name:<name>`, `email:<address>`) before its first directory call, calls the
 * directory without holding a database lock, and commits its effect together with removing the claim. The owner
 * switch refuses while a source has a claim, so no Core operation is half done when an application takes the source
 * over, and none starts afterwards.
 *
 * `calls` is the most directory requests the operation makes, compensation included. Each may take
 * `FREEIPA_REQUEST_TIMEOUT_MS`; the claim expires their sum plus a source call's lock budget after it was made. The
 * operation's own time ends that lock budget earlier, measured from the database's answer, so an expired operation
 * makes no directory call any more and its commit can only roll back.
 */
export const directoryOperation = (
  spec: { operation: string; keys: string[]; calls: number; signal?: AbortSignal },
  db: SQL = sql,
): DirectoryOperation => {
  const id = randomUUID();
  const keys = [...new Set(spec.keys)];
  const budgetMs = spec.calls * FREEIPA_REQUEST_TIMEOUT_MS;
  let state: "new" | "claimed" | "finished" = "new";
  let signal: AbortSignal | undefined;
  /** A request of this operation ended without a clear answer, so it may have changed the directory. */
  let uncertain = false;
  const settle = async <T>(request: Promise<T>, clear: (answer: T) => boolean): Promise<T> => {
    try {
      const answer = await request;
      if (!clear(answer)) uncertain = true;
      return answer;
    } catch (error) {
      uncertain = true;
      throw error;
    }
  };
  const live = () => {
    if (state !== "claimed" || !signal) throw new Error(`Directory operation ${spec.operation} has no claim`);
    signal.throwIfAborted();
    return signal;
  };
  return {
    claim: async (tx) => {
      // An expired operation makes no directory call any more (its time ended first): end it with all its keys, also
      // keys this operation does not ask for.
      await tx`DELETE FROM auth.source_operations WHERE source = ${DIRECTORY_SOURCE} AND operation_id IN (
        SELECT operation_id FROM auth.source_operations
        WHERE source = ${DIRECTORY_SOURCE} AND key = ANY(${tx.array(keys, "text")}) AND expires_at < clock_timestamp())`;
      const rows = await tx<{ remaining: number }[]>`
        INSERT INTO auth.source_operations (source, key, operation_id, operation, expires_at)
        SELECT ${DIRECTORY_SOURCE}, key, ${id}::uuid, ${spec.operation},
          clock_timestamp() + ${budgetMs + SOURCE_CALL_BUDGET_MS} * interval '1 millisecond'
        FROM unnest(${tx.array(keys, "text")}::text[]) AS key, (SELECT auth.account_source_owned(${DIRECTORY_SOURCE}) AS owned) AS fence
        WHERE NOT fence.owned
        ON CONFLICT (source, key) DO NOTHING
        RETURNING (extract(epoch FROM expires_at - clock_timestamp()) * 1000)::float8 AS remaining`;
      if (rows.length === keys.length) {
        const remaining = Math.min(...rows.map((row) => row.remaining)) - SOURCE_CALL_BUDGET_MS;
        const time = AbortSignal.timeout(Math.max(0, Math.floor(remaining)));
        signal = spec.signal ? AbortSignal.any([time, spec.signal]) : time;
        state = "claimed";
        return { ok: true, data: undefined };
      }
      // Partly claimed: give the taken keys back whether or not the caller's transaction commits.
      const [source] = await tx<{ owned: boolean }[]>`
        WITH released AS (DELETE FROM auth.source_operations WHERE source = ${DIRECTORY_SOURCE} AND operation_id = ${id}::uuid)
        SELECT app_owned AS owned FROM auth.sources WHERE id = ${DIRECTORY_SOURCE}`;
      return source?.owned ? ACCOUNT_SOURCE_OWNED : DIRECTORY_OPERATION_RUNNING;
    },
    call: async (config) => {
      const current = live();
      // FreeIPA answered with its own error, or refused the session before it ran the command: nothing changed.
      return settle(
        freeipa.client.call({ ...config, signal: current }),
        (answer) => !answer.error || answer.error.kind === "rpc" || answer.error.kind === "session",
      );
    },
    changePassword: async (url, init, consume) => {
      const current = live();
      // A server error in front of FreeIPA does not tell whether the change ran.
      let answered = true;
      const read = (response: Response) => {
        answered = !isFreeIpaUpstreamStatus(response.status);
        return consume(response);
      };
      return settle(
        withFreeIpaResponse(`${freeipa.client.baseUrl(url)}/ipa/session/change_password`, init, read, { signal: current }),
        () => answered,
      );
    },
    finish: async (tx) => {
      const rows =
        await tx`DELETE FROM auth.source_operations WHERE source = ${DIRECTORY_SOURCE} AND operation_id = ${id}::uuid RETURNING key`;
      // A claim a newer operation took over is gone whatever the transaction does; otherwise the commit decides.
      if (rows.length !== keys.length) state = "finished";
      return rows.length === keys.length;
    },
    close: () => {
      state = "finished";
    },
    stillClaimed: async () => {
      const rows = await db.begin(async (tx) => {
        await boundLockWait(tx);
        return tx`SELECT key FROM auth.source_operations WHERE source = ${DIRECTORY_SOURCE} AND operation_id = ${id}::uuid FOR UPDATE`;
      });
      if (rows.length !== keys.length) state = "finished";
      return rows.length === keys.length;
    },
    keepClaim: () => {
      uncertain = true;
    },
    release: async () => {
      state = "finished";
      if (uncertain) {
        log.warn("A directory operation gave up without knowing what it changed; its claim stays until it expires", {
          operation: spec.operation,
          operationId: id,
        });
        return;
      }
      await db`DELETE FROM auth.source_operations WHERE source = ${DIRECTORY_SOURCE} AND operation_id = ${id}::uuid`;
    },
  };
};

/**
 * Commits an operation's effect in one transaction with removing its claim. A refused result, or a claim a newer
 * operation took over, rolls the transaction back and is returned; the claim then stays until the caller undid the
 * directory change and released it, or it expires.
 */
export const commitDirectoryOperation = async <T>(
  directory: DirectoryOperation,
  begin: (work: (tx: SQL) => Promise<MutationResult<T>>) => Promise<MutationResult<T>>,
  commit: (tx: SQL) => Promise<MutationResult<T>>,
): Promise<MutationResult<T>> => {
  try {
    const committed = await begin(async (tx) => {
      await boundLockWait(tx);
      const result = await commit(tx);
      if (!result.ok) throw new OperationRefused(result);
      if (!(await directory.finish(tx))) throw new OperationRefused<T>(DIRECTORY_OPERATION_SUPERSEDED);
      return result;
    });
    if (committed.ok) directory.close();
    return committed;
  } catch (error) {
    if (error instanceof OperationRefused) return error.result as MutationResult<T>;
    throw error;
  }
};

/**
 * One directory operation of its own: an optional check and the claim in one transaction, the directory calls, then
 * the local effect with removing the claim. A failed directory call releases the claim (see `release`).
 */
export const runDirectoryOperation = async <R, T>(
  spec: { operation: string; keys: string[]; calls: number; signal?: AbortSignal },
  steps: {
    prepare?: (tx: SQL) => Promise<MutationResult<void>>;
    remote: (directory: DirectoryOperation) => Promise<MutationResult<R>>;
    commit: (tx: SQL, data: R) => Promise<MutationResult<T>>;
  },
  db: SQL = sql,
): Promise<MutationResult<T>> => {
  const directory = directoryOperation(spec, db);
  const claimed = await boundedPrepare(() =>
    db.begin(async (tx): Promise<MutationResult<void>> => {
      await boundLockWait(tx);
      const ready = steps.prepare ? await steps.prepare(tx) : { ok: true as const, data: undefined };
      return ready.ok ? directory.claim(tx) : ready;
    }),
  );
  if (!claimed.ok) return claimed;
  let response: MutationResult<R>;
  try {
    response = await steps.remote(directory);
  } catch (error) {
    await directory.release();
    throw error;
  }
  if (!response.ok) {
    await directory.release();
    return response;
  }
  const { data } = response;
  return commitDirectoryOperation<T>(
    directory,
    (work) => db.begin(work),
    (tx) => steps.commit(tx, data),
  );
};

/**
 * Whether a running directory operation claims `key`. A Core write outside the directory that needs the same thing,
 * such as a local account taking an address (`email:<address>`) a directory change is giving an account, refuses
 * while it does; it checks under the lock the operation took before its claim.
 */
export const directoryClaimHeld = async (db: SQL, key: string): Promise<boolean> =>
  (await db`SELECT 1 FROM auth.source_operations WHERE source = ${DIRECTORY_SOURCE} AND key = ${key} AND expires_at >= clock_timestamp()`)
    .length > 0;

/**
 * A password change for the application that owns the directory's source, outside Core's claims: Core writes the
 * directory no more then, and the application answers for its own changes. Null while Core still owns the source;
 * Core's own changes run as directory operations.
 */
export const ownerPasswordChange = async <T>(
  url: string,
  init: BunFetchRequestInit,
  consume: (response: Response) => Promise<T>,
  signal?: AbortSignal,
  db: SQL = sql,
): Promise<T | null> => {
  const [source] = await db<{ owned: boolean }[]>`SELECT app_owned AS owned FROM auth.sources WHERE id = ${DIRECTORY_SOURCE}`;
  if (!source?.owned) return null;
  return withFreeIpaResponse(`${freeipa.client.baseUrl(url)}/ipa/session/change_password`, init, consume, { signal });
};

export type SourceOperation = {
  operationId: string;
  operation: string;
  keys: string[];
  startedAt: string;
  expiresAt: string;
  expired: boolean;
};

/** The directory operations of a source that hold claims, oldest first. */
export const listSourceOperations = async (source: string, db: SQL = sql): Promise<SourceOperation[]> => {
  const rows = await db<{ operationId: string; operation: string; keys: string[]; startedAt: Date; expiresAt: Date; expired: boolean }[]>`
    SELECT operation_id AS "operationId", min(operation) AS operation, array_agg(key ORDER BY key) AS keys,
      min(started_at) AS "startedAt", min(expires_at) AS "expiresAt", min(expires_at) < clock_timestamp() AS expired
    FROM auth.source_operations WHERE source = ${source}
    GROUP BY operation_id ORDER BY min(started_at), operation_id`;
  return rows.map((row) => ({ ...row, startedAt: row.startedAt.toISOString(), expiresAt: row.expiresAt.toISOString() }));
};

/**
 * Discards an expired operation that nobody retries, with all its keys, and records who did. A running operation is
 * refused: it may still change the directory or commit.
 */
export const discardSourceOperation = async (
  source: string,
  operationId: string,
  actor: AuditActor,
  db: SQL = sql,
): Promise<MutationResult<{ operation: string; keys: string[] }>> =>
  db.begin(async (tx) => {
    const rows = await tx<{ key: string; operation: string; expired: boolean }[]>`
      SELECT key, operation, expires_at < clock_timestamp() AS expired FROM auth.source_operations
      WHERE source = ${source} AND operation_id = ${operationId}::uuid ORDER BY key FOR UPDATE`;
    if (!rows.length) return { ok: false, status: 404, code: "OPERATION_NOT_FOUND", error: "No such directory operation." };
    if (rows.some((row) => !row.expired))
      return {
        ok: false,
        status: 409,
        code: "OPERATION_RUNNING",
        error: "The directory operation is still running; only an expired one can be discarded.",
      };
    await tx`DELETE FROM auth.source_operations WHERE source = ${source} AND operation_id = ${operationId}::uuid`;
    const discarded = { operation: rows[0]!.operation, keys: rows.map((row) => row.key) };
    await audit.record(
      {
        action: "accounts.source_operation.discard",
        outcome: "allowed",
        actor,
        target: { type: "account_source", id: source },
        metadata: { operationId, ...discarded },
      },
      tx,
    );
    return { ok: true, data: discarded };
  });
