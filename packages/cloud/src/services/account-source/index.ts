import { fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import type { z } from "zod";
import { getProcessApplicationId, getProcessPlatformPermissions } from "../../_internal/process-identity";
import {
  type AccountSourceError,
  ReserveHandleInputSchema,
  SourceAccountRefSchema,
  type SourceRemoveInput,
  SourceRemoveInputSchema,
  type SourceStatus,
  SourceSyncInputSchema,
  type SourceSyncResult,
  SourceUpsertInputSchema,
} from "../../contracts/account-source";
import { sql } from "../../runtime/clients";
import { writeDeletedAccountAudit } from "../account-lifecycle/audit";
import { listUsableAdmins, losesAdminInvariant, type UsableAdmin } from "../accounts/admin-guard";
import { applySourceAdmins, type SourceAdminReport } from "../accounts/source-admins";
import { audit } from "../audit";
import { getFreeIpaConfig } from "../freeipa-config";
import { logger } from "../logging";
import { session } from "../session";
import { applySourceSnapshot, SourceWriteRefused } from "./apply";

const log = logger("accounts:source");

/** The process's application is the source; it must declare the permission. */
const sourceId = (): string => {
  const appId = getProcessApplicationId();
  if (!appId) throw new SourceWriteRefused("account_source_unavailable", "Start the application before writing accounts.", 500);
  if (!getProcessPlatformPermissions().includes("accounts:source"))
    throw new SourceWriteRefused("account_source_not_declared", 'Declare platformPermissions: ["accounts:source"].', 403);
  return appId;
};

/** Until the operator's switch release sets `app_owned`, Core's own directory sync is the only writer. */
const ownSource = async (tx: SQL, source: string): Promise<void> => {
  // The fence's shared source lock; snapshots serialize on their sync_generation update.
  const [row] = await tx<{ owned: boolean }[]>`SELECT auth.account_source_owned(${source}) AS owned`;
  if (!row?.owned)
    throw new SourceWriteRefused("account_source_not_owner", "This application does not own an account source in Core.", 403);
  await writeAs(tx, source);
};

/**
 * Names this transaction as the source's writer; Core's ownership fence refuses every other writer of an owned source.
 * A cooperative marker inside the operator's trusted database boundary, not an authenticated identity.
 */
const writeAs = (tx: SQL, source: string) => tx`SELECT set_config('cloud.account_source', ${source}, true)`;

/**
 * Handle writes, reservations and known-name changes take this lock; Core's handle trigger takes it too.
 * Lock order: Core's administrator lock, then accounts and groups, including rows a foreign key check locks, then this
 * lock. The handle trigger fires after its row is locked, so it keeps the same order. The source lock (`ownSource`, the
 * fence) conflicts only with the ownership switch, which holds no other lock, so its place in the order is free.
 */
const lockHandles = (tx: SQL) => tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.handles', 0))`;

/** Core's destruction limits per source; the FreeIPA source keeps its existing settings. */
const destructionLimits = async (source: string) => {
  if (source !== "freeipa") throw new Error(`No destruction limits for account source ${source}`);
  return (await getFreeIpaConfig(sql)).syncGuard;
};

const parse = <T extends z.ZodType>(schema: T, input: unknown): z.infer<T> => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new SourceWriteRefused("invalid_input", parsed.error.issues[0]?.message ?? "Invalid input", 400);
  return parsed.data;
};

const unique = (values: string[], what: string) => {
  if (new Set(values).size !== values.length) throw new SourceWriteRefused("invalid_input", `Duplicate ${what}`, 400);
};

const run = async <T>(work: () => Promise<T>): Promise<Result<T, AccountSourceError>> => {
  try {
    return ok(await work());
  } catch (error) {
    if (error instanceof SourceWriteRefused) return fail({ code: error.code, message: error.message, status: error.status });
    if (error instanceof HandleTaken)
      return fail({
        code: "handle_taken",
        message: "The handle is taken.",
        status: 409,
        ...(error.suggestion ? { suggestion: error.suggestion } : {}),
      });
    log.error("Account source write failed", { error: error instanceof Error ? error.message : String(error) });
    return fail({ code: "account_source_unavailable", message: "Core could not store the account source write.", status: 500 });
  }
};

class HandleTaken extends Error {
  constructor(readonly suggestion: string | undefined) {
    super("The handle is taken");
  }
}

/** Taken: by an account or group of that kind, a reservation of someone else, or a name another source knows. */
const handleTaken = async (tx: SQL, params: { kind: "account" | "group"; handle: string; source: string; account?: string }) => {
  const account = params.account ?? null;
  const [row] = await tx<{ taken: boolean }[]>`SELECT (
      CASE WHEN ${params.kind} = 'account'
        THEN EXISTS (SELECT 1 FROM auth.users WHERE uid = ${params.handle} AND id IS DISTINCT FROM ${account}::uuid)
        ELSE EXISTS (SELECT 1 FROM auth.groups WHERE name = ${params.handle}) END
      OR EXISTS (SELECT 1 FROM auth.handle_reservations WHERE kind = ${params.kind} AND handle = ${params.handle}
        AND (source <> ${params.source} OR account_id IS DISTINCT FROM ${account}::uuid))
      OR EXISTS (SELECT 1 FROM auth.source_names WHERE name = ${params.handle} AND source <> ${params.source})
    ) AS taken`;
  return row?.taken === true;
};

/** Reports, when given, apply after the account commit, as in Core's own directory sync. */
const finishAdmins = async (source: string, reports: SourceAdminReport[] | null, before: UsableAdmin[]): Promise<string[]> =>
  sql.begin(async (tx) => {
    // Administrator decisions are Core's, not source data: no source lock, so Core's administrator lock comes first.
    const kept = reports ? (await applySourceAdmins(tx, source, reports)).protected : [];
    const after = await listUsableAdmins(tx);
    // Effects of the source are authoritative; losing the last administrator is recorded, not refused.
    if (losesAdminInvariant(before, after))
      await audit.record(
        {
          action: "accounts.admin.none_left",
          outcome: "allowed",
          target: { type: "account_source", id: source },
          metadata: { usable: after.length, unexpired: after.filter((row) => row.account_expires === null).length },
        },
        tx,
      );
    return kept;
  });

const accountOf = async (tx: SQL, source: string, externalId: string) => {
  const [row] = await tx<{ id: string; uid: string; mail: string | null; display_name: string; profile: "user" | "guest" }[]>`
    SELECT id, uid, mail, display_name, profile FROM auth.users WHERE source = ${source} AND external_id = ${externalId} FOR UPDATE`;
  if (!row) throw new SourceWriteRefused("not_found", "No account of this source has that external ID.", 404);
  return row;
};

/**
 * Write side of an account source. The calling application is the source: it declares
 * `platformPermissions: ["accounts:source"]`, and Core accepts its writes once the operator made it the owner.
 * Core keeps identity rules: one handle namespace for every source, email never selects an account,
 * an older observation never overwrites a newer one, and omissions pass Core's destruction limits.
 */
export const accountSource = {
  /**
   * Whether Core accepts this source's writes, the generation of the last applied snapshot, and, while the source owns
   * its accounts, the generation and observation time Core issues for the next snapshot. A source reads its directory
   * only while it owns the source, and only after this call; every write still checks ownership itself.
   */
  status: (): Promise<Result<SourceStatus, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      // One issuer for every replica: each call reserves a unique generation above every issued or applied one, and an
      // observation time that increases even when the database clock steps back. The row lock orders the callers.
      // The time is also above every observation stored on the source's accounts, such as a lock Core wrote with its
      // clock, so the next snapshot can always change them. Owned means a reservation was made: the update reads
      // app_owned on the latest row, also after a switch.
      const [row] = await sql<{ owned: boolean; generation: string; next: string | null; observed_at: string | null }[]>`
        WITH reserved AS (
          UPDATE auth.sources SET reserved_generation = GREATEST(reserved_generation, sync_generation) + 1,
            reserved_observed_at = GREATEST(reserved_observed_at + interval '1 microsecond', clock_timestamp(),
              (SELECT max(GREATEST(u.status_observed_at, u.source_observed_at)) + interval '1 microsecond'
                FROM auth.users u WHERE u.source = ${source}))
          WHERE id = ${source} AND app_owned
          RETURNING reserved_generation, reserved_observed_at)
        SELECT r.reserved_generation IS NOT NULL AS owned, s.sync_generation::text AS generation, r.reserved_generation::text AS next,
          to_char(r.reserved_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at
        FROM auth.sources s LEFT JOIN reserved r ON true WHERE s.id = ${source}`;
      if (!row) throw new SourceWriteRefused("account_source_not_owner", "This application does not own an account source in Core.", 403);
      return {
        owned: row.owned,
        generation: Number(row.generation),
        next: row.next !== null && row.observed_at !== null ? { generation: Number(row.next), observedAt: row.observed_at } : null,
      };
    }),

  /** Reserves a handle for this source before it creates the entry; `handle_taken` carries a free suggestion. */
  reserveHandle: (input: unknown): Promise<Result<{ handle: string }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const request = parse(ReserveHandleInputSchema, input);
      return sql.begin(async (tx) => {
        await ownSource(tx, source);
        if (request.account) {
          // Locked before the handle lock: the reservation's foreign key check would otherwise wait for it afterwards.
          const [own] = await tx`SELECT 1 FROM auth.users WHERE id = ${request.account}::uuid AND uid = ${request.handle} FOR SHARE`;
          if (!own) throw new SourceWriteRefused("invalid_input", "An account reserves only its own username.", 400);
        }
        await lockHandles(tx);
        if (await handleTaken(tx, { ...request, source })) {
          const [free] = await tx<{ handle: string }[]>`SELECT ${request.handle} || n AS handle FROM generate_series(2, 99) n
            WHERE NOT EXISTS (SELECT 1 FROM auth.users WHERE uid = ${request.handle} || n)
              AND NOT EXISTS (SELECT 1 FROM auth.groups WHERE name = ${request.handle} || n)
              AND NOT EXISTS (SELECT 1 FROM auth.handle_reservations WHERE handle = ${request.handle} || n)
              AND NOT EXISTS (SELECT 1 FROM auth.source_names WHERE name = ${request.handle} || n)
            ORDER BY n LIMIT 1`;
          throw new HandleTaken(free?.handle);
        }
        await tx`INSERT INTO auth.handle_reservations (kind, handle, source, account_id)
          VALUES (${request.kind}, ${request.handle}, ${source}, ${request.account ?? null}::uuid) ON CONFLICT DO NOTHING`;
        return { handle: request.handle };
      });
    }),

  /** Applies one snapshot; see SourceSyncInputSchema for the rules of `generation` and `final`. */
  sync: (input: unknown): Promise<Result<SourceSyncResult, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const snapshot = parse(SourceSyncInputSchema, input);
      unique(
        snapshot.accounts.map((account) => account.externalId),
        "account external ID",
      );
      unique(
        snapshot.accounts.map((account) => account.handle),
        "account handle",
      );
      unique(
        snapshot.groups.map((group) => group.externalId),
        "group external ID",
      );
      unique(
        snapshot.groups.map((group) => group.handle),
        "group handle",
      );
      const limits = snapshot.final ? await destructionLimits(source) : undefined;
      const before = await listUsableAdmins(sql);
      const applied = await sql.begin(async (tx) => {
        await ownSource(tx, source);
        const [advanced] = await tx`UPDATE auth.sources SET sync_generation = ${snapshot.generation}
          WHERE id = ${source} AND sync_generation < ${snapshot.generation} RETURNING id`;
        if (!advanced) throw new SourceWriteRefused("stale_generation", "Core already applied a newer snapshot of this source.", 409);
        const written = await applySourceSnapshot(tx, {
          source,
          observedAt: snapshot.observedAt,
          final: snapshot.final,
          accounts: snapshot.accounts,
          groups: snapshot.groups,
          memberships: snapshot.memberships,
          ...(limits ? { limits } : {}),
        });
        if (snapshot.final) {
          const names = snapshot.knownNames ?? [];
          await lockHandles(tx);
          // A reservation the source has not created after a whole snapshot cycle, or one it now reports, is released.
          await tx`DELETE FROM auth.handle_reservations WHERE source = ${source} AND account_id IS NULL
            AND (handle = ANY(${tx.array(names, "text")})
              OR created_at < (SELECT final_observed_at FROM auth.sources WHERE id = ${source}))`;
          await tx`DELETE FROM auth.source_names WHERE source = ${source}`;
          if (names.length)
            await tx`INSERT INTO auth.source_names (source, name)
              SELECT ${source}, name FROM unnest(${tx.array(names, "text")}) AS name ON CONFLICT DO NOTHING`;
          if (snapshot.idRanges) {
            await tx`DELETE FROM auth.source_id_ranges WHERE source = ${source}`;
            for (const range of snapshot.idRanges)
              await tx`INSERT INTO auth.source_id_ranges (source, first_id, last_id)
                VALUES (${source}, ${range.first}, ${range.last}) ON CONFLICT (source, first_id) DO UPDATE SET last_id = EXCLUDED.last_id`;
          }
          await tx`UPDATE auth.sources SET final_observed_at = ${snapshot.observedAt}::timestamptz WHERE id = ${source}`;
        }
        return written;
      });
      // Administrator reports run after the account commit, as Core's own directory sync does.
      const protectedAdmins = await finishAdmins(source, applied.adminReports, before);
      return { ...applied.result, protectedAdmins };
    }),

  /** One account changed in the source; `groups`, when given, replaces its memberships in source groups. */
  upsert: (input: unknown): Promise<Result<SourceSyncResult, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const change = parse(SourceUpsertInputSchema, input);
      const before = await listUsableAdmins(sql);
      const applied = await sql.begin(async (tx) => {
        await ownSource(tx, source);
        return applySourceSnapshot(tx, {
          source,
          observedAt: change.observedAt,
          final: false,
          accounts: [change.account],
          groups: [],
          memberships: change.groups ? [...new Set(change.groups)].map((group) => ({ group, account: change.account.externalId })) : null,
        });
      });
      const protectedAdmins = await finishAdmins(source, applied.adminReports, before);
      return { ...applied.result, protectedAdmins };
    }),

  /** Signs the account out everywhere: sessions, tokens, phones and paired devices. */
  endSessions: (input: unknown): Promise<Result<{ ended: true }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const { externalId } = parse(SourceAccountRefSchema, input);
      await sql.begin(async (tx) => {
        await ownSource(tx, source);
        const account = await accountOf(tx, source, externalId);
        await session.revokeAllForUserInTransaction(tx, account.id);
      });
      return { ended: true as const };
    }),

  /** Removes the account from sign-in; `purge` deletes it with an audit record of the deleted account. */
  remove: (input: unknown): Promise<Result<{ removed: true }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const request: SourceRemoveInput = parse(SourceRemoveInputSchema, input);
      const before = await listUsableAdmins(sql);
      await sql.begin(async (tx) => {
        await ownSource(tx, source);
        const account = await accountOf(tx, source, request.externalId);
        await session.revokeAllForUserInTransaction(tx, account.id);
        if (request.purge) {
          await writeDeletedAccountAudit({
            db: tx,
            userId: account.id,
            uid: account.uid,
            mail: account.mail,
            displayName: account.display_name,
            previousProvider: source === "freeipa" ? "ipa" : "local",
            previousProfile: account.profile,
            reason: "sync_out_of_scope_deleted",
            meta: { reason: "source_removed", source },
          });
          await tx`DELETE FROM auth.users WHERE id = ${account.id}::uuid`;
          return;
        }
        await tx`UPDATE auth.users SET status = 'removed', status_observed_at = GREATEST(status_observed_at, clock_timestamp())
          WHERE id = ${account.id}::uuid`;
        await tx`DELETE FROM auth.user_groups_v2 WHERE user_id = ${account.id}::uuid
          AND group_id IN (SELECT id FROM auth.groups WHERE source = ${source})`;
        if (source === "freeipa") {
          await tx`DELETE FROM auth.ipa_user_effective_groups WHERE user_id = ${account.id}::uuid AND group_name <> 'cloud:admin'`;
          await tx`UPDATE auth.user_ipa_data SET locked_at = (SELECT status_observed_at FROM auth.users WHERE id = ${account.id}::uuid)
            WHERE user_id = ${account.id}::uuid`;
        }
      });
      await finishAdmins(source, null, before);
      return { removed: true as const };
    }),
};
