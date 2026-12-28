import { sql } from "@k2b/cloud";
import { hasPermission, lockAccessMutationAuthority, userFromActor } from "@k2b/cloud/server";
import { audit, logger } from "@k2b/cloud/services";
import { RsqlTransportError } from "@k2b/cloud/services/rsql";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { SQL } from "bun";
import { z } from "zod";
import { GridsBase } from "../engine/base";
import { GridsDbError } from "../engine/store";
import { activeTableIdentity } from "../engine/table-lifetimes";
import { type BaseCaller, requireBase } from "./access";
import { baseStore, type V2Base } from "./bases";
import { checkHoldAdmission } from "./hold-admission";
import { gridsLive, gridsLiveKey } from "./live";
import { actorIdOf, ownActorIds, people } from "./people";
import {
  type Hold,
  type HoldInput,
  HoldInputSchema,
  type HoldPageInput,
  HoldPageInputSchema,
  type ReleaseHoldInput,
  ReleaseHoldInputSchema,
  type RetentionPage,
  type RetentionPageInput,
  RetentionPageInputSchema,
  type RetentionPolicy,
  type RetentionPolicyInput,
  RetentionPolicyInputSchema,
  type RetentionSummary,
  RetentionTableSchema,
  type TableRetention,
} from "./retention-contracts";

type PolicyRow = {
  base_id: string;
  table_id: string;
  table_name: string;
  minimum_days: number | null;
  revision: string | number;
  updated_at: Date;
  updated_by: string;
};
type HoldRow = {
  id: string;
  base_id: string;
  reason: string;
  created_at: Date;
  created_by: string;
  released_at: Date | null;
  released_by: string | null;
  release_reason: string | null;
} & ({ table_id: null; table_name: null } | { table_id: string; table_name: string });
const policyView = (row: PolicyRow): RetentionPolicy => ({
  baseId: row.base_id,
  tableId: row.table_id,
  table: row.table_name,
  minimumDays: row.minimum_days,
  revision: Number(row.revision),
  updatedAt: row.updated_at.toISOString(),
  updatedBy: row.updated_by,
});
const holdView = (row: HoldRow): Hold => ({
  id: row.id,
  baseId: row.base_id,
  scope: row.table_id === null ? { type: "base" } : { type: "table", table: row.table_name, tableId: row.table_id },
  reason: row.reason,
  createdAt: row.created_at.toISOString(),
  createdBy: row.created_by,
  releasedAt: row.released_at?.toISOString() ?? null,
  releasedBy: row.released_by,
  releaseReason: row.release_reason,
});
const Uuid = z.string().uuid();
const log = logger("grids:v2-retention");
const Cursor = z.discriminatedUnion("kind", [
  z.object({ base: Uuid, kind: z.literal("policy"), key: Uuid }).strict(),
  z.object({ base: Uuid, kind: z.literal("hold"), at: z.string().datetime({ offset: true }), id: Uuid }).strict(),
]);
const encode = (cursor: z.infer<typeof Cursor>) => Buffer.from(JSON.stringify(cursor)).toString("base64url");
function afterCursor(after: string | undefined, base: string): Result<z.infer<typeof Cursor> | null> {
  if (!after) return ok(null);
  try {
    const cursor = Cursor.safeParse(JSON.parse(Buffer.from(after, "base64url").toString()));
    if (cursor.success && cursor.data.base === base) return ok(cursor.data);
  } catch {
    /* Invalid tokens never reach SQL. */
  }
  return fail(err.badInput("Invalid retention cursor."));
}

async function mayRead(baseId: string, caller: BaseCaller): Promise<Result<string>> {
  const grant = Uuid.safeParse(baseId).success ? await requireBase(baseId, caller, "read") : null;
  return grant?.id ? ok(grant.id) : fail(err.notFound("Base"));
}

/** All future destructive guards must take this same authority → base → child lock order. */
async function mutate<T>(baseId: string, caller: BaseCaller, run: (tx: SQL, baseId: string) => Promise<Result<T>>): Promise<Result<T>> {
  if (!Uuid.safeParse(baseId).success) return fail(err.notFound("Base"));
  const result = await sql.begin(async (tx): Promise<Result<T>> => {
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
    const [base] = await tx`SELECT id FROM grids.bases WHERE id=${baseId}::uuid FOR UPDATE`;
    const admitted = base ? await requireBase(baseId, caller, "admin", tx) : null;
    if (!base || !admitted) return fail(err.notFound("Base"));
    if (!admitted.id) return fail(err.forbidden("This needs Manage."));
    baseId = admitted.id;
    return run(tx, baseId);
  });
  if (result.ok) gridsLive.wake();
  return result;
}

async function announce(tx: SQL, baseId: string, caller: BaseCaller, action: string, metadata: Record<string, unknown>, reason?: string) {
  await audit.record(
    {
      action,
      outcome: "allowed",
      actor: { userId: userFromActor(caller.actor)?.id, uid: actorIdOf(caller.actor) },
      target: { type: "grids_v2_base", id: baseId },
      reason,
      metadata: {
        ...metadata,
        actorId: actorIdOf(caller.actor),
        ...(caller.actor.kind === "service_account" ? { serviceAccountId: caller.actor.serviceAccount.id } : {}),
      },
    },
    tx,
  );
  await gridsLive.publish(tx, { key: gridsLiveKey.base(baseId), data: { type: "retention.changed" } });
}

async function tableMatches(tx: SQL, baseId: string, table: string, tableId: string): Promise<Result<void>> {
  // Read the directory's current object under the caller's base lock, without a cached generation.
  const store = await baseStore(baseId, tx);
  if (!store) return fail(err.notFound("Base"));
  try {
    const engine = await GridsBase.open(store, () => new Date().toISOString());
    if (!engine.schema.tables.some((t) => t.name === table)) return fail(err.notFound("Table"));
    const current = await activeTableIdentity(store, table);
    return current === tableId.toLowerCase() ? ok(undefined) : fail(err.conflict("The table's incarnation changed. Read it again."));
  } catch (error) {
    if (!(error instanceof GridsDbError) && !(error instanceof RsqlTransportError)) throw error;
    log.warn("The table incarnation could not be checked", { baseId, table, code: error.code, error });
    return fail(err.unavailable("The table's incarnation cannot be checked right now."));
  }
}

/** Read the explicit policy only: absence or minimumDays=null never authorizes destruction. */
export async function getRetentionPolicy(baseId: string, tableId: string, caller: BaseCaller): Promise<Result<RetentionPolicy | null>> {
  const allowed = await mayRead(baseId, caller);
  if (!allowed.ok) return allowed;
  baseId = allowed.data;
  if (!Uuid.safeParse(tableId).success) return fail(err.badInput("Invalid table identity."));
  const [row] = await sql<PolicyRow[]>`SELECT * FROM grids.retention_policies WHERE base_id=${baseId}::uuid AND table_id=${tableId}::uuid`;
  return ok(row ? policyView(row) : null);
}

/** Display read without a row lock; policy writes recheck the incarnation and revision under the base lock. */
export async function readTableRetention(baseId: string, table: string, caller: BaseCaller): Promise<Result<TableRetention>> {
  if (!Uuid.safeParse(baseId).success) return fail(err.notFound("Base"));
  const admitted = await requireBase(baseId, caller, "read");
  if (!admitted?.id) return fail(err.notFound("Base"));
  const permission = admitted.permission;
  baseId = admitted.id;
  if (!RetentionTableSchema.safeParse(table).success) return fail(err.badInput("Invalid table name."));
  try {
    const store = await baseStore(baseId);
    if (!store) return fail(err.notFound("Base"));
    const engine = await GridsBase.open(store, () => new Date().toISOString());
    if (!engine.schema.tables.some((entry) => entry.name === table)) return fail(err.notFound("Table"));
    const tableId = await activeTableIdentity(store, table);
    const [row] = await sql<
      PolicyRow[]
    >`SELECT * FROM grids.retention_policies WHERE base_id=${baseId}::uuid AND table_id=${tableId}::uuid`;
    return ok({
      tableId,
      schemaVersion: engine.schema.version,
      policy: row ? policyView(row) : null,
      editable: hasPermission(permission, "admin"),
    });
  } catch (error) {
    if (!(error instanceof GridsDbError) && !(error instanceof RsqlTransportError)) throw error;
    if (error instanceof GridsDbError && error.code === "not_found") return fail(err.notFound("Base"));
    log.warn("The table retention policy could not be read", { baseId, table, code: error.code });
    return fail(err.unavailable("The table retention policy cannot be read right now."));
  }
}

/** Policy and hold lists run two statements (authorization and page), including empty pages. */
export async function listRetentionPolicies(
  baseId: string,
  input: RetentionPageInput,
  caller: BaseCaller,
  /** Only the policies of these table identities, such as the base's current tables (`retentionSummary`). */
  tableIds?: readonly string[],
): Promise<Result<RetentionPage<RetentionPolicy>>> {
  const allowed = await mayRead(baseId, caller);
  if (!allowed.ok) return allowed;
  baseId = allowed.data;
  const parsed = RetentionPageInputSchema.safeParse(input);
  if (!parsed.success) return fail(err.badInput("Invalid retention page."));
  const after = afterCursor(parsed.data.after, baseId);
  if (!after.ok) return after;
  if (after.data && after.data.kind !== "policy") return fail(err.badInput("Invalid retention cursor."));
  const key = after.data?.key ?? null;
  const only = tableIds ? sql`AND table_id=ANY(${[...tableIds]}::uuid[])` : sql``;
  const rows = await sql<PolicyRow[]>`SELECT * FROM grids.retention_policies WHERE base_id=${baseId}::uuid
    AND (${key}::uuid IS NULL OR table_id>${key}::uuid) ${only} ORDER BY table_id LIMIT ${parsed.data.limit + 1}`;
  const entries = rows.slice(0, parsed.data.limit).map(policyView);
  return ok({
    entries,
    next: rows.length > parsed.data.limit ? encode({ base: baseId, kind: "policy", key: entries.at(-1)!.tableId }) : null,
  });
}

/** Versioned table policy. Disabling keeps its revision, preventing a stale write after disable/re-enable. */
export async function setRetentionPolicy(
  baseId: string,
  table: string,
  input: RetentionPolicyInput,
  caller: BaseCaller,
): Promise<Result<RetentionPolicy | null>> {
  return mutate(baseId, caller, async (tx, baseId) => {
    const parsed = RetentionPolicyInputSchema.safeParse(input);
    if (!parsed.success || !RetentionTableSchema.safeParse(table).success) return fail(err.badInput("Invalid retention policy."));
    const matches = await tableMatches(tx, baseId, table, parsed.data.tableId);
    if (!matches.ok) return matches;
    const [before] = await tx<
      PolicyRow[]
    >`SELECT * FROM grids.retention_policies WHERE base_id=${baseId}::uuid AND table_id=${parsed.data.tableId}::uuid`;
    if (Number(before?.revision ?? 0) !== parsed.data.revision) return fail(err.conflict("The retention policy changed. Read it again."));
    if ((before?.minimum_days ?? null) === parsed.data.minimumDays) return ok(before ? policyView(before) : null);
    const [row] = await tx<PolicyRow[]>`INSERT INTO grids.retention_policies(base_id,table_id,table_name,minimum_days,revision,updated_by)
      VALUES(${baseId}::uuid,${parsed.data.tableId}::uuid,${table},${parsed.data.minimumDays},1,${actorIdOf(caller.actor)})
      ON CONFLICT(base_id,table_id) DO UPDATE SET minimum_days=EXCLUDED.minimum_days,revision=grids.retention_policies.revision+1,
        updated_at=clock_timestamp(),updated_by=EXCLUDED.updated_by RETURNING *`;
    if (!row) throw new Error("Retention policy update returned no row");
    await announce(tx, baseId, caller, "grids.retention.policy.set", {
      table,
      tableId: row.table_id,
      minimumDays: row.minimum_days,
      previousMinimumDays: before?.minimum_days ?? null,
      revision: Number(row.revision),
    });
    return ok(policyView(row));
  });
}

export async function listHolds(baseId: string, input: HoldPageInput, caller: BaseCaller): Promise<Result<RetentionPage<Hold>>> {
  const allowed = await mayRead(baseId, caller);
  if (!allowed.ok) return allowed;
  baseId = allowed.data;
  const parsed = HoldPageInputSchema.safeParse(input);
  if (!parsed.success) return fail(err.badInput("Invalid hold page."));
  const after = afterCursor(parsed.data.after, baseId);
  if (!after.ok) return after;
  if (after.data && after.data.kind !== "hold") return fail(err.badInput("Invalid retention cursor."));
  const { status, tableId, limit } = parsed.data;
  const seek = after.data ? sql`(created_at,id)>(${after.data.at}::timestamptz,${after.data.id}::uuid)` : sql`true`;
  const state = status === "active" ? sql`released_at IS NULL` : status === "released" ? sql`released_at IS NOT NULL` : sql`true`;
  // Date loses Postgres microseconds. The cursor keeps the exact UTC stamp, independently of the public DTO.
  const rows = await sql<(HoldRow & { cursor_at: string })[]>`SELECT *,
    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
    FROM grids.preservation_holds WHERE base_id=${baseId}::uuid AND ${seek} AND ${state}
    AND (${tableId ?? null}::uuid IS NULL OR table_id IS NULL OR table_id=${tableId ?? null}::uuid) ORDER BY created_at,id LIMIT ${limit + 1}`;
  const entries = rows.slice(0, limit).map(holdView);
  const last = rows[Math.min(rows.length, limit) - 1];
  return ok({
    entries,
    next: rows.length > limit && last ? encode({ base: baseId, kind: "hold", at: last.cursor_at, id: last.id }) : null,
  });
}

/** The same permission-aware mutation serves HTTP, SSR and CLI callers. */
export async function createHold(baseId: string, input: HoldInput, caller: BaseCaller): Promise<Result<Hold>> {
  return mutate(baseId, caller, async (tx, baseId) => {
    const parsed = HoldInputSchema.safeParse(input);
    if (!parsed.success) return fail(err.badInput("Invalid preservation hold."));
    const value = parsed.data;
    const table = value.scope.type === "table" ? value.scope.table : null;
    const tableId = value.scope.type === "table" ? value.scope.tableId.toLowerCase() : null;
    const [existing] = await tx<HoldRow[]>`SELECT * FROM grids.preservation_holds WHERE id=${value.id}::uuid`;
    if (existing)
      return existing.base_id === baseId.toLowerCase() &&
        (await ownActorIds(caller.actor, tx)).includes(existing.created_by) &&
        existing.table_id === tableId &&
        existing.table_name === table &&
        existing.reason === value.reason
        ? ok(holdView(existing))
        : fail(err.conflict("That hold ID belongs to a different request."));
    if (table && tableId) {
      const matches = await tableMatches(tx, baseId, table, tableId);
      if (!matches.ok) return matches;
    }
    const admission = await checkHoldAdmission(baseId, tx, table ?? undefined);
    if (!admission.ok) return admission;
    const [row] = await tx<HoldRow[]>`INSERT INTO grids.preservation_holds(id,base_id,table_id,table_name,reason,created_by)
      VALUES(${value.id}::uuid,${baseId}::uuid,${tableId}::uuid,${table},${value.reason},${actorIdOf(caller.actor)}) ON CONFLICT(id) DO NOTHING RETURNING *`;
    if (!row) return fail(err.conflict("That hold ID belongs to a different request."));
    await announce(tx, baseId, caller, "grids.retention.hold.create", { holdId: row.id, table, tableId }, row.reason);
    return ok(holdView(row));
  });
}

/** Release records a new actor, time and reason; it never replaces the creation history or reopens a hold. */
export async function releaseHold(baseId: string, id: string, input: ReleaseHoldInput, caller: BaseCaller): Promise<Result<Hold>> {
  return mutate(baseId, caller, async (tx, baseId) => {
    const parsed = ReleaseHoldInputSchema.safeParse(input);
    if (!parsed.success || !Uuid.safeParse(id).success) return fail(err.badInput("Invalid hold release."));
    const [before] = await tx<HoldRow[]>`SELECT * FROM grids.preservation_holds WHERE base_id=${baseId}::uuid AND id=${id}::uuid`;
    if (!before) return fail(err.notFound("Hold"));
    if (before.released_at)
      return before.released_by &&
        (await ownActorIds(caller.actor, tx)).includes(before.released_by) &&
        before.release_reason === parsed.data.reason
        ? ok(holdView(before))
        : fail(err.conflict("That hold was already released."));
    const [row] = await tx<HoldRow[]>`UPDATE grids.preservation_holds SET released_at=clock_timestamp(),
      released_by=${actorIdOf(caller.actor)},release_reason=${parsed.data.reason} WHERE id=${id}::uuid RETURNING *`;
    if (!row) throw new Error("Hold release returned no row");
    await announce(
      tx,
      baseId,
      caller,
      "grids.retention.hold.release",
      { holdId: id, table: row.table_name, tableId: row.table_id },
      row.release_reason ?? undefined,
    );
    return ok(holdView(row));
  });
}

/** The holds a summary names; more stand behind `more`. */
const SUMMARY_HOLDS = 5;
/** Every table has at most one policy; a base holds at most this many tables (the API's page cap). */
const SUMMARY_POLICIES = 1000;

/**
 * What a base keeps and what holds it, for its settings: the tables by their period, how many have none, and the holds
 * in force with who set them. Five statements: the policies of the base's current tables and the holds (each with its
 * authorization) and the names. A policy belongs to a table's identity, so a table made again under an old name has
 * none until one is set. `null` when the caller may not read it or the read fails (Postgres, rsql); the page then says
 * it cannot be read and stays.
 */
export async function retentionSummary(base: V2Base, caller: BaseCaller): Promise<RetentionSummary | null> {
  try {
    return await summarise(base, caller);
  } catch (error) {
    if (!(error instanceof SQL.PostgresError || error instanceof GridsDbError || error instanceof RsqlTransportError)) throw error;
    log.warn("The retention summary could not be read", { baseId: base.id, name: error.name, error });
    return null;
  }
}

async function summarise(base: V2Base, caller: BaseCaller): Promise<RetentionSummary | null> {
  const current = base.tables.flatMap((table) => (table.id ? [table.id] : []));
  const [policies, holds] = await Promise.all([
    listRetentionPolicies(base.id, { limit: SUMMARY_POLICIES }, caller, current),
    listHolds(base.id, { status: "active", limit: SUMMARY_HOLDS }, caller),
  ]);
  if (!policies.ok || !holds.ok) return null;
  const labelOf = new Map(base.tables.map((table) => [table.id, table.label]));
  const daysOf = new Map(policies.data.entries.map((policy) => [policy.tableId, policy.minimumDays]));
  // the tables of a period in the base's order
  const byDays = new Map<number, string[]>();
  for (const table of base.tables) {
    const days = table.id ? daysOf.get(table.id) : undefined;
    if (days) byDays.set(days, [...(byDays.get(days) ?? []), table.label]);
  }
  const kept = [...byDays.values()].reduce((sum, tables) => sum + tables.length, 0);
  const names = await people(holds.data.entries.map((hold) => hold.createdBy));
  return {
    periods: [...byDays].sort(([a], [b]) => b - a).map(([days, tables]) => ({ days, tables })),
    without: base.tables.length - kept,
    holds: holds.data.entries.map((hold) => {
      const by = names.get(hold.createdBy);
      return {
        id: hold.id,
        reason: hold.reason,
        // a table the base no longer has (or has again under its name) keeps its stored name
        ...(hold.scope.type === "table" ? { table: labelOf.get(hold.scope.tableId) ?? hold.scope.table } : {}),
        since: hold.createdAt,
        // someone Cloud no longer knows is left out rather than shown as an id
        by: by && by.name !== by.id ? by.name : "",
      };
    }),
    more: holds.data.next !== null,
  };
}
