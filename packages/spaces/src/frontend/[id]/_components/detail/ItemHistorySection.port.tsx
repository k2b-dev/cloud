import { type DateContext, dates } from "@k2b/stdlib";
import { query } from "@k2b/stdlib/solid";
import { Button, Failed, Loading, Notice } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import { shouldInvalidateSpacesDetail, subscribeToSpacesDataInvalidation } from "../workspace/workspace-events";

/** The newest entries first; older ones wait behind one click, one bounded page at a time. */
const PAGE_SIZE = 20;
const COLLAPSED = 4;

type Props = {
  spaceId: string;
  itemId: string;
  dateConfig?: DateContext;
};

type Row = {
  id: string;
  at: string;
  icon: string;
  sentence: string;
  origin?: { name: string; href: string | null; runHref: string | null };
};
type Page = { rows: Row[]; nextCursor: string | null };

/** What happened to this item, and who or what did it. Mount it once per item, so no other item's rows show here. */
export default function ItemHistorySection(props: Props) {
  const t = useSpaceMessages();
  const [expanded, setExpanded] = createSignal(false);
  /** The history loads only when someone asks for it, so the open item shows without waiting. */
  const [shown, setShown] = createSignal(false);
  const history = query.createInfinite<string, Page, string>({
    source: () => `${props.spaceId}/${props.itemId}`,
    enabled: shown,
    loadPage: async (_source, { cursor, abortSignal }) => {
      const response = await apiClient[":id"].items[":itemId"].activity.$get(
        { param: { id: props.spaceId, itemId: props.itemId }, query: { limit: String(PAGE_SIZE), ...(cursor ? { cursor } : {}) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readResponseError(response, t.historyFailed));
      const page = await response.json();
      return { rows: page.data.map((entry) => entry.row), nextCursor: page.nextCursor };
    },
    getNextCursor: (page) => page.nextCursor,
    subscribe: ({ invalidate }) =>
      subscribeToSpacesDataInvalidation(["detail"], async ({ itemId }) => {
        // A history nobody opened has nothing to refresh.
        if (shown() && shouldInvalidateSpacesDetail(props.itemId, itemId)) await invalidate();
      }),
  });
  const rows = () => history.pages().flatMap((page) => page.rows);
  const readFailed = createMemo<boolean>(
    (failed) => Boolean(history.error()) || ((history.refreshing() || history.loadingMore()) && failed),
    false,
  );
  const failedPage = createMemo<boolean>((page) => history.loadingMore() || (Boolean(history.error()) && page), false);
  const retry = () => (failedPage() ? history.loadMore() : history.refresh());
  const visible = () => (expanded() ? rows() : rows().slice(0, COLLAPSED));
  const more = () => (!expanded() ? rows().length > COLLAPSED || history.hasMore() : history.hasMore());
  const showOlder = () => {
    if (expanded() || rows().length <= COLLAPSED) void history.loadMore();
    setExpanded(true);
  };

  // Ported from the approved mockup v6 (frame "task", styles in item.port.css): the section shows its history on request;
  // each entry its symbol, its sentence and its time, and the way to older ones is its own link under them.
  return (
    <section class="it-sec" data-port="" aria-label={t.history}>
      <h3 class="it-sh">
        {t.history}
        <Show when={!shown()}>
          <span class="it-sh-act">
            <Button variant="text" icon="history" onClick={() => setShown(true)}>
              {t.historyShow}
            </Button>
          </span>
        </Show>
      </h3>
      <Show when={shown()}>
        <Show when={history.pages().length || !history.loading()} fallback={<Loading rows={2} lines={2} />}>
          <For each={visible()}>
            {(row) => (
              <div class="it-drow it-hist">
                <i class={`${row.icon} it-lead`} aria-hidden="true" />
                <span class="it-hs">
                  <Show when={row.origin?.href} fallback={row.sentence}>
                    {(href) => (
                      <a class="it-nm" href={href()}>
                        {row.sentence}
                      </a>
                    )}
                  </Show>
                  <small>{dates.formatDateTime(row.at, props.dateConfig)}</small>
                </span>
                <Show when={row.origin?.runHref}>
                  {(runHref) => (
                    <span class="it-end">
                      <Button variant="text" href={runHref()}>
                        {t.historyOpenRun}
                      </Button>
                    </span>
                  )}
                </Show>
              </div>
            )}
          </For>
          <Show when={history.pages().length > 0 && readFailed()}>
            <div style={{ "margin-inline": "calc(-1 * var(--k2-edge))" }}>
              <Notice inset tone="bad" actions={[{ label: t.retry, icon: "refresh", onClick: () => void retry() }]}>
                {t.historyFailed}
              </Notice>
            </div>
          </Show>
          <Show when={history.loadingMore()}>
            <Loading rows={Math.max(1, history.pages().at(-1)?.rows.length ?? 1)} lines={2} />
          </Show>
          <Show when={history.pages().length === 0 && !history.loading() && history.error()}>
            <Failed text={t.historyFailed} onRetry={() => void history.refresh()} />
          </Show>
          <Show when={(history.pages().length || !history.loading()) && more()}>
            <button type="button" class="it-more" disabled={history.loadingMore() || history.refreshing()} onClick={showOlder}>
              {t.historyOlder}
            </button>
          </Show>
        </Show>
      </Show>
    </section>
  );
}
