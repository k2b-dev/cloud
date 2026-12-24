import { query } from "@k2b/stdlib/solid";
import { Button, Dialog, Digest, Failed, Loading, useLocale, VirtualList } from "@k2b/ui/v2";
import { createMemo, Show } from "solid-js";
import type { V2RecordChanges } from "../../../v2/record-views";
import type { ViewTable } from "../record-values";
import { recordsApi } from "../records-api";
import { recordsMessages } from "../records-messages";
import { recordActivity } from "./history-words";

/** How many writes one page of the history brings. */
const PAGE = 50;

type HistoryProps = { base: string; table: ViewTable; record: number; timeZone: string; count: number };

/**
 * A record's whole history, newest first ("Alle N" beside its latest writes): who wrote, what changed and when. A
 * history has no end the page knows of, so it is a virtual list that loads the next page as it scrolls (the summaries
 * of `GET …/:record/changes`, by the cursor `before`) and draws only the rows in sight; a page that fails stands at the
 * list's end with the way to try again. The pages hold summaries only, never a record's stored values, and they live
 * only while the dialog is open: each opening starts again from the newest write.
 */
export default function HistoryDialog(props: HistoryProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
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
        <HistoryList base={props.base} table={props.table} record={props.record} timeZone={props.timeZone} count={props.count} />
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
  const people = createMemo(() => Object.fromEntries(list.pages().flatMap((page) => Object.entries(page.people))));
  return (
    <Show
      when={list.pages().length > 0}
      fallback={
        <Show when={list.error()} fallback={<Loading rows={Math.min(props.count, PAGE)} lines={2} lead="timeline" />}>
          <Failed text={t().historyFailed} onRetry={() => void list.refresh()} />
        </Show>
      }
    >
      <VirtualList
        label={t().history}
        items={entries()}
        rowKey={(entry) => String(entry.id)}
        restoreKey={`grids-history:${source()}`}
        lines={2}
        loadingShape={{ lead: "timeline" }}
        paging={list}
        row={(entry, index) => (
          <Digest.Event
            virtual
            timeline
            connected={index() < entries().length - 1}
            entry={recordActivity(entry(), props.table, t(), { timeZone: props.timeZone, locale: locale(), people: people() })}
          />
        )}
      />
    </Show>
  );
}
