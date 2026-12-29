import { live } from "@k2b/cloud/browser/live";
import { createNavigation } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { type Accessor, batch, createComputed, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { isServer } from "solid-js/web";
import type { FolderItem, FolderView } from "../contracts";
import { type FilesLiveEvent, FilesLiveEventSchema } from "../live-events";
import type { Calm } from "./calm";
import { FILES_PATH, listKey, NOWHERE, type Place, placeHref, readPlace } from "./place";
import { newVisit, visitOf, visitState } from "./place-memory";
import { loadFolder } from "./requests";

/** A place together with the entry of the history that shows it. */
export type Visit = Place & { visit: string };

/** What the list on the screen shows. `folder` is null when there is nothing here for this person. */
export type Shown = {
  /** The list as `listKey` names it. */
  key: string;
  place: Visit;
  folder: Omit<FolderView, "items" | "nextCursor"> | null;
  items: readonly FolderItem[];
  complete: boolean;
};
type Loaded = { key: string; view: FolderView | null };

/** Longer folders than this load their end when somebody scrolls there. */
const LOADED_AHEAD = 20_000;

const sameItem = (a: FolderItem, b: FolderItem) =>
  a.name === b.name && a.type === b.type && a.size === b.size && a.changedAt === b.changedAt && a.changedBy === b.changedBy;

/** The new rows, where a row that did not change stays the same object, so nothing about it is drawn again. */
const keepSame = (before: readonly FolderItem[], pages: readonly Loaded[]): FolderItem[] => {
  const known = new Map(before.map((item) => [item.id, item]));
  const rows = new Map<string, FolderItem>();
  for (const { view } of pages)
    for (const item of view?.items ?? []) {
      const old = known.get(item.id);
      // An entry that moved between two pages while they loaded stands where it was read last.
      rows.delete(item.id);
      rows.set(item.id, old && sameItem(old, item) ? old : item);
    }
  return [...rows.values()];
};

export type FolderListOptions = {
  place: Place;
  view: FolderView | null;
  /** The first read on the server failed: nothing is known about the place yet. */
  failed: boolean;
  /** My files; `null` while nobody knows it. */
  home: Accessor<string | null>;
  cursor: string | null;
  calm: Calm;
  /** Called with the place that is left, before anything of it goes. */
  onLeave: (place: Visit) => void;
};

/**
 * The folder on the screen. Three things stay apart here: the place somebody asked for, the pages as the server sent
 * them, and what is shown. An answer reaches the screen only when it belongs to the place asked for last, and a live
 * change only when no click can be on its way.
 */
export const createFolderList = (options: FolderListOptions) => {
  // A reload and Back find the entry they left; a first visit starts a new one.
  const visit = isServer ? "" : (visitOf(history.state) ?? newVisit());
  const [place, setPlace] = createSignal<Visit>(
    { ...options.place, visit },
    { equals: (a, b) => a.visit === b.visit && listKey(a) === listKey(b) && a.tiles === b.tiles },
  );
  onMount(() => {
    if (visitOf(history.state) !== visit) history.replaceState({ ...history.state, ...visitState(visit) }, "");
  });
  const key = createMemo(() => listKey(place()));
  const [enabled, setEnabled] = createSignal(!options.failed);
  /** The folders of files that an address named. The file may go or move while its folder stays on the screen. */
  const folderOf = new Map<string, string>();
  const note = (id: string, view: FolderView | null) => {
    const folder = view?.path.at(-1)?.id;
    if (folder && view.fileId) folderOf.set(id, folder);
  };
  note(options.place.id, options.view);

  const pages = query.createInfinite<string, Loaded, string>({
    source: key,
    enabled,
    initial: { source: key(), pages: options.failed ? [] : [{ key: key(), view: options.view }] },
    async loadPage(source, { cursor, abortSignal, cause }) {
      const wanted = untrack(place);
      const id = (cause.type === "source" ? undefined : folderOf.get(wanted.id)) ?? wanted.id;
      const view = id === NOWHERE ? null : await loadFolder(id, wanted, cursor, abortSignal);
      if (id === wanted.id) note(id, view);
      return { key: source, view };
    },
    getNextCursor: (page) => page.view?.nextCursor ?? undefined,
  });

  const showOf = (loaded: readonly Loaded[], at: Visit, before: readonly FolderItem[]): Shown | null => {
    const first = loaded[0];
    if (!first) return null;
    const { view } = first;
    if (!view || loaded.some((page) => !page.view)) return { key: first.key, place: at, folder: null, items: [], complete: true };
    const { storage, path, fileId, count } = view;
    return {
      key: first.key,
      place: at,
      folder: { storage, path, fileId, count },
      items: keepSame(before, loaded),
      complete: !loaded.at(-1)?.view?.nextCursor,
    };
  };
  const [shown, setShown] = createSignal<Shown | null>(showOf(pages.pages(), untrack(place), []));
  /** The server has said something newer about this list than what is shown, because a click may be on its way. */
  const [behind, setBehind] = createSignal(false);
  /** Whether the person has done anything since they asked for this place. */
  let untouched = options.calm.since();
  /** The first page of a list the person may no longer see. Nothing brings it back but a new answer. */
  let lost: Loaded | undefined;
  createComputed(() => {
    const loaded = pages.pages();
    const at = place();
    const pressed = options.calm.pressed();
    const busy = options.calm.busy();
    const choosing = options.calm.choosing();
    untrack(() => {
      const before = shown();
      if (!loaded[0] || loaded[0] === lost || loaded[0].key !== listKey(at)) return;
      const next = showOf(loaded, at, before?.items ?? []);
      if (!next) return;
      const other = before?.key !== next.key || before.place.visit !== at.visit;
      // What a person may no longer see goes at once, whatever they do.
      if (next.folder && before) {
        // Rows that only join the end move nothing, so they do not wait for somebody who scrolls towards them.
        const longer = !other && before.items.length > 0 && before.items.every((item, index) => next.items[index] === item);
        if (pressed || (other ? choosing : busy && !longer)) return setBehind(true);
        // While a long folder is read again, it does not shrink to its first page.
        if (!other && before.folder && !next.complete && next.items.length < before.items.length) return setBehind(true);
      }
      if (other) {
        if (before) options.onLeave(before.place);
        options.calm.changed();
      }
      setBehind(false);
      setShown(next);
    });
  });

  const arrived = () => shown()?.key === key();
  const navigation = createNavigation<Visit>({
    source: place,
    setSource: (next) =>
      batch(() => {
        untouched = options.calm.since();
        setEnabled(true);
        setPlace(next);
      }),
    href: (next) => placeHref(next, options.home()),
    state: ({ visit }) => visitState(visit),
    ready: () => arrived(),
    error: pages.error,
  });
  navigation.follow((url, state) => {
    const named = readPlace(url, options.home()) ?? (url.pathname.replace(/\/$/, "") === FILES_PATH ? readPlace(url, NOWHERE) : null);
    return named ? { ...named, visit: visitOf(state) ?? newVisit() } : undefined;
  });
  /** Opens a place. Another folder or order is a new entry of the history; the same one, or `replace`, stays in its own. */
  const go = (next: Place, { replace = false } = {}) => {
    const now = [shown()?.place, place()].find((each) => each && listKey(each) === listKey(next) && each.tiles === next.tiles);
    navigation.navigate({ ...next, visit: replace ? place().visit : (now?.visit ?? newVisit()) }, { replace });
  };

  // The rest of a folder comes by itself, so End, the scrollbar and the sort order speak of the whole folder.
  createEffect(() => {
    if (!pages.hasMore() || pages.loading() || pages.loadingMore() || pages.refreshing() || pages.stale() || pages.error()) return;
    if (pages.pages().reduce((sum, page) => sum + (page.view?.items.length ?? 0), 0) >= LOADED_AHEAD) return;
    void pages.loadMore().catch(() => {});
  });
  const refresh = () => {
    setEnabled(true);
    return pages.refresh().catch(() => {});
  };
  onMount(() => {
    const online = () => pages.error() && !navigation.failed() && void refresh();
    window.addEventListener("online", online);
    onCleanup(() => window.removeEventListener("online", online));
  });

  const storageId = createMemo(() => shown()?.folder?.storage.id ?? null);
  /** The place of the live updates that belongs to the first page. Another storage starts where its own answer stands. */
  const first = storageId();
  const concerns = (event: FilesLiveEvent) => {
    if (event.type === "storage.changed") return true;
    const path = untrack(shown)?.folder?.path ?? [];
    const folder = path.at(-1)?.id;
    return (folder !== undefined && event.folders.includes(folder)) || path.some(({ id }) => event.entries.includes(id));
  };
  live.create<FilesLiveEvent>({
    url: "/api/files/live",
    channel: "storage",
    scope: () => ({ storageId: storageId() }),
    cursor: () => (storageId() === first ? options.cursor : null),
    enabled: () => storageId() !== null,
    parse: (data) => FilesLiveEventSchema.parse(data),
    async apply(events) {
      if (events.some(({ data }) => concerns(data))) await pages.invalidate();
    },
    async resync() {
      await pages.invalidate();
    },
    revoked() {
      const before = untrack(shown);
      lost = untrack(pages.pages)[0];
      if (before) setShown({ ...before, folder: null, items: [], complete: true });
      // The pages the browser still holds go too: the server's answer replaces them.
      void refresh();
    },
  });

  /** The place somebody waits for; `null` while the screen shows what they asked for. */
  const opening: Accessor<Place | null> = () => (arrived() ? null : place());
  return {
    place,
    shown,
    opening,
    behind,
    /** Whether the person has done nothing since they asked for the place on the screen. */
    untouched: () => untouched,
    go,
    cancel: () => {
      if (!opening()) return false;
      navigation.cancel();
      return true;
    },
    failed: navigation.failed,
    refresh,
    /** The shown list could not be read again. */
    stale: () => !navigation.failed() && pages.error() !== null && pages.stale(),
    /** The rest of the shown list could not be read. */
    cut: () => !navigation.failed() && pages.error() !== null && !pages.stale() && pages.hasMore(),
    loadRest: () => void pages.loadMore().catch(() => {}),
    unread: () => shown() === null && !pages.loading(),
    paging: { hasMore: pages.hasMore, loadingMore: pages.loadingMore, error: pages.error, loadMore: pages.loadMore },
  };
};
