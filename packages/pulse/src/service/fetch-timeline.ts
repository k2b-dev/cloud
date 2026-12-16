import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result } from "@k2b/cloud/server";
import { type FetchMinute, SOURCE_HOUR_MINUTES } from "../contracts";
import { type AccessScope, authorizeBase, baseIdFor } from "./access-control";

/**
 * The last `minutes` minutes of each given source's fetches, one slot per minute, oldest first: "ok" when every fetch
 * of that minute succeeded, "bad" when one failed, "none" when there was none, with the values those fetches brought.
 * One read for all given sources through the (source_id, started_at) index; the caller has required read access to
 * their base. Push sources record no fetches and get only empty minutes.
 */
export const fetchMinutes = async (sourceIds: readonly string[], now: Date, minutes: number): Promise<Map<string, FetchMinute[]>> => {
  if (sourceIds.length === 0) return new Map();
  const rows = await sql<{ source_id: string; ago: number; ok: boolean; values: number }[]>`
    SELECT source_id::text AS source_id,
      floor(extract(epoch FROM (${now}::timestamptz - started_at)) / 60)::int AS ago,
      bool_and(success) AS ok,
      sum(metrics_count + events_count + states_count)::int AS values
    FROM pulse.source_scrapes
    WHERE source_id = ANY(${sql.array([...sourceIds], "UUID")})
      AND started_at > ${now}::timestamptz - make_interval(mins => ${minutes})
      AND started_at <= ${now}::timestamptz
    GROUP BY 1, 2
  `;
  const result = new Map<string, FetchMinute[]>();
  for (const row of rows) {
    if (row.ago < 0 || row.ago >= minutes) continue;
    const slots = result.get(row.source_id) ?? Array.from({ length: minutes }, (): FetchMinute => ({ slot: "none", values: 0 }));
    slots[minutes - 1 - row.ago] = { slot: row.ok ? "ok" : "bad", values: row.values };
    result.set(row.source_id, slots);
  }
  return result;
};

/** One source's last SOURCE_HOUR_MINUTES minutes: values per minute and whether its fetches worked, for its detail. */
export const sourceHour = async (params: {
  baseId: string;
  sourceId: string;
  user: AccessScope;
  now?: Date;
}): Promise<Result<FetchMinute[]>> => {
  const access = await authorizeBase(params.baseId, params.user, "read");
  if (!access.ok) return fail(access.error);
  // the source must belong to the base the access was checked for
  const [source] = await sql<{ id: string }[]>`
    SELECT id FROM pulse.sources WHERE id = ${params.sourceId}::uuid AND base_id = ${baseIdFor(access.data, "read")}::uuid AND NOT deleted`;
  if (!source) return fail(err.notFound("Source"));
  const minutes = await fetchMinutes([params.sourceId], params.now ?? new Date(), SOURCE_HOUR_MINUTES);
  return ok(minutes.get(params.sourceId) ?? Array.from({ length: SOURCE_HOUR_MINUTES }, (): FetchMinute => ({ slot: "none", values: 0 })));
};
