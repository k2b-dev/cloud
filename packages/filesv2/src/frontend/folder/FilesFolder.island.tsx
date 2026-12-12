import { refreshCurrentPath } from "@k2b/ssr/nav";
import { startOfDay, text } from "@k2b/stdlib";
import { query as queries } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  type Action,
  Avatar,
  Bar,
  Canvas,
  type Column,
  Empty,
  type EmptyProps,
  Failed,
  FilterBar,
  HeadSearch,
  Icon,
  Illustration,
  ListOrder,
  Notice,
  Pane,
  Path,
  Prose,
  Row,
  Section,
  SelectionBar,
  type SelectionAction,
  Table,
  Text,
  Tiles,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { apiClient } from "../../api/client";
import type { BaseSummary, FileEntry } from "../../contracts";
import { baseLabel } from "../base-label";
import { useBrowserMessages } from "../browser-messages";
import { apiFailure, FilesApiError } from "../file-preview";
import { NewsRow } from "../start/news-row.port";
import { type StartMessages, useStartMessages } from "../start/start-messages";
import { activityUrl, editorUrl } from "../urls";
import { entrySign, pictureOf } from "../v2/entry-sign";
import { createAction, FilesNav } from "../v2/files-nav";
import { storageIcon } from "../v2/files-places";
import { useFolderActionMessages } from "./folder-action-messages";
import { createFolderActions, isPdf } from "./folder-actions";
import { createFolderCreate } from "./folder-create";
import { createFolderDeeds } from "./folder-deeds";
import { type FolderMessages, useFolderMessages } from "./folder-messages";
import { type FilesFolderProps, type FolderLayout, keptLevels, TREE_RESTART } from "./folder-model";
import { type FolderListState, folderQuery, folderSearch, folderSearchQuery, folderState, listState } from "./folder-query";
import { FileDetail, FileGone } from "./file-detail";
import { createFolderUpload } from "./folder-upload";

const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");

/** One page of the folder's things or of a search's hits, as the API answers it. */
type FolderPage = { items: FileEntry[]; next: string | null; total?: number | null };

/** A continuation the server no longer takes (the folder changed below it): the list starts again from its start. */
const staleCursor = (error: unknown) => error instanceof FilesApiError && error.code === "cursor_invalid";

/**
 * A folder on v2 (cloud-dev/files-v2-mockup v4, images 01 and 10): its things grouped as folders and files, with who
 * changed them, whether they are shared and how large they are; as rows, tiles or levels. With a search the hits below
 * the folder stand in their place, each with the folder it lies in. The address holds the storage, the path, the kind
 * filter, the search, the order and the layout, so reload and back show the same.
 */
export default function FilesFolder(props: FilesFolderProps) {
  const t = useFolderMessages();
  const a = useFolderActionMessages();
  const s = useStartMessages();
  const b = useBrowserMessages();
  const locale = useLocale();
  // the folder's list and a search below it read the same address; only a search orders by relevance
  const listQuery = createMemo(() => folderQuery(locale()));
  const searchQuery = createMemo(() => folderSearchQuery(locale()));
  const label = (base: BaseSummary) => baseLabel(base, { personal: s().personal }, locale());
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const bytes = (value: number) => text.pprintBytes(value, { mode: "si", locale: locale() });

  // ── the address: everything of the list lives in it; a change loads the folder as the server reads it ──
  const pageParams = (path: string, layout: FolderLayout, open: readonly string[] = []) => {
    const params = new URLSearchParams({ base: props.base.id });
    if (path) params.set("path", path);
    if (layout !== "list") params.set("layout", layout);
    for (const level of open) params.append("open", level);
    return params;
  };
  const href = (state: FolderListState, layout: FolderLayout = props.layout, path = props.path) =>
    `/app/filesv2?${
      state.search
        ? searchQuery().serialize(state, pageParams(path, layout))
        : listQuery().serialize(folderState(state), pageParams(path, layout))
    }`;
  /** The list's state without its search, in the folder's own order. */
  const unsearched = () => listState(folderState({ ...props.state, search: undefined }));
  /** Another folder of the storage, in the same layout and order, without the search. */
  const folderHref = (path: string) => href(unsearched(), props.layout, path);
  const go = (state: FolderListState) => window.location.assign(href(state));

  // ── what the list asks for: the server read the same for its first page ──
  const sort = () => props.state.sort;
  const listing = () => {
    const order = sort();
    return {
      sort: order.field === "relevance" ? ("name" as const) : order.field,
      order: order.direction,
      type: props.state.filters.type ?? ("all" as const),
      groupFolders: "true" as const,
      facts: "1" as const,
    };
  };
  const readPage = async (path: string, cursor: string | undefined, signal: AbortSignal): Promise<FolderPage> => {
    const after = cursor ? { after: cursor } : {};
    const response = props.search
      ? await apiClient.bases[":baseId"].search.$get(
          {
            param: { baseId: props.base.id },
            query: { ...listing(), sort: sort().field, path, q: props.search.q, scope: "tree", ...after },
          },
          { init: { signal } },
        )
      : await apiClient.bases[":baseId"].entries.$get(
          { param: { baseId: props.base.id }, query: { ...listing(), path, ...after } },
          { init: { signal } },
        );
    if (!response.ok) await apiFailure(response, t().more);
    return response.json();
  };

  // ── the first page came with the page; later ones load as the list reaches its end ──
  // a folder that may not be read or is not there has no things to load: its page says so instead
  const first = (): FolderPage | null => (props.missing ? { items: [], next: null } : props.search ? props.search.result : props.directory);
  const pages = queries.createInfinite({
    source: () => href(props.state),
    initial: first() ? { source: href(props.state), pages: [first()!] } : undefined,
    loadPage: (_source, { cursor, abortSignal }) => readPage(props.path, cursor ?? undefined, abortSignal),
    getNextCursor: (page: FolderPage) => page.next,
  });
  // a stale continuation starts the list again with a fresh first page, in the table, the tiles and their retry alike
  // ...once: a second stale continuation in a row stops and says so, and the person's retry may start again once
  let restarted = false;
  const continuation = {
    hasMore: pages.hasMore,
    loadingMore: pages.loadingMore,
    error: pages.error,
    loadMore: async () => {
      await pages.loadMore();
      if (!staleCursor(pages.error())) return;
      if (restarted) {
        restarted = false;
        return;
      }
      restarted = true;
      await pages.refresh();
    },
  };
  const loaded = () => pages.pages().length > 0;
  const entries = createMemo(() => pages.pages().flatMap((page) => page.items));
  const results = () => {
    const count = pages.hasMore() ? `${number(entries().length)}+` : number(entries().length);
    if (props.search) {
      const total = pages.pages()[0]?.total;
      return t().hitCount(total === null || total === undefined ? count : number(total));
    }
    const size = entries().reduce((sum, entry) => sum + (entry.directory ? 0 : entry.size), 0);
    return size > 0 ? t().entriesSize({ count, size: bytes(size) }) : t().entries(count);
  };

  // ── what a row says ──
  const time = (iso: string) => {
    const at = new Date(iso);
    const clock = new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, hour: "2-digit", minute: "2-digit" }).format(at);
    const today = startOfDay(new Date(props.now), { timeZone: props.timeZone });
    const yesterday = startOfDay(new Date(today.getTime() - 1), { timeZone: props.timeZone });
    if (at >= today) return t().today(clock);
    if (at >= yesterday) return t().yesterday(clock);
    return new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).format(at);
  };
  /** When something changed, in the side column's short words: the time today, "gestern", or the day. */
  const newsTime = (iso: string) => {
    const at = new Date(iso);
    const today = startOfDay(new Date(props.now), { timeZone: props.timeZone });
    const yesterday = startOfDay(new Date(today.getTime() - 1), { timeZone: props.timeZone });
    if (at >= today) return new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, hour: "2-digit", minute: "2-digit" }).format(at);
    if (at >= yesterday) return t().yesterdayShort;
    return new Intl.DateTimeFormat(locale(), { timeZone: props.timeZone, day: "2-digit", month: "2-digit" }).format(at);
  };
  const shared = (entry: FileEntry) => {
    const links = entry.facts?.links ?? 0;
    return links === 0 ? (
      ""
    ) : (
      <Text muted>
        <Icon name="link" /> {links === 1 ? t().link : t().links(links)}
      </Text>
    );
  };
  /** Where a hit lies: its folder's name, or the storage's at the top. */
  const place = (entry: FileEntry) => t().inFolder(parentOf(entry.path).split("/").at(-1) || label(props.base));
  /** A folder opens as this page, in the same layout; a file beside its folder (its detail is the old page). */
  /** A file opens beside its folder (image 02), in the same layout, order and search; Close leads back without it. */
  const fileHref = (path: string) => {
    const address = new URL(href(props.state), "http://files.invalid");
    address.searchParams.set("file", path);
    return `${address.pathname}${address.search}`;
  };
  const openHref = (entry: FileEntry) => (entry.directory ? folderHref(entry.path) : fileHref(entry.path));
  /** A folder and a file both swap the page: the folder's page shows the file beside it. */
  const opens = (entry: FileEntry) => ({ href: openHref(entry) });
  const mark = (entry: FileEntry) => ({ ...entrySign(entry), image: pictureOf(props.base.id, entry, "small") });
  const meta = (entry: FileEntry) =>
    [
      props.search ? place(entry) : undefined,
      entry.facts?.author?.name.split(" ")[0],
      time(entry.modified),
      entry.directory ? undefined : bytes(entry.size),
      entry.facts?.links ? t().link : undefined,
    ]
      .filter(Boolean)
      .join(" · ");

  const columns: Column<FileEntry>[] = [
    {
      title: t().name,
      rest: true,
      width: { min: 220, default: 320 },
      mark,
      cell: (entry) => (props.search ? { lines: [entry.name, place(entry)] } : entry.name),
    },
    {
      title: t().changed,
      width: { min: 150, default: 190 },
      drop: true,
      avatar: (entry) => (entry.facts?.author ? { name: entry.facts.author.name } : undefined),
      cell: (entry) => time(entry.modified),
    },
    { title: t().shared, width: { min: 90, default: 110 }, drop: true, cell: shared },
    { title: t().size, width: { fixed: 100 }, align: "end", drop: true, cell: (entry) => (entry.directory ? "" : bytes(entry.size)) },
  ];
  const groupOf = (entry: FileEntry) => {
    if (props.search) {
      const total = pages.pages()[0]?.total;
      return { key: "hits", head: () => t().hits, meta: total === null || total === undefined ? number(entries().length) : number(total) };
    }
    const folders = entries().filter((item) => item.directory).length;
    return entry.directory
      ? { key: "folders", head: () => t().folders, meta: number(folders) }
      : { key: "files", head: () => t().files, meta: number(entries().length - folders) };
  };

  // ── levels: a folder opens its things in place, page by page, in the list's own kind and order. The open levels
  // stand in the address (`open`, below the folder), so a reload reads their first pages and shows them open again ──
  const [children, setChildren] = createSignal<ReadonlyMap<string, FolderPage>>(new Map(props.open));
  const [expanded, setExpanded] = createSignal<readonly string[]>(props.open.map(([path]) => path));
  const below = (path: string) => (props.path ? path.slice(props.path.length + 1) : path);
  /** The open levels in the order they were opened; the address keeps at most OPEN_LEVELS of them (`keptLevels`). */
  let opened = props.open.map(([path]) => path);
  const expand = (keys: string[]) => {
    setExpanded(keys);
    opened = [...opened.filter((key) => keys.includes(key)), ...keys.filter((key) => !opened.includes(key))];
    // the address keeps them in place, by path; Back still leads to the page before
    const url = new URL(window.location.href);
    url.searchParams.delete("open");
    for (const key of keptLevels(props.path, opened).map(below)) url.searchParams.append("open", key);
    history.replaceState(history.state, "", url);
  };
  /** Levels that started again after a stale continuation; a second one in a row stops the level, until a retry. */
  const restartedLevels = new Set<string>();
  const loadChildren = async (entry: Pick<FileEntry, "path">, signal: AbortSignal, after?: string): Promise<void> => {
    // an open level the server could not read stands open without its things (`TREE_RESTART`): its first page loads
    // here, and a failure shows on its row of more with a retry
    const from = after === TREE_RESTART ? undefined : after;
    const page = await readPage(entry.path, from, signal).catch((error: unknown) => {
      // a level whose continuation went stale starts again from its first page, once
      if (from && staleCursor(error) && !restartedLevels.has(entry.path)) return null;
      restartedLevels.delete(entry.path);
      throw error;
    });
    if (!page) {
      restartedLevels.add(entry.path);
      return loadChildren(entry, signal);
    }
    setChildren((current) =>
      new Map(current).set(entry.path, {
        items: [...(from ? (current.get(entry.path)?.items ?? []) : []), ...page.items],
        next: page.next,
      }),
    );
  };

  // ── a search goes through the address. One Files does not take shows the whole folder there, its words in the field
  // and a note why (the server reads it so: `readFolderAddress`); a search that stood before leaves ──
  const search = (text: string) => {
    const checked = folderSearch(text);
    if (checked && "refused" in checked) {
      const address = new URL(href(unsearched()), window.location.origin);
      address.searchParams.set("q", checked.refused);
      return window.location.assign(`${address.pathname}${address.search}`);
    }
    // a new search starts with its best hits; leaving it returns to the folder's own order
    go(checked ? { ...unsearched(), search: checked.q, sort: searchQuery().reset().sort } : unsearched());
  };

  const pathItems = () => {
    const parts = props.path.split("/").filter(Boolean);
    return [
      { label: label(props.base), href: folderHref("") },
      ...parts.map((part, index) => ({ label: part, href: folderHref(parts.slice(0, index + 1).join("/")) })),
    ];
  };
  const layouts: FolderLayout[] = ["list", "grid", "tree"];
  const layoutWord = (layout: FolderLayout) => (layout === "grid" ? t().grid : layout === "tree" ? t().tree : t().list);
  // a search lists its hits; levels would only repeat the folders they lie in
  const layout = () => (props.search && props.layout === "tree" ? "list" : props.layout);
  // ── the states of the place: a picture where the folder or the search has nothing, or could not be read; a filter
  // that leaves nothing keeps the list's round sign and its way back to everything ──
  const empty = (): EmptyProps =>
    props.search
      ? {
          illustration: <Illustration name="search" />,
          title: t().noHitsTitle(props.search.q),
          text: t().noHitsText,
          // a name that was deleted, moved or renamed is still in the history
          action: { label: t().inHistory, icon: "history", href: activityUrl({ baseId: props.base.id, q: props.search.q }) },
        }
      : props.state.filters.type
        ? { icon: "filter-off", text: t().emptyKind, action: { label: t().showAll, href: href(listState(listQuery().reset())) } }
        : {
            illustration: <Illustration name="folder" />,
            title: t().emptyTitle,
            text: t().emptyText,
            ...(uploads() ? { action: { label: b().upload, icon: "upload", onClick: uploading.pickFiles } } : {}),
          };
  const missing = (): EmptyProps =>
    props.missing === "denied"
      ? {
          illustration: <Illustration name="lock" />,
          title: t().deniedTitle,
          text: t().deniedText(label(props.base)),
          ...(props.path ? { action: { label: t().toStorage(label(props.base)), href: folderHref("") } } : {}),
        }
      : {
          illustration: <Illustration name="folder" />,
          title: t().goneTitle,
          text: t().goneText,
          action: { label: t().inHistory, icon: "history", href: activityUrl({ baseId: props.base.id, q: props.path.split("/").at(-1) }) },
          ...(props.path ? { secondary: { label: t().toStorage(label(props.base)), href: folderHref("") } } : {}),
        };
  // ── beside the folder on a large screen (image 01): its description, what changed since yesterday, who reaches it;
  // not beside a search, the tiles or a folder without things to show ──
  const side = () => !props.search && !props.missing && props.layout !== "grid";
  /** Who the storage belongs to: the person alone, a group, or the machine that owns it. */
  const holder = () =>
    props.base.owner ? props.base.owner.name : props.base.kind === "groups" ? t().group(label(props.base)) : t().onlyYou;
  // ── "Neu" (image 05): what the person may create in this folder, here; elsewhere their own storage ──
  const making = createFolderCreate(() => ({
    baseId: props.base.id,
    path: props.path,
    name: pathItems().at(-1)!.label,
    editor: props.editor,
  }));
  // ── uploads (images 05 and 06): picked in "Neu" or dropped on the folder; the list refreshes once they are through ──
  const uploading = createFolderUpload(
    () => ({
      baseId: props.base.id,
      path: props.path,
      name: pathItems().at(-1)!.label,
      known: () => entries().flatMap((entry) => (entry.directory ? [] : [entry.name])),
    }),
    () => void pages.refresh(),
  );
  // ── the deeds of a thing (image 05 right), its row's menu: what changes the folder loads the list again, or the open
  // level the thing lies in ──
  /** What changed loads again: the list, and every open level of the tree. */
  const reload = () => {
    void pages.refresh();
    for (const level of children().keys()) void loadChildren({ path: level }, new AbortController().signal);
  };
  // ── what a folder does with its things (images 04–08), from the selection's bar and a row's menu alike ──
  const actions = createFolderActions(
    () => ({ baseId: props.base.id, path: props.path, bases: props.bases, name: pathItems().at(-1)!.label }),
    // what failed stays chosen, so it can be tried again; what worked leaves the selection with the list's reload
    { onChanged: reload, onFailed: (paths) => setChosen(paths) },
  );
  /** The file open beside the folder, where the server found it. */
  const openFile = () => (props.file && !props.file.gone ? props.file : null);
  const toast = useToast();
  /** Marks the open file as a favorite, or no longer; false when that failed (the star turns back). */
  const favorite = async (entry: FileEntry, marked: boolean) => {
    try {
      const response = await apiClient.bases[":baseId"].favorite.$post({
        param: { baseId: props.base.id },
        json: { path: entry.path, favorite: marked },
      });
      if (!response.ok) await apiFailure(response, t().favoriteFailed(entry.name));
      return true;
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : t().favoriteFailed(entry.name), { status: "bad" });
      return false;
    }
  };
  const deeds = createFolderDeeds(
    () => ({ baseId: props.base.id }),
    (entry) => {
      // the open file renamed, moved away or in the trash: its detail closes, the folder stays
      if (entry.path === props.file?.path) return window.location.assign(href(props.state));
      const level = parentOf(entry.path);
      if (level !== props.path && children().has(level)) void loadChildren({ path: level }, new AbortController().signal);
      else void pages.refresh();
    },
    actions,
  );

  // ── the selection (images 04, 04b, 04c): boxes in the rows and on the tiles, the floating bar at the list's foot.
  // It holds the loaded things only (the server runs no deed on a whole folder), and leaves with the folder ──
  const [chosen, setChosen] = createSignal<readonly string[]>([]);
  /** Every thing the page knows: the list's pages and the open levels of the tree. */
  const known = createMemo(() => {
    const all = new Map<string, FileEntry>();
    for (const entry of entries()) all.set(entry.path, entry);
    for (const page of children().values()) for (const entry of page.items) all.set(entry.path, entry);
    return all;
  });
  const chosenEntries = createMemo(() => chosen().flatMap((path) => known().get(path) ?? []));
  // a thing that left the list (moved, in the trash, renamed) leaves the selection too
  createEffect(
    on(known, (all) => {
      const kept = chosen().filter((path) => all.has(path));
      if (kept.length !== chosen().length) setChosen(kept);
    }),
  );
  const chosenSize = () => chosenEntries().reduce((sum, entry) => sum + (entry.directory ? 0 : entry.size), 0);
  const selectionActions = (): SelectionAction[] => {
    const items = chosenEntries();
    const movable = items.every((entry) => entry.actions?.move !== false);
    const shareable = items.every((entry) => entry.actions?.share !== false);
    return [
      ...(movable ? [{ label: a().move, icon: "folder-symlink", onClick: () => actions.moveTo(items) }] : []),
      ...(shareable ? [{ label: a().share, icon: "share", onClick: () => actions.share(items) }] : []),
      { label: a().download, icon: "download", onClick: () => void actions.download(items) },
    ];
  };
  const selectionMore = () => {
    const items = chosenEntries();
    const pdfs = items.length > 0 && items.every(isPdf);
    const movable = items.every((entry) => entry.actions?.move !== false);
    return [
      { label: a().copyTo, icon: "copy-plus", onClick: () => actions.copyTo(items) },
      { label: a().zip, icon: "file-zip", onClick: () => void actions.zip(items) },
      ...(pdfs
        ? [
            "separator" as const,
            ...(items.length > 1 ? [{ label: a().merge, icon: "stack-2", onClick: () => void actions.merge(items) }] : []),
            { label: a().extract, icon: "files", onClick: () => void actions.extract(items) },
          ]
        : []),
      ...(movable
        ? ["separator" as const, { label: a().trashIt, icon: "trash", danger: true, onClick: () => void actions.trash(items) }]
        : []),
    ];
  };
  /** The person may create and upload here: a folder they may write in, not a search below it. */
  const uploads = () => Boolean(props.directory?.actions?.create) && !props.search && !props.missing;
  // The page's keys (image 05, the hints in "Neu"): U uploads files, Shift+N makes a folder. Not while a field, an editor,
  // a dialog or a menu has the focus, and not with Ctrl, Alt or Cmd, so the browser's and the system's keys stay theirs.
  onMount(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || !uploads()) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), dialog, [role=dialog], [role=menu]"))
        return;
      const key = event.key.toLowerCase();
      const deed = key === "u" && !event.shiftKey ? uploading.pickFiles : key === "n" && event.shiftKey ? making.newFolder : undefined;
      if (!deed) return;
      event.preventDefault();
      deed();
    };
    document.addEventListener("keydown", keys);
    onCleanup(() => document.removeEventListener("keydown", keys));
  });
  const create = (): Action | undefined =>
    uploads() ? { label: s().create, icon: "plus", items: [...uploading.items(), ...making.items()] } : undefined;
  /** No list stands there: the folder may not be read, is not there, or could not be loaded. */
  const nothing = () => Boolean(props.missing) || Boolean(pages.error() && !loaded());
  /** A storage that does not answer says so by its name; any other failure says what could not be loaded. */
  const failure = () => {
    const error = pages.error();
    const unreachable = !(error instanceof FilesApiError) || error.code === "unavailable";
    if (props.search) return { title: t().searchFailedTitle, text: t().searchFailed };
    return unreachable
      ? { title: t().unreachableTitle(label(props.base)), text: t().unreachableText }
      : { title: t().failedTitle, text: t().failed };
  };

  /** How the folder lays out its things: one choice, kept in the address; a search lists its hits, or shows them as tiles. */
  const display = () => [
    {
      title: t().layout,
      items: layouts
        .filter((item) => !(props.search && item === "tree"))
        .map((item) => ({
          label: layoutWord(item),
          value: item,
          icon: item === "grid" ? "layout-grid" : item === "tree" ? "list-tree" : "list",
        })),
      choice: layout(),
      onChoose: (value: string) => {
        const chosen = layouts.find((item) => item === value);
        if (chosen) window.location.assign(href(props.state, chosen));
      },
    },
  ];

  return (
    <Workspace
      sidebar={
        <FilesNav
          bases={props.bases}
          shareCount={props.shareCount}
          create={create()}
          current={{ baseId: props.base.id, path: props.path, pages: props.tree }}
        />
      }
      primary={create() ?? createAction(props.bases, s().create)}
      // the open file stands beside the list; without one the folder's side column does
      detail={props.file ? 400 : undefined}
    >
      <Pane.Split>
        <Pane
          label={pathItems().at(-1)!.label}
          width={props.file ? { min: 420, default: 740 } : undefined}
          head={
            <Bar
              start={<Path label={t().folders} items={pathItems()} />}
              end={
                <HeadSearch
                  name="q"
                  label={t().search}
                  value={props.search?.q ?? props.refused ?? ""}
                  send={{
                    action: "/app/filesv2",
                    params: listQuery().serialize(folderState(unsearched()), pageParams(props.path, props.layout)),
                    onSearch: search,
                  }}
                />
              }
            />
          }
          status={
            // the same bar for the folder and its search; each reads the address with its own orders. A folder that may
            // not be read, is not there or could not be loaded has nothing to filter, order or lay out: the bar keeps its
            // place without controls (`off`), so the head stays when the list comes; an empty one never counts its nothing
            props.search ? (
              <FilterBar
                query={searchQuery()}
                off={nothing()}
                state={props.state}
                onChange={go}
                // the search is the page's own, no filter: it has no "Zurücksetzen"
                base={{ ...searchQuery().reset(), search: props.state.search }}
                icons={{ type: "category" }}
                results={loaded() && entries().length > 0 ? results() : undefined}
                end={<ListOrder query={searchQuery()} state={props.state} onChange={go} />}
                display={display()}
              />
            ) : (
              <FilterBar
                query={listQuery()}
                off={nothing()}
                state={folderState(props.state)}
                onChange={(state) => go(listState(state))}
                base={listQuery().reset()}
                icons={{ type: "category" }}
                results={loaded() && entries().length > 0 ? results() : undefined}
                end={<ListOrder query={listQuery()} state={folderState(props.state)} onChange={(state) => go(listState(state))} />}
                display={display()}
              />
            )
          }
        >
          <Show when={props.refused}>
            <Notice tone="warn">{t().searchRefused}</Notice>
          </Show>
          <Switch>
            <Match when={props.missing}>
              <Empty {...missing()} />
            </Match>
            <Match when={pages.error() && !loaded()}>
              <Failed illustration={<Illustration name="error" />} {...failure()} onRetry={() => void pages.refresh()} />
            </Match>
            <Match when={loaded() && entries().length === 0 && !pages.hasMore()}>
              <Empty {...empty()} />
            </Match>
            <Match when={layout() === "grid"}>
              <Tiles
                variant="media"
                label={props.search ? t().hits : t().files}
                items={entries().map((entry) => {
                  const sign = entrySign(entry);
                  return {
                    key: entry.path,
                    icon: sign.icon,
                    color: sign.color,
                    kind: sign.kind,
                    title: entry.name,
                    meta: props.search ? place(entry) : entry.directory ? time(entry.modified) : bytes(entry.size),
                    image: pictureOf(props.base.id, entry, "large"),
                    ...opens(entry),
                    menu: deeds.menu(entry, openHref(entry)),
                    ...(entry.facts?.links ? { sign: { icon: "link", label: t().link } } : {}),
                  };
                })}
                // the tiles have no window of their own: the next page loads on the person's press, and says when it failed
                select={{
                  selected: chosen(),
                  onChange: (key, selected) =>
                    setChosen((all) => (selected ? [...all.filter((path) => path !== key), key] : all.filter((path) => path !== key))),
                }}
                more={
                  pages.hasMore()
                    ? {
                        label: pages.error() ? t().moreFailed : t().loadMore,
                        icon: pages.error() ? "refresh" : "arrow-down",
                        busy: pages.loadingMore(),
                        onClick: () => void continuation.loadMore(),
                      }
                    : undefined
                }
              />
            </Match>
            <Match when={true}>
              <Table
                label={props.search ? t().hits : t().files}
                rowKey={(entry) => entry.path}
                columns={columns}
                rows={entries()}
                loading={!loaded() && pages.loading()}
                paging={continuation}
                virtual={{ restoreKey: `filesv2.folder:${href(props.state)}`, lines: props.search ? 2 : 1 }}
                open={opens}
                current={props.file?.path}
                menu={(entry) => deeds.menu(entry, openHref(entry))}
                select={{ selected: chosen(), onChange: setChosen, all: a().allEntries, row: (entry) => entry.name }}
                {...(layout() === "tree"
                  ? {
                      tree: {
                        expanded: expanded(),
                        onExpandedChange: expand,
                        children: (entry: FileEntry) => children().get(entry.path)?.items,
                        branch: (entry: FileEntry) => entry.directory,
                        load: (entry: FileEntry, context: { signal: AbortSignal }) => loadChildren(entry, context.signal),
                        more: (entry: FileEntry) => (children().get(entry.path)?.next ? true : undefined),
                        loadMore: (entry: FileEntry, context: { signal: AbortSignal }) =>
                          loadChildren(entry, context.signal, children().get(entry.path)?.next ?? undefined),
                      },
                    }
                  : { group: groupOf })}
                phone={(entry) => ({ lines: [entry.name, meta(entry)], mark: mark(entry) })}
              />
            </Match>
          </Switch>
          {uploading.targets(() => !uploads())}
          {uploading.tray()}
          {/* last in the list's pane, also while nothing is chosen: its room stays at the list's end */}
          <Show when={!nothing()}>
            <SelectionBar
              count={chosen().length}
              actions={selectionActions()}
              more={selectionMore()}
              onClear={() => setChosen([])}
            />
          </Show>
        </Pane>
        <Show when={openFile()}>
          {(found) => (
            <FileDetail
              base={props.base}
              file={found()}
              editor={props.editor}
              folderHref={href(props.state)}
              siblings={entries()}
              holder={holder()}
              time={time}
              newsTime={newsTime}
              menu={deeds.menu(found().entry, fileHref(found().path))}
              actions={actions}
              onFavorite={favorite}
              onChanged={() => void refreshCurrentPath()}
            />
          )}
        </Show>
        <Show when={props.file?.gone ? props.file.path : null}>
          {(path) => <FileGone base={props.base} path={path()} folderHref={href(props.state)} />}
        </Show>
        <Show when={side() && !props.file}>
          <Pane side label={t().about} width={{ min: 300, default: 384 }}>
            <FolderSide
              props={props}
              t={t()}
              s={s()}
              time={newsTime}
              locale={locale()}
              holder={holder()}
              activity={activityUrl({ baseId: props.base.id, path: props.path, scope: "folder" })}
            />
          </Pane>
        </Show>
      </Pane.Split>
      {making.dialogs()}
      {deeds.dialogs()}
      {actions.dialogs()}
    </Workspace>
  );
}

/** The side column of a folder: its README's start, what changed in it since yesterday, and who reaches it. */
function FolderSide(props: {
  props: FilesFolderProps;
  t: FolderMessages;
  s: StartMessages;
  time: (iso: string) => string;
  locale: string;
  holder: string;
  activity: string;
}) {
  const folder = () => props.props;
  /** The person's own public links of the folder itself; nothing where the parent's facts were not read. */
  const links = () => {
    const found = folder().links;
    return found === null ? undefined : found.count > 0 ? props.t.publicLinks(found.count) : props.t.noLinks;
  };
  /** When the first of those links ends, in the folder's own days. */
  const ending = () => {
    const end = folder().links?.end;
    if (!end) return undefined;
    const day = new Intl.DateTimeFormat(props.locale, { timeZone: folder().timeZone, day: "2-digit", month: "2-digit" }).format(
      new Date(end.at),
    );
    return props.t.linksEnding({ count: end.count, day: `${day}.`.replace("..", ".") });
  };
  return (
    <>
      <Show when={folder().readme}>
        {(readme) => (
          <Section
            icon="file-description"
            title={props.t.description}
            actions={
              readme().entry.actions?.write
                ? [{ label: props.t.edit, icon: "pencil", href: editorUrl(folder().base.id, readme().entry.path) }]
                : undefined
            }
          >
            <Prose compact markdown={readme().text} />
          </Section>
        )}
      </Show>
      <Section
        title={props.t.newSince}
        count={folder().news?.length || undefined}
        actions={[{ label: props.t.activity, icon: "chevron-right", href: props.activity }]}
      >
        <Show when={folder().news} fallback={<Text muted>{props.t.newsFailed}</Text>}>
          {(news) => (
            <Show when={news().length > 0} fallback={<Text muted>{props.t.noNews}</Text>}>
              {/* the lines of what changed are the start page's own markup (a port), drawn as there */}
              <Canvas label={props.t.newSince}>
                <ul class="fz-feed">
                  <For each={news()}>{(item) => <NewsRow item={item} t={props.s} time={props.time(item.time)} />}</For>
                </ul>
              </Canvas>
            </Show>
          )}
        </Show>
      </Section>
      <Section title={props.t.access} actions={[{ label: props.t.manage, href: "/app/filesv2?view=shares" }]}>
        <Row
          icon={storageIcon(folder().base)}
          lines={[props.holder]}
          end={
            <Show when={folder().people}>
              {(group) => (
                <Avatar.Stack
                  people={group().people.map((person) => ({ name: person.name }))}
                  total={group().total}
                  max={4}
                  label={`${props.holder}: ${props.t.people(group().total)}`}
                />
              )}
            </Show>
          }
        />
        <Show when={links()}>
          {(words) => <Row icon="link" lines={[words()]} end={<Show when={ending()}>{(end) => <Text muted>{end()}</Text>}</Show>} />}
        </Show>
      </Section>
    </>
  );
}
