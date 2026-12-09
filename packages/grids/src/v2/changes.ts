import { sql } from "@k2b/cloud";
import { backgroundWork, logger, stopRuntimeJobs, withoutRequestSql } from "@k2b/cloud/services";
import { baseStore } from "./bases";
import { acknowledgeChanges, CHANGE_BATCH, CHANGE_ROUNDS, publishStoreChanges, wakeChanges } from "./change-delivery";

export { CHANGE_BATCH, changeEventId } from "./change-delivery";

/**
 * What a committed change of a Grids v2 base tells others. A record write commits in the base (rsql), not in
 * Postgres, so nothing can join its transaction there. The base's own audit log, which the write's triggers fill in
 * its transaction, is the outbox: a delivery reads the changes after the base's cursor and publishes, in ONE Postgres
 * transaction, the live update of open screens and the app event of each change; then it moves the cursor.
 *
 * - Live updates go through the platform's live outbox in commit order, so a grant taken back before them (an access
 *   event in its own transaction) reaches open screens first. Delivering them to sockets costs no SQL.
 * - Each change has an event ID derived from the generation object, its audit id and time: a delivery cut off between publishing
 *   and moving the cursor publishes the same events again, and the platform keeps only the first.
 * - It runs after every write, again for a base whose delivery failed, and over every base in bounded pages: a
 *   process that stopped, or a sweep that failed, is caught up by the next pages.
 */

const log = logger("grids:v2-changes");

/** Bases delivered at the same time. */
const CONCURRENCY = 4;
/** How often failed bases are tried again and the next page of the sweep is read. */
const TICK_MS = 30_000;
/** Contention retries are separate from transport failures: a restore or another replica may release the base soon. */
const LOCK_BACKOFF_MS = 100;
const SWEEP_PAGE = 500;

/** Delivery and restore serialize on the directory row: a stalled old delivery finishes before the switch. */
export const deliverChanges = async (baseId: string): Promise<number> => {
  const published = await sql
    .begin(async (tx) => {
      // Wait out ordinary short holders, but never occupy a connection throughout a restore's backup copy.
      await tx`SET LOCAL lock_timeout = '200ms'`.simple();
      const store = await baseStore(baseId, tx);
      if (!store) return null;
      return { store, batch: await publishStoreChanges(tx, baseId, store) };
    })
    .catch((error: unknown) => {
      if (error && typeof error === "object" && "errno" in error && error.errno === "55P03") {
        retryContention(baseId);
        return null;
      }
      throw error;
    });
  if (!published) return 0;
  const { store, batch } = published;
  if (batch.count) wakeChanges();
  await acknowledgeChanges(store, batch);
  return batch.count;
};

let started = false;
/** Bases with changes to deliver, each once; bounded by the number of bases. */
const pending = new Set<string>();
/** Bases whose delivery failed, tried again after `TICK_MS`. */
const failed = new Set<string>();
/** At most one short retry per contended base; shutdown cancels every owned timeout. */
const retrying = new Map<string, ReturnType<typeof setTimeout>>();
const active = new Map<string, Promise<void>>();
let timer: ReturnType<typeof setInterval> | null = null;

const retryContention = (baseId: string) => {
  if (!started || retrying.has(baseId)) return;
  pending.add(baseId);
  // runtime-timer: pump() respects maintenance pause; stopV2Changes() clears these timeouts before draining jobs.
  retrying.set(
    baseId,
    setTimeout(() => {
      retrying.delete(baseId);
      pump();
    }, LOCK_BACKOFF_MS),
  );
};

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
    if (active.has(baseId) || retrying.has(baseId)) continue;
    pending.delete(baseId);
    const turn = withoutRequestSql(async () => {
      for (let round = 0; round < CHANGE_ROUNDS; round++) if ((await deliverChanges(baseId)) < CHANGE_BATCH) return;
      // A long backlog: the base goes to the back of the line.
      pending.add(baseId);
    })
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
  sql<
    { id: string }[]
  >`SELECT id::text AS id FROM grids.v2_bases WHERE deleted_at IS NULL AND id > ${after}::uuid ORDER BY id LIMIT ${SWEEP_PAGE}`;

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
        for (const timeout of retrying.values()) clearTimeout(timeout);
        retrying.clear();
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
