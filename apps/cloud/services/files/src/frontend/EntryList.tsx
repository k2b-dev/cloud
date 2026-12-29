import { linkClick } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { type Column, FileName, Menu, type MenuEntry, Table, type TableHandle, type Tile, Tiles, Tools } from "@k2b/ui/v2";
import { createComputed, createEffect, createMemo, createSignal, mapArray, on, onCleanup, onMount, Show } from "solid-js";
import type { FolderItem } from "../contracts";
import type { Calm } from "./calm";
import { entrySign } from "./entry-sign";
import type { createFolderList, Shown } from "./folder-list";
import { listPlace } from "./list-place";
import { useFilesMessages } from "./messages";
import { contentHref, type Place } from "./place";
import { type Spot, withNeighbors } from "./place-memory";
import { rowDates } from "./row-dates";
import { fileSize } from "./sizes";

/** What the page does with the list from outside. */
export type EntryListHandle = {
  /** Where the person stands: the focus and, for tiles, the first entry in sight. The table remembers its own place. */
  spot: () => Spot;
  /** Gives an entry the focus: with `reveal` the list also moves until the entry is in view. */
  focus: (id: string, reveal: boolean) => void;
};

/** How many tiles are drawn at first, and how many more each time somebody scrolls to the end. */
const TILES = 200;

export type EntryListProps = {
  ref: (handle: EntryListHandle) => void;
  shown: Shown;
  tiles: boolean;
  /** The order the person asked for last. */
  sort: Pick<Place, "sort" | "direction">;
  marked: string | null;
  /** The folder that is on its way; its own sign turns. */
  opening: string | null;
  now: string;
  timeZone: string;
  writable: boolean;
  calm: Calm;
  /** The tiles come back to this place; `null` starts them at the top. */
  top: Spot["top"];
  paging: ReturnType<typeof createFolderList>["paging"];
  href: (id: string) => string;
  sortHref: (sort: Place["sort"]) => string;
  onSort: (sort: Place["sort"]) => void;
  onOpen: (item: FolderItem) => void;
  onDownload: (item: FolderItem) => void;
  onRename: (item: FolderItem) => void;
};

const SORTS = ["name", null, "changed", "size"] as const;

/** The entries of one folder as a list or as tiles. Both open, download and rename the same entries with the same links. */
export const EntryList = (props: EntryListProps) => {
  const locale = useLocale();
  const t = useFilesMessages();
  const [table, setTable] = createSignal<TableHandle>();

  // The first picture is written with the server's clock; what is read later, with the reader's, so "Today" stays true.
  // It moves with the day and not with every change, so nothing in a row is drawn again for it.
  const dayOf = (at: string) => new Date(at).toLocaleDateString("en", { timeZone: props.timeZone });
  const [now, setNow] = createSignal(props.now, { equals: (a, b) => dayOf(a) === dayOf(b) });
  createEffect(
    on(
      () => props.shown,
      () => setNow(new Date().toISOString()),
      { defer: true },
    ),
  );
  const write = createMemo(() => {
    const words = { today: (time: string) => t().today(time), yesterday: (time: string) => t().yesterday(time) };
    return rowDates(locale(), { now: now(), timeZone: props.timeZone }, words);
  });
  const changed = (item: FolderItem) => write()(item.changedAt);
  const size = (item: FolderItem) => (item.size === null ? "" : fileSize(item.size, locale()));

  const hrefOf = (item: FolderItem) => (item.type === "folder" ? props.href(item.id) : contentHref(item.id));
  /** A folder opens in place. A file's link goes nowhere: `press` below saves the file, and no navigation begins or ends. */
  const openOf = (item: FolderItem) => ({
    href: hrefOf(item),
    onNavigate: item.type === "folder" ? () => props.onOpen(item) : undefined,
  });
  const signOf = (item: FolderItem) => {
    const sign = entrySign(item);
    return props.opening === item.id ? { ...sign, icon: "loader-2" } : sign;
  };
  /** The entry is the one the menu was opened for, also when the list changes under the open menu. */
  const menuOf = (item: FolderItem): MenuEntry[] => [
    item.type === "folder"
      ? { label: t().open, icon: "folder-open", href: props.href(item.id), onNavigate: () => props.onOpen(item) }
      : { label: t().download, icon: "download", onClick: () => props.onDownload(item) },
    ...(props.writable ? [{ label: t().rename, icon: "pencil", key: "F2", onClick: () => props.onRename(item) }] : []),
  ];
  const nameOf = (item: FolderItem) =>
    item.type === "folder" ? <span title={item.name}>{item.name}</span> : <FileName name={item.name} />;

  const listShown = createMemo(() => props.shown.key);
  const sortOf = (sort: Place["sort"]) => {
    const [shownSort, shownDirection] = listShown().split("|").slice(1);
    const way = (direction: string | undefined) => (direction === "desc" ? ("descending" as const) : ("ascending" as const));
    const waits = props.sort.sort !== shownSort || props.sort.direction !== shownDirection;
    return {
      direction: shownSort === sort ? way(shownDirection) : undefined,
      pending: waits && props.sort.sort === sort ? way(props.sort.direction) : undefined,
      href: props.sortHref(sort),
      onNavigate: () => props.onSort(sort),
    };
  };
  const sorted = () => {
    const [, sort, direction] = listShown().split("|");
    return {
      column: Math.max(
        0,
        SORTS.findIndex((each) => each === sort),
      ),
      direction: direction === "desc" ? ("descending" as const) : ("ascending" as const),
    };
  };
  // The columns stay the same objects while the rows and their order change: a new one would draw its cells again and
  // take the focus out of the list.
  const columns = createMemo((): Column<FolderItem>[] => [
    {
      title: t().name,
      rest: true,
      width: { min: 200, default: 320 },
      mark: signOf,
      cell: nameOf,
      get sort() {
        return sortOf("name");
      },
    },
    { title: t().changedBy, width: { min: 110, default: 160 }, cell: (item) => item.changedBy ?? "" },
    {
      title: t().changed,
      width: { min: 120, default: 160 },
      cell: (item) => <span title={changed(item).exact}>{changed(item).text}</span>,
      get sort() {
        return sortOf("changed");
      },
    },
    {
      title: t().size,
      align: "end",
      width: { min: 72, default: 100 },
      cell: size,
      get sort() {
        return sortOf("size");
      },
    },
  ]);

  // ── Tiles: only as many as somebody has scrolled to ──
  const [drawn, setDrawn] = createSignal(TILES);
  createComputed(
    on(
      () => props.shown.place.visit,
      (now, before) => {
        // A live change of the same folder keeps the tiles somebody has scrolled to.
        if (now !== before) setDrawn(TILES);
      },
      { defer: true },
    ),
  );
  const items = createMemo(() => new Map(props.shown.items.map((item) => [item.id, item])));
  // A tile is made once for each entry and reads what changes about it, so its element, its focus and its open menu stay.
  const tiles = mapArray(
    () => (props.tiles ? props.shown.items.slice(0, drawn()).map(({ id }) => id) : []),
    (id): Tile => {
      const item = createMemo((before: FolderItem) => items().get(id) ?? before, items().get(id)!);
      return {
        key: id,
        get title() {
          return item().name;
        },
        get fileName() {
          return item().type === "file";
        },
        get icon() {
          return signOf(item()).icon;
        },
        get color() {
          return signOf(item()).color;
        },
        get meta() {
          return item().type === "folder" ? t().folder : size(item());
        },
        get href() {
          return hrefOf(item());
        },
        get onNavigate() {
          return openOf(item()).onNavigate;
        },
        get menu() {
          return menuOf(item());
        },
      };
    },
  );
  const tilePaging = {
    hasMore: () => drawn() < props.shown.items.length || props.paging.hasMore(),
    loadingMore: props.paging.loadingMore,
    error: props.paging.error,
    async loadMore() {
      if (drawn() < props.shown.items.length) setDrawn((count) => count + TILES);
      else await props.paging.loadMore();
    },
  };

  // ── The focus and the place ──
  const idOf = (element: Element | null) => {
    if (!element || !listPlace()?.contains(element)) return null;
    const link = element.closest(".k2-row, tr, [role=listitem]")?.querySelector("a[href]") ?? element.closest("a[href]");
    return link?.getAttribute("href")?.match(/\/(?:files|entries)\/([0-9a-f-]{36})/)?.[1] ?? null;
  };
  const focused = () => idOf(document.activeElement);
  const neighbors = (entries: readonly FolderItem[], id: string) =>
    withNeighbors(
      entries.map((item) => item.id),
      id,
    );
  const nowhere = () => !document.activeElement || document.activeElement === document.body;
  /** The drawn tiles in the order of the entries. */
  const tileElements = () => (props.tiles ? [...(listPlace()?.querySelectorAll<HTMLElement>(":scope > [role=listitem]") ?? [])] : []);
  const scroller = () => listPlace()?.closest<HTMLElement>("[data-scroll-preserve]");
  const tileTop = (tile: HTMLElement) => tile.getBoundingClientRect().top - (scroller()?.getBoundingClientRect().top ?? 0);
  const topTile = (entries: readonly FolderItem[]): Spot["top"] => {
    if (!scroller()?.scrollTop) return null;
    const elements = tileElements();
    const index = elements.findIndex((tile) => tileTop(tile) >= 0);
    const id = entries[index]?.id;
    return id ? { ids: neighbors(entries, id), at: tileTop(elements[index]!) } : null;
  };
  /** Puts the tiles where `top` says; false while its entry is not there yet. */
  const standAt = (top: NonNullable<Spot["top"]>): boolean => {
    const index = top.ids.map((id) => props.shown.items.findIndex((item) => item.id === id)).find((each) => each >= 0) ?? -1;
    if (index < 0) return props.shown.complete;
    if (index >= drawn()) setDrawn(index + TILES);
    const [tile, area] = [tileElements()[index], scroller()];
    if (tile && area) area.scrollTop += tileTop(tile) - top.at;
    return true;
  };
  const focus = (id: string, reveal: boolean) => {
    if (!props.tiles) return void (reveal ? table()?.reveal(id) : table()?.focus(id));
    const index = props.shown.items.findIndex((item) => item.id === id);
    if (index < 0) return;
    if (index >= drawn()) setDrawn(index + 1);
    const link = tileElements()[index]?.querySelector<HTMLElement>("a[href]");
    link?.focus({ preventScroll: true });
    if (reveal) link?.closest("[role=listitem]")?.scrollIntoView({ block: "nearest" });
  };
  onMount(() =>
    props.ref({
      spot() {
        const id = focused();
        return { focus: id ? neighbors(props.shown.items, id) : [], top: topTile(props.shown.items) };
      },
      focus,
    }),
  );
  // A live change leaves the place and the focus where they are. The table keeps its own place; tiles stand here.
  let held: Spot | undefined;
  /** The place the tiles are on their way to, until its entry has loaded or the person goes on by themselves. */
  let wanted: { top: NonNullable<Spot["top"]>; untouched: () => boolean } | undefined;
  createComputed(
    on(
      () => props.shown,
      (now, before) => {
        // The page still shows the entries from before.
        const id = before && now.place.visit === before.place.visit ? focused() : null;
        held =
          before && now.place.visit === before.place.visit
            ? { focus: id ? neighbors(before.items, id) : [], top: topTile(before.items) }
            : undefined;
      },
    ),
  );
  createEffect(
    on([() => props.shown, () => props.tiles], ([shown, tiles], before) => {
      if (tiles && (!before || !before[1] || before[0].place.visit !== shown.place.visit)) {
        wanted = props.top ? { top: props.top, untouched: props.calm.since() } : undefined;
        const area = scroller();
        if (before && area && !wanted) area.scrollTop = 0;
      } else if (held) {
        if (held.top) standAt(held.top);
        const next = held.focus.find((id) => items().has(id));
        if (next && nowhere()) focus(next, false);
      }
      held = undefined;
      if (wanted && (!wanted.untouched() || standAt(wanted.top))) wanted = undefined;
    }),
  );
  /** End means the end of the folder, also while its last rows are still loading: the focus follows them there. */
  let toEnd: (() => boolean) | undefined;
  const keys = (event: KeyboardEvent) => {
    toEnd = undefined;
    const id = focused();
    if (!id || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!(event.target instanceof Element) || !event.target.closest("a[href]")) return;
    if (event.key === "End" && !props.shown.complete) toEnd = props.calm.since();
    if (!props.tiles) return;
    const last = props.shown.items.length - 1;
    const elements = tileElements();
    const columns = elements.findIndex((tile) => tile.offsetTop !== elements[0]!.offsetTop);
    const row = columns < 0 ? elements.length : columns;
    const at = props.shown.items.findIndex((item) => item.id === id);
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + row, ArrowUp: at - row, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    // Down from the row before the last one reaches the last tile; at an edge the focus stays.
    const to = next > last && Math.floor(at / row) < Math.floor(last / row) ? last : next;
    if (to >= 0 && to <= last) focus(props.shown.items[to]!.id, true);
  };
  createEffect(() => {
    const { items: rows, complete } = props.shown;
    const last = rows.at(-1);
    if (!toEnd || !last) return;
    const untouched = toEnd;
    if (complete || !untouched()) toEnd = undefined;
    if (untouched()) queueMicrotask(() => focus(last.id, true));
  });
  /** A plain click on a file saves it. No navigation begins with it, so a folder or an order on its way still arrives. */
  const press = (event: MouseEvent) => {
    const link = linkClick(event);
    const item = link && items().get(idOf(link) ?? "");
    if (item?.type !== "file" || link?.getAttribute("href") !== contentHref(item.id)) return;
    event.preventDefault();
    props.onDownload(item);
  };
  onMount(() => {
    // Before the list's own keys, which move the focus.
    document.addEventListener("keydown", keys, { capture: true });
    document.addEventListener("click", press);
    onCleanup(() => {
      document.removeEventListener("keydown", keys, { capture: true });
      document.removeEventListener("click", press);
    });
  });

  return (
    <Show when={!props.tiles} fallback={<Tiles variant="media" label={t().app} items={tiles()} paging={tilePaging} />}>
      <Table
        ref={setTable}
        label={t().app}
        columns={columns()}
        rows={props.shown.items}
        rowKey={(item) => item.id}
        current={props.marked ?? undefined}
        sort={sorted()}
        virtual={{ restoreKey: `files:${props.shown.place.visit}:${props.shown.key}`, initialKey: props.shown.items[0]?.id }}
        paging={props.paging}
        open={openOf}
        menu={menuOf}
        phone={(item) => ({
          mark: signOf(item),
          lines: [nameOf(item), [changed(item).text, size(item)].filter(Boolean).join(" · ")],
          marks: (
            <Tools>
              <Menu variant="ghost" icon="dots" label={t().actionsFor({ name: item.name })} items={menuOf(item)} />
            </Tools>
          ),
        })}
      />
    </Show>
  );
};
