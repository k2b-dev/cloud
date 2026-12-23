// Recipe: all receipts without tabs. This fictional ledger stands in for a service that filters and
// sorts the permitted receipts and calculates group totals before returning a page.
import { createNavigation, listenPopState, navigate } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import {
  announce,
  Bar,
  Button,
  ColumnMenu,
  createTableLayout,
  Dialog,
  Dot,
  Facts,
  Failed,
  FilterBar,
  Illustration,
  Inline,
  Input,
  ListOrder,
  Pane,
  Table,
  type TableLayoutValue,
  Text,
  tableOrder,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, onMount, Show } from "solid-js";

const stages = [
  { value: "open", label: "Open", tone: "warn" },
  { value: "partial", label: "Partly paid", tone: "app" },
  { value: "paid", label: "Paid", tone: "new" },
] as const;
const searchLabel = "Receipt number or counterparty";
const receipts = defineListQuery({
  key: "receipts",
  fields: {
    status: field.choice({ label: "Status", options: stages, common: true }),
    amount: field.numberRange({ label: "Amount", unit: "€", common: true, presets: [{ min: 100 }, { min: 500 }] }),
  },
  search: { label: searchLabel },
  sort: {
    options: {
      id: { label: "Receipt" },
      person: { label: "Counterparty" },
      due: { label: "Due" },
      status: { label: "Status" },
      amount: { label: "Gross", directions: ["desc", "asc"] },
    },
    default: { field: "due", direction: "asc" },
  },
  group: { bucket: { label: "Due date" }, kind: { label: "Receipt type" }, person: { label: "Counterparty" } },
  groupDefault: "bucket",
});
type State = ListQueryStateOf<typeof receipts>;
export function readView(params: URLSearchParams) {
  const { view: _view, ...state } = receipts.parse(params).state;
  return state;
}

const examples = [
  ["Falk & Sons", 1_240_00],
  ["Riverside Gallery", 389_50],
  ["Henrik Vogel", 72_00],
  ["Sand Studio", 184_90],
  ["Cherry family", 465_00],
  ["Lena Weber", 3_740_00],
  ["Park House", 907_50],
  ["Jonas Roth", 89_00],
  ["West Furniture", 240_00],
  ["North Rare Books", 189_00],
  ["Clara Brandt", 1_884_00],
  ["Erik Grimm", 410_75],
] as const;
// The reference day in this example is always 20 December 2026. Amounts are gross cents.
const buckets = ["Overdue", "Today", "Next 7 days", "Later"];
const ledger = Array.from({ length: 112 }, (_, i) => {
  const [person, cents] = examples[i % examples.length]!;
  const credit = i % 9 === 3;
  const day = i < 4 ? 12 + i * 2 : i < 7 ? 20 : i < 13 ? 21 + Math.floor((i - 7) / 2) : 24 + Math.floor((i - 13) / 3);
  return {
    id: `${credit ? "CN" : "IN"}-2026-${1840 - i}`,
    kind: credit ? "Credit note" : "Invoice",
    person,
    due: Date.UTC(2026, 11, day),
    bucket: day < 20 ? 0 : day === 20 ? 1 : day < 27 ? 2 : 3,
    status: i >= 7 && i % 4 === 0 ? stages[2] : i % 5 === 1 ? stages[1] : stages[0],
    amount: cents + Math.floor(i / examples.length) * 7_00,
  };
});
type Receipt = (typeof ledger)[number];
const euro = (cents: number) => `€${(cents / 100).toLocaleString("en-GB", { minimumFractionDigits: cents % 100 ? 2 : 0 })}`;
const dueDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const date = (row: Receipt) => dueDate.format(row.due);
const badge = (row: Receipt) => (
  <Text>
    <Dot status={row.status.tone} /> {row.status.label}
  </Text>
);
const address = (row: Receipt) => `#/receipts/${row.id}`;
const compare = (a: string | number, b: string | number) =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "en");

function readPage(source: State, offset = 0) {
  const { filters, search, group, sort } = source;
  const needle = search?.trim().toLowerCase();
  const matches = ledger.filter((row) => {
    if (needle && ![row.id, row.person, row.kind].some((word) => word.toLowerCase().includes(needle))) return false;
    if (filters.status && !filters.status.includes(row.status.value)) return false;
    return row.amount / 100 >= (filters.amount?.min ?? 0) && row.amount / 100 <= (filters.amount?.max ?? Infinity);
  });
  const value = (row: Receipt) => (sort.field === "status" ? row.status.label : row[sort.field]);
  matches.sort(
    (a, b) =>
      (group && compare(a[group], b[group])) || (sort.direction === "asc" ? 1 : -1) * compare(value(a), value(b)) || compare(a.id, b.id),
  );
  // The first page ends inside "Next 7 days". Its heading already covers all 15 receipts.
  const totals = new Map<string | number, { count: number; cents: number }>();
  if (group && !offset) {
    for (const row of matches) {
      const total = totals.get(row[group]) ?? { count: 0, cents: 0 };
      total.count++;
      total.cents += row.amount;
      totals.set(row[group], total);
    }
  }
  const items = matches.slice(offset, offset + 18);
  const end = offset + items.length;
  return { source, items, totals, count: matches.length, next: end < matches.length ? end : undefined };
}

type Scene = "sticky" | "paging" | "pageError" | "sortError";

export default function ReceiptTable(props: { scene?: Scene; initial?: State; layout?: { key: string; initial?: TableLayoutValue } }) {
  const [state, setState] = createSignal(props.initial ?? receipts.reset());
  const first = readPage(state());
  let interrupt = props.scene === "pageError";
  let failSort = props.scene === "sortError";
  const pages = query.createInfinite({
    source: state,
    initial: { source: state(), pages: [first] },
    getNextCursor: (page) => page.next,
    loadPage: async (source, { cursor, abortSignal }) => {
      // Simulate an interrupted sort or continuation. The query cancels a superseded request.
      const sorting = cursor === undefined && failSort && source.sort !== first.source.sort;
      if (cursor !== undefined || sorting) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 550);
          abortSignal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(abortSignal.reason);
            },
            { once: true },
          );
        });
        if (sorting || (interrupt && source === first.source)) {
          if (sorting) failSort = false;
          else interrupt = false;
          throw new Error("Connection lost");
        }
      }
      return readPage(source, cursor);
    },
  });
  const ready = () => pages.pages()[0]?.source === state();
  // Hold the space at the end of the list and pause continuation until the new first page arrives.
  const paging = { ...pages, loadingMore: () => !ready() || pages.loadingMore(), error: () => (ready() ? pages.error() : null) };
  // Only an order change can reuse the previous rows and their complete group totals.
  const scope = ({ filters, search, group }: State) => JSON.stringify([filters, search, group]);
  const result = createMemo(() => {
    const page = pages.pages()[0];
    return page && scope(page.source) === scope(state()) ? page : undefined;
  });
  const rows = createMemo(() => (result() ? pages.pages().flatMap((page) => page.items) : []));
  const count = () => {
    const page = result();
    if (!page) return "Counting";
    const { filters, search } = page.source;
    return search || filters.status || filters.amount ? `${page.count} of ${ledger.length}` : `${page.count} receipts`;
  };
  createEffect(
    on(
      result,
      (page) => {
        if (page) announce(`${page.count} ${page.count === 1 ? "receipt" : "receipts"} found`);
      },
      { defer: true },
    ),
  );
  const groups = createMemo(() => {
    const page = result();
    const field = page?.source.group;
    if (!page || !field) return;
    return (row: Receipt) => {
      const key = row[field];
      const total = page.totals.get(key)!;
      return {
        key: `${field}:${key}`,
        head: () => (typeof key === "number" ? buckets[key] : key),
        count: String(total.count),
        meta: euro(total.cents),
      };
    };
  });

  // Commit a new list address only once its first page is ready.
  const navigation = createNavigation({
    source: state,
    setSource: setState,
    ready,
    error: () => (ready() ? null : pages.error()),
    href: (next) => `?${receipts.serialize(next, location.search)}${location.hash}`,
  });
  const change = (next: State) => {
    const previous = state().search;
    navigation.navigate(next, { replace: !props.initial || !!(previous && next.search && previous !== next.search) });
  };
  const changedQuery = (url: URL) => {
    const next = readView(url.searchParams);
    if (receipts.serialize(next).toString() !== receipts.serialize(state()).toString()) return next;
  };
  navigation.follow(changedQuery);
  const scrollKey = createUniqueId();
  const [space, setSpace] = createSignal(0);
  const compact = () => space() < 768;
  const [hash, setHash] = createSignal("");
  const detail = createMemo(() => ledger.find((row) => address(row) === hash()));
  onMount(() => {
    // Measure the pane for the filter line. It stays in place even when an empty result replaces the table.
    const pane = document.querySelector(`[data-scroll-preserve="${scrollKey}"]`);
    if (pane) {
      const sizes = new ResizeObserver(([size]) => setSpace(size!.contentRect.width));
      sizes.observe(pane);
      onCleanup(() => sizes.disconnect());
    }
    const restored = !props.initial && changedQuery(new URL(location.href));
    if (restored) change(restored);
    else if (props.scene === "sticky") {
      // Start two rows into the first group, using the row height of the visible presentation.
      const links = pane?.querySelectorAll(`a[href="${address(first.items[0]!)}"]`);
      const row = Array.from(links ?? [])
        .find((link) => link.getClientRects().length)
        ?.closest('tr, [role="listitem"]');
      if (row) (row.closest('[data-k2-part="Table"]') ?? pane)?.scrollTo(0, 2 * row.getBoundingClientRect().height);
    }
    setHash(location.hash);
    onCleanup(listenPopState(({ url }) => setHash(url.hash)));
  });
  const back = () => {
    if (history.state?.fromReceipts) return history.back();
    navigate("#", { replace: true, scroll: "manual" });
    setHash("");
  };
  const displayed = () => result()?.source ?? state();
  const order = tableOrder({
    query: receipts,
    state: displayed,
    pending: () => (result() && !ready() && !pages.error() ? state().sort : undefined),
    onChange: change,
  });
  const layout = createTableLayout<Receipt>({
    ...props.layout,
    columns: [
      {
        id: "number",
        title: "Receipt",
        cell: (row) => ({ lines: [row.id, row.kind] }),
        sort: order.by("id"),
        rest: true,
        hideable: false,
        width: { min: 178, default: 286 },
      },
      { id: "person", title: "Counterparty", cell: (row) => row.person, sort: order.by("person"), width: { min: 146, default: 200 } },
      { id: "due", title: "Due", cell: date, sort: order.by("due"), width: { min: 128, default: 148 } },
      { id: "status", title: "Status", cell: badge, sort: order.by("status"), from: 692, width: { min: 118, default: 156 } },
      {
        id: "gross",
        title: "Gross",
        cell: (row) => euro(row.amount),
        sort: order.by("amount"),
        align: "end",
        width: { min: 122, default: 144 },
      },
    ],
  });
  const start = props.scene === "paging" || props.scene === "pageError" ? first.items.at(-1) : undefined;
  let input: HTMLInputElement | HTMLTextAreaElement | undefined;
  const search = (text: string) => {
    const next = receipts.set(state(), "q", text);
    if (next) change(next);
    else if (input) input.value = state().search ?? "";
  };

  return (
    <Workspace>
      <Pane
        label="All receipts"
        scrollKey={scrollKey}
        head={
          <Bar
            start={<Text type="lead">All receipts</Text>}
            end={
              <Show when={space() > 0 && compact()}>
                <ListOrder query={receipts} state={state()} history="manual" onChange={change} sort="icon" grouping={false} />
                <Show when={space() >= 660}>
                  <ColumnMenu layout={layout} />
                </Show>
              </Show>
            }
          />
        }
        status={
          <FilterBar
            query={receipts}
            statements="below"
            state={state()}
            history="manual"
            onChange={change}
            search={
              <Input
                ref={input}
                type="search"
                icon="search"
                label={searchLabel}
                placeholder={space() > 0 && space() < 660 ? "Search" : searchLabel}
                value={state().search ?? ""}
                onInput={search}
                end={
                  <Show when={state().search}>
                    <Button
                      variant="ghost"
                      label="Clear search"
                      icon="x"
                      onClick={() => {
                        search("");
                        input?.focus();
                      }}
                    />
                  </Show>
                }
              />
            }
            icons={{ status: "circle-dashed", amount: "currency-euro" }}
            sheetResults={count()}
            resultsState={!result() ? "loading" : undefined}
            quick={
              <Inline>
                <Text type="meta" muted>
                  {count()}
                </Text>
                <ListOrder query={receipts} state={state()} history="manual" onChange={change} sort={false} />
              </Inline>
            }
            end={<ColumnMenu layout={layout} />}
          />
        }
      >
        <Show when={navigation.failed()}>{(failure) => <Failed text="The receipts could not be loaded." onRetry={failure().retry} />}</Show>
        <Table
          label="All receipts"
          rows={rows()}
          rowKey={(row) => row.id}
          columns={layout}
          sticky
          group={groups()}
          virtual={{
            lines: 2,
            initialKey: displayed() === first.source ? start?.id : undefined,
            restoreKey: props.scene ? undefined : `receipts:${receipts.serialize(displayed())}`,
          }}
          paging={result() ? paging : undefined}
          loading={!result() && { lines: 2, rows: 3 }}
          empty={{
            illustration: <Illustration name="search" />,
            title: "No matching receipts",
            text: "Change your search or {action}.",
            inlineAction: {
              label: "reset search and filters",
              onClick: () => {
                change({ filters: {}, sort: state().sort, group: state().group });
                input?.focus();
              },
            },
          }}
          open={(row) => ({
            href: address(row),
            onNavigate: (event) => {
              event.push(undefined, { scroll: "manual", state: { fromReceipts: true } });
              setHash(event.url.hash);
            },
          })}
          phone={(row) => ({
            lines: [row.id, row.person],
            time: euro(row.amount),
            marks: `${row.status.label} · ${date(row).slice(0, 6).trim()}`,
          })}
        />
      </Pane>
      <Dialog
        open={!!detail()}
        title={detail()?.id ?? "Receipt"}
        meta={detail()?.kind}
        onOpenChange={(open) => !open && back()}
        foot={
          <Button icon="arrow-left" onClick={back}>
            Back to all receipts
          </Button>
        }
      >
        <Show when={detail()}>
          {(row) => (
            <Facts
              items={[
                { label: "Counterparty", value: row().person },
                { label: "Due", value: date(row()) },
                { label: "Status", value: badge(row()) },
                { label: "Gross", value: euro(row().amount) },
              ]}
            />
          )}
        </Show>
      </Dialog>
    </Workspace>
  );
}

export const states = {
  sticky: () => <ReceiptTable scene="sticky" />,
  paging: () => <ReceiptTable scene="paging" />,
  pageError: () => <ReceiptTable scene="pageError" />,
  sortError: () => <ReceiptTable scene="sortError" />,
};
