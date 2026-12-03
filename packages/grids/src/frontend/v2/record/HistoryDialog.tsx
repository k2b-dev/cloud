import { Button, Dialog, List, Notice, Row, useLocale } from "@k2b/ui/v2";
import { createEffect, createSignal, For, on, Show } from "solid-js";
import type { Row as Values } from "../../../engine/base";
import type { RecordHistoryEntry } from "../../../v2/records";
import { dateText, labelOf, type ViewTable } from "../record-values";
import { recordsApi } from "../records-api";
import { recordsMessages } from "../records-messages";

/** How many writes one page of the history shows. */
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
 * A record's whole history, newest first ("Alle N" beside its latest writes): who wrote, what changed and when, a page
 * at a time through the history's cursor (`order=newest`, `before`). It loads when it opens; a page that fails stays
 * with the way to try again.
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
  const [entries, setEntries] = createSignal<RecordHistoryEntry[]>([]);
  const [next, setNext] = createSignal<number | null | undefined>();
  const [loading, setLoading] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const load = async () => {
    if (loading()) return;
    setLoading(true);
    setFailed(false);
    try {
      const cursor = next();
      const page = await recordsApi.history(props.base, props.table.id, String(props.record), {
        limit: PAGE,
        ...(typeof cursor === "number" ? { before: cursor } : {}),
      });
      setEntries((shown) => [...shown, ...page.entries]);
      setNext(page.next);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  // the first page loads when the dialog opens; each opening starts again from the newest
  createEffect(
    on(
      () => props.open,
      (open) => {
        setEntries([]);
        setNext(undefined);
        if (open) void load();
      },
    ),
  );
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
      // the next page is a deed of the dialog's foot, beside closing it (the main deed last)
      foot={
        <>
          <Show when={!failed() && (next() !== null || loading())}>
            <Button busy={loading()} onClick={() => void load()}>
              {t().loadMore}
            </Button>
          </Show>
          <Button onClick={() => props.onOpenChange(false)}>{t().close}</Button>
        </>
      }
    >
      <List label={t().history}>
        <For each={entries()}>
          {(entry) => (
            <Row
              avatar={{ name: entry.by.name }}
              lines={[`${entry.by.name} ${what(entry)}`, dateText(entry.at, locale(), true, props.timeZone)]}
            />
          )}
        </For>
      </List>
      <Show when={failed()}>
        <Notice tone="bad" inset actions={[{ label: t().retry, onClick: () => void load() }]}>
          {t().historyFailed}
        </Notice>
      </Show>
    </Dialog>
  );
}
