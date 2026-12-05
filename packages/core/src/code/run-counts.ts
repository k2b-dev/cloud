import { sql } from "@k2b/cloud";
import { z } from "zod";
import type { CodeContext } from "./access";
import { CodeIdSchema } from "./contracts";
import { describeRunFailure } from "./read-model/run";
import { readCode } from "./store";

const countDays = z.number().int().min(1).max(7).describe("Rolling 24-hour days to count, at most 7.");
const input = z.strictObject({ codeId: CodeIdSchema, days: countDays.default(7) });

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
  entrypoints: {
    input,
    data: z.strictObject({
      items: z.array(
        z.strictObject({
          entrypoint: z.string(),
          calls: z.number().int().nonnegative(),
          failed: z.number().int().nonnegative(),
        }),
      ),
    }),
  },
} as const;

/** Internal aggregate for one overview page (at most 50 Codes). The caller must authorize every Code before calling. */
export async function queryCodeRunFailures(codeIds: string[], days: number, locale: string) {
  const ids = z.array(CodeIdSchema).max(50).parse(codeIds);
  countDays.parse(days);
  if (!ids.length) return { items: [] };
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  // The history index orders each Code's newest failure. Return at most one row per authorized Code.
  const rows = await sql<
    { code_id: string; failed: number; id: string; created_at: Date; outcome: string | null }[]
  >`SELECT DISTINCT ON (code_id) code_id, count(*) OVER (PARTITION BY code_id)::int AS failed, id, created_at, outcome
    FROM code.runs
    WHERE code_id=ANY(${sql.array(ids, "text")}) AND created_at>=${since} AND created_at<=${until} AND state IN ('failed','cancelled')
    ORDER BY code_id,created_at DESC,id DESC`;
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
export async function countCodeRunFailures(raw: z.input<typeof input>, context: CodeContext) {
  const { codeId, days } = input.parse(raw);
  await readCode(codeId, context);
  const { codeId: _, ...result } = (await queryCodeRunFailures([codeId], days, context.locale ?? "en")).items[0]!;
  return result;
}

/** One grouped read for every route of the running version (newest version before activation), including unused ones. */
export async function countCodeEntrypointRuns(raw: z.input<typeof input>, context: CodeContext) {
  const { codeId, days } = input.parse(raw);
  const { code } = await readCode(codeId, context);
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  const rows = await sql<{ entrypoint: string; calls: number; failed: number }[]>`WITH version AS (
      SELECT manifest FROM code.versions WHERE code_id=${codeId}
        AND (${code.activeVersionId}::uuid IS NULL OR id=${code.activeVersionId}::uuid)
      ORDER BY number DESC LIMIT 1
    ), routes AS MATERIALIZED (
      SELECT DISTINCT e->>'entrypoint' AS entrypoint FROM version,
        jsonb_array_elements(CASE WHEN jsonb_typeof(manifest->'entrypoints')='array' THEN manifest->'entrypoints' ELSE '[]'::jsonb END) e
      WHERE e->>'kind'='route' AND e->>'entrypoint' IS NOT NULL
    ), counts AS MATERIALIZED (
      SELECT entrypoint, count(*)::int AS calls, count(*) FILTER (WHERE state IN ('failed','cancelled'))::int AS failed
      FROM code.runs WHERE code_id=${codeId} AND created_at>=${since} AND created_at<=${until} AND trigger='path'
        AND entrypoint IN (SELECT entrypoint FROM routes)
      GROUP BY entrypoint
    )
    SELECT routes.entrypoint,COALESCE(counts.calls,0)::int AS calls,COALESCE(counts.failed,0)::int AS failed
    FROM routes LEFT JOIN counts USING(entrypoint) ORDER BY routes.entrypoint`;
  return { items: rows.map((row) => ({ entrypoint: row.entrypoint, calls: row.calls, failed: row.failed })) };
}
