import { type DateContext, dates } from "@k2b/stdlib";
import { query } from "@k2b/stdlib/solid";
import { Button, Digest, Disclosure, Failed, Loading, Notice } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { readResponseError } from "../../../lib/response";
import { avatarOf } from "../../../overview-rows";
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
  summary: string;
  by: string;
  count: number;
  /** What the summary leaves out, a line each; a row without it does not open. */
  details: string[];
  person?: { name: string; image?: string };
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
      return {
        rows: page.data.map(({ row, actor }) => ({
          ...row,
          person: !row.origin && actor.kind === "user" ? { name: actor.displayName, image: avatarOf(actor) } : undefined,
        })),
        nextCursor: page.nextCursor,
      };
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

  return (
    <section class="it-sec it-fold" data-port="" aria-label={t.history}>
      <Disclosure title={t.history} inline open={shown()} onOpenChange={setShown}>
        <Show when={history.pages().length || !history.loading()} fallback={<Loading rows={2} lines={2} lead="timeline" />}>
          <Digest
            label={t.history}
            timeline
            activity={visible().map((row) => ({
              id: row.id,
              icon: row.origin ? "code" : row.icon.replace(/^ti ti-/, ""),
              person: row.person,
              actor: row.by,
              text: row.summary,
              detail: row.details.length ? () => <For each={row.details}>{(line) => <div class="it-was">{line}</div>}</For> : undefined,
              tag: row.count > 1 ? `×${row.count}` : undefined,
              at: row.at,
              time: dates.formatDateTime(row.at, props.dateConfig),
              href: row.origin?.href ?? undefined,
              end: row.origin?.runHref ? (
                <Button variant="text" href={row.origin.runHref}>
                  {t.historyOpenRun}
                </Button>
              ) : undefined,
            }))}
          />
          <Show when={history.pages().length > 0 && readFailed()}>
            <Notice tone="bad" actions={[{ label: t.retry, icon: "refresh", onClick: () => void retry() }]}>
              {t.historyFailed}
            </Notice>
          </Show>
          <Show when={history.loadingMore()}>
            <Loading rows={Math.max(1, history.pages().at(-1)?.rows.length ?? 1)} lines={2} lead="timeline" />
          </Show>
          <Show when={history.pages().length === 0 && !history.loading() && history.error()}>
            <Failed text={t.historyFailed} onRetry={() => void history.refresh()} />
          </Show>
          <Show when={(history.pages().length || !history.loading()) && more()}>
            <Button variant="text" disabled={history.loadingMore() || history.refreshing()} onClick={showOlder}>
              {t.historyOlder}
            </Button>
          </Show>
        </Show>
      </Disclosure>
    </section>
  );
}
