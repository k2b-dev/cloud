import { type DateContext, dates } from "@k2b/stdlib";
import { query } from "@k2b/stdlib/solid";
import { Button, Digest, Failed, Loading, Notice, Text, useLocale } from "@k2b/ui/v2";
import { createMemo, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import { shouldInvalidateSpacesDetail, subscribeToSpacesDataInvalidation } from "../workspace/workspace-events";
import { FIRST_HISTORY_ROWS, type SpaceItemHistoryPage } from "../workspace/workspace-types";

/** Older entries come behind one click, one bounded page at a time. */
const PAGE_SIZE = 20;

type Props = {
  spaceId: string;
  itemId: string;
  /** The newest entries, which came with the item. */
  first: SpaceItemHistoryPage;
  /** The time "today" and "yesterday" are read against. */
  now: number;
  dateConfig?: DateContext;
};

/** One change as a sentence, with whoever did it in bold: "**Mara** moved the event to Monday." */
const Sentence = (props: { text: string; by: string }) => {
  const at = () => props.text.indexOf(props.by);
  return (
    <Show when={props.by && at() >= 0} fallback={`${props.text}.`}>
      {props.text.slice(0, at())}
      <Text weight="strong">{props.by}</Text>
      {`${props.text.slice(at() + props.by.length)}.`}
    </Show>
  );
};

/** What happened to this item, and who or what did it. Mount it once per item, so no other item's rows show here. */
export default function ItemHistorySection(props: Props) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const source = () => `${props.spaceId}/${props.itemId}`;
  const history = query.createInfinite<string, SpaceItemHistoryPage, string>({
    source,
    initial: { source: source(), pages: [props.first] },
    loadPage: async (_source, { cursor, abortSignal }) => {
      const response = await apiClient[":id"].items[":itemId"].activity.$get(
        {
          param: { id: props.spaceId, itemId: props.itemId },
          query: { limit: String(cursor ? PAGE_SIZE : FIRST_HISTORY_ROWS), ...(cursor ? { cursor } : {}) },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readResponseError(response, t.historyFailed));
      const page = await response.json();
      return { rows: page.data.map(({ row }) => row), nextCursor: page.nextCursor };
    },
    getNextCursor: (page) => page.nextCursor,
    subscribe: ({ invalidate }) =>
      subscribeToSpacesDataInvalidation(["detail"], async ({ itemId }) => {
        if (shouldInvalidateSpacesDetail(props.itemId, itemId)) await invalidate();
      }),
  });
  const rows = () => history.pages().flatMap((page) => page.rows);
  const readFailed = createMemo<boolean>(
    (failed) => Boolean(history.error()) || ((history.refreshing() || history.loadingMore()) && failed),
    false,
  );
  const failedPage = createMemo<boolean>((page) => history.loadingMore() || (Boolean(history.error()) && page), false);
  /** "Today, 15:54" and "Yesterday, 09:42" by the calendar days of the time zone; an older entry names its date. */
  const when = (at: string) => {
    const key = (value: Date) => Date.parse(`${dates.formatDateKey(value, props.dateConfig)}T00:00:00Z`);
    const days = Math.round((key(new Date(at)) - key(new Date(props.now))) / 86_400_000);
    if (days > 0 || days < -1) return dates.formatDateTime(at, props.dateConfig);
    const day = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" }).format(days, "day");
    return `${day.charAt(0).toLocaleUpperCase(locale())}${day.slice(1)}, ${dates.formatTime(at, props.dateConfig)}`;
  };
  const retry = () => (failedPage() ? history.loadMore() : history.refresh());

  return (
    <section class="it-sec" data-port="" aria-label={t.history}>
      <h3 class="it-sh">{t.history}</h3>
      <Show when={history.pages().length || !history.loading()} fallback={<Loading rows={2} lines={2} lead="timeline" />}>
        <Digest
          label={t.history}
          timeline
          activity={rows().map((row) => ({
            id: row.id,
            icon: row.origin ? "code" : row.icon.replace(/^ti ti-/, ""),
            text: <Sentence text={row.sentence} by={row.by} />,
            detail: row.details.length ? () => <For each={row.details}>{(line) => <div class="it-was">{line}</div>}</For> : undefined,
            at: row.at,
            time: when(row.at),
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
          <Failed quiet text={t.historyFailed} onRetry={() => void history.refresh()} />
        </Show>
        <Show when={history.pages().length > 0 && history.hasMore()}>
          <div class="it-older">
            <Button variant="text" disabled={history.loadingMore() || history.refreshing()} onClick={() => void history.loadMore()}>
              {t.historyOlder}
            </Button>
          </div>
        </Show>
      </Show>
    </section>
  );
}
