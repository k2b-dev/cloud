import { text } from "@k2b/stdlib";
import { checkMimeType } from "@k2b/stdlib/browser";
import { announce, toast } from "@k2b/ui";
import { type Accessor, batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { FILE_PROVIDER_CONTEXT_MAX_REFS, type FileProviderContext } from "../contracts/file-provider";
import { CloudResourceRefSchema } from "../contracts/resource-reference";
import { deviceFilesProblem } from "./choice-limits";
import type { ChooseFilesOptions, FileProviderList } from "./choose-files-options";
import {
  eachLimited,
  entryProblem,
  FILE_PROVIDER_PARALLEL_READS,
  type FileProviderCaller,
  FileProviderError,
  type FileProviderPage,
  type FileProviderSource,
  listProviderFolder,
  readProviderFile,
} from "./file-providers";
import { type FileWindowMemory, type FileWindowMemoryStore, type RememberedApp, rememberFolder } from "./file-window-memory";
import type { FileWindowMessages } from "./file-window-messages";
import {
  type AppPlaces,
  addPicks,
  choiceProblem,
  fitPlaces,
  groupRows,
  HELD_ROWS,
  HITS_SHOWN,
  type Item,
  itemOf,
  keepOrder,
  mixRecent,
  nameMatches,
  onlyPictures,
  type Pick,
  type Place,
  placeKey,
  placeList,
  placesIn,
  placesOf,
  searchWords,
  togglePick,
  totalSize,
  type WindowEntry,
  type WindowFile,
} from "./file-window-model";

/** An application that has not answered by then counts as silent; the others never wait for it. */
export const APP_LIMIT_MS = 10_000;
/** From then on nothing that is shown changes its place because of an answer. */
const SETTLE_MS = 400;
/** A folder that answers faster replaces the shown one directly; a slower one shows placeholders meanwhile. */
const PLACEHOLDER_MS = 300;
const SEARCH_DELAY_MS = 200;
/** What this browser keeps is shown only if it comes this fast; then the window goes on without it. */
const RECALL_MS = 1_000;
const RECENT_SHOWN = 48;
/** Empty pages may still continue; one step follows at most this many of them. */
const PAGES_FOLLOWED = 5;
/** The top level is read in full, because its folders are the places; this bounds an application without an end. */
const PLACE_PAGES = 10;

export type View = { kind: "recent" } | { kind: "folder"; place: Place };
type Asked = "asking" | "ready" | "failed" | "refused";
export type Failure = "offline" | "unavailable" | "access" | "missing" | "failed";
export type Notice = { text: string; actions?: { label: string; run: () => void }[]; lasting?: boolean };
/** What a file on its way into the choice does. */
export type Progress = { state: "waiting" | "loading" | "done" | "failed"; share: number };
/** One row or tile of the main area. */
export type Row = { key: string; item: Item; from?: Place; more?: undefined } | { key: string; more: string; item?: undefined };
export type Section = { key: string; title?: string; rows: Row[] };

type App = {
  appId: string;
  source: Accessor<FileProviderSource>;
  setSource: (source: FileProviderSource) => void;
  places: Accessor<AppPlaces | undefined>;
  setPlaces: (places: AppPlaces) => void;
  /** The state of the top level, which gives the places. */
  root: Accessor<Asked>;
  setRoot: (state: Asked) => void;
  recent: Accessor<Item[]>;
  setRecent: (items: Item[]) => void;
  latest: Accessor<Asked>;
  setLatest: (state: Asked) => void;
};
type Page = { place: Place; items: Item[]; next: string | null };
type Block = { key: string; appId?: string; title: string; items: Item[]; places: ReadonlySet<string>; from?: Place };
type Answer = { query: string; items: Item[]; next: string | null; incomplete: boolean; only?: Place };

const asFailure = (cause: unknown): Failure => {
  if (!(cause instanceof FileProviderError)) return "failed";
  if (cause.status === 0) return "offline";
  if (cause.status === 403) return "access";
  if (cause.status === 404) return "missing";
  return cause.status >= 502 || cause.code === "APP_UNAVAILABLE" ? "unavailable" : "failed";
};
const refused = (failure: Failure) => failure === "access" || failure === "missing";

/**
 * Keeps the object of an earlier answer while a new one says the same. What the person sees then stays the same element:
 * a press that began before the answer still ends on it, and its picture is not loaded again.
 */
const keepSame = <T>() => {
  const known = new Map<string, { value: T; text: string }>();
  return (key: string, value: T): T => {
    const text = JSON.stringify(value);
    const before = known.get(key);
    if (before?.text === text) return before.value;
    known.set(key, { value, text });
    return value;
  };
};

/** Runs one question with a time limit of its own. An ended window or a newer question stops it at once. */
const ask = async <T>(question: (signal: AbortSignal) => Promise<T>, parent: AbortSignal): Promise<T> => {
  parent.throwIfAborted();
  const own = new AbortController();
  const ended = Promise.withResolvers<never>();
  const stop = () => {
    own.abort();
    ended.reject(parent.reason);
  };
  const timer = setTimeout(() => {
    own.abort();
    ended.reject(new FileProviderError("APP_UNAVAILABLE", "No answer in time", 504));
  }, APP_LIMIT_MS);
  parent.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([question(own.signal), ended.promise]);
  } finally {
    clearTimeout(timer);
    parent.removeEventListener("abort", stop);
  }
};

/**
 * The state of the "Add files" window: the applications and their places, the open view, the search, the choice and its
 * way into `File`s. It treats every application alike and knows none by name. All applications are asked at the same
 * time; each has its own time limit, its own failure and its own way to be asked again.
 */
export const createFileWindow = (props: {
  options: ChooseFilesOptions;
  providers: Accessor<FileProviderList>;
  caller: () => FileProviderCaller;
  memory: FileWindowMemoryStore;
  /** The applications in the order of the person's app bar; the others follow by name. */
  order: readonly string[];
  /** The room for the places, in px. */
  room: Accessor<{ row: number; head: number; height: number }>;
  /** Whether the places are on screen now; on a phone they have a tab of their own. */
  placesShown: Accessor<boolean>;
  t: () => FileWindowMessages;
  locale: () => string;
  close: (files: File[]) => void;
}) => {
  const { options, memory, t } = props;
  memory.describe(() => apps().length > 0 || left.size > 0);
  const multiple = options.multiple ?? false;
  const pictures = onlyPictures(options.accept);
  const life = new AbortController();
  onCleanup(() => life.abort());
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (work: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      work();
    }, ms);
    timers.add(timer);
    return () => {
      clearTimeout(timer);
      timers.delete(timer);
    };
  };
  onCleanup(() => {
    for (const timer of timers) clearTimeout(timer);
  });
  const bytes = (value: number) => text.pprintBytes(value, { locale: props.locale() });

  // ── What the choice may hold ──
  /**
   * Applications that left the list while the window is open. A file that was selected or a folder that was opened in
   * one still needs its name, its limits and the way to its files.
   */
  const left = new Map<string, App>();
  const app = (appId: string) => apps().find((entry) => entry.appId === appId) ?? left.get(appId);
  /** The largest single file: the caller's limits or the application's read limit, whichever is smallest. */
  const limitOf = (appId?: string) =>
    Math.min(
      options.maxBytes ?? Number.POSITIVE_INFINITY,
      options.maxTotalBytes ?? Number.POSITIVE_INFINITY,
      (appId && app(appId)?.source().maxBytes) || Number.POSITIVE_INFINITY,
    );
  const problem = (item: Item) => entryProblem(item.entry, options.accept, limitOf(item.appId));
  const reason = (item: Item) => {
    const why = problem(item);
    return why && (why === "size" ? t().tooLarge({ limit: bytes(limitOf(item.appId)) }) : t().wrongType);
  };
  /** The same reason in as few words as a tile has room for. */
  const shortReason = (item: Item) => {
    const why = problem(item);
    return why && (why === "size" ? t().over({ limit: bytes(limitOf(item.appId)) }) : t().otherType);
  };
  const fits = (item: Item) => !pictures || problem(item) !== "type";

  // ── Context of the caller ──
  let context: Promise<FileProviderContext> | undefined;
  const readContext = async (): Promise<FileProviderContext> => {
    const raw = typeof options.context === "function" ? await options.context(life.signal) : options.context;
    const refs = new Map<string, FileProviderContext["refs"][number]>();
    for (const value of raw?.refs ?? []) {
      const parsed = CloudResourceRefSchema.safeParse(value);
      if (parsed.success && refs.size < FILE_PROVIDER_CONTEXT_MAX_REFS)
        refs.set(JSON.stringify([parsed.data.type, parsed.data.id]), parsed.data);
    }
    return { refs: [...refs.values()] };
  };
  /** Read once, as the first application that understands it is asked, and again after it failed. */
  const takesContext = (source: FileProviderSource) => source.context && options.context !== undefined;
  const contextFor = (source: FileProviderSource) => {
    if (!takesContext(source)) return undefined;
    context ??= readContext().catch((cause: unknown) => {
      context = undefined;
      throw cause;
    });
    return context;
  };
  const contextual = (appId: string) => {
    const source = app(appId)?.source();
    return source !== undefined && takesContext(source);
  };

  /**
   * Every question to an application goes through here: pages from `cursor` on until entries arrive, or up to a limit
   * when all are wanted. `keep` says what the next window may show of the answer. It is kept only here and only when the
   * question went out without the caller's context: an answer to a context is no picture of the application, and the
   * next window may have another one.
   */
  const readPages = async (
    source: FileProviderSource,
    input: Omit<Parameters<typeof listProviderFolder>[1], "context">,
    signal: AbortSignal,
    { all = false, keep }: { all?: boolean; keep?: (entries: readonly WindowEntry[]) => Partial<RememberedApp> } = {},
  ): Promise<Omit<FileProviderPage, "writable">> => {
    const given = await contextFor(source);
    const items: WindowEntry[] = [];
    let cursor = input.cursor;
    let incomplete = false;
    for (let page = 1; ; page++) {
      const answer = await listProviderFolder(source, { ...input, cursor, context: given }, props.caller(), signal);
      items.push(...answer.items);
      incomplete ||= answer.incomplete;
      const enough = all ? page >= PLACE_PAGES : items.length > 0 || page >= PAGES_FOLLOWED;
      if (!answer.next || enough) {
        if (keep && given === undefined && !signal.aborted) memory.rememberApp(source.appId, keep(items));
        else void memory.check();
        return { items, next: answer.next, incomplete };
      }
      cursor = answer.next;
    }
  };
  /** An ID names one entry: a repeated one is left out. */
  const itemsOf = (appId: string, entries: readonly WindowEntry[], before: readonly Item[] = []): Item[] => {
    const known = new Set(before.map((item) => item.key));
    return entries.flatMap((entry) => {
      const item = itemOf(appId, entry);
      if (known.has(item.key)) return [];
      known.add(item.key);
      return [item];
    });
  };

  // ── Applications ──
  const [apps, setApps] = createSignal<readonly App[]>([]);
  /** Once the sidebar has stood for a moment, an answer moves none of its rows: every application keeps its rows. */
  const [held, setHeld] = createSignal<ReadonlyMap<string, number>>();
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());

  const createApp = (source: FileProviderSource): App => {
    const [current, setSource] = createSignal(source);
    const [places, setPlaces] = createSignal<AppPlaces>();
    const [root, setRoot] = createSignal<Asked>("asking");
    const [recent, setRecent] = createSignal<Item[]>([]);
    const [latest, setLatest] = createSignal<Asked>(source.recent ? "asking" : "ready");
    return {
      appId: source.appId,
      source: current,
      setSource: (next) => void setSource(next),
      places,
      setPlaces: (next) => void setPlaces(next),
      root,
      setRoot: (next) => void setRoot(next),
      recent,
      setRecent: (next) => void setRecent(next),
      latest,
      setLatest: (next) => void setLatest(next),
    };
  };
  const askPlaces = async (entry: App) => {
    entry.setRoot("asking");
    try {
      const page = await ask((signal) => readPages(entry.source(), {}, signal, { all: true, keep: placesOf }), life.signal);
      const items = itemsOf(entry.appId, page.items);
      const places = placesOf(items.map((item) => item.entry));
      pages.set(placeKey({ appId: entry.appId, steps: [] }), { place: { appId: entry.appId, steps: [] }, items, next: page.next });
      batch(() => {
        entry.setPlaces(places);
        entry.setRoot("ready");
        if (searching()) arrangeSearch();
      });
    } catch (cause) {
      if (life.signal.aborted) return;
      entry.setRoot(refused(asFailure(cause)) ? "refused" : "failed");
    }
  };
  const askRecent = async (entry: App) => {
    if (!entry.source().recent) return;
    entry.setLatest("asking");
    try {
      const filesOf = (entries: readonly WindowEntry[]) => entries.filter((item): item is WindowFile => item.kind === "file");
      const keep = (entries: readonly WindowEntry[]) => ({ recent: filesOf(entries) });
      const page = await ask((signal) => readPages(entry.source(), { recent: true }, signal, { keep }), life.signal);
      const files = filesOf(page.items);
      batch(() => {
        entry.setRecent(itemsOf(entry.appId, files));
        entry.setLatest("ready");
        arrangeRecent();
      });
    } catch (cause) {
      if (life.signal.aborted) return;
      entry.setLatest(refused(asFailure(cause)) ? "refused" : "failed");
    }
  };
  const retryApp = (appId: string) => {
    const entry = app(appId);
    if (!entry) return;
    if (entry.root() === "failed") void askPlaces(entry);
    if (entry.latest() === "failed") void askRecent(entry);
    if (searching() && searchStates().get(appId) === "failed") void searchApp(entry, query().trim());
  };

  // ── What this browser keeps for the person ──
  /** The window has what this browser keeps, or goes on without it. Until then it shows placeholders. */
  const [remembered, setRemembered] = createSignal(false);
  const [recalling, setRecalling] = createSignal(true);
  const [tiles, setTiles] = createSignal(true);
  /** Folders the person took a file from last; one that goes while it is shown keeps its place empty. */
  const [folders, setFolders] = createSignal<readonly Place[]>([]);
  /** What the person already decided in this window; what was kept changes none of it. */
  const decided = { view: false, open: false };
  let recalled: Promise<FileWindowMemory | undefined> | undefined;
  /** Shows what is kept in the applications that have not answered; it is asked for each time, because the person may have changed. */
  const recall = async (fresh: readonly App[]) => {
    setRecalling(true);
    recalled ??= Promise.race([memory.recall(), new Promise<undefined>((done) => later(() => done(undefined), RECALL_MS))]).finally(() => {
      recalled = undefined;
    });
    const kept = await recalled;
    // Until somebody is named there are no applications either; they bring this here once more.
    if (life.signal.aborted || !memory.named()) return;
    batch(() => {
      if (kept && !remembered()) {
        if (!decided.view) setTiles(kept.view === "tiles");
        if (!decided.open) setOpen(new Set(kept.open));
        setFolders(kept.folders.filter((place) => !left.has(place.appId)));
      }
      for (const entry of fresh) {
        const answer = kept?.apps[entry.appId];
        // An application that is asked with a context answers something else than what was kept without one.
        if (!answer || takesContext(entry.source())) continue;
        if (!entry.places()) entry.setPlaces({ folders: answer.folders, files: answer.files });
        if (entry.latest() === "asking") entry.setRecent(itemsOf(entry.appId, answer.recent));
      }
      setRemembered(true);
      setRecalling(false);
      arrangeRecent();
    });
  };
  void recall([]);

  const rank = new Map(props.order.map((appId, index) => [appId, index]));
  const rankOf = (entry: App) => rank.get(entry.appId) ?? rank.size;
  createEffect(
    on(props.providers, (answer) => {
      if (answer.state !== "ready") return;
      const before = untrack(apps);
      const known = new Map(before.map((entry) => [entry.appId, entry]));
      const fresh: App[] = [];
      const listed = answer.providers.map((source) => {
        const kept = known.get(source.appId);
        if (kept) {
          kept.setSource(source);
          return kept;
        }
        const made = createApp(source);
        fresh.push(made);
        return made;
      });
      const sorted = listed
        .map((entry, index) => ({ entry, index }))
        .sort((a, b) => rankOf(a.entry) - rankOf(b.entry) || a.index - b.index);
      for (const entry of before) {
        if (listed.includes(entry)) continue;
        entry.setRoot("refused");
        left.set(entry.appId, entry);
      }
      // A new application never moves the ones that already stand there.
      const rows = untrack(held);
      if (rows) {
        setApps([...before, ...fresh]);
        setHeld(new Map([...rows, ...fresh.map((entry): [string, number] => [entry.appId, HELD_ROWS])]));
      } else setApps(sorted.map(({ entry }) => entry));
      untrack(arrangeRecent);
      if (fresh.length) void recall(fresh);
      for (const entry of fresh) {
        void askPlaces(entry);
        void askRecent(entry);
      }
      if (untrack(searching)) untrack(() => searchIn(fresh));
    }),
  );

  // ── Places in the sidebar ──
  const samePlace = keepSame<Place>();
  const placesFor = (entry: App) => {
    const places = entry.places();
    return places && placeList(entry.appId, places, takesContext(entry.source())).map((place) => samePlace(placeKey(place), place));
  };
  const shownApps = createMemo(() => apps().filter((entry) => held() !== undefined || entry.root() !== "refused"));
  const most = createMemo(() =>
    fitPlaces(
      shownApps().map((entry) => placesFor(entry)?.length),
      props.room(),
    ),
  );
  const freeRows = (entry: App) => {
    const count = placesFor(entry)?.length;
    if (count === undefined) return HELD_ROWS;
    return open().has(entry.appId) ? count : groupRows(count, most());
  };
  const holdRows = () => setHeld(new Map(shownApps().map((entry) => [entry.appId, freeRows(entry)])));
  const anyApp = createMemo(() => shownApps().length > 0);
  createEffect(
    on([props.placesShown, anyApp, recalling], ([shown, any, waits]) => {
      if (shown && any && !waits && !untrack(held)) onCleanup(later(() => untrack(holdRows), SETTLE_MS));
    }),
  );
  // Another window size lays the places out anew.
  createEffect(
    on(
      () => JSON.stringify(props.room()),
      () => untrack(held) && untrack(holdRows),
      { defer: true },
    ),
  );
  const groups = createMemo(() =>
    shownApps().map((entry) => {
      const rows = held()?.get(entry.appId) ?? freeRows(entry);
      const places = placesFor(entry);
      const shown = places ? placesIn(places.length, rows) : 0;
      return {
        appId: entry.appId,
        name: entry.source().name,
        icon: entry.source().icon,
        state: entry.root(),
        rows,
        places: places?.slice(0, shown),
        /** The number behind "Show all", while places are left out. */
        hidden: places && shown < places.length ? places.length : undefined,
        less: open().has(entry.appId) && places !== undefined && places.length > groupRows(places.length, most()),
      };
    }),
  );
  const toggleGroup = (appId: string) => {
    const entry = app(appId);
    const count = entry && placesFor(entry)?.length;
    if (count === undefined) return;
    const all = groups().find((group) => group.appId === appId)?.hidden !== undefined;
    batch(() => {
      setOpen(all ? new Set([...open(), appId]) : new Set([...open()].filter((other) => other !== appId)));
      const rows = held();
      if (rows) setHeld(new Map([...rows, [appId, all ? count : groupRows(count, most())]]));
    });
    decided.open = true;
    const opened = [...open()];
    memory.change(() => ({ open: opened }));
  };

  // ── Recent ──
  const [recents, setRecents] = createSignal<readonly Item[]>([]);
  /** Newer files that would move the shown ones; the person brings them in. */
  const [waiting, setWaiting] = createSignal(0);
  let recentHeld = false;
  let stopHolding: (() => void) | undefined;
  const arrangeRecent = () => {
    const next = mixRecent(
      apps().map((entry) => entry.recent().filter(fits)),
      RECENT_SHOWN,
    );
    if (recentHeld) {
      const kept = keepOrder(recents(), next);
      setRecents(kept.items);
      setWaiting(kept.waiting);
      return;
    }
    setRecents(next);
    setWaiting(0);
    if (next.length > 0 && remembered() && !stopHolding)
      stopHolding = later(() => {
        recentHeld = true;
      }, SETTLE_MS);
  };
  const sortRecent = () => {
    stopHolding?.();
    stopHolding = undefined;
    recentHeld = false;
    arrangeRecent();
  };
  const recentApps = () => apps().filter((entry) => entry.source().recent);
  const offersRecent = createMemo(() => recentApps().length > 0);
  const recentAsking = createMemo(() => recentApps().some((entry) => entry.latest() === "asking"));
  const [goneFolders, setGoneFolders] = createSignal<ReadonlySet<string>>(new Set());
  const sameFolder = keepSame<{ place: Place; app: { name: string; icon: string }; gone: boolean }>();
  const lastFolders = createMemo(() =>
    folders().flatMap((place) => {
      const entry = app(place.appId);
      if (!entry) return [];
      const { name, icon } = entry.source();
      const gone = goneFolders().has(placeKey(place)) || entry.root() === "refused";
      return [sameFolder(placeKey(place), { place, app: { name, icon }, gone })];
    }),
  );
  /** Leaves out the folders that are gone, as the list comes into view anew. */
  const tidyFolders = () => {
    const gone = new Set(lastFolders().flatMap((folder) => (folder.gone ? [placeKey(folder.place)] : [])));
    if (gone.size) setFolders(folders().filter((place) => !gone.has(placeKey(place))));
  };
  const forget = (place: Place) => {
    setGoneFolders(new Set([...goneFolders(), placeKey(place)]));
    memory.forgetFolder(place);
  };

  // ── The open view ──
  const pages = new Map<string, Page>();
  /** Where the person is: named at once. `shown` follows once there is something to show. */
  const [view, setView] = createSignal<View>();
  const [shown, setShown] = createSignal<View>();
  const [page, setPage] = createSignal<Page>();
  const [state, setState] = createSignal<"ready" | "waiting" | "loading" | "failed">("loading");
  const [failure, setFailure] = createSignal<Failure>("failed");
  const [more, setMore] = createSignal<"idle" | "loading" | "failed">("idle");
  const [mark, setMark] = createSignal<string>();
  let request: AbortController | undefined;
  onCleanup(() => request?.abort());

  /** The top level shows only its files, because its folders are the places. */
  const entriesOf = (open: Page | undefined) =>
    (open?.items ?? []).filter((item) => fits(item) && (open?.place.steps.length !== 0 || item.entry.kind === "file"));
  const show = (next: Page, target: View, back?: string) => {
    batch(() => {
      setPage(next);
      setShown(target);
      setState("ready");
      setMore("idle");
      if (!searching()) markAnew(back);
    });
    const place = next.place;
    announce(t().folderAnnounced({ folder: placeName(place), count: entriesOf(next).length, more: next.next !== null }));
    if (next.items.length === 0 && next.next) void loadMore();
  };
  const loadPlace = async (place: Place, target: View, back?: string) => {
    const source = app(place.appId)?.source();
    const pending = new AbortController();
    request = pending;
    if (!source) {
      setFailure("missing");
      setState("failed");
      return;
    }
    setState(shown() ? "waiting" : "loading");
    const cancel = later(() => setState("loading"), PLACEHOLDER_MS);
    try {
      const answer = await ask((signal) => readPages(source, { parent: place.steps.at(-1)?.id }, signal), pending.signal);
      cancel();
      const next = { place, items: itemsOf(place.appId, answer.items), next: answer.next };
      pages.set(placeKey(place), next);
      show(next, target, back);
    } catch (cause) {
      cancel();
      if (pending.signal.aborted) return;
      const why = asFailure(cause);
      if (refused(why)) forget(place);
      batch(() => {
        setFailure(why);
        setState("failed");
        setShown(target);
      });
    }
  };
  /** Opens a folder; `back` names the folder to mark there, after a step up. */
  const openPlace = (place: Place, back?: string) => {
    request?.abort();
    const target: View = { kind: "folder", place };
    clearSearch();
    setView(target);
    const kept = pages.get(placeKey(place));
    // The view and its page name the same place object, so a page is never taken for the one of another view.
    if (kept) {
      show({ ...kept, place }, target, back);
      void memory.check();
    } else void loadPlace(place, target, back);
  };
  const openRecent = () => {
    request?.abort();
    clearSearch();
    const again = shown()?.kind !== "recent";
    batch(() => {
      if (again) tidyFolders();
      setView({ kind: "recent" });
      setShown({ kind: "recent" });
      setState("ready");
      if (!searching()) markAnew();
      if (again) sortRecent();
    });
    if (again) void memory.check();
  };
  const retryView = () => {
    const current = view();
    if (current?.kind !== "folder") return;
    retryApp(current.place.appId);
    void loadPlace(current.place, current);
  };
  const up = () => {
    const current = view();
    if (current?.kind !== "folder" || current.place.steps.length < 2) return false;
    const { appId, steps } = current.place;
    openPlace({ appId, steps: steps.slice(0, -1) }, itemOf(appId, { kind: "folder", id: steps.at(-1)!.id, name: "" }).key);
    return true;
  };
  const loadMore = async () => {
    const current = page();
    const source = current && app(current.place.appId)?.source();
    if (!current?.next || !source || more() === "loading" || state() !== "ready") return;
    const pending = request?.signal.aborted === false ? request : new AbortController();
    request = pending;
    setMore("loading");
    try {
      const input = { parent: current.place.steps.at(-1)?.id, cursor: current.next };
      const answer = await ask((signal) => readPages(source, input, signal), pending.signal);
      if (page() !== current) return;
      const next = {
        ...current,
        items: [...current.items, ...itemsOf(current.place.appId, answer.items, current.items)],
        next: answer.next,
      };
      pages.set(placeKey(current.place), next);
      batch(() => {
        setPage(next);
        setMore("idle");
      });
    } catch {
      if (!pending.signal.aborted && page() === current) setMore("failed");
    }
  };

  /** The window opens its first view by itself; words the person typed before the applications were known stay. */
  let opening = false;
  const openFirst = (way: () => void) => {
    opening = true;
    way();
    opening = false;
  };
  // The window opens with the recent files, or, when no application lists any, with the first place there is.
  createEffect(() => {
    const answer = props.providers();
    if (view() || answer.state === "loading") return;
    if (answer.state === "error" || apps().length === 0) return;
    if (offersRecent()) return untrack(() => openFirst(openRecent));
    const answered = apps().filter((entry) => entry.root() !== "asking" || entry.places());
    const first = answered.find((entry) => entry.root() !== "refused" && entry.root() !== "failed");
    const start = () => {
      if (view()) return;
      const places = first && placesFor(first);
      const [place] = places ?? [];
      if (place) return openFirst(() => openPlace(place));
      // No application answers: the first one says so, with the way to ask it again.
      const target: View = { kind: "folder", place: { appId: apps()[0]!.appId, steps: [] } };
      batch(() => {
        setView(target);
        setShown(target);
        setFailure(apps()[0]!.root() === "refused" ? "access" : "unavailable");
        setState("failed");
      });
    };
    if (answered.length === apps().length) untrack(start);
    else if (first) onCleanup(later(start, SETTLE_MS));
  });
  // Once the first tiles stand, nothing is left to wait for: an application that never answers shows no placeholders.
  const recentLoading = createMemo(() => !remembered() || (recents().length === 0 && recentAsking()));

  /** What was asked for is still to come: the applications, the first files, or the folder that was opened. */
  const arriving = createMemo(
    () =>
      props.providers().state === "loading" ||
      (apps().length > 0 && (state() === "waiting" || state() === "loading" || (shown()?.kind === "recent" && recentLoading()))),
  );

  const placeName = (place: Place) => place.steps.at(-1)?.name ?? t().allFiles;
  const stepInto = (item: Item, from?: Place): Place => ({
    appId: item.appId,
    steps: [
      ...(from?.appId === item.appId ? from.steps : []),
      { id: item.entry.id, name: item.entry.name, ...(item.entry.icon ? { icon: item.entry.icon } : {}) },
    ],
  });

  // ── Search ──
  const [query, setQueryText] = createSignal("");
  const words = createMemo(() => searchWords(query()));
  const searching = () => words().length > 0;
  const [answers, setAnswers] = createSignal<ReadonlyMap<string, Answer>>(new Map());
  const [searchStates, setSearchStates] = createSignal<ReadonlyMap<string, "asking" | "failed" | "refused">>(new Map());
  const [blocks, setBlocks] = createSignal<readonly Block[]>([]);
  const [openBlocks, setOpenBlocks] = createSignal<ReadonlySet<string>>(new Set());
  /** The person moved the mark; until then it stands on the first hit. */
  const [moved, setMoved] = createSignal(false);
  /** The mark of a new view; the person has not moved it. */
  const markAnew = (key?: string) => {
    setMark(key);
    setMoved(false);
  };
  let search: AbortController | undefined;
  let stopSearchDelay: (() => void) | undefined;
  let searchHeld = false;
  /** The words went out to the applications; until then the person may still be typing. */
  let searchSent = false;
  let stopSearchHolding: (() => void) | undefined;
  onCleanup(() => search?.abort());

  /** Everything known for the words now, grouped: what lies in the open folder first, then every application. */
  const wantedBlocks = (): Block[] => {
    const match = (item: Item) => nameMatches(item.entry.name, words());
    const current = shown();
    const open = current?.kind === "folder" && page()?.place === current.place ? page() : undefined;
    const here = open ? open.items.filter((item) => match(item) && fits(item)) : [];
    const known = new Set(here.map((item) => item.key));
    const found = apps().flatMap((entry): Block[] => {
      if (entry.root() === "refused") return [];
      const places = (placesFor(entry) ?? []).flatMap((place): Item[] => {
        const step = place.steps[0];
        if (!step) return [];
        const item = { ...itemOf(entry.appId, { kind: "folder", ...step }), place };
        return match(item) && !known.has(item.key) ? [item] : [];
      });
      const named = new Set(places.map((item) => item.key));
      const answer = answers().get(entry.appId);
      const exact = answer?.query === query().trim();
      const hits = (answer?.items ?? []).filter(
        (item) => (exact || match(item)) && fits(item) && !known.has(item.key) && !named.has(item.key),
      );
      if (!places.length && !hits.length) return [];
      return [
        {
          key: entry.appId,
          appId: entry.appId,
          title: entry.source().name,
          items: [...places, ...hits],
          places: named,
          from: answer?.only,
        },
      ];
    });
    return [
      ...(open && here.length
        ? [{ key: "here", title: placeName(open.place), items: here, places: new Set<string>(), from: open.place }]
        : []),
      ...found,
    ];
  };
  const arrangeSearch = () => {
    const wanted = wantedBlocks();
    if (!searchHeld) {
      setBlocks(wanted);
      if (wanted.length > 0 && !stopSearchHolding)
        stopSearchHolding = later(() => {
          searchHeld = true;
        }, SETTLE_MS);
    } else {
      // Shown hits keep their place: late ones follow in the last group, or in one more at the end.
      let next = [...blocks()];
      const known = new Set(next.flatMap((block) => block.items.map((item) => item.key)));
      for (const block of wanted) {
        const late = block.items.filter((item) => !known.has(item.key));
        const last = next.at(-1);
        if (!late.length) continue;
        if (last?.appId === block.appId && last)
          next = [...next.slice(0, -1), { ...last, items: [...last.items, ...late], places: new Set([...last.places, ...block.places]) }];
        else next.push({ ...block, key: `${block.key}\u0000${next.length}`, items: late });
      }
      setBlocks(next);
    }
    if (!moved()) setMark(rows()[0]?.key);
  };
  /** The folder an application without a search over everything looks into: the open one, else its first place. */
  const searchPlace = (entry: App): Place => {
    const current = view();
    if (current?.kind === "folder" && current.place.appId === entry.appId) return current.place;
    return placesFor(entry)?.[0] ?? { appId: entry.appId, steps: [] };
  };
  const searchApp = async (entry: App, wanted: string, cursor?: string) => {
    const pending = search;
    if (!pending) return;
    const source = entry.source();
    const only = source.tree ? undefined : searchPlace(entry);
    setSearchStates(new Map([...searchStates(), [entry.appId, "asking"]]));
    try {
      const input = { parent: only?.steps.at(-1)?.id, query: wanted, tree: source.tree, cursor };
      const answer = await ask((signal) => readPages(source, input, signal), pending.signal);
      const before = cursor ? (answers().get(entry.appId)?.items ?? []) : [];
      batch(() => {
        const items = [...before, ...itemsOf(entry.appId, answer.items, before)];
        setAnswers(
          new Map([...answers(), [entry.appId, { query: wanted, items, next: answer.next, incomplete: answer.incomplete, only }]]),
        );
        setSearchStates(new Map([...searchStates()].filter(([appId]) => appId !== entry.appId)));
        arrangeSearch();
      });
    } catch (cause) {
      if (pending.signal.aborted) return;
      setSearchStates(new Map([...searchStates(), [entry.appId, refused(asFailure(cause)) ? "refused" : "failed"]]));
    }
  };
  /** Asks applications for the words, also one that came after they were typed. */
  const searchIn = (entries: readonly App[]) => {
    const able = entries.filter((entry) => entry.root() !== "refused");
    setSearchStates(new Map([...searchStates(), ...able.map((entry) => [entry.appId, "asking"] as const)]));
    if (searchSent) for (const entry of able) void searchApp(entry, query().trim());
  };
  const setQuery = (value: string) => {
    search?.abort();
    stopSearchDelay?.();
    stopSearchHolding?.();
    stopSearchHolding = undefined;
    searchHeld = false;
    searchSent = false;
    batch(() => {
      setNotice(undefined);
      setQueryText(value);
      setOpenBlocks(new Set<string>());
      setMoved(false);
      setSearchStates(new Map());
      if (!searching()) {
        setAnswers(new Map());
        setBlocks([]);
        markAnew();
        return;
      }
      searchIn(apps());
      arrangeSearch();
    });
    if (!searching()) return;
    search = new AbortController();
    stopSearchDelay = later(() => {
      searchSent = true;
      searchIn(apps());
    }, SEARCH_DELAY_MS);
  };
  const clearSearch = () => {
    if (query() && !opening) setQuery("");
  };
  /** What the search could not do, one sentence each. */
  const searchNotes = createMemo(() => {
    if (!searching()) return [];
    return apps().flatMap((entry): { text: string; retry?: string }[] => {
      const name = entry.source().name;
      const answer = answers().get(entry.appId);
      if (searchStates().get(entry.appId) === "failed") return [{ text: t().searchSilent({ app: name }), retry: entry.appId }];
      if (searchStates().get(entry.appId) === "refused") return [{ text: t().searchRefused({ app: name }) }];
      if (!answer) return [];
      if (answer.only) return [{ text: t().searchesOnly({ app: name, folder: placeName(answer.only) }) }];
      return answer.incomplete ? [{ text: t().searchSkipped({ app: name }) }] : [];
    });
  });
  /** The further page of an application's answer; the one of earlier words continues nothing. */
  const nextOf = (appId: string | undefined) => {
    const answer = appId === undefined ? undefined : answers().get(appId);
    return answer?.query === query().trim() ? (answer.next ?? undefined) : undefined;
  };
  const searchAsking = createMemo(() => [...searchStates().values()].includes("asking"));
  const hits = createMemo(() => blocks().reduce((sum, block) => sum + block.items.length, 0));
  const moreHits = createMemo(() => [...answers().keys()].some((appId) => nextOf(appId) !== undefined));
  /** "Show all" of a group: the rest of what is known, then page by page what the application still has. */
  const openBlock = (key: string) => {
    const block = blocks().find((entry) => entry.key === key);
    if (!block) return;
    const next = nextOf(block.appId);
    const entry = block.appId ? app(block.appId) : undefined;
    if (openBlocks().has(key) && next && entry && searchStates().get(entry.appId) !== "asking") {
      const known = new Set(blocks().flatMap((other) => other.items.map((item) => item.key)));
      void searchApp(entry, query().trim(), next).then(() => {
        // The person asked for more in this group, so its new hits stay in it.
        const late = (answers().get(entry.appId)?.items ?? []).filter((item) => !known.has(item.key) && fits(item));
        setBlocks(
          blocks().flatMap((other) => {
            if (other.key === key) return [{ ...other, items: [...other.items.filter((item) => known.has(item.key)), ...late] }];
            const items = other.appId === entry.appId ? other.items.filter((item) => known.has(item.key)) : other.items;
            return items.length ? [{ ...other, items }] : [];
          }),
        );
      });
    }
    setOpenBlocks(new Set([...openBlocks(), key]));
  };
  const moreLabel = (key: string) => {
    const block = blocks().find((entry) => entry.key === key);
    return nextOf(block?.appId) || !block ? t().showMore : t().showAll({ count: block.items.length });
  };

  // ── What the main area shows ──
  const sameRow = keepSame<Row>();
  const rowOf = (item: Item, from?: Place): Row => sameRow(`${from ? placeKey(from) : ""}\u0000${item.key}`, { key: item.key, item, from });
  const sections = createMemo((): Section[] => {
    if (searching())
      return blocks().map((block) => {
        const all = openBlocks().has(block.key);
        const next = nextOf(block.appId) !== undefined;
        const short = !all && block.items.length > HITS_SHOWN + 1;
        const items = short ? block.items.slice(0, HITS_SHOWN) : block.items;
        const from = (item: Item) => (block.places.has(item.key) ? undefined : block.from);
        return {
          key: block.key,
          title: block.title,
          rows: [
            ...items.map((item) => rowOf(item, from(item))),
            ...(short || next ? [sameRow(`more\u0000${block.key}`, { key: `more\u0000${block.key}`, more: block.key })] : []),
          ],
        };
      });
    // Behind placeholders there is nothing to mark or to take, also with keys.
    if (state() === "loading" || (shown()?.kind === "recent" && recentLoading())) return [];
    const current = shown();
    if (current?.kind === "folder") {
      const items = page()?.place === current.place ? entriesOf(page()) : [];
      return [{ key: "folder", rows: items.map((item) => rowOf(item, current.place)) }];
    }
    return [{ key: "recent", rows: recents().map((item) => rowOf(item)) }];
  });
  const rows = createMemo(() => sections().flatMap((section) => section.rows));
  /** Other files that stay out of sight because only pictures are possible. */
  const hidden = createMemo(() => {
    if (!pictures || searching()) return 0;
    if (shown()?.kind === "folder") return page()?.items.filter((item) => !fits(item)).length ?? 0;
    return apps().reduce((sum, entry) => sum + entry.recent().filter((item) => !fits(item)).length, 0);
  });

  // ── The choice ──
  const [picks, setPicks] = createSignal<readonly Pick[]>([]);
  const chosen = createMemo(() => new Set(picks().map((pick) => pick.key)));
  const [progress, setProgress] = createSignal<ReadonlyMap<string, Progress>>(new Map());
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal<Notice>();
  let clearNotice: (() => void) | undefined;
  const say = (next: Notice) => {
    clearNotice?.();
    setNotice(next);
    clearNotice = next.lasting ? undefined : later(() => setNotice(undefined), 8_000);
  };
  const over = createMemo(() => choiceProblem(picks(), { multiple, maxFiles: options.maxFiles, maxTotalBytes: options.maxTotalBytes }));
  /** Why the chosen files cannot be added together, with the way out. */
  const overNotice = createMemo((): Notice | undefined => {
    const why = over();
    if (!why) return undefined;
    const largest = picks().toSorted((a, b) => b.size - a.size)[0];
    if (why === "count" || !largest) return { text: t().tooMany({ limit: multiple ? (options.maxFiles ?? 1) : 1 }), lasting: true };
    return {
      text: t().tooLargeTogether({ size: bytes(totalSize(picks())), limit: bytes(options.maxTotalBytes ?? 0) }),
      actions: [{ label: t().without({ name: largest.name }), run: () => setChoice(togglePick(picks(), largest)) }],
      lasting: true,
    };
  });
  const setChoice = (next: readonly Pick[]) => {
    if (busy()) return;
    batch(() => {
      setPicks(next);
      setProgress(new Map());
      setNotice(undefined);
    });
    pruneRead();
  };
  const pickOf = (item: Item, from?: Place): Pick | undefined => {
    const { entry } = item;
    if (entry.kind !== "file" || problem(item)) return undefined;
    return { key: item.key, name: entry.name, size: entry.size, item: { ...item, entry }, from };
  };

  /**
   * Bytes the page already holds: files the large view read, and the finished ones of a transfer that failed in part.
   * Only files of the choice and the one shown last stay, so the browser never holds more than one choice.
   */
  const read = new Map<string, File>();
  let lastRead: string | undefined;
  const pruneRead = () => {
    for (const key of read.keys()) if (key !== lastRead && !chosen().has(key)) read.delete(key);
    const size = totalSize([...read.values()]);
    if (options.maxTotalBytes !== undefined && size > options.maxTotalBytes)
      for (const key of read.keys()) if (key !== lastRead) read.delete(key);
  };
  const keepRead = (key: string, file: File) => {
    void memory.check();
    lastRead = key;
    read.set(key, file);
    pruneRead();
  };

  let transfer: AbortController | undefined;
  onCleanup(() => {
    transfer?.abort();
    read.clear();
  });
  const setOne = (key: string, next: Progress) => setProgress(new Map([...progress(), [key, next]]));
  const finish = (files: readonly Pick[], ready: ReadonlyMap<string, File>) => {
    // The matching files of a context are no folder to come back to.
    const from = files.flatMap(({ from }) => (from && (from.steps.length > 0 || !contextual(from.appId)) ? [from] : []));
    if (from.length) memory.change(({ folders: before }) => ({ folders: from.reduce(rememberFolder, before) }));
    props.close(files.map((pick) => pick.file ?? ready.get(pick.key)!));
  };
  /** Reads the chosen files and hands them over in the order of the choice. Nothing is handed over in part. */
  const add = async (files: readonly Pick[]) => {
    if (files.length === 0 || busy()) return;
    if (choiceProblem(files, { multiple, maxFiles: options.maxFiles, maxTotalBytes: options.maxTotalBytes })) return;
    const pending = new AbortController();
    transfer = pending;
    const ready = new Map<string, File>();
    for (const pick of files) {
      const known = read.get(pick.key);
      if (known && known.size === pick.size) ready.set(pick.key, known);
    }
    const missing = files.flatMap((pick) => (pick.item && !ready.has(pick.key) ? [{ pick, item: pick.item }] : []));
    batch(() => {
      if (multiple) setPicks(files);
      setNotice(undefined);
      setBusy(true);
      setProgress(new Map(files.map((pick) => [pick.key, { state: pick.file || ready.has(pick.key) ? "done" : "waiting", share: 0 }])));
    });
    // One budget for the whole choice. Every file has its listed size in it, so only a file that grew can go over it,
    // whichever answer comes first.
    let used = totalSize(files);
    const failed: { pick: Pick; why: "size" | "type" | "total" | "failed" }[] = [];
    // Whose session it is, is asked as soon as the last file has been asked for: the answer covers all of them, and
    // nobody waits for the files first and for the answer after them. The last word comes once the files are there.
    let confirmed = missing.length === 0 ? memory.confirm() : undefined;
    let unasked = missing.length;
    await eachLimited(missing, FILE_PROVIDER_PARALLEL_READS, async ({ pick, item }) => {
      if (pending.signal.aborted) return;
      let reserved = 0;
      let overTotal = false;
      setOne(pick.key, { state: "loading", share: 0 });
      try {
        const source = app(item.appId)?.source();
        if (!source) throw new Error(`No application ${item.appId}`);
        const reading = readProviderFile(source, item.entry, {
          ...props.caller(),
          maxBytes: limitOf(item.appId),
          accept: options.accept,
          signal: pending.signal,
          reserve: (size) => {
            const more = size - pick.size;
            overTotal = options.maxTotalBytes !== undefined && used + more > options.maxTotalBytes;
            if (overTotal) return false;
            used += more;
            reserved = more;
            return true;
          },
          onProgress: (loaded, size) => {
            if (!pending.signal.aborted) setOne(pick.key, { state: "loading", share: size ? loaded / size : 1 });
          },
        });
        if (--unasked === 0) confirmed = memory.confirm();
        const file = await reading;
        if (pending.signal.aborted) return;
        ready.set(pick.key, file);
        setOne(pick.key, { state: "done", share: 1 });
      } catch (cause) {
        if (pending.signal.aborted) return;
        used -= reserved;
        const code = cause instanceof FileProviderError ? cause.code : "";
        failed.push({
          pick,
          why: overTotal ? "total" : code === "FILE_TOO_LARGE" ? "size" : code === "UNSUPPORTED_MEDIA_TYPE" ? "type" : "failed",
        });
        setOne(pick.key, { state: "failed", share: 0 });
      }
    });
    if (pending.signal.aborted) return;
    // Only a clear yes hands the files over, so those of two people never go out together.
    const same = failed.length > 0 || (await confirmed?.()) === true;
    if (pending.signal.aborted) return;
    if (failed.length === 0 && same) return finish(files, ready);
    for (const [key, file] of ready) read.set(key, file);
    setBusy(false);
    if (!same) return say({ text: t().personUnknown, lasting: true, actions: [{ label: t().retry, run: () => void add(files) }] });
    const { pick, why } = failed[0]!;
    const words =
      failed.length > 1
        ? t().readsFailed({ count: failed.length })
        : why === "type"
          ? t().readWrongType({ name: pick.name })
          : why === "failed"
            ? t().readFailed({ name: pick.name })
            : t().readTooLarge({ name: pick.name });
    const others = files.filter((file) => !failed.some((entry) => entry.pick.key === file.key));
    say({
      text: words,
      lasting: true,
      actions: [
        ...(failed.some((entry) => entry.why === "failed") ? [{ label: t().retry, run: () => void add(files) }] : []),
        ...(others.length > 0 ? [{ label: t().withoutThem, run: () => void add(others) }] : []),
      ],
    });
  };
  const stop = () => {
    transfer?.abort();
    batch(() => {
      setBusy(false);
      setProgress(new Map());
    });
  };

  /** Selects or removes a file; where only one is wanted, it is taken at once. */
  const toggle = (item: Item, from?: Place) => {
    if (busy()) return;
    const pick = pickOf(item, from);
    if (!pick) return;
    if (multiple) setChoice(togglePick(picks(), pick));
    else void add([pick]);
  };
  const selectMany = (more: readonly Row[]) => {
    const found = more.flatMap((row) => (row.item ? (pickOf(row.item, row.from) ?? []) : []));
    setChoice(addPicks(picks(), found));
  };

  let deviceCount = 0;
  /** Files from this device meet the same limits. Alone and within them they are the whole answer, as from the device's dialog. */
  const takeDevice = (files: readonly File[], ruledOut: readonly File[] = []) => {
    if (files.length === 0 && ruledOut.length === 0) return;
    // The window may close at any moment now, so a toast says it.
    if (busy()) {
      const { name } = files[0] ?? ruledOut[0]!;
      return void toast.error(t().notWhileAdding({ name }), { title: t().notWhileAddingTitle });
    }
    const { accept } = options;
    const good = accept ? files.filter((file) => checkMimeType(file, accept)) : [...files];
    const wrong = [...ruledOut, ...files.filter((file) => !good.includes(file))];
    const refusal = wrong[0] && (pictures ? t().onlyPictures({ name: wrong[0].name }) : t().notThisType({ name: wrong[0].name }));
    if (good.length === 0) {
      if (refusal) say({ text: refusal });
      return;
    }
    if (!refusal && picks().length === 0 && !deviceFilesProblem(good, options, props.locale())) return props.close(good);
    if (!multiple) return say({ text: refusal ?? deviceFilesProblem(good, options, props.locale()) ?? "" });
    const large = good.find((file) => file.size > limitOf());
    const added = good
      .filter((file) => file.size <= limitOf())
      .map((file): Pick => ({ key: `device\u0000${deviceCount++}`, name: file.name, size: file.size, file }));
    // What the window holds, it holds for its person.
    if (added.length > 0 && !memory.named()) return say({ text: t().personUnknown });
    setChoice([...picks(), ...added]);
    if (refusal) say({ text: refusal });
    else if (large) say({ text: t().tooLargeNamed({ name: large.name, limit: bytes(limitOf()) }) });
  };

  return {
    multiple,
    pictures,
    groups,
    toggleGroup,
    retryApp,
    apps,
    app,
    placeName,
    shortReason,
    offersRecent,
    recentLoading,
    arriving,
    recentAsking,
    recentSilent: () => recentApps().filter((entry) => entry.latest() === "failed"),
    waiting,
    showNewer: sortRecent,
    remembered,
    tiles,
    setTiles: (next: boolean) => {
      decided.view = true;
      setTiles(next);
      memory.change(() => ({ view: next ? "tiles" : "list" }));
    },
    lastFolders,
    tidyFolders,
    view,
    shown,
    state,
    failure,
    retryView,
    openRecent,
    openPlace,
    stepInto,
    up,
    canGoUp: () => {
      const current = view();
      return current?.kind === "folder" && current.place.steps.length > 1;
    },
    page,
    more,
    loadMore,
    contextual,
    query,
    setQuery,
    words,
    searching,
    searchNotes,
    searchAsking,
    hits,
    moreHits,
    openBlock,
    moreLabel,
    sections,
    rows,
    hidden,
    mark,
    moveMark: (key: string | undefined) => {
      batch(() => {
        setMoved(true);
        setMark(key);
      });
    },
    moved,
    picks,
    chosen,
    setChoice,
    toggle,
    selectMany,
    pickOf,
    add,
    stop,
    busy,
    progress,
    over,
    notice: () => notice() ?? overNotice(),
    say,
    dismiss: () => setNotice(undefined),
    takeDevice,
    problem,
    reason,
    limitOf,
    bytes,
    knownRead: (key: string) => read.get(key),
    keepRead,
  };
};
export type FileWindowState = ReturnType<typeof createFileWindow>;
