import { busyOnLockConflict, sql } from "@k2b/cloud";
import { lockAccessMutationAuthority } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import { z } from "zod";
import type { GridsBase, Row } from "../engine/base";
import { advanceDestructionFence } from "../engine/destruction-fence";
import type { Table } from "../engine/model";
import { type Page, type PageQuery, type TitleItem, type TitleQuery, tablePage, tableTitles } from "../engine/page";
import { GridsDbError, type GridsErrorDetails } from "../engine/store";
import { activeTableIdentity } from "../engine/table-lifetimes";
import type { TrashedRow } from "../engine/trash";
import { type BaseCaller, baseTransaction, requireBase } from "./access";
import { openEngine } from "./bases";
import { notifyChanges } from "./changes";
import { checkDestructionClaim, type DestructionClaim } from "./destruction-contracts";
import { checkFileRefs, redeemFileClaims } from "./files";
import {
  accountInAudit,
  actorIdOf,
  ownActorIds,
  type PersonRow,
  people,
  personIdOf,
  resolvePeople,
  selectPeople,
  type V2Person,
} from "./people";
import { checkPurge, type TrashPage, type TrashPageInput, trashCursor, trashPage } from "./trash-contracts";

/**
 * Records of a Grids v2 table. A record write checks Read or Write once per request, without a lock: what must hold
 * while it runs is held by the base itself, in the same transaction (the schema it was built from, a restore's hold,
 * the record's revision, every rule). Locks on the access directory stay with changes of lasting rights and structure.
 */

/** A page as the table view shows it, with the names of the people its records name. */
export type V2RecordPage = Page & { people: Record<string, V2Person> };
/** A record with the names of the people it names. */
export type V2Record = { record: Row; people: Record<string, V2Person> };
/** A record after a write: the names come with reads, so a write costs Postgres only its permission check. */
export type V2Written = { record: Row };
export type TrashRecord = TrashedRow & { people: Record<string, V2Person>; purgeStartedAt: string | null };
export type TrashRecordsPage = TrashPage<TrashRecord> & { total: number; totalCapped: boolean };
/** A refusal; a record someone changed meanwhile comes back as it is now. */
export type RecordRefusal = ServiceError & { current?: Row; details?: GridsErrorDetails };
/** Options for the same atomic update that stores the fields; a number preview never reserves a number. */
export type RecordUpdate = { revision: number; values: Row; options?: { finalize?: boolean; expectNumber?: string } };
export type RecordHistoryEntry = {
  id: number;
  at: string;
  by: V2Person;
  op: "insert" | "update" | "delete";
  action?: "trash" | "restore" | "purge";
  /** Stored column values at that time, including fields removed since then. */
  before: Row | null;
  after: Row | null;
};
export type RecordHistory = { entries: RecordHistoryEntry[]; next: number | null };

const RECORD_ID = /^[1-9][0-9]{0,15}$/;

const tableOf = (base: GridsBase, name: string): Table | undefined => base.schema.tables.find((t) => t.name === name);

/** Person ids a set of rows names: their person fields and who made and last changed them. */
export const personIds = (t: Table, rows: Row[]) => {
  const ids = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && /^(account|service_account|group):/.test(value)) ids.add(value);
  };
  for (const row of rows) {
    for (const name of ["created_by", "updated_by", "finalised_by"]) add(row[name]);
    for (const f of t.fields)
      if (f.type === "person") for (const value of Array.isArray(row[f.name]) ? (row[f.name] as unknown[]) : [row[f.name]]) add(value);
  }
  return ids;
};
const named = async (t: Table, rows: Row[]) => Object.fromEntries(await people(personIds(t, rows)));

/** Actor names and pending removals share one bounded statement after authorization, for get and list alike. */
const trashContext = async (baseId: string, table: Table, rows: TrashedRow[]) => {
  if (!rows.length) return { names: new Map<string, V2Person>(), pending: new Map<string, string>() };
  const ids = personIds(
    table,
    rows.flatMap((row) => [row.record, { created_by: row.deletion.deletedBy }]),
  );
  const directory = selectPeople(ids);
  const [context] = await sql<
    {
      people: PersonRow[];
      pending: { row_id: string; revision: number; started_at: string }[];
    }[]
  >`SELECT
    ${directory ? sql`coalesce((SELECT jsonb_agg(person) FROM (${directory}) AS person),'[]'::jsonb)` : sql`'[]'::jsonb`} AS people,
    coalesce((SELECT jsonb_agg(jsonb_build_object('row_id',p.row_id::text,'revision',p.revision,'started_at',p.started_at::text))
      FROM grids.record_purges p JOIN grids.bases b ON b.id=p.base_id AND b.generation=p.generation
      WHERE p.base_id=${baseId}::uuid AND p.table_name=${table.name} AND p.completed_at IS NULL
        AND p.row_id=ANY(${rows.map((row) => Number(row.record.id))}::bigint[])), '[]'::jsonb) AS pending`;
  if (!context) throw new GridsDbError("Trash context is unavailable", "unavailable");
  return {
    names: await resolvePeople(ids, context.people),
    pending: new Map(context.pending.map((row) => [`${row.row_id}:${row.revision}`, row.started_at])),
  };
};

/** Engine refusals as answers with stable codes; what the caller can fix is 4xx, a base that cannot answer is 503. */
export function refused(error: unknown, table: Table): Result<never, RecordRefusal> {
  if (!(error instanceof GridsDbError)) throw error;
  switch (error.code) {
    case "not_found":
      return fail(err.notFound("Record"));
    case "restoring":
      return fail({ code: "BASE_RESTORING", message: "The base is being restored. Try again in a moment.", status: 409 });
    case "schema_changed":
      return fail({ code: "SCHEMA_CHANGED", message: "The table's fields changed meanwhile. Reload and try again.", status: 409 });
    case "changed":
      return fail({ code: "RECORD_CHANGED", message: "The record changed meanwhile.", status: 409 });
    case "final_record":
      return fail({
        code: "FINAL_RECORD",
        message: "Finalised records cannot be deleted. Create a reversal or counter-entry instead.",
        status: 409,
      });
    case "trashed":
      return fail(err.notFound("Base"));
    case "file_missing":
      // the engine's guard behind the service's own check (`checkFileRefs`): the field first, as the service words it
      return fail({
        code: "FILE_MISSING",
        message: `${error.details?.field ?? "A file field"} names a file this base does not have.`,
        status: 400,
      });
    case "number_changed":
      return fail({ code: "NUMBER_CHANGED", message: "The next number changed. Read the next number and try again.", status: 409 });
    case "unavailable":
    // the audit refuses a write while the base is upgraded: nothing the caller can mend, a moment later it goes through
    case "audit_append_only":
      return fail(err.unavailable("The base cannot be reached right now. Try again."));
    case "too_large":
      return fail({ code: "TOO_LARGE", message: "The answer would be too large; ask for fewer records.", status: 413 });
    case "sql":
      // A statement Grids built that the base refused is Grids' own fault: no rule to word, and no SQL to show.
      throw error;
    default:
      // Rule refusals keep their code (required, check, unique, locked, query, search, …) for the screen to word.
      return fail({
        code: error.code.toUpperCase(),
        message:
          [...(table.rules.checks ?? []), ...(table.rules.unique ?? []), ...(table.rules.noOverlap ?? [])].find(
            (rule) => rule.name === error.details?.rule,
          )?.message || error.message,
        status: 400,
        ...(error.details ? { details: error.details } : {}),
      });
  }
}

/** Opens the base for `need` and finds the table; Read for reading, Write for changing records. */
export async function openTable(baseId: string, table: string, caller: BaseCaller, need: "read" | "write") {
  const admitted = await requireBase(baseId, caller, need);
  if (!admitted) return fail(err.notFound("Base"));
  if (!admitted.id) return fail(err.forbidden("This needs Write."));
  const opened = await openEngine(admitted.id);
  if (!opened.ok) return opened;
  const t = tableOf(opened.data, table);
  return t ? ok({ baseId: admitted.id, base: opened.data, table: t }) : fail(err.notFound("Table"));
}

export const recordPage = async (
  baseId: string,
  table: string,
  query: PageQuery,
  caller: BaseCaller,
): Promise<Result<V2RecordPage, RecordRefusal>> => {
  const opened = await openTable(baseId, table, caller, "read");
  if (!opened.ok) return opened;
  try {
    const page = await tablePage(opened.data.base, table, query);
    return ok({ ...page, people: await named(opened.data.table, page.rows) });
  } catch (error) {
    return refused(error, opened.data.table);
  }
};

/** Records of a table by their titles, for a reference picker or filter (Read): only the titles, cut, in one answer. */
export const recordTitles = async (
  baseId: string,
  table: string,
  query: TitleQuery,
  caller: BaseCaller,
): Promise<Result<{ items: TitleItem[] }, RecordRefusal>> => {
  const opened = await openTable(baseId, table, caller, "read");
  if (!opened.ok) return opened;
  try {
    return ok({ items: await tableTitles(opened.data.base, table, query) });
  } catch (error) {
    return refused(error, opened.data.table);
  }
};

export const getRecord = async (
  baseId: string,
  table: string,
  record: string,
  caller: BaseCaller,
): Promise<Result<V2Record, RecordRefusal>> => {
  if (!RECORD_ID.test(record)) return fail(err.notFound("Record"));
  const opened = await openTable(baseId, table, caller, "read");
  if (!opened.ok) return opened;
  try {
    const row = await opened.data.base.get(table, Number(record));
    return row ? ok({ record: row, people: await named(opened.data.table, [row]) }) : fail(err.notFound("Record"));
  } catch (error) {
    return refused(error, opened.data.table);
  }
};

export const createRecord = async (
  baseId: string,
  table: string,
  values: Row,
  caller: BaseCaller,
): Promise<Result<V2Written, RecordRefusal>> => {
  const opened = await openTable(baseId, table, caller, "write");
  if (!opened.ok) return opened;
  // a record sets only files uploaded to its base
  const files = await checkFileRefs(opened.data.base, opened.data.table, values, {
    baseId: opened.data.baseId,
    actor: actorIdOf(caller.actor),
    own: () => ownActorIds(caller.actor),
  });
  if (!files.ok) return files;
  try {
    const id = await opened.data.base.insert({ id: actorIdOf(caller.actor) }, table, values);
    void redeemFileClaims(files.data);
    const record = (await opened.data.base.get(table, id))!;
    notifyChanges(opened.data.baseId);
    return ok({ record });
  } catch (error) {
    return refused(error, opened.data.table);
  }
};

/** Changes the fields `values` names on the record at `revision`; a record changed since comes back as it is now. */
export const updateRecord = async (
  baseId: string,
  table: string,
  record: string,
  input: RecordUpdate,
  caller: BaseCaller,
): Promise<Result<V2Written, RecordRefusal>> => {
  if (!RECORD_ID.test(record)) return fail(err.notFound("Record"));
  const opened = await openTable(baseId, table, caller, "write");
  if (!opened.ok) return opened;
  const { base } = opened.data;
  const files = await checkFileRefs(base, opened.data.table, input.values, {
    baseId: opened.data.baseId,
    actor: actorIdOf(caller.actor),
    own: () => ownActorIds(caller.actor),
    current: () => base.get(table, Number(record)),
  });
  if (!files.ok) return files;
  try {
    if (input.options?.expectNumber !== undefined && !input.options.finalize) return fail(err.badInput("expectNumber requires finalize."));
    await base.update({ id: actorIdOf(caller.actor) }, table, Number(record), input.values, {
      ...input.options,
      expectRevision: input.revision,
    });
    void redeemFileClaims(files.data);
    const row = (await base.get(table, Number(record)))!;
    notifyChanges(opened.data.baseId);
    return ok({ record: row });
  } catch (error) {
    const answer = refused(error, opened.data.table);
    if (!answer.ok && answer.error.code === "RECORD_CHANGED") {
      const current = await base.get(table, Number(record)).catch(() => null);
      return current ? fail({ ...answer.error, current }) : fail(err.notFound("Record"));
    }
    return answer;
  }
};

/** Read the next finalisation number without consuming it. Write is required, as for finalising. */
export const nextRecordNumber = async (
  baseId: string,
  table: string,
  caller: BaseCaller,
): Promise<Result<{ number: string }, RecordRefusal>> => {
  const opened = await openTable(baseId, table, caller, "write");
  if (!opened.ok) return opened;
  try {
    return ok({ number: await opened.data.base.nextNumber(table) });
  } catch (error) {
    return refused(error, opened.data.table);
  }
};

/** A new reversal draft of an immutable original. Every rule still runs in the engine's insert transaction. */
export const reverseRecord = async (
  baseId: string,
  table: string,
  record: string,
  input: { revision: number; values?: Row },
  caller: BaseCaller,
): Promise<Result<V2Written, RecordRefusal>> => {
  if (!RECORD_ID.test(record)) return fail(err.notFound("Record"));
  const opened = await openTable(baseId, table, caller, "write");
  if (!opened.ok) return opened;
  const { base } = opened.data;
  const files = await checkFileRefs(base, opened.data.table, input.values ?? {}, {
    baseId: opened.data.baseId,
    actor: actorIdOf(caller.actor),
    own: () => ownActorIds(caller.actor),
  });
  if (!files.ok) return files;
  try {
    const id = await base.reverse({ id: actorIdOf(caller.actor) }, table, Number(record), input.values, {
      expectRevision: input.revision,
    });
    const row = (await base.get(table, id))!;
    void redeemFileClaims(files.data);
    notifyChanges(opened.data.baseId);
    return ok({ record: row });
  } catch (error) {
    const answer = refused(error, opened.data.table);
    if (!answer.ok && answer.error.code === "RECORD_CHANGED") {
      const current = await base.get(table, Number(record)).catch(() => null);
      return current ? fail({ ...answer.error, current }) : fail(err.notFound("Record"));
    }
    return answer;
  }
};

const Snapshot = z.record(z.string(), z.unknown());
const AuditRow = z.object({
  id: z.number(),
  at: z.string(),
  actor: z.string(),
  op: z.enum(["insert", "update", "delete"]),
  before: z.string().nullable(),
  after: z.string().nullable(),
  event_metadata: z
    .object({ action: z.enum(["trash", "restore", "purge"]).nullable() })
    .nullable()
    .optional(),
});

/** How a page of a record's history is read: from the oldest on (`after`), or from the newest back (`before`). */
export type HistoryQuery = { order?: "oldest" | "newest"; after?: number; before?: number; limit?: number };

/** History stays readable after deletion. Read on the base is required; one name lookup covers the whole page. */
export const recordHistory = async (
  baseId: string,
  table: string,
  record: string,
  query: HistoryQuery,
  caller: BaseCaller,
): Promise<Result<RecordHistory, RecordRefusal>> => {
  if (!RECORD_ID.test(record)) return fail(err.notFound("Record"));
  const opened = await openTable(baseId, table, caller, "read");
  if (!opened.ok) return opened;
  // each order has its own cursor: `after` reads on from the oldest, `before` back from the newest
  if (query.order === "newest" ? query.after !== undefined : query.before !== undefined)
    return fail(err.badInput("after belongs to the oldest first, before to the newest first."));
  try {
    const { base } = opened.data;
    const read = base.audit(table, Number(record), { ...query, metadata: true });
    const rows = z.array(AuditRow).parse(await read);
    const names = await people(rows.map((row) => row.actor));
    const snapshot = (value: string | null) => (value === null ? null : Snapshot.parse(JSON.parse(value)));
    return ok({
      entries: rows.map((row) => {
        const before = snapshot(row.before);
        const after = snapshot(row.after);
        const action: RecordHistoryEntry["action"] = row.event_metadata
          ? (row.event_metadata.action ?? undefined)
          : row.op === "delete" && after?._trash
            ? "trash"
            : before?._trash
              ? row.op === "insert"
                ? "restore"
                : "purge"
              : undefined;
        return { id: row.id, at: row.at, by: names.get(row.actor)!, op: row.op, ...(action ? { action } : {}), before, after };
      }),
      next: rows.length === (query.limit ?? 100) ? rows.at(-1)!.id : null,
    });
  } catch (error) {
    return refused(error, opened.data.table);
  }
};

export const deleteRecord = async (
  baseId: string,
  table: string,
  record: string,
  input: { revision: number },
  caller: BaseCaller,
): Promise<Result<void, RecordRefusal>> => {
  if (!RECORD_ID.test(record)) return fail(err.notFound("Record"));
  const opened = await openTable(baseId, table, caller, "write");
  if (!opened.ok) return opened;
  const { base } = opened.data;
  try {
    await base.delete({ id: actorIdOf(caller.actor) }, table, Number(record), { expectRevision: input.revision });
    notifyChanges(opened.data.baseId);
    return ok();
  } catch (error) {
    const answer = refused(error, opened.data.table);
    if (!answer.ok && answer.error.code === "RECORD_CHANGED") {
      const current = await base.get(table, Number(record)).catch(() => null);
      if (current) return fail({ ...answer.error, current });
    }
    return answer;
  }
};

export const getTrashedRecord = async (
  baseId: string,
  table: string,
  record: string,
  caller: BaseCaller,
): Promise<Result<TrashRecord, RecordRefusal>> => {
  if (!RECORD_ID.test(record)) return fail(err.notFound("Record"));
  const opened = await openTable(baseId, table, caller, "read");
  if (!opened.ok) return opened;
  try {
    const saved = await opened.data.base.getTrashed(table, Number(record));
    const { names, pending } = await trashContext(opened.data.baseId, opened.data.table, saved ? [saved] : []);
    return saved
      ? ok({
          ...saved,
          purgeStartedAt: pending.get(`${record}:${saved.record.revision}`) ?? null,
          people: Object.fromEntries(names),
        })
      : fail(err.notFound("Record"));
  } catch (error) {
    return refused(error, opened.data.table);
  }
};

export const listTrashedRecords = async (
  baseId: string,
  table: string,
  input: TrashPageInput,
  caller: BaseCaller,
): Promise<Result<TrashRecordsPage, RecordRefusal>> => {
  const opened = await openTable(baseId, table, caller, "read");
  if (!opened.ok) return opened;
  const page = trashPage(input, `record:${baseId}:${table}`);
  if (!page.ok) return page;
  const { after, limit } = page.data;
  if (after !== undefined && (typeof after !== "number" || !Number.isSafeInteger(after) || after < 1))
    return fail(err.badInput("Invalid trash cursor."));
  try {
    const rows = await opened.data.base.listTrashed(table, { after, limit });
    const count = await opened.data.base.countTrashed(table);
    const { names, pending } = await trashContext(opened.data.baseId, opened.data.table, rows);
    return ok({
      ...count,
      entries: rows.map((row) => {
        const people: Record<string, V2Person> = {};
        for (const id of personIds(opened.data.table, [row.record, { created_by: row.deletion.deletedBy }]))
          if (names.has(id)) people[id] = names.get(id)!;
        return { ...row, people, purgeStartedAt: pending.get(`${row.record.id}:${row.record.revision}`) ?? null };
      }),
      next: rows.length === limit ? trashCursor(`record:${baseId}:${table}`, Number(rows.at(-1)!.record.id)) : null,
    });
  } catch (error) {
    return refused(error, opened.data.table);
  }
};

export const restoreRecord = async (
  baseId: string,
  table: string,
  record: string,
  input: { revision: number },
  caller: BaseCaller,
): Promise<Result<V2Written, RecordRefusal>> => {
  if (!z.uuid().safeParse(baseId).success || !RECORD_ID.test(record)) return fail(err.notFound("Record"));
  // Restore and purge intent serialize on the same base lock, including the rsql restore.
  return sql.begin(async (tx) => {
    const [directory] = await busyOnLockConflict(
      () => tx`SELECT generation,object FROM grids.bases WHERE id = ${baseId}::uuid AND deleted_at IS NULL FOR UPDATE`,
    );
    if (!directory) return fail(err.notFound("Base"));
    const admitted = await requireBase(baseId, caller, "write", tx);
    if (!admitted) return fail(err.notFound("Base"));
    if (!admitted.id) return fail(err.forbidden("Restoring a record needs Write."));
    baseId = admitted.id;
    const opened = await openEngine(baseId, directory.object ?? baseId);
    if (!opened.ok) return opened;
    const t = tableOf(opened.data, table);
    if (!t) return fail(err.notFound("Table"));
    const [purging] = await tx`SELECT 1 FROM grids.record_purges
      WHERE base_id=${baseId}::uuid AND generation=${directory.generation}
        AND table_name=${table} AND row_id=${record}::bigint AND revision=${input.revision}
        AND completed_at IS NULL`;
    if (purging)
      return fail({ code: "RECORD_PURGING", message: "Removal from the trash has started. Retry that removal to finish it.", status: 409 });
    try {
      await opened.data.restore({ id: actorIdOf(caller.actor) }, table, Number(record), { expectRevision: input.revision });
      notifyChanges(baseId);
      return ok({ record: (await opened.data.get(table, Number(record)))! });
    } catch (error) {
      return refused(error, t);
    }
  });
};

export const purgeRecord = async (
  baseId: string,
  table: string,
  record: string,
  input: { revision: number; review?: { generation: number; tableId: string; deletionId: string } },
  caller: BaseCaller,
  claim?: DestructionClaim,
): Promise<Result<void, RecordRefusal>> => {
  if (!z.uuid().safeParse(baseId).success || !RECORD_ID.test(record)) return fail(err.notFound("Record"));
  let targetTable: Table | undefined;
  try {
    const prepared = await baseTransaction(async (tx): Promise<Result<void, RecordRefusal>> => {
      if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
      const [directory] = await tx`SELECT generation,object FROM grids.bases WHERE id = ${baseId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      const admitted = directory ? await requireBase(baseId, caller, "admin", tx) : null;
      if (!directory || !admitted) return fail(err.notFound("Base"));
      if (!admitted.id) return fail(err.forbidden("Removing a record from the trash needs Manage."));
      baseId = admitted.id;
      if (claim) {
        const allowed = await checkDestructionClaim(tx, baseId, claim);
        if (!allowed.ok) return allowed;
      }
      if (input.review && Number(directory.generation) !== input.review.generation)
        return fail({ code: "RECORD_CHANGED", message: "The base changed. Review the record again.", status: 409 });
      const [intent] = await tx`SELECT deletion_id FROM grids.record_purges
        WHERE base_id=${baseId}::uuid AND generation=${directory.generation}
          AND table_name=${table} AND row_id=${record}::bigint AND revision=${input.revision}`;
      if (intent) {
        if (input.review && intent.deletion_id !== input.review.deletionId)
          return fail({ code: "RECORD_CHANGED", message: "The trash entry changed. Review it again.", status: 409 });
        return ok(); // Continue this committed authorization; do not create a second audit.
      }
      const opened = await openEngine(baseId, directory.object ?? baseId);
      if (!opened.ok) return opened;
      const t = tableOf(opened.data, table);
      if (!t) return fail(err.notFound("Table"));
      targetTable = t;
      const saved = await opened.data.getTrashed(table, Number(record));
      if (!saved) return fail(err.notFound("Record"));
      if (saved.record.revision !== input.revision)
        return fail({ code: "RECORD_CHANGED", message: "The record changed meanwhile.", status: 409 });
      const tableId = await activeTableIdentity(opened.data.store, table);
      if (input.review && (tableId !== input.review.tableId || saved.deletion.deletionId !== input.review.deletionId))
        return fail({ code: "RECORD_CHANGED", message: "The trash entry changed. Review it again.", status: 409 });
      const allowed = await checkPurge(
        {
          kind: "record",
          baseId,
          table,
          tableId,
          recordId: Number(record),
          revision: Number(saved.record.revision),
          deletion: saved.deletion,
        },
        tx,
        caller,
      );
      if (!allowed.ok) return allowed;
      const [policy] = await tx<{ minimum_days: number | null }[]>`SELECT minimum_days FROM grids.retention_policies
        WHERE base_id=${baseId}::uuid AND table_id=${tableId}::uuid`;
      await tx`INSERT INTO grids.record_purges (base_id,generation,table_name,row_id,revision,deletion_id,started_by)
        VALUES (${baseId}::uuid,${directory.generation},${table},${record}::bigint,${input.revision},
          ${saved.deletion.deletionId}::uuid,${actorIdOf(caller.actor)})`;
      await audit.record(
        {
          action: "grids.record.purge",
          outcome: "allowed",
          actor: { userId: personIdOf(caller), uid: actorIdOf(caller.actor) },
          target: { type: "grids_v2_base", id: baseId },
          metadata: {
            table,
            tableId,
            record,
            revision: input.revision,
            deletionId: saved.deletion.deletionId,
            minimumDays: policy?.minimum_days ?? null,
            ...accountInAudit(caller.actor),
            ...(input.review ? { source: "retention_review" } : {}),
          },
        },
        tx,
      );
      return ok();
    });
    if (!prepared.ok) return prepared;
    // Intent and audit are durable before SQLite changes. The lock prevents restore, generation switches and concurrent retries.
    const result = await sql.begin(async (tx): Promise<Result<void, RecordRefusal>> => {
      if (claim && !(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx)))
        return fail(err.forbidden("This needs Manage."));
      const [directory] = await tx`SELECT generation,object FROM grids.bases WHERE id=${baseId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      const admitted = directory ? await requireBase(baseId, caller, "admin", tx) : null;
      if (!directory || !admitted) return fail(err.notFound("Base"));
      if (!admitted.id) return fail(err.forbidden("Removing a record from the trash needs Manage."));
      baseId = admitted.id;
      if (claim) {
        const allowed = await checkDestructionClaim(tx, baseId, claim);
        if (!allowed.ok) return allowed;
      }
      if (input.review && Number(directory.generation) !== input.review.generation)
        return fail({ code: "RECORD_CHANGED", message: "The base changed. Review the record again.", status: 409 });
      const [intent] = await tx`SELECT deletion_id,completed_at FROM grids.record_purges
        WHERE base_id=${baseId}::uuid AND generation=${directory.generation}
          AND table_name=${table} AND row_id=${record}::bigint AND revision=${input.revision}`;
      if (!intent) return fail({ code: "RECORD_CHANGED", message: "The base changed meanwhile.", status: 409 });
      if (input.review && intent.deletion_id !== input.review.deletionId)
        return fail({ code: "RECORD_CHANGED", message: "The trash entry changed. Review it again.", status: 409 });
      if (intent.completed_at) return ok();
      const opened = await openEngine(baseId, directory.object ?? baseId);
      if (!opened.ok) return opened;
      targetTable = tableOf(opened.data, table);
      // Only identity is needed here. Completion also works if a post-SQLite crash was followed by table removal.
      const [saved] = await opened.data.store.query(
        "SELECT revision,deletion_id,deleted_at,deleted_by FROM grids_trash WHERE table_name=? AND row_id=?",
        [table, Number(record)],
      );
      if (saved) {
        if (!targetTable) return fail(err.notFound("Table"));
        if (Number(saved.revision) !== input.revision || saved.deletion_id !== intent.deletion_id)
          return fail({ code: "RECORD_CHANGED", message: "The trash entry changed meanwhile.", status: 409 });
        const tableId = await activeTableIdentity(opened.data.store, table);
        if (input.review && tableId !== input.review.tableId)
          return fail({ code: "RECORD_CHANGED", message: "The table changed. Review the record again.", status: 409 });
        // A durable intent is idempotency, not continuing authority to bypass a later Hold.
        const allowed = await checkPurge(
          {
            kind: "record",
            baseId,
            table,
            tableId,
            recordId: Number(record),
            revision: input.revision,
            deletion: { deletionId: String(saved.deletion_id), deletedAt: String(saved.deleted_at), deletedBy: String(saved.deleted_by) },
          },
          tx,
          caller,
        );
        if (!allowed.ok && allowed.error.status === 409) {
          // The matching tombstone still exists: a refused retry must permit preservation and restore.
          // A technical refusal (503) or storage exception keeps the intent for retry.
          await tx`DELETE FROM grids.record_purges
            WHERE base_id=${baseId}::uuid AND generation=${directory.generation}
              AND table_name=${table} AND row_id=${record}::bigint AND revision=${input.revision}
              AND deletion_id=${intent.deletion_id}::uuid AND completed_at IS NULL`;
          // Keep the original authorization evidence, but commit its cancellation and denial together.
          await audit.record(
            {
              action: "grids.record.purge",
              outcome: "denied",
              actor: { userId: personIdOf(caller), uid: actorIdOf(caller.actor) },
              target: { type: "grids_v2_base", id: baseId },
              reason: allowed.error.message,
              error: allowed.error,
              metadata: {
                table,
                record,
                revision: input.revision,
                deletionId: intent.deletion_id,
                ...accountInAudit(caller.actor),
              },
            },
            tx,
          );
        }
        if (!allowed.ok) return allowed;
        if (claim) await advanceDestructionFence(opened.data.store, claim);
        await opened.data.purge({ id: actorIdOf(caller.actor) }, table, Number(record), {
          expectRevision: input.revision,
          destruction: claim,
        });
      } // No tombstone: a previous attempt committed in SQLite before its PG completion failed.
      await tx`UPDATE grids.record_purges SET completed_at=now()
        WHERE base_id=${baseId}::uuid AND generation=${directory.generation}
          AND table_name=${table} AND row_id=${record}::bigint AND revision=${input.revision}`;
      return ok();
    });
    if (result.ok) notifyChanges(baseId);
    return result;
  } catch (error) {
    if (!targetTable) throw error;
    return refused(error, targetTable);
  }
};
