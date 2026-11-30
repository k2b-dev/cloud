import { sql } from "@k2b/cloud";
import { SOURCE_HOURS } from "../contracts";
import type { ReadProfileName } from "../store/admin-contracts";
import { sqlRunner } from "../store/sql-run";
import { sqlAdmission } from "./sql-admission";

/** The most sources whose hourly input one list read draws: a page of the list, never a whole large base. */
export const SOURCE_HOURS_MAX_SOURCES = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type SourceCount = { seriesCount: number; todayCount: number | null; hourly?: number[] };

/** Called only after listSources has required read access. Registry counts
 * remain useful if the read store is busy; today counts are then null.
 *
 * With `hoursFor` (the ids of one page of the list, at most SOURCE_HOURS_MAX_SOURCES), each of them also gets its
 * input of the last SOURCE_HOURS hours, oldest first: one ClickHouse aggregate for the whole page, kept five minutes
 * like today's counts, so the list's 5 s refresh asks the store again only every five minutes. */
export const sourceCounts = async (baseId: string, now: Date, signal?: AbortSignal, hoursFor: readonly string[] = []) => {
  const series = await sql<
    { source_id: string; count: number }[]
  >`SELECT source_id,count(*)::int AS count FROM pulse.metric_series WHERE base_id=${baseId}::uuid AND source_id IS NOT NULL GROUP BY source_id`;
  const counts = new Map<string, SourceCount>(series.map((row) => [row.source_id, { seriesCount: row.count, todayCount: null }]));
  let release: (() => Promise<void>) | undefined;
  try {
    const [base] = await sql<
      { database_name: string; profile: ReadProfileName; timezone: string }[]
    >`SELECT s.database_name,s.profile,b.timezone FROM pulse.base_stores s JOIN pulse.bases b ON b.id=s.base_id WHERE s.base_id=${baseId}::uuid AND s.state='active'`;
    if (!base || signal?.aborted) return counts;
    const window = Math.floor(now.getTime() / 300000);
    // one admission slot for this read, taken only when an answer is not kept already
    let slot: { runId: string; deadline: number } | null | undefined;
    // the statement's own parameters only: SQL refuses values it does not use
    const run = async (query: string, params: Record<string, string> = {}) => {
      if (slot === undefined) {
        const runId = crypto.randomUUID();
        // Source lists never wait behind interactive questions and never consume their hourly quota.
        const admitted = await sqlAdmission.check({ baseId, runId, quota: 0, countQuota: false });
        if (admitted.state !== "OK") {
          await sqlAdmission.release(baseId, runId);
          slot = null;
        } else {
          slot = { runId, deadline: admitted.executionDeadline };
          release = () => sqlAdmission.release(baseId, runId);
        }
      }
      if (!slot) return null;
      const result = await sqlRunner.run({
        baseId,
        database: base.database_name,
        profile: base.profile,
        timezone: base.timezone,
        runId: slot.runId,
        signal,
        executionDeadline: slot.deadline,
        sql: query,
        params,
      });
      return result.truncated ? null : result.rows;
    };
    const cacheKey = `${baseId}:${window}`;
    const cached = await sqlAdmission.cached(cacheKey);
    let today: unknown;
    if (cached) today = JSON.parse(cached);
    else {
      // One aggregate for the whole base, not per source.
      const rows = await run(
        `SELECT source_id, sum(n) AS n FROM (SELECT s.source_id, count() AS n FROM samples AS p INNER JOIN series AS s USING(series_id) WHERE p.ts >= toStartOfDay(:at, :base_tz) GROUP BY s.source_id UNION ALL SELECT source_id, count() AS n FROM events WHERE ts >= toStartOfDay(:at, :base_tz) GROUP BY source_id UNION ALL SELECT source_id, count() AS n FROM states WHERE updated_at >= toStartOfDay(:at, :base_tz) GROUP BY source_id) GROUP BY source_id`,
        { at: now.toISOString() },
      );
      if (!rows) return counts;
      today = rows.map((row) => [String(row[0]), Number(row[1])]);
      await sqlAdmission.cache(cacheKey, JSON.stringify(today));
    }
    if (!Array.isArray(today)) return counts;
    // The absence of a source from a successful aggregate means zero today.
    for (const item of counts.values()) item.todayCount = 0;
    for (const entry of today)
      if (Array.isArray(entry) && typeof entry[0] === "string" && Number.isFinite(Number(entry[1]))) {
        const previous = counts.get(entry[0]);
        counts.set(entry[0], { seriesCount: previous?.seriesCount ?? 0, todayCount: Number(entry[1]) });
      }
    // Sentinel distinguishes a successful all-empty answer from unavailable.
    counts.set("", { seriesCount: 0, todayCount: 0 });

    // The page's input per hour: ids are the server's own UUIDs, checked before they stand in the statement.
    const ids = [...new Set(hoursFor)].filter((id) => UUID.test(id)).sort();
    if (ids.length === 0 || ids.length > SOURCE_HOURS_MAX_SOURCES || signal?.aborted) return counts;
    const hourNow = Math.floor(now.getTime() / 3_600_000) * 3600;
    const from = hourNow - (SOURCE_HOURS - 1) * 3600;
    const hoursKey = `${baseId}:hours:${window}:${Bun.hash(ids.join(",")).toString(36)}`;
    const keptHours = await sqlAdmission.cached(hoursKey);
    let hours: unknown;
    if (keptHours) hours = JSON.parse(keptHours);
    else {
      const list = ids.map((id) => `'${id}'`).join(",");
      // whole hours in UTC seconds, from the oldest hour shown to the end of the current one, in each table read
      const within = (column: string) => `${column} >= toDateTime(${from}, 'UTC') AND ${column} < toDateTime(${hourNow + 3600}, 'UTC')`;
      const rows = await run(
        `SELECT source_id, toUnixTimestamp(toStartOfHour(t)) AS h, count() AS n FROM (SELECT s.source_id AS source_id, p.ts AS t FROM samples AS p INNER JOIN series AS s USING(series_id) WHERE ${within("p.ts")} AND s.source_id IN (${list}) UNION ALL SELECT source_id, ts AS t FROM events WHERE ${within("ts")} AND source_id IN (${list}) UNION ALL SELECT source_id, updated_at AS t FROM states WHERE ${within("updated_at")} AND source_id IN (${list})) GROUP BY source_id, h`,
      );
      if (!rows) return counts;
      hours = rows.map((row) => [String(row[0]), Number(row[1]), Number(row[2])]);
      await sqlAdmission.cache(hoursKey, JSON.stringify(hours));
    }
    if (!Array.isArray(hours)) return counts;
    const perSource = new Map(ids.map((id) => [id, Array.from({ length: SOURCE_HOURS }, () => 0)]));
    for (const entry of hours) {
      if (!Array.isArray(entry)) continue;
      const slots = perSource.get(String(entry[0]));
      const ago = (hourNow - Number(entry[1])) / 3600;
      if (slots && Number.isInteger(ago) && ago >= 0 && ago < SOURCE_HOURS) slots[SOURCE_HOURS - 1 - ago] = Number(entry[2]) || 0;
    }
    for (const [id, hourly] of perSource) {
      const previous = counts.get(id);
      counts.set(id, { seriesCount: previous?.seriesCount ?? 0, todayCount: previous?.todayCount ?? 0, hourly });
    }
  } catch {
    /* A busy/unavailable count must not fail the sources list. */
  } finally {
    await release?.().catch(() => {});
  }
  return counts;
};
