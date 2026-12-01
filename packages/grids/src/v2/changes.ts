import { sql } from "@k2b/cloud";
import { appEvents } from "@k2b/cloud/events";
import { backgroundWork, logger, stopRuntimeJobs } from "@k2b/cloud/services";
import type { gridsCapabilities } from "../capabilities";
import { gridsLive, gridsLiveKey } from "../service/live";
import { baseStore } from "./bases";

/**
 * What a committed change of a Grids v2 base tells others. A record write commits in the base (rsql), not in
 * Postgres, so nothing can join its transaction there. The base's own audit log, which the write's triggers fill in
 * its transaction, is the outbox: a delivery reads the changes after the base's cursor and publishes, in ONE Postgres
 * transaction, the live update of open screens and the app event of each change; then it moves the cursor.
 *
 * - Live updates go through the platform's live outbox in commit order, so a grant taken back before them (an access
 *   event in its own transaction) reaches open screens first. Delivering them to sockets costs no SQL.
 * - Each change has an event ID derived from the base, its audit id and time: a delivery cut off between publishing
 *   and moving the cursor publishes the same events again, and the platform keeps only the first.
 * - It runs after every write, again for a base whose delivery failed, and over every base in bounded pages: a
 *   process that stopped, or a sweep that failed, is caught up by the next pages.
 */

const log = logger("grids:v2-changes");
const publisher = appEvents<typeof gridsCapabilities>("grids");

/** Changes read and published together: one rsql read, one Postgres transaction, one cursor write. */
export const CHANGE_BATCH = 100;
/** Batches one turn of a base takes before other bases get theirs; the rest waits for its next turn. */
const ROUNDS = 10;
/** Bases delivered at the same time. */
const CONCURRENCY = 4;
/** How often failed bases are tried again and the next page of the sweep is read. */
const TICK_MS = 30_000;
const SWEEP_PAGE = 500;

type Change = { id: number; at: string; table_name: string; row_id: number; op: "insert" | "update" | "delete"; revision: number | null };

/** The event ID of one change: the same change always gets the same ID (a UUID with version 8, derived by SHA-256). */
export const changeEventId = (baseId: string, change: { id: number; at: string }) => {
  const bytes = new Bun.CryptoHasher("sha256").update(`grids.v2:${baseId}:${change.id}:${change.at}`).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Buffer.from(bytes.subarray(0, 16)).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** Publishes the next batch of a base's changes and moves its cursor; answers how many it published. */
export async function deliverChanges(baseId: string): Promise<number> {
  const store = await baseStore(baseId);
  const rows = (await store.query(
    `SELECT id, at, table_name, row_id, op, json_extract(after, '$.revision') AS revision FROM grids_audit
     WHERE id > coalesce((SELECT CAST(value AS INTEGER) FROM grids_meta WHERE key = 'events_sent'), 0)
     ORDER BY id LIMIT ?`,
    [CHANGE_BATCH],
  )) as Change[];
  if (rows.length === 0) return 0;
  const key = gridsLiveKey.v2Base(baseId);
  await sql.begin(async (tx) => {
    for (const row of rows) {
      const at = { subject: baseId, place: baseId };
      const id = { id: changeEventId(baseId, row) };
      if (row.op === "delete") {
        await gridsLive.publish(tx, {
          key,
          data: { type: "v2.record.deleted", table: row.table_name, record: row.row_id, revision: null },
        });
        await publisher.publish(
          tx,
          "v2_record.deleted",
          { ...at, data: { table: row.table_name, record: row.row_id, change: row.id } },
          id,
        );
      } else {
        const revision = row.revision ?? 0;
        await gridsLive.publish(tx, { key, data: { type: "v2.record.saved", table: row.table_name, record: row.row_id, revision } });
        await publisher.publish(
          tx,
          "v2_record.saved",
          { ...at, data: { table: row.table_name, record: row.row_id, revision, created: row.op === "insert", change: row.id } },
          id,
        );
      }
    }
  });
  gridsLive.wake();
  publisher.wake();
  await store.transaction([
    {
      sql: `INSERT INTO grids_meta (key, value) VALUES ('events_sent', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value
            WHERE CAST(excluded.value AS INTEGER) > CAST(grids_meta.value AS INTEGER)`,
      params: [String(rows.at(-1)!.id)],
    },
  ]);
  return rows.length;
}

let started = false;
/** Bases with changes to deliver, each once; bounded by the number of bases. */
const pending = new Set<string>();
/** Bases whose delivery failed, tried again after `RETRY_MS`. */
const failed = new Set<string>();
const active = new Map<string, Promise<void>>();
let timer: ReturnType<typeof setInterval> | null = null;

/** After a committed change of a base: its changes go out soon. Does nothing before the runtime starts. */
export const notifyChanges = (baseId: string) => {
  if (!started) return;
  pending.add(baseId);
  pump();
};

function pump() {
  if (!started || backgroundWork.paused()) return;
  for (const baseId of pending) {
    if (active.size >= CONCURRENCY) return;
    if (active.has(baseId)) continue;
    pending.delete(baseId);
    const turn = (async () => {
      for (let round = 0; round < ROUNDS; round++) if ((await deliverChanges(baseId)) < CHANGE_BATCH) return;
      // A long backlog: the base goes to the back of the line.
      pending.add(baseId);
    })()
      .catch((error) => {
        failed.add(baseId);
        log.warn("Grids v2 change delivery failed; it is tried again", {
          baseId,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        active.delete(baseId);
        pump();
      });
    active.set(baseId, turn);
  }
}

/** Where the sweep goes on: the last base of its previous page, or the start. */
let sweptAfter = "00000000-0000-0000-0000-000000000000";

const readPage = (after: string) =>
  sql<{ id: string }[]>`SELECT id::text AS id FROM grids.v2_bases WHERE id > ${after}::uuid ORDER BY id LIMIT ${SWEEP_PAGE}`;

/**
 * The next page of every base, from where the sweep stopped; at the end it begins again. A page that cannot be read
 * leaves the cursor where it was, so the next tick reads it again. Answers the bases it found.
 */
export async function sweepPage(read: (after: string) => PromiseLike<{ id: string }[]> = readPage): Promise<string[]> {
  const page = await read(sweptAfter);
  for (const row of page) pending.add(row.id);
  sweptAfter = page.length < SWEEP_PAGE ? "00000000-0000-0000-0000-000000000000" : page.at(-1)!.id;
  pump();
  return page.map((row) => row.id);
}

const tick = () => {
  for (const baseId of failed) pending.add(baseId);
  failed.clear();
  if (backgroundWork.paused()) return;
  void sweepPage().catch((error) => {
    log.warn("Grids v2 change sweep failed; the next tick reads the page again", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
};

export const startV2Changes = async (): Promise<void> => {
  if (started) return;
  started = true;
  tick();
  // runtime-timer: tick() reads nothing and pump() starts nothing while backgroundWork.paused().
  timer = setInterval(tick, TICK_MS);
};

export const stopV2Changes = async (): Promise<void> => {
  // Undelivered changes stay in each base's audit log after its cursor; the next start sends them.
  await stopRuntimeJobs(
    {
      close: () => {
        started = false;
        if (timer) clearInterval(timer);
        timer = null;
        pending.clear();
        failed.clear();
      },
      drain: async () => {
        await Promise.allSettled(active.values());
      },
    },
    [],
  );
};
