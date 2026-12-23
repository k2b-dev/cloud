// Recipe: one catalogue in rows and tiles. In an application the service owns the catalogue, counts,
// selection scope and changes of location. Only the pages it returns belong in the browser.
import { listenPopState, navigate } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import {
  Bar,
  Button,
  ColumnMenu,
  createCollectionSelection,
  createTableLayout,
  Dialog,
  Dot,
  Empty,
  Facts,
  Failed,
  FilterBar,
  Icon,
  Illustration,
  Input,
  ListOrder,
  Loading,
  Notice,
  type OnNavigate,
  Pane,
  Preview,
  SegmentedControl,
  SelectionBar,
  Table,
  type TableGroup,
  type TableLayoutValue,
  Tabs,
  Text,
  type Tile,
  Tiles,
  Tools,
  tableOrder,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Match,
  mapArray,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";

// Small drawings stand in for the article photos. Everything in this example is local.
const picture = (drawing: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 160 120"><path fill="#f3efe9" d="M0 0h160v120H0z"/><ellipse cx="80" cy="104" rx="50" ry="5" fill="#ddd5c9"/>${drawing}</svg>`)}`;
const pieces = [
  [
    "Inlaid chest of drawers",
    "Chests of drawers",
    picture(
      '<path fill="#643c24" d="M30 30h100v8h-4v65h-8v-9H42v9h-8V38h-4z"/><path stroke="#b37a47" stroke-width="16" d="M38 47h84M38 66h84M38 85h84"/><path stroke="#f4d18c" stroke-width="5" stroke-dasharray="6 38" d="M55 47h52M55 66h52M55 85h52"/>',
    ),
  ],
  [
    "Brass table lamp",
    "Lamps",
    picture(
      '<path fill="#977037" d="M77 36h6v51l20 12v5H57v-5l20-12z"/><path fill="#be8448" d="M57 16h46l14 42H43z"/><ellipse cx="80" cy="58" rx="37" ry="5" fill="#f2d89e"/>',
    ),
  ],
  [
    "Mantel clock",
    "Clocks",
    picture(
      '<path fill="#77442a" d="M33 104V94h9V66Q80-24 118 66v28h9v10z"/><circle cx="80" cy="64" r="26" fill="#fff5db" stroke="#cda861" stroke-width="5"/><path fill="none" stroke="#352823" stroke-width="3" d="M67 55l13 9 10-17"/>',
    ),
  ],
  [
    "Blue lidded vase",
    "Vases",
    picture(
      '<path fill="#fafafa" stroke="#38668d" stroke-width="2" d="M63 27h34c-15 24 33 18 2 74H61C30 45 78 51 63 27Z"/><path fill="#38668d" d="M75 14h10l2 5 15 8H58zM50 56h60L80 82zM60 92h40v8H60z"/>',
    ),
  ],
  [
    "Gilt-edged wall mirror",
    "Mirrors",
    picture(
      '<ellipse cx="80" cy="60" rx="32" ry="44" fill="#b9c9cc" stroke="#bc914b" stroke-width="9"/><path stroke="#f2f7f8" stroke-width="6" d="M64 60l24-24M72 73l20-20"/>',
    ),
  ],
  [
    "Bellows camera",
    "Photo & tech",
    picture(
      '<path fill="#372f2b" d="M30 38h100v57H30z"/><path fill="#906449" d="M34 42h92v49H34z"/><circle cx="80" cy="66" r="24" fill="#202830" stroke="#c7a773" stroke-width="6"/><circle cx="73" cy="57" r="6" fill="#adc4cd"/>',
    ),
  ],
  [
    "Pink glass goblet",
    "Glass",
    picture(
      '<path fill="#c67b82" d="M52 17h56q0 42-25 46v31l17 8H60l17-8V63Q52 59 52 17"/><ellipse cx="80" cy="17" rx="28" ry="5" fill="#edbabc"/>',
    ),
  ],
] as const;
const people = ["Eva Brandt", "Thomas Miller", "Sabine Cole", "Anton Keller", "Mara Schulz", "Henrik Berg", "Helene Boyd", "Lena Weber"];
const locations = ["Hall 1", "Gallery", "West warehouse", "Hall 2", "Shop"];
const articles = [
  { value: "active", label: "Active" },
  { value: "listed", label: "Recorded" },
  { value: "sold", label: "Sold" },
];
const returns = [
  { value: "ready", label: "Ready for pickup" },
  { value: "waiting", label: "Waiting" },
  { value: "shipping", label: "To ship" },
];
const catalogue = (returning: boolean) =>
  Array.from({ length: 156 }, (_, index) => {
    const [title, category, image] = pieces[(index + Math.floor(index / pieces.length)) % pieces.length]!;
    const stage = returning ? index % 3 : [0, 0, 1, 2, 0, 1, 0][index % 7]!;
    const day = returning ? 19 - Math.floor(index / 5) : 20 + Math.floor(index / 6);
    return {
      id: `A-${8248 - index}`,
      title,
      category,
      image,
      person: people[(index * 5) % people.length]!,
      consignment: `E-${367 - (index % 9)}`,
      location: locations[index % locations.length]!,
      status: (returning ? returns : articles)[stage]!.value,
      day: Date.UTC(2026, 11, day),
      amount: [280, 95, 170, 830, 125, 64, 425, 390, 165, 44, 138, 760][index % 12]! + Math.floor(index / 12) * 7,
    };
  });
type Article = ReturnType<typeof catalogue>[number];
const id = (row: Article) => row.id;
const mark = (row: Article) => ({ icon: "photo", image: row.image });
const price = (row: Article) => `€${row.amount.toLocaleString("en-GB")}`;
const date = (row: Article) => new Date(row.day).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const compare = (a: string | number, b: string | number) =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "en");

type Scene = "grouped" | "returns" | "tiles" | "selected" | "readOnly" | "paging" | "pageError" | "sortError" | "initialError" | "empty";

function articleList(returning: boolean) {
  const dayLabel = returning ? "Returned since" : "Ends";
  const stages = returning ? returns : articles;
  const declaration = defineListQuery({
    key: returning ? "returns" : "articles",
    fields: {
      status: field.choice({ label: "Status", options: stages, common: true }),
      amount: field.numberRange({ label: "Price", unit: "€", common: true, presets: [{ min: 100 }, { min: 500 }] }),
    },
    search: { label: "Item, number or person" },
    sort: {
      options: {
        title: { label: "Items" },
        person: { label: "Consignor" },
        consignment: { label: "Consignment" },
        location: { label: "Location" },
        status: { label: "Status" },
        day: { label: dayLabel },
        amount: { label: "Price", directions: ["desc", "asc"] },
      },
      default: { field: "day", direction: returning ? "desc" : "asc" },
    },
    group: {
      person: { label: "Consignor", head: "By consignor" },
      consignment: { label: "Consignment" },
      category: { label: "eBay category" },
    },
  });
  return { declaration, dayLabel, stages };
}
const articleQuery = articleList(false);
const returnQuery = articleList(true);

export function readView(params: URLSearchParams, { declaration, stages } = articleQuery) {
  const { view: _view, ...state } = declaration.parse(params).state;
  return {
    state,
    tab: stages.find((stage) => stage.value === params.get("tab"))?.value ?? "",
    tiles: params.get("display") === "tiles",
  };
}

export default function ArticleTable(props: {
  scene?: Scene;
  initial?: ReturnType<typeof readView>;
  layout?: { key: string; initial?: TableLayoutValue };
}) {
  const returning = props.scene === "returns";
  const writable = props.scene !== "readOnly";
  const title = returning ? "Returns" : "Items";
  const definition = returning ? returnQuery : articleQuery;
  const { declaration, dayLabel, stages } = definition;
  const [stock, setStock] = createSignal(catalogue(returning));
  const status = (row: Article) => stages.find((stage) => stage.value === row.status)!.label;
  const badge = (row: Article) => (
    <Text>
      <Dot status={row.status === "waiting" ? "warn" : row.status === "active" ? "app" : "neutral"} /> {status(row)}
    </Text>
  );

  // Real links inside the example frame. The underlying list stays mounted at its exact place on Back.
  const [address, setAddress] = createSignal("");
  const [preview, setPreview] = createSignal<Article>();
  const personPath = (name: string) => `#returns/to/${people.indexOf(name) + 1}`;
  const listPath = returning ? "#/returns" : "#/items";
  const parent = () => address().split("/items/")[0] ?? "";
  const person = createMemo(() => (returning ? people.find((name) => parent() === personPath(name)) : undefined));
  const articlePath = (row: Article, owner?: string) => `${owner ? personPath(owner) : "#"}/items/${row.id}`;
  const current = createMemo(() =>
    stock().find((row) => (!person() || row.person === person()) && address() === articlePath(row, person())),
  );
  const follow: OnNavigate = (event) => {
    event.push(undefined, { scroll: "manual", state: { articleParent: address() } });
    batch(() => {
      setPreview();
      setAddress(event.url.hash);
    });
  };
  const back = (parent: string) => {
    if (history.state?.articleParent === parent) return history.back();
    navigate(parent || listPath, { replace: true, scroll: "manual" });
    setAddress(parent);
  };
  const restorePath = (hash: string) => setAddress(hash === listPath ? "" : hash);
  onMount(() => {
    restorePath(location.hash);
    onCleanup(listenPopState(({ url }) => restorePath(url.hash)));
  });

  function Catalogue(list: { person?: string; scene?: Scene }) {
    const grouped = !list.person && (returning || list.scene === "grouped" || list.scene === "paging" || list.scene === "pageError");
    const initial = (!list.person && props.initial) || {
      state: declaration.parse(grouped ? "group=person" : list.scene === "empty" ? "q=Desk" : "").state,
      tab: "",
      tiles: list.scene === "tiles",
    };
    const [state, setState] = createSignal(initial.state);
    const [tab, setTab] = createSignal(initial.tab);
    const [tiles, setTiles] = createSignal(initial.tiles);
    const scope = () => JSON.stringify([declaration.key, list.person, tab(), state().search, state().filters, writable]);
    const filtered = createMemo(() => {
      const { search, filters } = state();
      const needle = search?.trim().toLowerCase();
      return stock().filter((row) => {
        if (list.person && row.person !== list.person) return false;
        if (
          needle &&
          ![row.title, row.id, row.person, row.location, row.category, row.consignment].some((word) => word.toLowerCase().includes(needle))
        )
          return false;
        if (filters.status && !filters.status.includes(row.status)) return false;
        return row.amount >= (filters.amount?.min ?? 0) && row.amount <= (filters.amount?.max ?? Infinity);
      });
    });
    const matches = (value: string) => filtered().filter((row) => !value || row.status === value);
    const result = createMemo(() => {
      const { group, sort } = state();
      const field = (row: Article) => (sort.field === "status" ? status(row) : row[sort.field]);
      return matches(tab()).sort(
        (a, b) =>
          (group && compare(a[group], b[group])) ||
          (sort.direction === "asc" ? 1 : -1) * compare(field(a), field(b)) ||
          compare(b.id, a.id),
      );
    });
    const request = createMemo(() => ({ state: state(), scope: scope(), stock: stock(), rows: result() }));
    // The first 18 returns belong to Anton Keller, who has 19 in total.
    function page(source: ReturnType<typeof request>, offset = 0) {
      const items = source.rows.slice(offset, offset + 18);
      const end = offset + items.length;
      return { source, items, next: end < source.rows.length ? end : undefined };
    }
    const [failedStart, setFailedStart] = createSignal(list.scene === "initialError");
    let failNext = list.scene === "pageError";
    let failSort = list.scene === "sortError";
    const pages = query.createInfinite({
      source: request,
      initial: failedStart() ? undefined : { source: request(), pages: [page(request())] },
      enabled: () => !failedStart(),
      getNextCursor: (part) => part.next,
      loadPage: async (source, { cursor, abortSignal }) => {
        // Simulate a slow first sort or an interrupted continuation. A retry succeeds.
        const sorting = !cursor && failSort && source.state.sort !== initial.state.sort;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, cursor || sorting ? 420 : 100);
          abortSignal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(abortSignal.reason);
            },
            { once: true },
          );
        });
        if (sorting || (cursor && failNext)) {
          if (sorting) failSort = false;
          else failNext = false;
          throw new Error("Connection lost");
        }
        return page(source, cursor);
      },
    });
    // The query cancels superseded requests. Its last page set is safe to show only for the same
    // catalogue, permissions, filters and grouping. A move to another location changes the stock.
    const displayed = createMemo(() => {
      const previous = pages.pages()[0]?.source;
      return previous?.stock === stock() && previous.scope === scope() && previous.state.group === state().group ? previous : undefined;
    });
    const pending = createMemo(() => !failedStart() && pages.pages()[0]?.source !== request());
    const loading = () => pending() && !displayed();
    // Keep the space for the next page, but never request it with a cursor from the old order.
    const paging = { ...pages, loadingMore: () => pending() || pages.loadingMore(), error: () => (pending() ? null : pages.error()) };
    const order = tableOrder({
      query: declaration,
      state: () => displayed()?.state ?? state(),
      pending: () => (displayed() && pending() && !pages.error() ? state().sort : undefined),
      href: (next) => {
        const params = declaration.serialize(next);
        if (tab()) params.set("tab", tab());
        params.set("display", "list");
        return `?${params}`;
      },
      onChange: (next: ListQueryStateOf<typeof declaration>) => {
        setState(next);
      },
    });
    // The address follows the confirmed first page. Hash-only trips leave the mounted list alone.
    if (!list.person)
      onMount(() => {
        const read = (params: URLSearchParams) => (props.initial || params.has("display") ? readView(params, definition) : initial);
        const sameQuery = (other: ListQueryStateOf<typeof declaration>) =>
          declaration.serialize(other).toString() === declaration.serialize(state()).toString();
        const restore = (params: URLSearchParams) => {
          const next = read(params);
          batch(() => {
            if (!sameQuery(next.state)) setState(next.state);
            setTab(next.tab);
            setTiles(next.tiles);
          });
        };
        if (!props.initial) restore(new URLSearchParams(location.search));
        onCleanup(listenPopState(({ url }) => restore(url.searchParams)));
        createEffect(
          on(
            [pending, tiles],
            () => {
              if (pending() || failedStart() || address()) return;
              const previous = read(new URLSearchParams(location.search));
              if (previous.tiles === tiles() && previous.tab === tab() && sameQuery(previous.state)) return;
              const next = declaration.serialize(state(), location.search);
              next.set("display", tiles() ? "tiles" : "list");
              if (tab()) next.set("tab", tab());
              else next.delete("tab");
              const search = previous.state.search;
              const replace = !props.initial || !!(search && state().search && search !== state().search);
              navigate(`?${next}`, { replace, scroll: "manual", viewTransition: false });
            },
            { defer: true },
          ),
        );
      });
    const rows = createMemo(() => (displayed() ? pages.pages().flatMap((part) => part.items) : []));
    const selection = createCollectionSelection({
      ids: () => rows().map(id),
      initial: list.scene === "selected" ? rows().map(id) : undefined,
      scope: () => ({ key: scope(), total: result().length }),
    });
    const selected = createMemo(() => [...selection.selected()]);
    const [folds, setFolds] = createSignal<ReadonlySet<string>>(new Set());
    const counts = createMemo(() => {
      const field = state().group;
      const totals = new Map<string, number>();
      if (field) for (const row of result()) totals.set(row[field], (totals.get(row[field]) ?? 0) + 1);
      return totals;
    });
    const group = (row: Article): TableGroup => {
      const field = state().group!;
      const name = row[field];
      const key = `${field}:${name}`;
      return {
        key,
        head: () =>
          returning && field === "person" && !list.person ? (
            <Text href={personPath(name)} onNavigate={follow}>
              {name} <Icon name="arrow-up-right" />
            </Text>
          ) : (
            name
          ),
        count: counts().get(name)?.toString(),
        collapsed: folds().has(key),
        onCollapsedChange: (closed) =>
          setFolds((previous) => {
            const next = new Set(previous);
            if (closed) next.add(key);
            else next.delete(key);
            return next;
          }),
      };
    };

    const layout = createTableLayout<Article>({
      ...(!list.person && props.layout),
      columns: [
        {
          id: "title",
          title: "Items",
          mark,
          cell: (row) => ({ lines: [row.title, row.id] }),
          sort: order.by("title"),
          rest: true,
          hideable: false,
          width: { min: 178, default: 286 },
        },
        {
          id: "person",
          title: "Consignor",
          cell: (row) => row.person,
          sort: order.by("person"),
          from: 755,
          width: { min: 146, default: 200 },
        },
        {
          id: "consignment",
          title: "Consignment",
          cell: (row) => row.consignment,
          sort: order.by("consignment"),
          from: 1160,
          width: { min: 134, default: 148 },
        },
        {
          id: "location",
          title: "Location",
          cell: (row) => row.location,
          sort: order.by("location"),
          from: 930,
          width: { min: 102, default: 136 },
        },
        {
          id: "status",
          title: "Status",
          cell: badge,
          sort: order.by("status"),
          hideable: false,
          width: { min: 118, default: 156 },
        },
        { id: "day", title: dayLabel, cell: date, sort: order.by("day"), from: 1060, width: { min: 128, default: 148 } },
        { id: "amount", title: "Price", cell: price, sort: order.by("amount"), align: "end", from: 840, width: { min: 122, default: 144 } },
      ],
    });
    const tableWidth = () => layout.space() ?? Infinity;
    const menuInHead = () => !tiles() && tableWidth() >= 660 && tableWidth() < 768;
    // On the phone the filter sheet holds the order, so the views keep the whole head.
    const sortWithoutHeader = () =>
      tableWidth() >= 660 &&
      (tiles() ||
        layout
          .columns()
          .some((column) => column.sort?.direction && !layout.visible(column) && !layout.value().hidden?.includes(column.id)));
    const open = (row: Article) => ({ href: articlePath(row, list.person), onNavigate: follow });
    const quick = (row: Article) => ({ icon: "info-circle", label: `Quick view ${row.id}`, onClick: () => setPreview(row) });
    const tileRows = createMemo(() => new Map(rows().map((row) => [row.id, row])));
    const items = mapArray(
      rows,
      (row): Tile => ({
        ...mark(row),
        ...open(row),
        action: quick(row),
        key: row.id,
        title: row.title,
        meta: `${row.id} · ${price(row)} · ${status(row)}`,
      }),
    );
    const toast = useToast();
    const [destination, setDestination] = createSignal<string>();
    const move = () => {
      const location = destination();
      const choice = selection.value();
      if (!writable || !location || (choice.kind === "all" && choice.scope !== scope())) return;
      // The service rechecks the scope and resolves the exceptions against the whole result.
      const keys = new Set(choice.kind === "all" ? choice.except : choice.ids);
      const moving = new Set(result().filter((row) => keys.has(row.id) !== (choice.kind === "all")));
      batch(() => {
        setStock((before) => before.map((row) => (moving.has(row) ? { ...row, location } : row)));
        setDestination();
        selection.clear();
      });
      toast(`Location of ${moving.size} items changed to “${location}”.`, { status: "ok" });
    };
    // Only the first item visible in the old presentation travels across the switch.
    const scrollKey = createUniqueId();
    let initialKey = list.scene === "paging" || list.scene === "pageError" ? rows().at(-1)?.id : undefined;
    let anchoredResult = result();
    function changeView(next: boolean) {
      if (next === tiles()) return;
      const pane = document.querySelector(`[data-scroll-preserve="${scrollKey}"]`);
      // Sticky columns and group headings can cover a link even inside the pane.
      const link = Array.from(pane?.querySelectorAll('a[href*="/items/"]') ?? []).find((item) => {
        const box = item.getBoundingClientRect();
        return box.width > 0 && item.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      });
      const href = link?.getAttribute("href");
      anchoredResult = result();
      initialKey = rows().find((row) => articlePath(row, list.person) === href)?.id;
      setTiles(next);
      if (next && href)
        queueMicrotask(() => pane?.querySelector(`a[href="${href}"]`)?.closest('[role="listitem"]')?.scrollIntoView({ block: "start" }));
    }
    const previousCount = () => (pages.pages().length ? pages.pages().reduce((sum, page) => sum + page.items.length, 0) : 3);
    // Placeholders for one screen: the next result starts at its top.
    const placeholders = () => Math.min(previousCount(), 8);
    // Keep the confirmed term when an empty result loads again.
    const term = () => pages.pages()[0]?.source.state.search;
    const sortFailed = createMemo<boolean>(
      (previous) => !!displayed() && pending() && (!!pages.error() || (previous && pages.refreshing())),
      false,
    );
    const failed = () => failedStart() || (pages.error() && loading());
    let input: HTMLInputElement | HTMLTextAreaElement | undefined;
    const search = (text: string) => {
      const next = declaration.set(state(), "q", text);
      if (next) setState(next);
      else if (input) input.value = state().search ?? "";
    };
    // The words in the empty state leave with it, so the search takes the focus.
    const clearSearch = () => {
      search("");
      input?.focus();
    };
    const heading = list.person ? `Returns to ${list.person}` : title;
    return (
      <Pane
        label={heading}
        detail={!!list.person}
        back={list.person ? { label: "All returns", href: listPath, onNavigate: () => back("") } : undefined}
        scrollKey={scrollKey}
        head={
          <Bar
            start={
              <>
                <Show when={list.person}>
                  <Text type="lead">{heading}</Text>
                </Show>
                <Tabs
                  label="Status"
                  items={[{ value: "", label: "All" }, ...stages].map(({ value, label }) => ({
                    label,
                    count: value !== tab() || failed() || loading() ? undefined : matches(value).length,
                    current: value === tab(),
                    onClick: () => setTab(value),
                  }))}
                />
              </>
            }
            end={
              <>
                <Show when={sortWithoutHeader()}>
                  <ListOrder query={declaration} state={state()} history="manual" onChange={setState} sort="icon" grouping={false} />
                </Show>
                <Show when={menuInHead()}>
                  <ColumnMenu layout={layout} />
                </Show>
                <Show when={list.person}>
                  <Button icon="x" variant="ghost" label="Close" closes href={listPath} onNavigate={() => back("")} />
                </Show>
                <Tools label="View">
                  <Button variant="ghost" icon="layout-list" label="List" pressed={!tiles()} onClick={() => changeView(false)} />
                  <Button variant="ghost" icon="layout-grid" label="Tiles" pressed={tiles()} onClick={() => changeView(true)} />
                </Tools>
              </>
            }
          />
        }
        status={
          <FilterBar
            statements="below"
            query={declaration}
            history="manual"
            state={state()}
            onChange={setState}
            search={
              <Input
                ref={input}
                type="search"
                icon="search"
                label="Search items"
                placeholder={tableWidth() < 660 ? "Search" : "Item, number or person"}
                value={state().search ?? ""}
                onInput={search}
              />
            }
            icons={{ status: "circle-dashed", amount: "currency-euro" }}
            sheetResults={`${result().length} items`}
            resultsState={failed() ? "error" : loading() ? "loading" : undefined}
            quick={<ListOrder query={declaration} state={state()} history="manual" onChange={setState} sort={false} />}
            end={
              <Show when={!tiles() && !menuInHead()}>
                <ColumnMenu layout={layout} />
              </Show>
            }
          />
        }
      >
        <Show when={sortFailed()}>
          <Notice tone="bad" actions={[{ label: "Try again", onClick: () => void pages.refresh() }]}>
            The items could not be sorted again.
          </Notice>
        </Show>
        <Switch>
          <Match when={failed()}>
            <Failed
              illustration={<Illustration name="error" />}
              title="Items not loaded"
              text="You can {action} with the same filters."
              retryLabel="try again"
              onRetry={() => (failedStart() ? setFailedStart(false) : void pages.refresh())}
            />
          </Match>
          <Match when={previousCount() === 0}>
            {term() ? (
              <Empty
                fill
                illustration={<Illustration name="search" />}
                title={`No matches for “${term()}”`}
                text="You can {action} or enter another term."
                inlineAction={{ label: "clear the search", onClick: clearSearch }}
              />
            ) : (
              <Empty
                fill
                illustration={<Illustration name="filter" />}
                title="No items match these filters"
                text="You can {action} to see more results."
                inlineAction={{ label: "clear the filters", onClick: () => setState({ ...state(), filters: declaration.reset().filters }) }}
              />
            )}
          </Match>
          <Match when={loading()}>
            <Show
              when={tiles()}
              fallback={<Table label={heading} rows={[]} columns={layout} loading={{ rows: placeholders(), lines: 2 }} />}
            >
              <Loading rows={placeholders()} lines={2} />
            </Show>
          </Match>
          <Match when={tiles()}>
            <Tiles
              variant="media"
              perRow={4}
              label={heading}
              items={items()}
              titleLines={2}
              paging={paging}
              group={state().group ? (tile) => group(tileRows().get(tile.key!)!) : undefined}
              select={writable ? { selected: selected(), onChange: selection.toggle } : undefined}
            />
          </Match>
          <Match when={!tiles()}>
            <Table
              label={heading}
              rows={rows()}
              rowKey={id}
              columns={layout}
              group={state().group ? group : undefined}
              virtual={{ lines: 2, initialKey: displayed()?.rows === anchoredResult ? initialKey : undefined }}
              paging={paging}
              current={current()?.id}
              open={open}
              rowAction={quick}
              phone={(row) => ({ mark: mark(row), lines: [row.title, row.person], time: badge(row), marks: price(row) })}
              select={
                writable
                  ? {
                      selected: selected(),
                      onChange: selection.replace,
                      all: "Select all loaded items",
                      row: (row) => `Select ${row.title} ${row.id}`,
                    }
                  : undefined
              }
            />
          </Match>
        </Switch>
        <Show when={writable}>
          <SelectionBar
            count={selection.count()}
            all={
              selection.count() < result().length || selection.allResultsSelected()
                ? {
                    total: result().length,
                    selected: selection.allResultsSelected(),
                    onSelect: selection.selectAllResults,
                  }
                : undefined
            }
            actions={[{ icon: "map-pin", label: "Change location", onClick: () => setDestination("") }]}
            onClear={selection.clear}
          />
          <Dialog
            title="Change location"
            status={`${selection.count()} items selected`}
            open={destination() !== undefined}
            onOpenChange={(open) => !open && setDestination()}
            foot={
              <>
                <Button onClick={() => setDestination()}>Cancel</Button>
                <Button variant="primary" disabled={!destination()} onClick={move}>
                  Change location
                </Button>
              </>
            }
          >
            <SegmentedControl
              label="New location"
              value={destination()}
              onChange={setDestination}
              wide
              options={locations.slice(0, 3).map((label) => ({ label, value: label }))}
            />
          </Dialog>
        </Show>
      </Pane>
    );
  }

  const closeArticle = () => back(person() ? parent() : "");
  const target = () => (person() ? parent() : listPath);
  return (
    <Workspace>
      <Pane.Split scrollKey={returning ? "returns" : "items"}>
        <Catalogue scene={props.scene} />
        <Show when={!current() && person()} keyed>
          {(name) => <Catalogue person={name} />}
        </Show>
        <Show when={current()}>
          {(row) => (
            <Pane
              detail
              label={row().title}
              back={{ label: person() ? `Returns to ${person()}` : title, href: target(), onNavigate: closeArticle }}
              head={
                <Bar
                  start={<Text type="lead">{row().title}</Text>}
                  end={<Button variant="ghost" icon="x" label="Close" closes href={target()} onNavigate={closeArticle} />}
                />
              }
            >
              <Preview label={row().title} icon="photo" image={row().image} />
              <Facts
                items={[
                  { label: "Number", value: row().id },
                  { label: "Consignor", value: row().person },
                  { label: "Consignment", value: row().consignment },
                  { label: "Location", value: row().location },
                  { label: "Status", value: badge(row()) },
                  { label: dayLabel, value: date(row()) },
                  { label: "Price", value: price(row()) },
                ]}
              />
            </Pane>
          )}
        </Show>
      </Pane.Split>
      <Dialog open={!!preview()} title="Quick view" onOpenChange={(open) => !open && setPreview()} foot={null}>
        <Show when={preview()}>
          {(row) => (
            <>
              <Preview label={row().title} icon="photo" image={row().image} />
              <Facts
                items={[
                  {
                    label: "Item",
                    value: (
                      <Text href={articlePath(row(), person())} onNavigate={follow}>
                        {row().title}
                      </Text>
                    ),
                  },
                  { label: "Price", value: price(row()) },
                ]}
              />
            </>
          )}
        </Show>
      </Dialog>
    </Workspace>
  );
}

export const states = {
  grouped: () => <ArticleTable scene="grouped" />,
  returns: () => <ArticleTable scene="returns" />,
  selected: () => <ArticleTable scene="selected" />,
  tiles: () => <ArticleTable scene="tiles" />,
  readOnly: () => <ArticleTable scene="readOnly" />,
  paging: () => <ArticleTable scene="paging" />,
  pageError: () => <ArticleTable scene="pageError" />,
  sortError: () => <ArticleTable scene="sortError" />,
  initialError: () => <ArticleTable scene="initialError" />,
  empty: () => <ArticleTable scene="empty" />,
};
