import { sql } from "@k2b/cloud";
import { CAPABILITY_MAX_RESULT_BYTES } from "@k2b/cloud/contracts";
import { z } from "zod";
import { CodeIdSchema } from "./contracts";
import type { CodeResourceContext } from "./permissions";
import { describeRunFailure } from "./read-model/run";
import { readCode } from "./store";

const countDays = z.number().int().min(1).max(7).describe("Rolling 24-hour days to count, at most 7.");
const input = z.strictObject({ codeId: CodeIdSchema, days: countDays.default(7) });

// Reserve the complete query response envelope (false is one byte longer than true).
const routeCountEnvelopeBytes = Buffer.byteLength(JSON.stringify({ ok: true, data: { data: { items: [], truncated: false } } }));
// Checker route names: "route:" (6) + "DELETE" (6) + ":" (1) + ASCII path (200).
// Two PostgreSQL int counts (10 digits each), JSON keys and a comma give 270 bytes per item.
// floor((256 KiB - 58 envelope bytes) / 270) = 970 routes. Legacy names also get an exact byte check below.
const maxRouteCountItemBytes =
  Buffer.byteLength(JSON.stringify({ entrypoint: "x".repeat(6 + 6 + 1 + 200), calls: 2147483647, failed: 2147483647 })) + 1;
export const CODE_ROUTE_COUNT_ITEMS = Math.floor((CAPABILITY_MAX_RESULT_BYTES - routeCountEnvelopeBytes) / maxRouteCountItemBytes);

export const codeRunCountContracts = {
  failures: {
    input,
    data: z.strictObject({
      failed: z.number().int().nonnegative(),
      latestFailure: z
        .strictObject({
          runId: z.uuid(),
          at: z.iso.datetime(),
          outcome: z.string().nullable(),
          reason: z.string().nullable(),
        })
        .nullable(),
    }),
  },
  routes: {
    input,
    data: z.strictObject({
      items: z
        .array(
          z.strictObject({
            entrypoint: z.string(),
            calls: z.number().int().nonnegative(),
            failed: z.number().int().nonnegative(),
          }),
        )
        .max(CODE_ROUTE_COUNT_ITEMS),
      truncated: z.boolean().describe("More routes exist than fit the item or serialized result limit; no pagination."),
    }),
  },
} as const;

/** Internal SQL builder shared by the read and its EXPLAIN check; callers authorize Code IDs first. */
export const codeRunFailuresQuery = (ids: string[], since: Date, until: Date) => sql<
  { code_id: string; failed: number; id: string; created_at: Date; outcome: string | null }[]
>`SELECT DISTINCT ON (code_id) code_id, count(*) OVER (PARTITION BY code_id)::int AS failed, id, created_at, outcome
    FROM code.runs
    WHERE code_id=ANY(${sql.array(ids, "text")}) AND created_at>=${since} AND created_at<=${until} AND state IN ('failed','cancelled')
    ORDER BY code_id,created_at DESC,id DESC`;

/** Internal aggregate for one overview page (at most 50 Codes). The caller must authorize every Code before calling. */
export async function queryCodeRunFailures(codeIds: string[], days: number, locale: string) {
  const ids = z.array(CodeIdSchema).max(50).parse(codeIds);
  countDays.parse(days);
  if (!ids.length) return { items: [] };
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  // The history index orders each Code's newest failure. Return at most one row per authorized Code.
  const rows = await codeRunFailuresQuery(ids, since, until);
  const byCode = new Map(rows.map((row) => [row.code_id, row]));
  return {
    items: ids.map((codeId) => {
      const row = byCode.get(codeId);
      return {
        codeId,
        failed: row?.failed ?? 0,
        latestFailure: row
          ? { runId: row.id, at: row.created_at.toISOString(), outcome: row.outcome, reason: describeRunFailure(row.outcome, locale) }
          : null,
      };
    }),
  };
}

/** Count at read time only; run admission, execution and live delivery never maintain counters. */
export async function countCodeRunFailures(raw: z.input<typeof input>, context: CodeResourceContext) {
  const { codeId, days } = input.parse(raw);
  await readCode(codeId, context);
  const { codeId: _, ...result } = (await queryCodeRunFailures([codeId], days, context.locale ?? "en")).items[0]!;
  return result;
}

/** Internal SQL builder shared by the read and its EXPLAIN check; callers authorize the Code first. */
export const codeRouteRunCountsQuery = (codeId: string, activeVersionId: string | null, since: Date, until: Date) =>
  sql<{ entrypoint: string; calls: number; failed: number }[]>`WITH version AS (
      SELECT manifest FROM code.versions WHERE code_id=${codeId}
        AND (${activeVersionId}::uuid IS NULL OR id=${activeVersionId}::uuid)
      ORDER BY number DESC LIMIT 1
    ), routes AS MATERIALIZED (
      SELECT DISTINCT (e->>'entrypoint') COLLATE "C" AS entrypoint FROM version,
        jsonb_array_elements(CASE WHEN jsonb_typeof(manifest->'entrypoints')='array' THEN manifest->'entrypoints' ELSE '[]'::jsonb END) e
      WHERE e->>'kind'='route' AND e->>'entrypoint' IS NOT NULL
      ORDER BY entrypoint LIMIT ${CODE_ROUTE_COUNT_ITEMS + 1}
    ), counts AS MATERIALIZED (
      SELECT entrypoint, count(*)::int AS calls, count(*) FILTER (WHERE state IN ('failed','cancelled'))::int AS failed
      FROM code.runs WHERE code_id=${codeId} AND created_at>=${since} AND created_at<=${until} AND trigger='path'
        AND entrypoint IN (SELECT entrypoint FROM routes)
      GROUP BY entrypoint
    )
    SELECT routes.entrypoint,COALESCE(counts.calls,0)::int AS calls,COALESCE(counts.failed,0)::int AS failed
    FROM routes LEFT JOIN counts USING(entrypoint) ORDER BY routes.entrypoint COLLATE "C"`;

/** One grouped read for a bounded prefix of the running version's routes (newest before activation), including unused ones. */
export async function countCodeRouteRuns(raw: z.input<typeof input>, context: CodeResourceContext) {
  const { codeId, days } = input.parse(raw);
  const { code } = await readCode(codeId, context);
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  const rows = await codeRouteRunCountsQuery(codeId, code.activeVersionId, since, until);
  const items: Array<{ entrypoint: string; calls: number; failed: number }> = [];
  let bytes = routeCountEnvelopeBytes;
  for (const row of rows) {
    const item = { entrypoint: row.entrypoint, calls: row.calls, failed: row.failed };
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (items.length === CODE_ROUTE_COUNT_ITEMS || bytes > CAPABILITY_MAX_RESULT_BYTES) break;
    items.push(item);
  }
  return { items, truncated: items.length < rows.length };
}
