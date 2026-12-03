import { type LiveSubscription, liveConnection } from "@k2b/cloud/browser/live";
import { createSignal, onCleanup, onMount } from "solid-js";
import { GridsV2LiveEventSchema } from "../../../live-events";
import { GRIDS_V2_BASE } from "../paths";

/**
 * The page's cursor is captured before its SSR reads, so a restore during hydration is replayed too. `records`: the
 * table whose saved and deleted records make the page read again.
 */
export type BaseLive = { cursor: string; schemaChanges?: boolean; records?: string; refresh: (signal: AbortSignal) => Promise<void> };

/** One subscription per mounted base screen; the live client serializes refetches and acknowledges after them. */
export function followBase(id: () => string, live: () => BaseLive | undefined) {
  const [failed, setFailed] = createSignal(false);
  let retry = () => {};
  onMount(() => {
    const options = live();
    if (!options) return;
    const controller = new AbortController();
    let subscription: LiveSubscription | undefined;
    const refresh = async () => {
      await options.refresh(controller.signal);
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
            if (
              events.some(
                ({ data }) =>
                  data.type === "v2.base.restored" ||
                  (options.schemaChanges && data.type === "v2.schema.changed") ||
                  (options.records !== undefined && "table" in data && data.table === options.records),
              )
            )
              await refresh();
          },
          resync: refresh,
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
