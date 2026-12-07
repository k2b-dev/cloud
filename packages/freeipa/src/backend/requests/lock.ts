import { createSql } from "@k2b/cloud";
import type { SQL } from "bun";

/**
 * One database session holds the locks this process takes: of the requests it approves or declines, and of the own
 * accounts it changes. It is its own connection,
 * outside the shared pool, so a held lock never waits for a pooled connection. It opens with the first lock and
 * closes with the last one.
 */
let session: { db: SQL; users: number } | null = null;
/** The locks this process holds: one session takes an advisory lock again without waiting, so the process checks itself. */
const working = new Set<string>();

/** Whether the work still holds its lock: the session that took it is still the connection's session. */
export type Held = () => Promise<boolean>;

/**
 * Runs `work` while this process holds the lock named `key`, or answers `busy` while another holds it. The lock lasts
 * as long as the database session: when the process stops, the database ends the session and the lock with it, so
 * later work can start. It never ends on a timer while the holder still works.
 */
export const withLock = async <T>(key: string, busy: T, work: (held: Held) => Promise<T>): Promise<T> => {
  if (working.has(key)) return busy;
  working.add(key);
  session ??= { db: createSql({ max: 1 }), users: 0 };
  const current = session;
  current.users += 1;
  try {
    const [taken] = await current.db<{ held: boolean; pid: number }[]>`
      SELECT pg_try_advisory_lock(hashtextextended(${key}, 0)) AS held, pg_backend_pid() AS pid`;
    if (!taken?.held) return busy;
    // A connection that broke and came back is a new session without the lock.
    const held: Held = async () => {
      try {
        const [same] = await current.db<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        return same?.pid === taken.pid;
      } catch {
        return false;
      }
    };
    try {
      return await work(held);
    } finally {
      if (await held()) await current.db`SELECT pg_advisory_unlock(hashtextextended(${key}, 0))`;
    }
  } finally {
    working.delete(key);
    current.users -= 1;
    if (current.users === 0) {
      if (session === current) session = null;
      await current.db.close();
    }
  }
};

/** The request's lock: every spelling of its UUID names the same row. */
export const withRequestLock = <T>(id: string, busy: T, work: (held: Held) => Promise<T>): Promise<T> =>
  withLock(`freeipa.account_request:${id.toLowerCase()}`, busy, work);
