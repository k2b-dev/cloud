import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { z } from "zod";
import { app } from "../config";
import { GridsBase } from "../engine/base";
import { titleSql } from "../engine/page";
import { GridsDbError } from "../engine/store";
import { activeTableIdentities } from "../engine/table-lifetimes";
import { type BaseCaller, requireBase } from "./access";
import { getBase, type V2Base } from "./bases";
import { GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";
import { purgeRecord } from "./records";
import { retentionSummary } from "./retention";
import {
  type DestroyRecordsInput,
  DestroyRecordsInputSchema,
  EXPIRED_COUNT_CAP,
  type ExpiredRecord,
  type RetentionPage,
  type RetentionPageInput,
  RetentionPageInputSchema,
  RetentionTableSchema,
  type SettingsRetention,
} from "./retention-contracts";

const DAY_MS = 86_400_000;
const lit = (value: string) => `'${value.replace(/'/g, "''")}'`;
const log = logger("grids:v2-retention-review");
const host = new PlatformHost(async () => Number(await app.settings.get("grids.base_bytes")));
const Cursor = z
  .object({
    base: z.string().uuid(),
    generation: z.number().int().nonnegative(),
    at: z.string().datetime(),
    table: RetentionTableSchema,
    record: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    // the first page's counts, so every page of one review names the same ones
    records: z
      .number()
      .int()
      .nonnegative()
      .max(EXPIRED_COUNT_CAP + 1),
    held: z
      .number()
      .int()
      .nonnegative()
      .max(EXPIRED_COUNT_CAP + 1),
  })
  .strict();
const encode = (value: z.infer<typeof Cursor>) => Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * One page of the review, the base's generation it was read at, and how many expired drafts the review holds and how many
 * of those a hold keeps: counted by the first page in the same read, up to `EXPIRED_COUNT_CAP` + 1 ("more than 1,000"),
 * and carried by the cursor to the pages after it.
 */
export type ExpiredPage = RetentionPage<ExpiredRecord> & { generation: number; records: number; held: number };

/**
 * A draft's title in the review, in characters. One answer of rsql holds `GRIDS_QUERY_BYTES` (1 MiB) and a page reads
 * up to 1,001 rows (the API's maximum of 1,000 and one to know there is more): about 1,047 bytes a row. A row's other
 * columns take about 350 bytes at most (a 63-character table name, two UUIDs, the stamps, numbers and their keys); a
 * character of a title takes at most 6 bytes in rsql's JSON (`<` as `\u003c`, an emoji 4). 100 characters, 600 bytes
 * at most, leave room; a list row shows less anyway.
 */
const REVIEW_TITLE_CHARS = 100;

/** Expiry is a review list, not authorization. Held drafts remain visible; only the purge guard can allow removal. */
export async function listExpiredRecords(baseId: string, input: RetentionPageInput, caller: BaseCaller): Promise<Result<ExpiredPage>> {
  if (!z.uuid().safeParse(baseId).success) return fail(err.notFound("Base"));
  const [directory] = await sql<{ generation: number; object: string }[]>`SELECT generation,coalesce(object,id::text) AS object
    FROM grids.bases WHERE id=${baseId}::uuid AND deleted_at IS NULL`;
  if (!directory) return fail(err.notFound("Base"));
  const access = await requireBase(baseId, caller, "read");
  if (!access?.id) return fail(err.notFound("Base"));
  const base = access.id;
  const parsed = RetentionPageInputSchema.safeParse(input);
  if (!parsed.success) return fail(err.badInput("Invalid retention page."));
  let after: z.infer<typeof Cursor> | undefined;
  if (parsed.data.after) {
    try {
      after = Cursor.parse(JSON.parse(Buffer.from(parsed.data.after, "base64url").toString()));
    } catch {
      return fail(err.badInput("Invalid retention cursor."));
    }
    if (after.base !== base || Date.parse(after.at) > Date.now()) return fail(err.badInput("Invalid retention cursor."));
  }
  if (after && after.generation !== directory.generation) return fail(err.conflict("The base changed. Start the review again."));
  try {
    // A read never clears restore/delete fences. A concurrently moved object asks the person to review again.
    const engine = await GridsBase.open(await host.open(directory.object, AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs)), () =>
      new Date().toISOString(),
    );
    // The engine schema permits at most 200 active tables. Historical policies never enlarge this read.
    const identities = await activeTableIdentities(
      engine.store,
      engine.schema.tables.map((table) => table.name),
    );
    const policies = await sql<{ table_id: string; minimum_days: number; held: boolean }[]>`SELECT p.table_id,p.minimum_days,
      EXISTS (SELECT 1 FROM grids.preservation_holds h WHERE h.base_id=p.base_id AND h.released_at IS NULL
        AND (h.table_id IS NULL OR h.table_id=p.table_id)) AS held
      FROM grids.retention_policies p WHERE p.base_id=${base}::uuid AND p.table_id=ANY(${[...identities.values()]}::uuid[])
        AND p.minimum_days IS NOT NULL`;
    const at = after?.at ?? new Date().toISOString();
    const tables = new Map(engine.schema.tables.map((table) => [identities.get(table.name), table]));
    // A draft is named as Grids names a record elsewhere (`titleSql`: its title field, a text cut short), read from the
    // image the trash keeps in the same query, so a page needs no read per record.
    const titled = engine.schema.tables.flatMap((table) => {
      const title = titleSql(table, (field) => `json_extract(d.record, ${lit(`$."${field}"`)})`);
      return title ? [`WHEN ${lit(table.name)} THEN ${title}`] : [];
    });
    const title = titled.length ? `substr(CASE d.table_name ${titled.join(" ")} END, 1, ${REVIEW_TITLE_CHARS})` : "NULL";
    const scope = policies.map((policy) => ({
      tableId: policy.table_id,
      days: policy.minimum_days,
      cutoff: new Date(Date.parse(at) - policy.minimum_days * DAY_MS).toISOString(),
      held: policy.held,
    }));
    // Metadata and a title cut short: a thousand references fit the query-byte budget even when record bodies are large.
    const expired = `FROM grids_trash d JOIN grids_table_lifetimes t ON t.name=d.table_name AND t.last_audit_id IS NULL
      JOIN policies p ON p.table_id=t.id WHERE d.deleted_at<=p.cutoff`;
    // The first page counts the whole review, without titles and stopping one past the API's page maximum, so a large
    // trash never makes a page read all of it; later pages take the counts from their cursor.
    const counted = (where: string) => `(SELECT count(*) FROM (SELECT 1 ${expired}${where} LIMIT ${EXPIRED_COUNT_CAP + 1}))`;
    const counts = after ? "" : `,${counted("")} AS records,${counted(" AND p.held")} AS held_records`;
    const rows = await engine.store.query(
      `WITH policies AS (SELECT
        json_extract(value,'$.tableId') AS table_id, json_extract(value,'$.cutoff') AS cutoff,
        json_extract(value,'$.days') AS days, json_extract(value,'$.held') AS held FROM json_each(?))
      SELECT d.table_name,t.id AS table_id,d.row_id,d.revision,d.deletion_id,d.deleted_at,p.days,p.held,
        ${title} AS title${counts}
      ${expired} AND (d.table_name,d.row_id)>(?,?) ORDER BY d.table_name,d.row_id LIMIT ?`,
      [JSON.stringify(scope), after?.table ?? "", after?.record ?? 0, parsed.data.limit + 1],
    );
    const records = after ? after.records : Number(rows[0]?.records ?? 0);
    const held = after ? after.held : Number(rows[0]?.held_records ?? 0);
    const entries = rows.slice(0, parsed.data.limit).map((row): ExpiredRecord => {
      const table = tables.get(String(row.table_id));
      const label = table?.label ?? String(row.table_name);
      return {
        table: String(row.table_name),
        tableId: String(row.table_id),
        recordId: String(row.row_id),
        revision: Number(row.revision),
        deletionId: String(row.deletion_id),
        deletedAt: String(row.deleted_at),
        eligibleAt: new Date(Date.parse(String(row.deleted_at)) + Number(row.days) * DAY_MS).toISOString(),
        held: Boolean(row.held),
        tableLabel: label,
        // without words, as in the trash: the table's word for one record and its number
        title:
          (typeof row.title === "string" && row.title.trim()) || typeof row.title === "number"
            ? String(row.title)
            : `${table?.record ?? label} ${row.row_id}`,
      };
    });
    const last = entries.at(-1);
    return ok({
      generation: directory.generation,
      records,
      held,
      entries,
      next:
        rows.length > parsed.data.limit && last
          ? encode({ base, generation: directory.generation, at, table: last.table, record: Number(last.recordId), records, held })
          : null,
    });
  } catch (error) {
    if (error instanceof GridsDbError && error.code === "restoring")
      return fail({ code: "BASE_RESTORING", message: "The base is being restored. Try again in a moment.", status: 409 });
    if (error instanceof GridsDbError) return fail(err.unavailable("The retention review cannot be read right now. Try again."));
    throw error;
  }
}

/** Sequential, independently committed items: retry the same selection after a partial result. */
export async function destroyReviewedRecords(baseId: string, input: DestroyRecordsInput, caller: BaseCaller, signal?: AbortSignal) {
  if (!z.uuid().safeParse(baseId).success) return fail(err.notFound("Base"));
  const admitted = await requireBase(baseId, caller, "admin");
  if (!admitted) return fail(err.notFound("Base"));
  if (!admitted.id) return fail(err.forbidden("Removing a record from the trash needs Manage."));
  baseId = admitted.id;
  const parsed = DestroyRecordsInputSchema.safeParse(input);
  if (!parsed.success) return fail(err.badInput("Invalid destruction selection."));
  const deadline = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
  const budget = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const entries = [];
  let stopped = false;
  for (const item of parsed.data.items) {
    // Finish an accepted purge through its own bounded storage requests; start no new item after cancellation/deadline.
    let result: Result<void>;
    if (stopped || budget.aborted) result = fail(err.unavailable("The destruction batch stopped. Retry the same selection to continue."));
    else {
      try {
        result = await purgeRecord(
          baseId,
          item.table,
          item.recordId,
          {
            revision: item.revision,
            review: { generation: parsed.data.generation, tableId: item.tableId, deletionId: item.deletionId },
          },
          caller,
        );
      } catch (error) {
        stopped = true;
        log.warn("Reviewed destruction failed; no later item was started", {
          baseId,
          table: item.table,
          recordId: item.recordId,
          name: error instanceof Error ? error.name : typeof error,
          message: error instanceof Error ? error.message : String(error),
        });
        result = fail(err.unavailable("The destruction batch stopped. Retry the same selection to continue."));
      }
    }
    entries.push({ ...item, result: result.ok ? { ok: true as const } : { ok: false as const, error: result.error } });
  }
  return ok({ entries });
}

/**
 * What a base's settings show of its retention: its summary and the count of its review, read side by side. The page
 * reads them with the base it already holds; after a hold changes, the settings read them again through the API.
 */
export async function settingsRetention(base: V2Base, caller: BaseCaller): Promise<SettingsRetention> {
  const [summary, expired] = await Promise.all([retentionSummary(base, caller), listExpiredRecords(base.id, { limit: 1 }, caller)]);
  return { summary, expired: expired.ok ? { records: expired.data.records, held: expired.data.held } : null };
}

/** `settingsRetention` by the base's id, for the API: who cannot read the base gets its 404. */
export async function readSettingsRetention(baseId: string, caller: BaseCaller): Promise<Result<SettingsRetention>> {
  const base = await getBase(baseId, caller, { activity: false });
  if (!base.ok) return base;
  return ok(await settingsRetention(base.data, caller));
}
