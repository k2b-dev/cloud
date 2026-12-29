import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import type { TransactionSQL } from "bun";
import type { VersionRetention } from "../contracts";
import { scheduleObjectDeletions } from "./s3-objects";
import { lockVersionNumbers, readVersionNumbers } from "./version-numbers";

const log = logger("filesv2:versions");

const utcBucket: Record<Exclude<keyof VersionRetention, "last">, (at: Date) => string> = {
  days: (at) => at.toISOString().slice(0, 10),
  // Weeks start on Monday (UTC).
  weeks: (at) =>
    new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() - ((at.getUTCDay() + 6) % 7))).toISOString().slice(0, 10),
  months: (at) => at.toISOString().slice(0, 7),
};

/**
 * The versions the numbers drop: the newest `last` stay, and days, weeks and months each keep the newest version of each
 * of their newest UTC buckets that hold one. The four add up; pinned versions are never passed in and count for none.
 *
 * Whether a version stays depends only on newer versions. A caller may therefore pass the newest part of a long list and
 * gets the right answer for that part.
 *
 * Filegate counts the buckets back from now instead (the last 30 days, the last 12 months), so its versions age out. Here
 * a bucket counts only if it has a version: a rarely changed file keeps old versions longer.
 */
export function versionsToPrune(versions: readonly { id: string; at: Date }[], keep: VersionRetention): string[] {
  const newest = [...versions].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1));
  const kept = new Set(newest.slice(0, Math.max(0, keep.last)).map((version) => version.id));
  for (const tier of ["days", "weeks", "months"] as const) {
    const seen = new Set<string>();
    for (const version of newest) {
      if (seen.size >= keep[tier]) break;
      const bucket = utcBucket[tier](version.at);
      if (seen.has(bucket)) continue;
      seen.add(bucket);
      kept.add(version.id);
    }
  }
  return newest.filter((version) => !kept.has(version.id)).map((version) => version.id);
}

const uuids = (ids: readonly string[]) => sql.array([...ids], "uuid");

/**
 * Remove what the numbers drop from files whose rows the caller has locked. It reads the newest versions of each file up
 * to what the numbers can keep and `batch` more, so the work of one call has a bound. The answer names the files that
 * may have more to remove. The deletion queue takes the objects and deletes only those no other entry names.
 */
async function pruneFiles(
  tx: typeof sql,
  ids: readonly string[],
  keep: VersionRetention,
  batch: number,
): Promise<{ removed: number; more: string[] }> {
  const limit = keep.last + keep.days + keep.weeks + keep.months + batch;
  const rows = await tx<{ entry_id: string; id: string; retired_at: Date }[]>`
    SELECT v.entry_id, v.id, v.retired_at FROM unnest(${uuids(ids)}::uuid[]) AS file(id)
    CROSS JOIN LATERAL (
      SELECT entry_id, id, retired_at FROM filesv2.s3_revisions
      WHERE entry_id = file.id AND retired_at IS NOT NULL AND NOT pinned
      ORDER BY retired_at DESC, id DESC LIMIT ${limit}
    ) v`;
  const drop: string[] = [];
  const more: string[] = [];
  for (const [id, versions] of Map.groupBy(rows, (row) => row.entry_id)) {
    drop.push(
      ...versionsToPrune(
        versions.map((row) => ({ id: row.id, at: new Date(row.retired_at) })),
        keep,
      ),
    );
    if (versions.length === limit) more.push(id);
  }
  if (drop.length === 0) return { removed: 0, more };
  const gone = await tx<{ object_key: string }[]>`
    DELETE FROM filesv2.s3_revisions WHERE id = ANY(${uuids(drop)}::uuid[]) AND retired_at IS NOT NULL AND NOT pinned
    RETURNING object_key`;
  await scheduleObjectDeletions(
    tx,
    gone.map((row) => row.object_key),
  );
  return { removed: gone.length, more };
}

/** Versions one upload removes at most beyond its own. The rest, after the numbers were lowered, waits for maintenance. */
const UPLOAD_BATCH = 100;

/**
 * Apply the numbers to a file that just got a version, in the transaction that holds its row. While the numbers cannot
 * be read, nothing goes; the file waits for maintenance, which looks at it once they can.
 */
export async function pruneAfterVersion(tx: typeof sql, entryId: string): Promise<void> {
  const keep = await lockVersionNumbers(tx);
  const waits = keep ? (await pruneFiles(tx, [entryId], keep, UPLOAD_BATCH)).more.length > 0 : true;
  if (waits) await tx`INSERT INTO filesv2.version_checks (entry_id) VALUES (${entryId}) ON CONFLICT (entry_id) DO NOTHING`;
}

const RETRY_MINUTES = [1, 5, 30, 120, 720];
type Tuning = {
  /** Versions one step reads to find files with too many. */
  page?: number;
  /** Versions one step removes from one file at most. */
  batch?: number;
  /** Files one step takes from those that wait. */
  waiting?: number;
  /** How long one run may start new steps. */
  budgetMs?: number;
  /** Runs inside a step's transaction before it removes anything from these files. */
  beforePrune?: (tx: typeof sql, ids: readonly string[]) => Promise<void>;
};
type Step = { state: "busy" | "paused" | "idle" | "worked"; removed: number; failed: number };

/** Files with more versions than the last ones the numbers keep, from the place the pass has reached. */
async function nextPage(tx: typeof sql, after: string | null, keep: VersionRetention, page: number) {
  const files = await tx<{ entry_id: string; versions: number }[]>`
    SELECT entry_id, count(*)::int AS versions FROM (
      SELECT entry_id FROM filesv2.s3_revisions
      WHERE retired_at IS NOT NULL AND NOT pinned AND entry_id > ${after ?? "00000000-0000-0000-0000-000000000000"}::uuid
      ORDER BY entry_id LIMIT ${page}
    ) versions GROUP BY entry_id ORDER BY entry_id`;
  const full = files.reduce((sum, file) => sum + file.versions, 0) === page;
  const last = files.at(-1)?.entry_id;
  return {
    // The page may end inside its last file, so that one is looked at whatever its count says.
    ids: files.filter((file) => file.versions > keep.last || (full && file.entry_id === last)).map((file) => file.entry_id),
    next: full ? last! : null,
  };
}

/**
 * One step in a transaction of its own. The row of the pass is the turn: a second process finds it locked and leaves,
 * and a change of the numbers waits for this step only. The numbers are read after the row is locked, so a step never
 * applies numbers that were replaced before it began, and a replaced number never comes back after it.
 */
async function step(tx: TransactionSQL, tuning: Tuning): Promise<Step> {
  const result = (state: Step["state"], removed = 0, failed = 0): Step => ({ state, removed, failed });
  const [pass] = await tx<{ pending: boolean; after_id: string | null }[]>`
    SELECT pending, after_id FROM filesv2.version_pass FOR UPDATE SKIP LOCKED`;
  if (!pass) return result("busy");
  const keep = await readVersionNumbers(tx);
  if (!keep) return result("paused");
  let ids: string[];
  if (pass.pending) {
    const page = await nextPage(tx, pass.after_id, keep, tuning.page ?? 1000);
    ids = page.ids;
    await tx`UPDATE filesv2.version_pass SET pending = ${page.next !== null}, after_id = ${page.next}`;
    if (ids.length === 0) return result("worked");
  } else {
    const due = await tx<{ entry_id: string }[]>`
      SELECT entry_id FROM filesv2.version_checks WHERE due_at <= now() ORDER BY due_at LIMIT ${tuning.waiting ?? 10}`;
    ids = due.map((row) => row.entry_id);
    if (ids.length === 0) return result("idle");
  }
  // The file first and its versions after, as every writer does. A file somebody works on now waits for a later step
  // instead of holding this one up.
  const locked = (
    await tx<{ id: string }[]>`
      SELECT id FROM filesv2.s3_entries WHERE id = ANY(${uuids(ids)}::uuid[]) ORDER BY id FOR UPDATE SKIP LOCKED`
  ).map((row) => row.id);
  const missed = ids.filter((id) => !locked.includes(id));
  const busy =
    missed.length === 0
      ? []
      : (await tx<{ id: string }[]>`SELECT id FROM filesv2.s3_entries WHERE id = ANY(${uuids(missed)}::uuid[])`).map((row) => row.id);
  const batch = tuning.batch ?? 1000;
  const prune = (files: readonly string[]) =>
    tx.savepoint(async (save) => {
      await tuning.beforePrune?.(save, files);
      return pruneFiles(save, files, keep, batch);
    });
  let removed = 0;
  const more: string[] = [];
  const failures: { id: string; error: unknown }[] = [];
  if (locked.length > 0)
    try {
      const pruned = await prune(locked);
      removed = pruned.removed;
      more.push(...pruned.more);
    } catch {
      // One file must not hold up the others: each gets its own try, and only those that fail wait for a retry.
      for (const id of locked)
        try {
          const pruned = await prune([id]);
          removed += pruned.removed;
          more.push(...pruned.more);
        } catch (error) {
          failures.push({ id, error });
        }
    }
  const failed = failures.map((failure) => failure.id);
  const again = new Set([...busy, ...more, ...failed]);
  await tx`DELETE FROM filesv2.version_checks WHERE entry_id = ANY(${uuids(ids.filter((id) => !again.has(id)))}::uuid[])`;
  if (more.length > 0)
    await tx`
      INSERT INTO filesv2.version_checks (entry_id) SELECT unnest(${uuids(more)}::uuid[])
      ON CONFLICT (entry_id) DO UPDATE SET due_at = now(), attempts = 0, last_error = NULL`;
  if (busy.length > 0)
    await tx`
      INSERT INTO filesv2.version_checks (entry_id, due_at)
      SELECT id, now() + interval '1 minute' FROM unnest(${uuids(busy)}::uuid[]) AS id
      ON CONFLICT (entry_id) DO UPDATE SET due_at = EXCLUDED.due_at`;
  if (failures.length > 0) {
    await tx`
      INSERT INTO filesv2.version_checks AS waiting (entry_id, due_at, attempts, last_error)
      SELECT id, now() + make_interval(mins => ${RETRY_MINUTES[0]!}), 1, error
      FROM unnest(${uuids(failed)}::uuid[], ${sql.array(
        failures.map(({ error }) => (error instanceof Error ? error.name : "failed")),
        "text",
      )}::text[]) AS failure(id, error)
      ON CONFLICT (entry_id) DO UPDATE SET attempts = waiting.attempts + 1, last_error = EXCLUDED.last_error,
        due_at = now() + make_interval(mins => (${sql.array(RETRY_MINUTES.map(String), "text")}::int[])[LEAST(waiting.attempts + 1, ${RETRY_MINUTES.length})])`;
    log.error("Versions of some files could not be removed; maintenance tries them again", {
      files: failed.slice(0, 20),
      failed: failed.length,
      error: failures[0]!.error,
    });
  }
  return result("worked", removed, failed.length);
}

/**
 * Remove versions that no longer fit the numbers, from files nobody edits too: after a change it goes through every file
 * once and keeps its place in the database, so an interruption costs one step. Without a change it only looks at files
 * that wait for another try. It covers every storage in the bucket, archived ones and the trash included, because it
 * goes by versions and never by who owns them.
 */
export async function sweepVersions(input: { signal: AbortSignal; heartbeat?: () => Promise<unknown> }, tuning: Tuning = {}) {
  const end = performance.now() + (tuning.budgetMs ?? 10_000);
  let steps = 0;
  let removed = 0;
  let failed = 0;
  while (!input.signal.aborted && performance.now() < end) {
    await input.heartbeat?.();
    const done = await sql.begin((tx) => step(tx, tuning));
    if (done.state !== "worked") return { state: done.state, steps, removed, failed };
    steps++;
    removed += done.removed;
    failed += done.failed;
  }
  return { state: "unfinished" as const, steps, removed, failed };
}

/** Finds the files with too many versions and the newest versions of one file without reading the others. */
export const VERSION_INDEXES = [
  {
    name: "filesv2_s3_versions",
    table: "filesv2.s3_revisions",
    definition: "(entry_id, retired_at DESC, id DESC) WHERE retired_at IS NOT NULL AND NOT pinned",
  },
];
