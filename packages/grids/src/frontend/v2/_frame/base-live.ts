import { type LiveSubscription, liveConnection } from "@k2b/cloud/browser/live";
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { GridsV2LiveEventSchema } from "../../../live-events";
import { GRIDS_V2_BASE } from "../paths";

/**
 * The page's cursor is captured before its SSR reads, so a restore during hydration is replayed too. `records`: the
 * table whose saved and deleted records make the page read again.
 */
export type BaseLive = { cursor: string; schemaChanges?: boolean; records?: string; refresh: (signal: AbortSignal) => Promise<void> };

/**
 * One subscription per mounted base screen while `live` names one; the live client serializes refetches and
 * acknowledges after them. It starts once `live` is there (a new record follows the base once it is stored) and
 * starts again when its cursor, table or kind of change differs; the screen's state stays.
 */
export function followBase(id: () => string, live: () => BaseLive | undefined) {
  const [failed, setFailed] = createSignal(false);
  let retry = () => {};
  // read in this scope, not after an await in a live message: a page that writes `live` as a condition makes a memo
  // per read
  const current = createMemo(live);
  // what makes the subscription another one, compared as text: a screen that sets new objects with the same base,
  // cursor and kind (its data after a refresh) keeps its subscription; the options' functions are read when they run
  const key = createMemo(() => {
    const options = current();
    return options ? `${id()}|${options.cursor}|${options.records ?? ""}|${options.schemaChanges ? 1 : 0}` : undefined;
  });
  createEffect(
    on(key, (subscribed) => {
      const options = current();
      if (!subscribed || !options) return;
      const controller = new AbortController();
      let subscription: LiveSubscription | undefined;
      const refresh = async () => {
        await (current() ?? options).refresh(controller.signal);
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
    }),
  );
  return { failed, retry: () => retry() };
}
