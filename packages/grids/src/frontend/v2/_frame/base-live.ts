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
    const start = () => {
      if (controller.signal.aborted) return;
      subscription?.close();
      subscription = liveConnection("/api/grids/live").subscribe(
        "v2",
        { base: id() },
        {
          cursor: options.cursor,
          parse: (data) => GridsV2LiveEventSchema.parse(data),
          apply: async (events) => {
            const reason = refreshReason(
              events.map(({ data }) => data),
              options,
            );
            if (reason) await refresh(reason);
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
