import { query } from "@k2b/stdlib/solid";
import { Button, Dialog, Failed, Row, Text, useLocale, VirtualList } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import type { V2RecordChange, V2RecordChanges } from "../../../v2/record-views";
import { dateText, type ViewTable } from "../record-values";
import { recordsApi } from "../records-api";
import { recordsMessages } from "../records-messages";
import { historyDeed } from "./history-words";

/** How many writes one page of the history brings. */
const PAGE = 50;

type HistoryProps = { base: string; table: ViewTable; record: number; timeZone: string };

/**
 * A record's whole history, newest first ("Alle N" beside its latest writes): who wrote, what changed and when. A
 * history has no end the page knows of, so it is a virtual list that loads the next page as it scrolls (the summaries
 * of `GET …/:record/changes`, by the cursor `before`) and draws only the rows in sight; a page that fails stands at the
 * list's end with the way to try again. The pages hold summaries only, never a record's stored values, and they live
 * only while the dialog is open: each opening starts again from the newest write.
 */
export default function HistoryDialog(props: HistoryProps & { count: number; open: boolean; onOpenChange: (open: boolean) => void }) {
  const locale = useLocale();
  const t = () => recordsMessages.resolve([locale()]).t;
  return (
    <Dialog
      title={t().history}
      meta={t().allHistory({ count: props.count })}
      wide
      open={props.open}
      onOpenChange={(open) => props.onOpenChange(open)}
      foot={<Button onClick={() => props.onOpenChange(false)}>{t().close}</Button>}
    >
      {/* the list and its pages exist only while the dialog is open: closing it lets them go */}
      <Show when={props.open}>
        <HistoryList base={props.base} table={props.table} record={props.record} timeZone={props.timeZone} />
      </Show>
    </Dialog>
  );
}

function HistoryList(props: HistoryProps) {
  const locale = useLocale();
  const t = () => recordsMessages.resolve([locale()]).t;
  const source = () => `${props.table.id}:${props.record}`;
  const list = query.createInfinite<string, V2RecordChanges, number>({
    source,
    initial: { source: source(), pages: [] },
    loadPage: (_source, { cursor, abortSignal }) =>
      recordsApi.changes(props.base, props.table.id, String(props.record), {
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
  const nameOf = (entry: V2RecordChange) => {
    for (const page of list.pages()) if (page.people[entry.by]) return page.people[entry.by]!.name;
    return entry.by;
  };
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
        row={(entry) => {
          // as the history beside the record: the person in strong words, what they did, and when below
          const deed = () => historyDeed(t(), locale(), props.table, entry());
          const when = () => dateText(entry().at, locale(), true, props.timeZone);
          return (
            <Row
              avatar={{ name: nameOf(entry()) }}
              lines={
                phone()
                  ? [<Text weight="strong">{nameOf(entry())}</Text>, deed(), when()]
                  : [
                      <>
                        <Text weight="strong">{nameOf(entry())}</Text> {deed()}
                      </>,
                      when(),
                    ]
              }
            />
          );
        }}
      />
    </Show>
  );
}
