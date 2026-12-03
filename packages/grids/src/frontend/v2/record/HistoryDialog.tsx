import { query } from "@k2b/stdlib/solid";
import { Button, Dialog, Failed, Row, Text, useLocale, VirtualList } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import type { RecordHistory, RecordHistoryEntry } from "../../../v2/records";
import { dateText, type ViewTable } from "../record-values";
import { recordsApi } from "../records-api";
import { recordsMessages } from "../records-messages";
import { changedColumns, historyDeed } from "./history-words";

/** How many writes one page of the history brings. */
const PAGE = 50;

/**
 * A record's whole history, newest first ("Alle N" beside its latest writes): who wrote, what changed and when. A
 * history has no end the page knows of, so it is a virtual list that loads the next page as it scrolls (the history's
 * cursor, `order=newest` and `before`) and draws only the rows in sight; a page that fails stands at the list's end
 * with the way to try again. Each opening starts again from the newest write.
 */
export default function HistoryDialog(props: {
  base: string;
  table: ViewTable;
  record: number;
  count: number;
  timeZone: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const locale = useLocale();
  const t = () => recordsMessages.resolve([locale()]).t;
  // each opening is a list of its own, from the newest write
  const [opening, setOpening] = createSignal(0);
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (open) setOpening((n) => n + 1);
      },
    ),
  );
  const source = () => `${props.table.id}:${props.record}:${opening()}`;
  const list = query.createInfinite<string, RecordHistory, number>({
    source,
    initial: { source: source(), pages: [] },
    enabled: () => props.open,
    loadPage: (_source, { cursor, abortSignal }) =>
      recordsApi.history(props.base, props.table.id, String(props.record), {
        limit: PAGE,
        ...(cursor === undefined ? {} : { before: cursor }),
        signal: abortSignal,
      }),
    getNextCursor: (page) => page.next,
  });
  // a write that moved to a later page while the list loaded shows once
  const entries = createMemo(() => {
    const seen = new Set<number>();
    return list
      .pages()
      .flatMap((page) => page.entries)
      .filter((entry) => !seen.has(entry.id) && seen.add(entry.id));
  });
  const what = (entry: RecordHistoryEntry) =>
    historyDeed(t(), locale(), props.table, { op: entry.op, changed: changedColumns(entry.before, entry.after) });
  // on the phone (v2 lays out the phone below 768 px) the deed takes a line of its own, so it is not cut: a virtual
  // list's rows have one height per list, so the row has three lines there instead of two
  const phoneQuery = "not all and (min-width: 768px)";
  const [phone, setPhone] = createSignal(!isServer && matchMedia(phoneQuery).matches);
  onMount(() => {
    const media = matchMedia(phoneQuery);
    const update = () => setPhone(media.matches);
    media.addEventListener("change", update);
    onCleanup(() => media.removeEventListener("change", update));
  });
  return (
    <Dialog
      title={t().history}
      meta={t().allHistory({ count: props.count })}
      wide
      open={props.open}
      onOpenChange={(open) => props.onOpenChange(open)}
      foot={<Button onClick={() => props.onOpenChange(false)}>{t().close}</Button>}
    >
      <Show
        when={!(list.pages().length === 0 && list.error())}
        fallback={<Failed text={t().historyFailed} onRetry={() => void list.refresh()} />}
      >
        <VirtualList
          label={t().history}
          items={entries()}
          rowKey={(entry) => String(entry.id)}
          restoreKey={`grids-history:${source()}`}
          lines={phone() ? 3 : 2}
          paging={list}
          row={(entry) => (
            // as the history beside the record: the person in strong words, what they did, and when below
            <Row
              avatar={{ name: entry().by.name }}
              lines={
                phone()
                  ? [<Text weight="strong">{entry().by.name}</Text>, what(entry()), dateText(entry().at, locale(), true, props.timeZone)]
                  : [
                      <>
                        <Text weight="strong">{entry().by.name}</Text> {what(entry())}
                      </>,
                      dateText(entry().at, locale(), true, props.timeZone),
                    ]
              }
            />
          )}
        />
      </Show>
    </Dialog>
  );
}
