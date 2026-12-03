import { type LiveSubscription, liveConnection } from "@k2b/cloud/browser/live";
import { createSignal, onCleanup, onMount } from "solid-js";
import { type GridsV2LiveEvent, GridsV2LiveEventSchema } from "../../../live-events";
import { GRIDS_V2_BASE } from "../paths";

/** Why a base screen reads again: the base was restored, its schema changed, or records of its table changed. */
export type LiveReason = "restore" | "schema" | "records";

/**
 * The page's cursor is captured before its SSR reads, so a restore during hydration is replayed too. `schemaChanges`
 * follows changes of the fields; `records` follows saved and deleted records of that table (a view of it).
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
  if (events.some((event) => event.type === "v2.base.restored")) return "restore";
  if (options.schemaChanges && events.some((event) => event.type === "v2.schema.changed")) return "schema";
  if (
    options.records !== undefined &&
    events.some((event) => (event.type === "v2.record.saved" || event.type === "v2.record.deleted") && event.table === options.records)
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
 * arrives first. A failed read reaches the caller, and covers nothing.
 */
export function recordsGate(read: () => Promise<void>, gather: () => Promise<void>) {
  let received = 0;
  let covered = 0;
  return {
    receive: () => ++received,
    apply: async (last: number) => {
      if (last <= covered) return;
      await gather();
      const from = received;
      await read();
      covered = Math.max(covered, from);
    },
  };
}

/** One subscription per mounted base screen; the live client serializes refetches and acknowledges after them. */
export function followBase(id: () => string, live: () => BaseLive | undefined) {
  const [failed, setFailed] = createSignal(false);
  let retry = () => {};
  onMount(() => {
    const options = live();
    if (!options) return;
    const controller = new AbortController();
    let subscription: LiveSubscription | undefined;
    const refresh = async (reason?: LiveReason) => {
      await options.refresh(controller.signal, reason);
      if (!controller.signal.aborted) setFailed(false);
    };
    // record changes of a burst share one read (the live client hands them over in batches of 100, one after another)
    const records = recordsGate(
      () => refresh("records"),
      () => new Promise((resolve) => setTimeout(resolve, GATHER_MS)),
    );
    const start = () => {
      if (controller.signal.aborted) return;
      subscription?.close();
      subscription = liveConnection("/api/grids/live").subscribe(
        "v2",
        { base: id() },
        {
          cursor: options.cursor,
          parse: (data) => ({ event: GridsV2LiveEventSchema.parse(data), seq: records.receive() }),
          apply: async (events) => {
            const reason = refreshReason(
              events.map(({ data }) => data.event),
              options,
            );
            if (reason === "records") await records.apply(Math.max(...events.map(({ data }) => data.seq)));
            else if (reason) await refresh(reason);
          },
          resync: () => refresh("restore"),
          revoked: () => location.assign(GRIDS_V2_BASE),
          unavailable: () => setFailed(true),
        },
      );
    };
    retry = () => {
      subscription?.close();
      void refresh()
        .then(start)
        .catch(() => {
          if (!controller.signal.aborted) setFailed(true);
        });
    };
    start();
    onCleanup(() => {
      controller.abort();
      subscription?.close();
    });
  });
  return { failed, retry: () => retry() };
}
