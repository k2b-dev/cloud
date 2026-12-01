import { sql } from "@k2b/cloud";
import { appEvents } from "@k2b/cloud/events";
import { backgroundWork, logger, stopRuntimeJobs } from "@k2b/cloud/services";
import type { gridsCapabilities } from "../capabilities";
import type { GridsV2LiveEvent } from "../live-events";
import { gridsLive, gridsLiveKey } from "../service/live";
import { baseStore } from "./bases";

/**
 * What a committed change of a Grids v2 base tells others. A record write commits in the base (rsql), not in
 * Postgres, so nothing here can join its transaction:
 *
 * - Open screens get a live update right after the commit, straight to NATS: no SQL per update, and a lost one is
 *   made good by the snapshot a reconnect reads (`publishTransient`).
 * - App events come from the base's own audit log, which the write's triggers fill in its transaction: the log is
 *   the outbox. A delivery reads the changes after the base's cursor, publishes them in one Postgres transaction and
 *   then moves the cursor. It runs after every write, again for a base whose delivery failed, and for every base
 *   when the process starts; a write also delivers what earlier writes left. A delivery cut off between publishing
 *   and moving the cursor publishes the same changes again: `change` (the audit id) tells a repeat apart.
 */

const log = logger("grids:v2-changes");
const publisher = appEvents<typeof gridsCapabilities>("grids");

/** Changes read and published together: one rsql read, one Postgres transaction, one cursor write. */
export const CHANGE_BATCH = 100;
/** Batches one turn of a base takes before other bases get theirs; the rest waits for its next turn. */
const ROUNDS = 10;
/** Bases delivered at the same time. */
const CONCURRENCY = 4;
/** A failed delivery is tried again after this long, as long as the process runs. */
const RETRY_MS = 30_000;
const SWEEP_PAGE = 500;

/**
 * Live update of open screens of a base, after its commit; never fails the change it reports. A failed update is
 * dropped without a log line per write: NATS being away also drops the screens' connections, and their reconnect
 * reads a snapshot that covers it.
 */
export const announce = (baseId: string, event: GridsV2LiveEvent) => {
  gridsLive.publishTransient({ key: gridsLiveKey.v2Base(baseId), data: event }).catch(() => undefined);
  notifyChanges(baseId);
};

type Change = { id: number; table_name: string; row_id: number; op: "insert" | "update" | "delete"; revision: number | null };

/** Publishes the next batch of a base's changes and moves its cursor; answers how many it published. */
export async function deliverChanges(baseId: string): Promise<number> {
  const store = await baseStore(baseId);
  const rows = (await store.query(
    `SELECT id, table_name, row_id, op, json_extract(after, '$.revision') AS revision FROM grids_audit
     WHERE id > coalesce((SELECT CAST(value AS INTEGER) FROM grids_meta WHERE key = 'events_sent'), 0)
     ORDER BY id LIMIT ?`,
    [CHANGE_BATCH],
  )) as Change[];
  if (rows.length === 0) return 0;
  await sql.begin(async (tx) => {
    for (const row of rows) {
      const at = { subject: baseId, place: baseId };
      if (row.op === "delete")
        await publisher.publish(tx, "v2_record.deleted", { ...at, data: { table: row.table_name, record: row.row_id, change: row.id } });
      else
        await publisher.publish(tx, "v2_record.saved", {
          ...at,
          data: { table: row.table_name, record: row.row_id, revision: row.revision ?? 0, created: row.op === "insert", change: row.id },
        });
    }
  });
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

/** Every base, a page at a time: what a stopped process left undelivered goes out now. */
async function sweep() {
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const page = await sql<{ id: string }[]>`
      SELECT id::text AS id FROM grids.v2_bases WHERE id > ${after}::uuid ORDER BY id LIMIT ${SWEEP_PAGE}`;
    for (const row of page) pending.add(row.id);
    pump();
    if (page.length < SWEEP_PAGE || !started) return;
    after = page.at(-1)!.id;
  }
}

export const startV2Changes = async (): Promise<void> => {
  if (started) return;
  started = true;
  void sweep().catch((error) => {
    log.warn("Grids v2 change sweep failed", { error: error instanceof Error ? error.message : String(error) });
  });
  // runtime-timer: pump() starts nothing while backgroundWork.paused(); failed bases wait in `failed` meanwhile.
  timer = setInterval(() => {
    for (const baseId of failed) pending.add(baseId);
    failed.clear();
    pump();
  }, RETRY_MS);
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
