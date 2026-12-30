import { live } from "@k2b/cloud/browser/live";
import { createNavigation } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { type Accessor, batch, createComputed, createEffect, createMemo, createSignal, onMount, untrack } from "solid-js";
import { isServer } from "solid-js/web";
import type { FolderItem, FolderView, Storage } from "../contracts";
import { type FilesLiveEvent, FilesLiveEventSchema } from "../live-events";
import type { Calm } from "./calm";
import { FILES_PATH, listKey, NOWHERE, type Place, placeHref, readPlace } from "./place";
import { newVisit, visitOf, visitState } from "./place-memory";
import { isGone, loadFolder, persistent, readEntry } from "./requests";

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
/** The storage a folder is in. `permission` is null as long as only the move is known. */
type Whereabouts = { folder: string; id: string; permission: Storage["permission"] | null };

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
      // An entry that somebody moves to a later page while the pages load stays where it already stands.
      if (rows.has(item.id)) continue;
      const old = known.get(item.id);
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
  /** Called with the place that is left and what comes, before anything on the screen changes. */
  onLeave: (place: Visit, next: Shown) => void;
};

/**
 * The folder on the screen. Three things stay apart here: the place somebody asked for, the pages as the server sent
 * them, and what is shown. An answer reaches the screen only when it belongs to the place asked for last, and while no
 * pointer is down and no menu is open. What others change shows with the next answer: when the person opens something,
 * does something here, or comes back to the page. Only what they may no longer see or do goes at once.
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

  /** Where the folder on the screen is now, while its rows from before still stand there. */
  const [moved, setMoved] = createSignal<Whereabouts | null>(null);
  const openFolder = () => untrack(shown)?.folder?.path.at(-1)?.id;

  const pages = query.createInfinite<string, Loaded, string>({
    source: key,
    enabled,
    initial: { source: key(), pages: options.failed ? [] : [{ key: key(), view: options.view }] },
    async loadPage(source, { cursor, abortSignal, cause }) {
      const wanted = untrack(place);
      const id = (cause.type === "source" ? undefined : folderOf.get(wanted.id)) ?? wanted.id;
      const view = id === NOWHERE ? null : await loadFolder(id, wanted, cursor, abortSignal);
      if (id === wanted.id) note(id, view);
      const folder = view?.path.at(-1)?.id;
      if (view && folder && !cursor && folder === openFolder() && !abortSignal.aborted) setMoved({ folder, ...view.storage });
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
  /** An answer about this list waits, because a pointer is down or a menu is open. */
  const [behind, setBehind] = createSignal(false);
  /** Whether the person has done anything since they asked for this place. */
  let untouched = options.calm.since();
  /** The first page of a list the person may no longer see. Nothing brings it back but a new answer. */
  let lost: Loaded | undefined;
  createComputed(() => {
    const loaded = pages.pages();
    const at = place();
    const still = options.calm.still();
    untrack(() => {
      const before = shown();
      if (!loaded[0] || loaded[0] === lost || loaded[0].key !== listKey(at)) return;
      const next = showOf(loaded, at, before?.items ?? []);
      if (!next) return;
      const other = before?.key !== next.key || before.place.visit !== at.visit;
      // What a person may no longer see goes at once, whatever they do.
      if (next.folder && before) {
        // While a long folder is read again, it does not shrink to its first page.
        const shrinks = !other && before.folder && !next.complete && next.items.length < before.items.length;
        if (still || shrinks) return setBehind(true);
      }
      // The rest of a folder joins the end, and what was read again may be the same. Then nothing has moved.
      const kept = !other && before.place.tiles === at.tiles && (before.items.length > 0 || next.items.length === 0);
      if (!kept || before.items.some((item, index) => item !== next.items[index])) options.calm.changed("list");
      if (other && before) options.onLeave(before.place, next);
      setBehind(false);
      if (moved()?.folder !== next.folder?.path.at(-1)?.id) setMoved(null);
      setShown(next);
    });
  });

  /** Somebody has changed what this list shows since it was asked for. */
  let old = false;
  const arrived = () => shown()?.key === key();
  /** Nothing to see here for this person, who hears of no change either: only asking again tells whether that is still so. */
  const closed = () => untrack(() => arrived() && !shown()?.folder);
  const navigation = createNavigation<Visit>({
    source: place,
    setSource: (next) =>
      batch(() => {
        untouched = options.calm.since();
        // Another list is read by itself. The same one, as tiles or once more, holds only what was read before.
        if (listKey(next) !== key()) old = false;
        else if (old || closed()) void refresh();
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
    old = false;
    setEnabled(true);
    // An answer that is already on its way may not hold what this one is asked for.
    return (pages.refreshing() ? pages.invalidate() : pages.refresh()).catch(() => {});
  };
  /** The same, and an answer on its way does not count any more: it may show what the person has just lost. */
  const readAnew = () => {
    pages.abort();
    void refresh();
  };
  // What could not be read is still to come, also when the person comes back.
  createEffect(() => {
    if (pages.error()) old = true;
  });

  const storage = createMemo(() => {
    const folder = shown()?.folder;
    const now = moved();
    return folder && now?.folder === folder.path.at(-1)?.id ? now : (folder?.storage ?? null);
  });
  const storageId = createMemo(() => storage()?.id ?? null);
  /** The place of the live updates that belongs to the first page. Another storage starts where its own answer stands. */
  const first = storageId();
  const concerns = (event: FilesLiveEvent) => {
    if (event.type === "storage.changed") return true;
    const path = untrack(shown)?.folder?.path ?? [];
    // The folder on the screen, and the one that is on its way.
    const folders = [path.at(-1)?.id, untrack(place).id];
    return event.folders.some((id) => folders.includes(id)) || path.some(({ id }) => event.entries.includes(id));
  };
  const lose = () => {
    const before = untrack(shown);
    lost = untrack(pages.pages)[0];
    options.calm.changed("list");
    if (before) setShown({ ...before, folder: null, items: [], complete: true });
    // The pages the browser still holds go too: the server's answer replaces them.
    readAnew();
  };
  /** Somebody may have moved the folder on the screen to where the person has other rights or none. */
  const check = persistent(async () => {
    const id = openFolder();
    if (!id || id === untrack(storageId)) return true;
    const found = await readEntry(id);
    if (openFolder() !== id) return true;
    if (!found.ok) {
      if (!isGone(found.problem.status)) return false;
      lose();
    } else if (found.data.storageId !== untrack(storageId)) {
      setMoved({ folder: id, id: found.data.storageId, permission: null });
      readAnew();
    }
    return true;
  });
  live.create<FilesLiveEvent>({
    url: "/api/files/live",
    channel: "storage",
    scope: () => ({ storageId: storageId() }),
    cursor: () => (storageId() === first ? options.cursor : null),
    enabled: () => storageId() !== null,
    parse: (data) => FilesLiveEventSchema.parse(data),
    async apply(events) {
      if (events.some(({ data }) => concerns(data))) old = true;
      const path = untrack(shown)?.folder?.path ?? [];
      if (events.some(({ data }) => data.type === "entries.changed" && path.some(({ id }) => data.entries.includes(id)))) void check();
    },
    async resync() {
      old = true;
      void check();
    },
    revoked: lose,
  });

  /** The place somebody waits for; `null` while the screen shows what they asked for. */
  const opening: Accessor<Place | null> = () => (arrived() ? null : place());
  return {
    place,
    shown,
    /** The storage the shown folder is in now. The rows may still be those from before. */
    storage,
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
    /** The person comes back to the page. With `missed` it may not have heard of every change meanwhile. */
    back: (missed: boolean) => {
      if (navigation.failed()) return;
      // One return can come as two events. Here one question is enough for both.
      if (closed() ? !pages.refreshing() : missed || old) void refresh();
    },
    /** The shown list could not be read again. */
    stale: () => !navigation.failed() && pages.error() !== null && pages.stale(),
    /** The rest of the shown list could not be read. */
    cut: () => !navigation.failed() && pages.error() !== null && !pages.stale() && pages.hasMore(),
    loadRest: () => void pages.loadMore().catch(() => {}),
    unread: () => shown() === null && !pages.loading(),
    paging: { hasMore: pages.hasMore, loadingMore: pages.loadingMore, error: pages.error, loadMore: pages.loadMore },
  };
};
