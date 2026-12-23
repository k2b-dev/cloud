import {
  Button,
  Chip,
  type Column,
  createCollectionSelection,
  Dialog,
  Empty,
  FilterBar,
  HeadSearch,
  Illustration,
  List,
  ListOrder,
  Row,
  Section,
  SelectionBar,
  Table,
  tableOrder,
  useToast,
} from "@k2b/ui/v2";
import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { batch, createMemo, createSignal, For, lazy, onCleanup, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { thumbnail } from "./art";
import { Review, type Visit } from "./handover";
import { ItemDetail, status } from "./item";
import { findLocations, locations, MoveDialog, resolveLocations } from "./locations";
import { back, matchText, navigate, replaceScene, returnPoint, Screen, scene, workflow } from "./screen";
import { type Item, inventory } from "./stock";

const owners = [...new Set(inventory().map((i) => i.owner))].sort().map((value) => ({ value, label: value }));
const query = defineListQuery({
  key: "returns",
  fields: {
    place: field.lookup({ label: "Location", common: true, load: findLocations, resolve: resolveLocations, limit: 50 }),
    owner: field.choice({ label: "Owner", common: true, options: owners }),
    state: field.choice({
      label: "Status",
      common: true,
      options: [
        { label: "Ready", value: "ready" },
        { label: "On hold", value: "hold" },
      ],
    }),
  },
  search: { label: "Find items" },
  sort: {
    options: {
      code: { label: "Reference", directions: ["desc", "asc"] },
      name: { label: "Item" },
      place: { label: "Location" },
      owner: { label: "Owner" },
    },
    default: { field: "code", direction: "desc" },
  },
});
type State = ListQueryStateOf<typeof query>;
const key = (item: Item) => String(item.id);
const mark = (item: Item) => ({ icon: "package", image: thumbnail(item.kind) });
const amount = (count: number) => count + (count === 1 ? " item" : " items");
const Guest = lazy(() => import("./guest").then((m) => ({ default: m.Guest })));

function matches(item: Item, view: State) {
  const { place, owner, state } = view.filters;
  if (
    item.done ||
    (place && !place.includes(item.place)) ||
    (owner && !owner.includes(item.owner)) ||
    (state && !state.includes(item.hold ? "hold" : "ready"))
  )
    return false;
  const text = matchText([item.name, item.place, item.owner, item.code].join(" "));
  return matchText(view.search ?? "")
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export default function Returns() {
  const [stock, update] = createStore(inventory());
  const [state, setState] = createSignal(query.parse("").state);
  const [moving, move] = createSignal(false);
  const [scanning, scan] = createSignal(false);
  const [review, check] = createSignal(false);
  const [visit, begin] = createSignal<Visit>();
  const toast = useToast();
  let undo: string | undefined;
  const dismissUndo = () => {
    if (undo) toast.dismiss(undo);
    undo = undefined;
  };
  onCleanup(dismissUndo);
  const selectedPlace = () => (selected().every((item) => item.place === selected()[0].place) ? selected()[0]?.place : undefined);
  const rows = createMemo(() => {
    const view = state();
    const { field, direction } = view.sort;
    return stock
      .filter((item) => matches(item, view))
      .sort((a, b) => a[field].localeCompare(b[field], "en", { numeric: true }) * (direction === "asc" ? 1 : -1));
  });
  const selection = createCollectionSelection({
    checklist: true,
    ids: () => rows().map(key),
    isDisabled: (id) => stock[Number(id)]?.hold,
  });
  const change = (next: State) => {
    const prev = state();
    if (prev.search !== next.search || JSON.stringify(prev.filters) !== JSON.stringify(next.filters)) selection.clear();
    setState(next);
  };
  const selected = createMemo(() => rows().filter((item) => selection.selected().has(key(item))));
  const order = tableOrder({ query, state, onChange: change });
  const columns: Column<Item>[] = [
    { title: "Item", cell: (item) => ({ lines: [item.name, item.code] }), mark, sort: order.by("name"), rest: true },
    { title: "Location", cell: (item) => item.place, sort: order.by("place"), width: { fixed: 140 } },
    { title: "Owner", cell: (item) => item.owner, sort: order.by("owner"), width: { fixed: 168 }, from: 840 },
    { title: "Status", cell: (item) => <Chip status={item.hold ? "warn" : "ok"}>{status(item)}</Chip>, width: { fixed: 116 }, from: 720 },
  ];
  const point = returnPoint();
  const prefix = workflow ? "item-" : "detail-row-";
  const detail = createMemo(() => stock.find((item) => scene() === prefix + item.id && !item.done));
  const root = workflow ? "returns" : "table";
  function closeDetail() {
    const from: unknown = history.state?.from;
    back(!workflow && (from === "facts" || from === "disclosure") ? from : root);
  }
  function handOver(items: readonly Item[]) {
    check(false);
    dismissUndo();
    begin({ task: "sign", items });
  }
  const moveItems = (items: readonly Item[], place: string) => {
    dismissUndo();
    move(false);
    const previous = items.filter((item) => item.place !== place).map(({ id, place }) => ({ id, place }));
    if (!previous.length) return;
    batch(() => {
      for (const { id } of previous) update(id, "place", place);
    });
    undo = toast(amount(previous.length) + " moved to " + place, {
      undo: () =>
        batch(() => {
          for (const entry of previous) update(entry.id, "place", entry.place);
        }),
    });
  };
  const label = (item: Item) => "Details for " + item.name;
  const scanLabel = "Scan item";
  function openItem(item: Item, trigger: string) {
    point.remember(trigger);
    scan(false);
    navigate(prefix + item.id);
  }
  const list = () => {
    onMount(point.restore);
    return (
      <Screen
        title={workflow ? "Returns" : "Table"}
        icon="package-export"
        tools={
          <>
            <HeadSearch
              label="Find items"
              value={state().search ?? ""}
              onInput={(text) => change(query.set(state(), "q", text) ?? state())}
            />
            <Show when={workflow}>
              <Button icon="scan" label={scanLabel} disabled={!rows().length} onClick={() => scan(true)} />
            </Show>
          </>
        }
        status={
          <FilterBar
            query={query}
            state={state()}
            history="manual"
            onChange={change}
            names={{ place: locations }}
            icons={{ place: "map-pin", owner: "user", state: "circle-check" }}
            results={amount(rows().length)}
            end={<ListOrder query={query} state={state()} history="manual" onChange={change} sort="icon" grouping={false} />}
          />
        }
      >
        <Show
          when={rows().length}
          fallback={
            <Empty
              fill
              illustration={<Illustration name="search" />}
              title="No items found"
              text="Change the search or filters."
              action={{ label: "Clear search and filters", onClick: () => change(query.parse("").state) }}
            />
          }
        >
          <Table
            label="Returns"
            scrollKey="items"
            rows={rows()}
            columns={columns}
            rowKey={key}
            sticky
            virtual={{ lines: 2 }}
            phone={(item) => ({
              mark: mark(item),
              lines: [item.name, item.code + " · " + item.place],
              marks: item.hold ? "On hold" : undefined,
            })}
            select={{
              mode: "row",
              selected: [...selection.selected()],
              onChange: selection.replace,
              all: "Select all available items",
              row: (item) => item.name,
              unavailable: (item) => (item.hold ? "On hold" : undefined),
            }}
            rowAction={(item) => ({
              icon: "chevron-right",
              label: label(item),
              onClick: () => openItem(item, label(item)),
            })}
          />
        </Show>
        <SelectionBar
          count={selection.count()}
          onClear={selection.clear}
          actions={[
            { icon: "package-export", label: "Hand over", primary: true, onClick: () => check(true) },
            { icon: "map-pin", label: "Move", onClick: () => move(true) },
          ]}
        />
        <Show when={scanning()}>
          <Dialog open title={scanLabel} onOpenChange={() => scan(false)} foot={<Button onClick={() => scan(false)}>Cancel</Button>}>
            <Section title="Try a sample label from these results">
              <List>
                <For each={rows().slice(0, 3)}>
                  {(item) => <Row icon="barcode" lines={[item.code, item.name]} onOpen={() => openItem(item, scanLabel)} />}
                </For>
              </List>
            </Section>
          </Dialog>
        </Show>
        <Show when={moving()}>
          <MoveDialog
            current={selectedPlace()}
            count={selected().length}
            close={() => move(false)}
            move={(to) => moveItems(selected(), to)}
          />
        </Show>
        <Show when={review()}>
          <Review visit={{ task: "sign", items: selected() }} cancel={() => check(false)} start={() => handOver(selected())} />
        </Show>
      </Screen>
    );
  };
  return (
    <Show
      keyed
      when={visit()}
      fallback={
        <Show keyed when={detail()} fallback={list()}>
          {(item) => (
            <ItemDetail
              item={item}
              selected={selection.selected().has(key(item))}
              toggle={() => selection.toggle(key(item))}
              back={closeDetail}
              handOver={workflow ? () => handOver([item]) : undefined}
              move={(to) => moveItems([item], to)}
            />
          )}
        </Show>
      }
    >
      {(task) => (
        <Guest
          visit={task}
          saved={() => {
            for (const item of task.items) update(item.id, "done", true);
            selection.clear();
          }}
          resume={() => {
            if (task.items.some((item) => item.done)) replaceScene(root);
            begin(undefined);
          }}
        />
      )}
    </Show>
  );
}
