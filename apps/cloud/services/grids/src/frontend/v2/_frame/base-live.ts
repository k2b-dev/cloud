import { live as liveChannel } from "@k2b/cloud/browser/live";
import { documentNavigate } from "@k2b/ssr/nav";
import { createMemo } from "solid-js";
import { type GridsV2LiveEvent, GridsV2LiveEventSchema } from "../../../live-events";
import { GRIDS_BASE } from "../paths";

/** Why a base screen reads again: the base was restored, its schema changed, or records of its table changed. */
export type LiveReason = "restore" | "schema" | "records";

/**
 * The page's cursor is captured before its SSR reads, so a restore during hydration is replayed too. `records`: the
 * table whose saved and deleted records make the page read again. `refresh` learns why; a page that reads the same way
 * for every reason may ignore it.
 */
export type BaseLive = {
  cursor: string;
  schemaChanges?: boolean;
  records?: string;
  refresh: (signal: AbortSignal, reason?: LiveReason) => Promise<void>;
};

/** What a batch of the base's events asks of a screen: the strongest reason among them, or nothing. */
export const refreshReason = (
  events: readonly GridsV2LiveEvent[],
  options: Pick<BaseLive, "schemaChanges" | "records">,
): LiveReason | undefined => {
  if (events.some((event) => event.type === "base.restored")) return "restore";
  if (options.schemaChanges && events.some((event) => event.type === "schema.changed")) return "schema";
  if (
    options.records !== undefined &&
    events.some((event) => (event.type === "record.saved" || event.type === "record.deleted") && event.table === options.records)
  )
    return "records";
  return undefined;
};

/** How long a burst of record changes may gather before a screen reads again: one read for the burst. */
export const GATHER_MS = 150;

/**
 * Reads again for record changes, at most once per burst. Each event is numbered when it arrives (`receive`); a read
 * that starts after an event arrived shows its change, so a later batch of the burst whose events all arrived before a
 * successful read began needs no read of its own. Before reading, the gate waits (`gather`) so the rest of a burst
 * arrives first. A failed read reaches the caller, and covers nothing. `signal` belongs to the subscription that applies.
 */
export function recordsGate(read: (signal: AbortSignal) => Promise<void>, gather: () => Promise<void>) {
  let received = 0;
  let covered = 0;
  return {
    receive: () => ++received,
    apply: async (last: number, signal: AbortSignal) => {
      if (last <= covered) return;
      await gather();
      // the screen left while the burst gathered: nothing reads for it
      if (signal.aborted) return;
      const from = received;
      await read(signal);
      covered = Math.max(covered, from);
    },
  };
}

/**
 * One subscription per mounted base screen while `live` names one; the live client serializes refetches and
 * acknowledges after them. It starts once `live` is there (a new record follows the base once it is stored) and
 * starts again from the new cursor when the base or its cursor differs; the screen's state stays. The table and kind
 * of change are read when events arrive. Record changes of a burst share one read (`recordsGate`): the live client
 * hands them over in batches of 100, one after another. A retry resumes after the last applied batch.
 */
export function followBase(id: () => string, live: () => BaseLive | undefined) {
  // read in this scope, not after an await in a live message: a page that writes `live` as a condition makes a memo
  // per read
  const current = createMemo(live);
  const refresh = async (signal: AbortSignal, reason?: LiveReason) => {
    await current()?.refresh(signal, reason);
  };
  const records = recordsGate(
    (signal) => refresh(signal, "records"),
    () => new Promise((resolve) => setTimeout(resolve, GATHER_MS)),
  );
  const updates = liveChannel.create({
    url: "/api/grids/live",
    channel: "base",
    scope: () => ({ base: id() }),
    cursor: () => current()?.cursor ?? null,
    enabled: () => current() !== undefined,
    parse: (data) => ({ event: GridsV2LiveEventSchema.parse(data), seq: records.receive() }),
    apply: async (events, signal) => {
      const reason = refreshReason(
        events.map(({ data }) => data.event),
        current() ?? {},
      );
      if (reason === "records") await records.apply(Math.max(...events.map(({ data }) => data.seq)), signal);
      else if (reason) await refresh(signal, reason);
    },
    resync: (signal) => refresh(signal, "restore"),
    revoked: () => documentNavigate(GRIDS_BASE),
  });
  return { failed: () => updates.status() === "failed", retry: updates.retry };
}
