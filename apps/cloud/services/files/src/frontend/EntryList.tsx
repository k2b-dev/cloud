import { useLocale } from "@k2b/ui";
import { type Column, FileName, Menu, type MenuEntry, type RowsHandle, Table, type Tile, Tiles, Tools } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import type { FolderItem } from "../contracts";
import { entrySign } from "./entry-sign";
import type { createFolderList, Shown } from "./folder-list";
import { listPlace } from "./list-place";
import { useFilesMessages } from "./messages";
import { contentHref, type Place } from "./place";
import { rowDates } from "./row-dates";
import { fileSize } from "./sizes";

/** What the page does with the list from outside. */
export type EntryListHandle = {
  /** The entry that has the focus, by its link. */
  focused: () => string | null;
  /** Brings an entry into view and gives it the focus. */
  reveal: (id: string) => void;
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
  const [table, setTable] = createSignal<RowsHandle>();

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
  const run = (item: FolderItem) => (item.type === "folder" ? props.onOpen(item) : props.onDownload(item));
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
  createEffect(on(listShown, () => setDrawn(TILES), { defer: true }));
  const tiles = createMemo((): Tile[] =>
    props.tiles
      ? props.shown.items.slice(0, drawn()).map((item) => ({
          key: item.id,
          title: item.name,
          fileName: item.type === "file",
          ...signOf(item),
          meta: item.type === "folder" ? t().folder : size(item),
          href: hrefOf(item),
          onNavigate: () => run(item),
          menu: menuOf(item),
        }))
      : [],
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

  // ── The focus ──
  const idOf = (element: Element | null) => {
    if (!element || !listPlace()?.contains(element)) return null;
    const link = element.closest(".k2-row, tr, [role=listitem]")?.querySelector("a[href]") ?? element.closest("a[href]");
    return link?.getAttribute("href")?.match(/\/(?:files|entries)\/([0-9a-f-]{36})/)?.[1] ?? null;
  };
  onMount(() =>
    props.ref({
      focused: () => idOf(document.activeElement),
      reveal(id) {
        if (!props.tiles) return void table()?.reveal(id);
        const index = props.shown.items.findIndex((item) => item.id === id);
        if (index >= drawn()) setDrawn(index + 1);
        queueMicrotask(() => {
          const link = [...(listPlace()?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? [])].find((each) => idOf(each) === id);
          link?.focus({ preventScroll: true });
          link?.scrollIntoView({ block: "nearest" });
        });
      },
    }),
  );
  /** End means the end of the folder, also while its last rows are still loading: the focus follows them there. */
  let toEnd: string | null = null;
  const keys = (event: KeyboardEvent) => {
    toEnd = null;
    if (event.key === "End" && !props.shown.complete && !props.tiles) toEnd = props.shown.items.at(-1)?.id ?? null;
  };
  createEffect(() => {
    const { items, complete } = props.shown;
    if (!toEnd) return;
    const focused = idOf(document.activeElement);
    const last = items.at(-1);
    if (focused !== toEnd || !last) {
      toEnd = null;
      return;
    }
    queueMicrotask(() => table()?.reveal(last.id));
    toEnd = complete ? null : last.id;
  });
  onMount(() => {
    // Before the list's own keys, which move the focus.
    document.addEventListener("keydown", keys, { capture: true });
    onCleanup(() => document.removeEventListener("keydown", keys, { capture: true }));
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
        virtual={{ restoreKey: `files:${props.shown.key}` }}
        paging={props.paging}
        open={(item) => ({ href: hrefOf(item), onNavigate: () => run(item) })}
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
