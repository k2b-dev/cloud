import { query } from "@k2b/stdlib/solid";
import { Button, Dialog, Failed, Row, Text, useLocale, VirtualList } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import type { Row as Values } from "../../../engine/base";
import type { RecordHistory, RecordHistoryEntry } from "../../../v2/records";
import { dateText, labelOf, type ViewTable } from "../record-values";
import { recordsApi } from "../records-api";
import { recordsMessages } from "../records-messages";

/** How many writes one page of the history brings. */
const PAGE = 50;

/** Columns every write changes: they say nothing about what a person changed. */
const BOOKKEEPING = new Set(["id", "revision", "created_at", "created_by", "updated_at", "updated_by"]);

/** The fields a write changed, by their labels, in the table's order; columns of fields removed since keep their name. */
export const changedFields = (table: ViewTable, before: Values | null, after: Values | null) => {
  if (!before || !after) return [];
  const names = new Set([...Object.keys(before), ...Object.keys(after)].filter((name) => !BOOKKEEPING.has(name)));
  const changed = [...names].filter((name) => JSON.stringify(before[name] ?? null) !== JSON.stringify(after[name] ?? null));
  const order = (name: string) => {
    const at = table.fields.findIndex((field) => field.name === name);
    return at < 0 ? table.fields.length : at;
  };
  return changed
    .sort((a, b) => order(a) - order(b))
    .map((name) => {
      const field = table.fields.find((entry) => entry.name === name);
      return field ? labelOf(field) : name;
    });
};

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
  const what = (entry: RecordHistoryEntry) => {
    if (entry.op === "insert") return t().historyCreated({ record: props.table.recordName });
    if (entry.op === "delete") return t().historyDeleted({ record: props.table.recordName });
    const fields = changedFields(props.table, entry.before, entry.after);
    return fields.length
      ? t().historyChangedFields({ fields: new Intl.ListFormat(locale(), { type: "conjunction" }).format(fields) })
      : t().historyChanged;
  };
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
          lines={2}
          paging={list}
          row={(entry) => (
            // as the history beside the record: the person in strong words, what they did, and when below
            <Row
              avatar={{ name: entry().by.name }}
              lines={[
                <>
                  <Text weight="strong">{entry().by.name}</Text> {what(entry())}
                </>,
                dateText(entry().at, locale(), true, props.timeZone),
              ]}
            />
          )}
        />
      </Show>
    </Dialog>
  );
}
