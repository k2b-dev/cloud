// Recipe: all receipts without tabs. This fictional ledger stands in for a service that filters and
// sorts the permitted receipts and calculates group totals before returning a page.
import { listenPopState, navigate } from "@k2b/ssr/nav";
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
  { value: "open", label: "Offen", tone: "warn" },
  { value: "partial", label: "Teilbezahlt", tone: "app" },
  { value: "paid", label: "Bezahlt", tone: "new" },
] as const;
const searchLabel = "Belegnummer oder Gegenseite";
const receipts = defineListQuery({
  key: "receipts",
  fields: {
    status: field.choice({ label: "Status", options: stages, common: true }),
    amount: field.numberRange({ label: "Betrag", unit: "€", common: true, presets: [{ min: 100 }, { min: 500 }] }),
  },
  search: { label: searchLabel },
  sort: {
    options: {
      id: { label: "Beleg" },
      person: { label: "Gegenseite" },
      due: { label: "Fällig" },
      status: { label: "Status" },
      amount: { label: "Brutto", directions: ["desc", "asc"] },
    },
    default: { field: "due", direction: "asc" },
  },
  group: { bucket: { label: "Fälligkeit" }, kind: { label: "Belegart" }, person: { label: "Gegenseite" } },
  groupDefault: "bucket",
});
type State = ListQueryStateOf<typeof receipts>;
export function readView(params: URLSearchParams) {
  const { view: _view, ...state } = receipts.parse(params).state;
  return state;
}

const examples = [
  ["Falk & Söhne", 1_240_00],
  ["Galerie Spree", 389_50],
  ["Henrik Vogel", 72_00],
  ["Atelier Sand", 184_90],
  ["Familie Kirsch", 465_00],
  ["Lena Weber", 3_740_00],
  ["Haus am Park", 907_50],
  ["Jonas Roth", 89_00],
  ["Möbelwerk West", 240_00],
  ["Antiquariat Nord", 189_00],
  ["Clara Brandt", 1_884_00],
  ["Erik Grimm", 410_75],
] as const;
// The reference day in this example is always 20 December 2026. Amounts are gross cents.
const buckets = ["Überfällig", "Heute", "Nächste 7 Tage", "Später"];
const ledger = Array.from({ length: 112 }, (_, i) => {
  const [person, cents] = examples[i % examples.length]!;
  const credit = i % 9 === 3;
  const day = i < 4 ? 12 + i * 2 : i < 7 ? 20 : i < 13 ? 21 + Math.floor((i - 7) / 2) : 24 + Math.floor((i - 13) / 3);
  return {
    id: `${credit ? "GS" : "RE"}-2026-${1840 - i}`,
    kind: credit ? "Gutschrift" : "Rechnung",
    person,
    due: Date.UTC(2026, 11, day),
    bucket: day < 20 ? 0 : day === 20 ? 1 : day < 27 ? 2 : 3,
    status: i >= 7 && i % 4 === 0 ? stages[2] : i % 5 === 1 ? stages[1] : stages[0],
    amount: cents + Math.floor(i / examples.length) * 7_00,
  };
});
type Receipt = (typeof ledger)[number];
const euro = (cents: number) => `${(cents / 100).toLocaleString("de-DE", { minimumFractionDigits: cents % 100 ? 2 : 0 })} €`;
const dueDate = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
const date = (row: Receipt) => dueDate.format(row.due);
const badge = (row: Receipt) => (
  <Text>
    <Dot status={row.status.tone} /> {row.status.label}
  </Text>
);
const address = (row: Receipt) => `#/belege/${row.id}`;
const compare = (a: string | number, b: string | number) =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "de");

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
  // The first page ends inside "Nächste 7 Tage". Its heading already covers all 15 receipts.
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
          throw new Error("Verbindung unterbrochen");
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
    if (!page) return "Wird gezählt";
    const { filters, search } = page.source;
    return search || filters.status || filters.amount ? `${page.count} von ${ledger.length}` : `${page.count} Belege`;
  };
  createEffect(
    on(
      result,
      (page) => {
        if (page) announce(`${page.count} ${page.count === 1 ? "Beleg" : "Belege"} gefunden`);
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

  // Keep the address of the confirmed first page while the next one is loading.
  let restoreScroll: (() => void) | undefined;
  const change = (next: State) => {
    restoreScroll = undefined;
    setState(next);
  };
  const changedQuery = (url: URL) => {
    const next = readView(url.searchParams);
    if (receipts.serialize(next).toString() !== receipts.serialize(state()).toString()) return next;
  };
  createEffect(
    on(
      ready,
      (loaded) => {
        if (!loaded) return;
        restoreScroll?.();
        restoreScroll = undefined;
        const previous = changedQuery(new URL(location.href));
        if (!previous) return;
        const search = state().search;
        const replace = !props.initial || !!(previous.search && search && previous.search !== search);
        navigate(`?${receipts.serialize(state(), location.search)}${location.hash}`, { replace, scroll: "manual", viewTransition: false });
      },
      { defer: true },
    ),
  );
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
    onCleanup(
      listenPopState(({ url, deferScrollRestore }) => {
        setHash(url.hash);
        const next = changedQuery(url);
        if (!next) return;
        restoreScroll = deferScrollRestore();
        setState(next);
      }),
    );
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
        title: "Beleg",
        cell: (row) => ({ lines: [row.id, row.kind] }),
        sort: order.by("id"),
        rest: true,
        hideable: false,
        width: { min: 178, default: 286 },
      },
      { id: "person", title: "Gegenseite", cell: (row) => row.person, sort: order.by("person"), width: { min: 146, default: 200 } },
      { id: "due", title: "Fällig", cell: date, sort: order.by("due"), width: { min: 128, default: 148 } },
      { id: "status", title: "Status", cell: badge, sort: order.by("status"), from: 692, width: { min: 118, default: 156 } },
      {
        id: "gross",
        title: "Brutto",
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
        label="Alle Belege"
        scrollKey={scrollKey}
        head={
          <Bar
            start={<Text type="lead">Alle Belege</Text>}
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
                placeholder={space() > 0 && space() < 660 ? "Suchen" : searchLabel}
                value={state().search ?? ""}
                onInput={search}
                end={
                  <Show when={state().search}>
                    <Button
                      variant="ghost"
                      label="Suche leeren"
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
        <Show when={!ready() && pages.error()}>
          <Failed text="Die Belege konnten nicht geladen werden." onRetry={() => void pages.refresh()} />
        </Show>
        <Table
          label="Alle Belege"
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
            title: "Keine passenden Belege",
            text: "Ändere die Suche oder {action}.",
            inlineAction: {
              label: "setz Suche und Filter zurück",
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
            marks: `${row.status.label} · ${date(row).slice(0, 6)}`,
          })}
        />
      </Pane>
      <Dialog
        open={!!detail()}
        title={detail()?.id ?? "Beleg"}
        meta={detail()?.kind}
        onOpenChange={(open) => !open && back()}
        foot={
          <Button icon="arrow-left" onClick={back}>
            Zurück zu allen Belegen
          </Button>
        }
      >
        <Show when={detail()}>
          {(row) => (
            <Facts
              items={[
                { label: "Gegenseite", value: row().person },
                { label: "Fällig", value: date(row()) },
                { label: "Status", value: badge(row()) },
                { label: "Brutto", value: euro(row().amount) },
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
