import { openCommand } from "@k2b/cloud/browser/commands";
import { publishPageContext } from "@k2b/cloud/browser/panel";
import { importOnDemand } from "@k2b/cloud/browser/reload";
import { layout } from "@k2b/cloud/ssr/layout-runtime";
import {
  beginNavigation,
  captureScroll,
  navigate as commitHistory,
  type EnhancedNavigateOptions,
  type LinkNavigateEvent,
  listenPopState,
  swapPage,
} from "@k2b/ssr/nav";
import { AppWorkspace, Button, Illustration, InlineGuidance, Placeholder, toast, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import type { ActivityEntry } from "../activity-contracts";
import { apiClient } from "../api/client";
import { ErrorSchema, type FileEntry, type MarkedEntry, type QuickPlace } from "../contracts";
import ActivityView from "./ActivityView";
import { createActivityVersionLoader } from "./activity-versions";
import Browser, { LIST_PLACE, type ListPlace, OPENED_HERE } from "./Browser";
import { baseLabel } from "./base-label";
import { useBrowserMessages } from "./browser-messages";
import { browseOptions, browseQuery, parsePreferences, type ViewPreference, viewFor } from "./browser-preferences";
import { directoryContext, directoryPageCount, directoryPages } from "./directory-pages";
import Editor from "./Editor";
import { historyExecutionHref } from "./execution-url";
import FavoritesPage from "./FavoritesPage";
import { issueMessage } from "./feedback";
import { createFilesUploads } from "./files-uploads";
import { type HistoryActions, type HistoryEnvironment, type HistoryTarget, isCurrent } from "./history-actions";
import {
  entryHref,
  loadActivity,
  loadBatchContext,
  loadChain,
  loadRecent,
  loadRecovery,
  moveActivityBack,
  recheckActivity,
  resolveTarget,
  restoreActivity,
} from "./history-api";
import { useHistoryMessages } from "./history-messages";
import { type ActivityFilters, movedEntry, placeDescriber, storageDescriber } from "./history-requests";
import MarkdownDocument from "./MarkdownDocument";
import { MovedNotice } from "./MissingItemView";
import { useFilesMessages } from "./messages";
import { filesPageScope } from "./page-scope";
import StorageOverview from "./StorageOverview";
import { searchRequest, searchState } from "./search-state";
import { useStartMessages } from "./start/start-messages";
import TrashView from "./TrashView";
import { snapshotTitle } from "./trail";
import { UploadSurface } from "./UploadPanel";
import { activityUrl, editorUrl, filesUrl, leavesWorkspace, parseActivityFilters, showsOverview } from "./urls";
import { FilesColumns, FilesFrame } from "./v2/FilesFrame";
import { FilesPhoneNav, type FilesPlace } from "./v2/files-nav";
import { createQuickAccess } from "./v2/quick-access";
import { createWorkspaceState, type MovedSnapshot, type WorkspaceSnapshot } from "./workspace-state";

const viewOf = (source: string) => new URL(source, "https://files.invalid").searchParams.get("view");
const viewUrl = (baseId: string | null | undefined, view: "trash" | "shares" | "recent" | "favorites") =>
  `${filesUrl(baseId ?? undefined)}${baseId ? "&" : "?"}view=${view}`;
/** Listings are polled while the tab is visible; Filegate has no change feed yet. */
const LIVE_REFRESH_MS = 20_000;
const fingerprint = (items: readonly FileEntry[]) => JSON.stringify(items);
/** The history state of a document opened from a list: that list's address and scroll positions. */
type Opened = { list: string; place: number };
/** A read that failed, with the code the folder view names it by. */
class LoadError extends Error {
  constructor(
    message: string,
    readonly code: string,
    /** The list of storages as just read, where it no longer holds the one the address names. */
    readonly bases?: WorkspaceSnapshot["bases"],
  ) {
    super(message);
  }
}
/** What a refused answer means. An ended sign-in answers without a code. */
const failureCode = (status: number, code: string | undefined) =>
  status === 401 ? "signed_out" : status === 404 ? "not_found" : (code ?? "unavailable");
/** Failures that another try cannot change: the person needs another way on. */
const LASTING = new Set([
  "signed_out",
  "not_found",
  "forbidden",
  "area_disabled",
  "not_configured",
  "local_linux_disabled",
  "freeipa_disabled",
]);

export default function Workspace(props: {
  initial: WorkspaceSnapshot;
  preferences?: Record<string, ViewPreference>;
  /** The request's zone from SSR, so history days and ranges match on server and client. */
  timeZone?: string;
  /** Configured history retention, named when a history search finds nothing. */
  retentionDays?: number;
  /** Active links of the person, counted in the sidebar; null when it could not be read. */
  shareCount?: number | null;
  /** The folders the person marked as favorites, as the sidebar lists them. */
  quick?: readonly QuickPlace[];
  /** The kept widths of the frame's columns from the request's cookie, so the first frame stands at them. */
  widths?: readonly (number | null)[];
}) {
  const t = useFilesMessages();
  const b = useBrowserMessages();
  const h = useHistoryMessages();
  const locale = useLocale();
  const apiError = async (response: { status: number; json: () => Promise<unknown> }) => {
    const parsed = ErrorSchema.safeParse(await response.json().catch(() => null));
    const code = failureCode(response.status, parsed.success ? parsed.data.code : undefined);
    return new LoadError(parsed.success ? parsed.data.message : t().unavailable, code);
  };
  const invalidCursors = new Set<string>();
  const [cursorNotice, setCursorNotice] = createSignal(
    new URL(props.initial.source, "https://files.invalid").searchParams.get("refreshed") === "true",
  );
  const preference = (baseId: string) => viewFor(parsePreferences(typeof document === "undefined" ? undefined : document.cookie), baseId);
  let previousSnapshot: WorkspaceSnapshot = props.initial;
  // A successful poll hands its authorized directory to the canonical loader once.
  let polledDirectory: { source: string; value: NonNullable<WorkspaceSnapshot["directory"]> } | null = null;
  const view = (source: string) => new URL(source, "https://files.invalid").searchParams.get("view");
  /**
   * A document closes whatever its folder answers: a folder that cannot be read shows the view of Files with its own
   * message, and the person is never held in the document.
   */
  const load = async (source: string, signal: AbortSignal): Promise<WorkspaceSnapshot> => {
    try {
      return await read(source, signal);
    } catch (error) {
      if (signal.aborted || view(previousSnapshot.source) !== "edit" || view(source) === "edit") throw error;
      const requested = new URL(source, "https://files.invalid").searchParams.get("base");
      return {
        source,
        bases: (error instanceof LoadError && error.bases) || previousSnapshot.bases,
        selectedId: requested ?? previousSnapshot.selectedId,
        directory: null,
        errorCode: error instanceof LoadError ? error.code : "unavailable",
        now: new Date().toISOString(),
      };
    }
  };
  const read = async (source: string, signal: AbortSignal): Promise<WorkspaceSnapshot> => {
    const polled = polledDirectory;
    polledDirectory = null;
    const url = new URL(source, window.location.origin);
    const basesResponse = await apiClient.bases.$get({}, { init: { signal } });
    if (!basesResponse.ok) throw await apiError(basesResponse);
    const bases = await basesResponse.json();
    const requested = url.searchParams.get("base");
    const overview = showsOverview(url.searchParams, bases.items.length);
    const filters = url.searchParams.get("view") === "activity" ? parseActivityFilters(url.searchParams) : undefined;
    if (filters === null) throw new Error(t().unavailable);
    const selected = overview
      ? undefined
      : filters
        ? bases.items.find((base) => base.id === filters.baseId)
        : requested
          ? bases.items.find((base) => base.id === requested)
          : (bases.items.find((base) => base.status === "existing") ?? bases.items[0]);
    if (requested && !selected) throw new LoadError(t().missingDescription, "not_found", bases);
    const view = url.searchParams.get("view");
    const file = url.searchParams.get("file");
    let directory: WorkspaceSnapshot["directory"] = null;
    let editor: WorkspaceSnapshot["editor"];
    let marks: WorkspaceSnapshot["marks"];
    let moved: MovedSnapshot | null = null;
    if (view === "recent" || view === "favorites") {
      const response =
        view === "recent"
          ? await apiClient.recent.$get({}, { init: { signal } })
          : await apiClient.favorites.$get({}, { init: { signal } });
      if (!response.ok) throw await apiError(response);
      marks = await response.json();
    } else if (view === "edit" && file && selected?.status === "existing") {
      const response = await apiClient.bases[":baseId"].editor.$post(
        { param: { baseId: selected.id }, json: { path: file } },
        { init: { signal } },
      );
      if (!response.ok) throw await apiError(response);
      editor = await response.json();
    } else if (!filters && selected?.status === "existing" && view !== "trash") {
      // Bound cumulative replay by the existing visible-refresh budget, including its API requests.
      signal = AbortSignal.any([signal, AbortSignal.timeout(LIVE_REFRESH_MS)]);
      // Activity loads and pages its own entries, so its filters can change without leaving the view.
      const page = { path: url.searchParams.get("path") ?? "", after: url.searchParams.get("after") ?? undefined };
      const search = searchState(url.searchParams);
      const count = directoryPageCount(url.searchParams);
      const previous = previousSnapshot;
      const reuse =
        directoryContext(previous.source) === directoryContext(source) &&
        previous.directory?.base.locationKey === selected.locationKey &&
        (previous.directory?.loadedPages ?? 1) < count
          ? (previous.directory ?? undefined)
          : undefined;
      directory =
        polled?.source === source && polled.value.base.locationKey === selected.locationKey
          ? polled.value
          : await directoryPages(
              count,
              page.after,
              async (after) => {
                const response = search
                  ? await apiClient.bases[":baseId"].search.$get(
                      { param: { baseId: selected.id }, query: { ...page, after, facts: "1", ...searchRequest(search) } },
                      { init: { signal } },
                    )
                  : await apiClient.bases[":baseId"].entries.$get(
                      {
                        param: { baseId: selected.id },
                        query: { ...page, after, facts: "1", ...browseQuery(browseOptions(url.searchParams, preference(selected.id))) },
                      },
                      { init: { signal } },
                    );
                if (!response.ok) {
                  const error = ErrorSchema.safeParse(await response.json().catch(() => null));
                  const code = error.success ? error.data.code : "unavailable";
                  if ((after || count > 1) && !signal.aborted && code === "cursor_invalid") invalidCursors.add(source);
                  // A failed search stays a search, so its field and filters can narrow it.
                  if (search && code !== "cursor_invalid" && !signal.aborted)
                    directory = {
                      base: selected,
                      path: page.path,
                      items: [],
                      next: null,
                      query: search.q,
                      scope: search.scope,
                      total: null,
                      failure: code,
                    };
                  else {
                    // An old folder address: the same lookup as SSR; without visible history it stays an error.
                    if (Number(response.status) === 404 && !search && page.path && !page.after)
                      moved = await movedLookup(selected.id, page.path, signal).catch(() => null);
                    if (!moved)
                      throw new LoadError(error.success ? error.data.message : t().unavailable, failureCode(Number(response.status), code));
                  }
                } else return await response.json();
                if (!directory && moved) return { base: selected, path: page.path, items: [], next: null };
                if (!directory) throw new Error(t().unavailable);
                return directory;
              },
              signal,
              reuse ? { ...reuse, loadedPages: reuse.loadedPages ?? 1 } : undefined,
            );
      if (moved) directory = null;
    }
    return {
      source,
      bases,
      selectedId: selected?.id ?? null,
      directory,
      errorCode: null,
      editor,
      marks,
      moved,
      now: new Date().toISOString(),
    };
  };
  const workspace = createWorkspaceState<WorkspaceSnapshot>({ initial: props.initial, load });
  async function movedLookup(baseId: string, path: string, signal: AbortSignal): Promise<MovedSnapshot | null> {
    const page = await loadActivity({ baseId, path, scope: "item" }, signal, t().unavailable);
    const entry = movedEntry(page, path);
    if (!entry) return null;
    return { baseId, path, entry, chain: await loadChain(entry, signal, t().unavailable, path) };
  }
  const snapshot = workspace.snapshot;
  const [contextSource, setContextSource] = createSignal(props.initial.source);
  createEffect(() => setContextSource(snapshot().source));
  createEffect(() => {
    onCleanup(publishPageContext({ scope: filesPageScope({ ...snapshot(), source: contextSource() }) }));
  });
  createEffect(() => {
    previousSnapshot = snapshot();
  });
  const overview = () => showsOverview(new URL(snapshot().source, "https://files.invalid").searchParams, snapshot().bases.items.length);
  // Uploads belong to the workspace, not to a folder view: navigating or opening the editor keeps them running.
  const uploads = createFilesUploads();
  const [preserveSelection, setPreserveSelection] = createSignal(false);
  let activePoll: AbortController | undefined;
  createEffect(() => {
    if (workspace.pending()) activePoll?.abort();
  });
  const start = useStartMessages();
  // The one state of the quick access: it outlives the sidebar, which leaves while a document is open.
  const quick = createQuickAccess(() => props.quick ?? []);
  // A star set in the details changes the sidebar at once.
  const noteFavorite = (baseId: string, entry: FileEntry, favorite: boolean) => {
    if (entry.directory) quick.note({ baseId, path: entry.path, name: entry.name }, favorite);
  };
  const selected = () => snapshot().bases.items.find((base) => base.id === snapshot().selectedId);
  const currentPath = () => snapshot().directory?.path ?? "";
  const currentView = () => viewOf(snapshot().source);
  /*
   * Activity filters live in the address. A filter change pushes the address at once and the view reloads its own
   * list, so a failed load keeps the filters beside "Try again". Back and forward load a snapshot, which resets them.
   */
  const [activitySource, setActivitySource] = createSignal(props.initial.source);
  createEffect(on(snapshot, (loaded) => setActivitySource(loaded.source), { defer: true }));
  const activityFilters = createMemo(
    () => parseActivityFilters(new URL(activitySource(), "https://files.invalid").searchParams) ?? {},
    undefined,
    { equals: (previous, next) => JSON.stringify(previous) === JSON.stringify(next) },
  );
  const changeActivityFilters = (filters: ActivityFilters) => {
    const target = activityUrl(filters);
    setActivitySource(target);
    workspace.rememberSource(target);
    commitHistory(target, { replace: true, scroll: "manual" });
  };
  // People to filter by are the actors this person has seen in Activity; the reader has no directory of them.
  const [people, setPeople] = createSignal<Record<string, string>>({});
  const notePeople = (entries: readonly ActivityEntry[]) => {
    const seen = entries.filter((entry) => entry.actor.userId && entry.actor.name && !people()[entry.actor.userId]);
    if (seen.length)
      setPeople((current) => ({ ...current, ...Object.fromEntries(seen.map((entry) => [entry.actor.userId!, entry.actor.name!])) }));
  };
  if (props.initial.activity) notePeople(props.initial.activity.page.items);
  const peopleOptions = () => {
    const known = Object.entries(people()).map(([id, label]) => ({ id, label }));
    const chosen = activityFilters().actor;
    // "me" is the row choice "Me", not a person of the list.
    return chosen && chosen !== "me" && !people()[chosen] ? [...known, { id: chosen, label: h().selectedPerson }] : known;
  };
  const historyEnv = createMemo<HistoryEnvironment>(() => ({
    now: snapshot().now ?? props.initial.now ?? new Date().toISOString(),
    timeZone: props.timeZone ?? "UTC",
    executionHref: historyExecutionHref,
    describePlace: placeDescriber(snapshot().bases.items, b(), locale()),
    describeStorage: storageDescriber(snapshot().bases.items, b(), locale()),
    onNavigate: (event) => onNavigate(event),
  }));
  /** Opens where a history entry's item is now, after the server checked identity and rights again. */
  let historyTargetRequest: AbortController | undefined;
  const openHistoryTarget = async (target: HistoryTarget) => {
    if (workspace.pending()) return;
    historyTargetRequest?.abort();
    historyTargetRequest = new AbortController();
    const signal = AbortSignal.any([historyTargetRequest.signal, workspace.navigationSignal()]);
    try {
      const resolved = await resolveTarget(target, h().actionFailed, signal);
      if (!signal.aborted) await go(entryHref(resolved), false, signal);
    } catch (error) {
      if (!signal.aborted) toast.error(error instanceof Error && error.message ? error.message : h().actionFailed);
    }
  };
  /*
   * Actions of vanished items run through the recovery endpoints, which resolve the entry again with current rights,
   * identity and journals. A refusal (403, 409) surfaces beside the action; nothing here trusts a stored entry.
   */
  const activityActions: HistoryActions = {
    loadVersion: createActivityVersionLoader(() => h().historyFailed),
    onContact: async ({ userId }) => {
      const signal = workspace.navigationSignal();
      try {
        const opened = await openCommand("chat.conversation.compose", { userId }, {}, signal);
        if (!signal.aborted && !opened) toast.error(h().actionFailed);
      } catch (error) {
        if (!signal.aborted) toast.error(error instanceof Error && error.message ? error.message : h().actionFailed);
      }
    },
    onOpen: openHistoryTarget,
    onShowVersions: (entry) => {
      const side = isCurrent(entry.after) ? entry.after : isCurrent(entry.before) ? entry.before : null;
      if (side) void openHistoryTarget({ kind: "side", side });
    },
    loadRecovery: (entry, signal) => loadRecovery(entry, signal, h().recoveryFailed),
    onRestoreTrash: (entry, options) => restoreActivity(entry, options?.name, h().actionFailed),
    onMoveBack: async (entry) => {
      await moveActivityBack(entry, h().actionFailed);
      if (isCurrent(entry.after) && entry.after.publicBaseId && entry.after.relativePath)
        quick.leave(entry.after.publicBaseId, [entry.after.relativePath]);
    },
    onRecheck: async (entry) => {
      await recheckActivity(entry, h().actionFailed);
    },
    onShowTrash: (trash) => void go(viewUrl(trash.baseId, "trash")),
    onOpenOldLocation: (place) => void go(filesUrl(place.baseId, place.path)),
  };
  const resetCursor = async (target: string) => {
    if (!invalidCursors.delete(target)) return;
    const url = new URL(target, window.location.origin);
    url.searchParams.delete("after");
    url.searchParams.delete("pages");
    const first = `${url.pathname}${url.search}`;
    setCursorNotice(true);
    await workspace.navigate(first, () => commitHistory(first, { replace: true, scroll: "manual" }));
  };
  /** Asks before a change in place closes the open document; a page swap, Back and Forward ask by themselves. */
  let editorGuard: (() => Promise<boolean>) | null = null;
  const onNavigate = async (event: LinkNavigateEvent) => {
    workspace.cancelNavigationActions();
    // "Zuletzt" (the start) is a page of @k2b/ui v2 of its own; this workspace never draws it in place.
    if (event.url.pathname !== "/app/filesv2" || leavesWorkspace(event.url.searchParams)) {
      return swapPage(event.href, { replace: event.replace });
    }
    if (editorGuard && !(await editorGuard())) return;
    if (event.signal.aborted) return;
    setCursorNotice(false);
    const target = `${event.url.pathname}${event.url.search}`;
    await workspace.navigate(
      target,
      () => {
        if (target === `${window.location.pathname}${window.location.search}` || event.replace)
          event.replaceWith(target, { scroll: "manual" });
        else event.push(target, { scroll: "manual" });
      },
      undefined,
      event.signal,
    );
    if (!event.signal.aborted) await resetCursor(target);
  };
  const go = async (
    target: string,
    replace = false,
    signal?: AbortSignal,
    history?: Pick<EnhancedNavigateOptions, "state" | "scrollSnapshot">,
    /** Runs on the current entry right before it is left, so not for a target that fails or is given up. */
    leaving?: () => void,
  ) => {
    if (!signal) workspace.cancelNavigationActions();
    if (leavesWorkspace(new URL(target, window.location.origin).searchParams)) return void swapPage(target, { replace });
    if (editorGuard && !(await editorGuard())) return;
    if (signal?.aborted) return;
    setCursorNotice(false);
    const intent = target === workspace.committedSource() ? undefined : beginNavigation();
    try {
      await workspace.navigate(
        target,
        () => {
          intent?.finish();
          leaving?.();
          commitHistory(target, { replace, scroll: "manual", ...history });
        },
        undefined,
        intent?.signal,
      );
      if (!intent?.signal.aborted) await resetCursor(target);
    } finally {
      intent?.finish();
    }
  };
  const currentBrowse = () =>
    browseOptions(new URL(snapshot().source, "https://files.invalid").searchParams, preference(snapshot().selectedId ?? ""));
  const currentSearch = () => searchState(new URL(snapshot().source, "https://files.invalid").searchParams);
  /** A search is on its way: the results area waits for it instead of showing the previous page. */
  const pendingSearch = () => {
    const target = workspace.pendingSource();
    return (
      !!target &&
      directoryContext(target) !== directoryContext(snapshot().source) &&
      !!searchState(new URL(target, "https://files.invalid").searchParams)
    );
  };
  const dialogLifetime = new AbortController();
  onCleanup(() => dialogLifetime.abort());
  /** The place the sidebar marks: a page across the storages, or the open folder; none where no storage is there. */
  const place = (): FilesPlace | null => {
    const view = currentView();
    if (view === "activity" || view === "trash" || view === "favorites") return view;
    const baseId = snapshot().selectedId;
    return baseId ? { baseId, path: snapshot().moved?.path ?? currentPath() } : null;
  };
  const navigation = () => ({
    bases: snapshot().bases.items,
    shareCount: props.shareCount ?? null,
    quick,
    current: place(),
    onNavigate,
  });
  onMount(() =>
    onCleanup(
      listenPopState(async ({ url, beginNavigation: beginTraversal, deferScrollRestore }) => {
        workspace.cancelNavigationActions();
        if (url.pathname !== "/app/filesv2") return;
        const target = `${url.pathname}${url.search}`;
        // Back to "Zuletzt": the page of its own loads again.
        if (leavesWorkspace(url.searchParams)) return void swapPage(target, { replace: true });
        if (target === workspace.committedSource() && !workspace.pending()) return;
        const previous = workspace.committedSource();
        const intent = beginTraversal();
        const restore = deferScrollRestore();
        const rollback = () => {
          intent.finish();
          commitHistory(previous, { replace: true, scroll: "manual", viewTransition: false });
        };
        try {
          await workspace.navigate(target, restore, rollback, intent.signal);
          if (!intent.signal.aborted) await resetCursor(target);
        } finally {
          intent.finish();
        }
      }),
    ),
  );
  // The way up (the path above the title, or Alt+↑) moves between folders in place like every other link here,
  // so uploads keep running and an open editor can ask about unsaved changes first.
  onMount(() =>
    onCleanup(
      layout.handleUp((href) => {
        const url = new URL(href, window.location.origin);
        if (url.pathname !== "/app/filesv2") return false;
        if (currentView() === "edit" && isDocumentFolder(url)) closeDocument();
        else void go(`${url.pathname}${url.search}`);
        return true;
      }),
    ),
  );

  /** Reads the open folder again in place: loaded pages, scroll, the selection and open details stay. */
  let polling = false;
  const reread = async () => {
    const directory = snapshot().directory;
    if (
      polling ||
      document.visibilityState !== "visible" ||
      workspace.pending() ||
      !directory ||
      directory.query !== undefined ||
      currentView()
    )
      return;
    polling = true;
    const request = new AbortController();
    activePoll = request;
    const timeout = setTimeout(() => request.abort(), LIVE_REFRESH_MS);
    try {
      const after = new URL(workspace.committedSource(), window.location.origin).searchParams.get("after") ?? undefined;
      const page = await directoryPages(
        directory.loadedPages ?? 1,
        after,
        async (cursor) => {
          const response = await apiClient.bases[":baseId"].entries
            .$get(
              {
                param: { baseId: directory.base.id },
                query: { path: directory.path, after: cursor, facts: "1", ...browseQuery(currentBrowse()) },
              },
              { init: { signal: request.signal } },
            )
            .catch(() => null);
          if (!response?.ok) {
            const error = response ? ErrorSchema.safeParse(await response.json()) : null;
            if ((cursor || (directory.loadedPages ?? 1) > 1) && error?.success && error.data.code === "cursor_invalid") {
              invalidCursors.add(workspace.committedSource());
              await resetCursor(workspace.committedSource());
            }
            throw new Error(t().unavailable);
          }
          return await response.json();
        },
        request.signal,
      );
      if (snapshot().directory !== directory) return;
      if (request.signal.aborted || workspace.pending() || snapshot().directory !== directory) return;
      const unchanged =
        fingerprint(page.items) === fingerprint(directory.items) &&
        page.next === directory.next &&
        page.base.locationKey === directory.base.locationKey &&
        page.actions?.create === directory.actions?.create;
      if (unchanged || request.signal.aborted || workspace.pending() || snapshot().directory !== directory) return;
      setPreserveSelection(true);
      polledDirectory = { source: workspace.committedSource(), value: page };
      try {
        await go(workspace.committedSource(), true);
      } finally {
        polledDirectory = null;
        setPreserveSelection(false);
      }
    } catch {
      // A failed background refresh leaves the current navigation intact; the next visible poll retries.
    } finally {
      clearTimeout(timeout);
      if (activePoll === request) activePoll = undefined;
      polling = false;
    }
  };
  // The current page is read again while it is on screen.
  onMount(() => {
    const timer = setInterval(() => void reread(), LIVE_REFRESH_MS);
    onCleanup(() => {
      activePoll?.abort();
      clearInterval(timer);
    });
  });
  const openMarked = (item: MarkedEntry) =>
    void go(
      item.entry.directory
        ? filesUrl(item.base.id, item.entry.path)
        : filesUrl(item.base.id, item.entry.path.split("/").slice(0, -1).join("/"), null, item.entry.path),
    );
  const after = () => new URL(snapshot().source, "https://files.invalid").searchParams.get("after") ?? undefined;
  const problem = () => workspace.failure()?.message ?? snapshot().errorCode;
  const retryHref = () => workspace.failure()?.source ?? snapshot().source;
  const centered = (content: () => ReturnType<typeof Placeholder>) => (
    <div class="flex min-h-0 flex-1 items-center justify-center">{content()}</div>
  );
  /** The open document's storage, path and folder, read from the address, which also holds when it failed to open. */
  const documentPlace = () => {
    const params = new URL(snapshot().source, "https://files.invalid").searchParams;
    const path = params.get("file") ?? "";
    return { baseId: params.get("base") ?? undefined, path, folder: path.split("/").slice(0, -1).join("/") };
  };
  /** The folder of the open document with its file selected. */
  const documentFolder = () => filesUrl(documentPlace().baseId, documentPlace().folder, null, documentPlace().path);
  /** Whether an address shows that folder, such as the shell's way up, which may carry the folder's sort or search. */
  const isDocumentFolder = (url: URL) =>
    !url.searchParams.has("view") &&
    url.searchParams.get("base") === documentPlace().baseId &&
    (url.searchParams.get("path") ?? "") === documentPlace().folder;
  /** Opens a document from the list. The way back leads to this list as it stands, with the file selected. */
  const openDocument = (entry: FileEntry) => {
    // the list is gone when the document's address is pushed: take its scroll position now
    const scrollSnapshot = captureScroll();
    const list = new URL(workspace.committedSource(), window.location.origin);
    if (list.searchParams.get("file") !== entry.path) {
      list.searchParams.set("file", entry.path);
      const source = `${list.pathname}${list.search}`;
      workspace.rememberSource(source);
      commitHistory(source, { replace: true, scroll: "manual", viewTransition: false });
    }
    const target = editorUrl(snapshot().directory!.base.id, entry.path);
    const opened: Opened = { list: `${list.pathname}${list.search}`, place: 0 };
    // The list's own entry keeps the place, so it is there after a reload and after Back. Only a list that is really
    // left keeps one, and it is the one then: the person may scroll on while the document loads.
    const keepPlace = () => {
      opened.place = listPlace.top;
      window.history.replaceState({ ...window.history.state, [LIST_PLACE]: opened.place }, "");
    };
    void go(target, false, undefined, { state: { [OPENED_HERE]: opened }, scrollSnapshot }, keepPlace).then(() => {
      // the list's notice stands behind a phone's file details: the failure has to be seen there too
      const failed = workspace.failure();
      if (failed?.source === target) toast.error(failed.message, { title: b().editorNotOpened });
    });
  };
  const listPlace: ListPlace = { key: "", top: 0 };
  /** What the open document keeps of its list; none where it was opened by its address. */
  const openedFrom = (): Opened | undefined => window.history.state?.[OPENED_HERE];
  /**
   * The one way back from a document. It goes to the list's own history entry: the office editor adds entries of its
   * own, which `history.back()` would only step through. A document opened by its address has no list before it in
   * history: its folder takes the place of the document, so Back never opens it again.
   */
  const closeDocument = () => {
    // the address has left the document already: the folder is on its way
    if (new URL(window.location.href).searchParams.get("view") !== "edit") return;
    const opened = openedFrom();
    if (!opened) return void go(documentFolder(), true);
    const navigation = window.navigation;
    const address = new URL(opened.list, window.location.origin).href;
    const list = navigation
      ?.entries()
      .slice(0, navigation.currentEntry?.index)
      .findLast((entry) => entry.url === address);
    if (navigation && list) {
      const step = navigation.traverseTo(list.key);
      // a step that a newer navigation replaces ends as a rejection nobody has to hear
      step.committed?.catch(() => {});
      step.finished?.catch(() => {});
      return;
    }
    // without the Navigation API the list takes the document's place, and takes its own place in the list with it
    void go(opened.list, true, undefined, { state: { [LIST_PLACE]: opened.place } });
  };
  /** The folder is on its way while the document still stands. */
  const leaving = () => {
    const next = workspace.pendingSource();
    return !!next && new URL(next, "https://files.invalid").searchParams.get("view") !== "edit";
  };
  // The shell shows the folder path, or the open document below its folder, and follows every in-page navigation.
  createEffect(
    on(
      () => snapshotTitle(snapshot(), t().files, b(), locale()),
      (breadcrumbs, previous) => {
        if (previous && JSON.stringify(previous) === JSON.stringify(breadcrumbs)) return;
        layout.update({ breadcrumbs });
      },
      { defer: true },
    ),
  );
  /** An old folder address: where the item went, never a silent redirect. */
  const MovedHere = (movedProps: { moved: MovedSnapshot }) => {
    const base = () => snapshot().bases.items.find((item) => item.id === movedProps.moved.baseId);
    const name = () => movedProps.moved.path.split("/").at(-1) ?? movedProps.moved.path;
    return (
      <MovedNotice
        entry={movedProps.moved.entry}
        chain={movedProps.moved.chain}
        openedItem={{ name: name(), directory: true }}
        oldAddress={[...(base() ? [baseLabel(base()!, b(), locale())] : []), ...movedProps.moved.path.split("/")]}
        env={historyEnv()}
        actions={{ onOpen: openHistoryTarget }}
        historyHref={activityUrl({ q: name() })}
      />
    );
  };
  const backToFolder = () => (
    <Button type="button" size="sm" variant="secondary" onClick={closeDocument}>
      {b().backToFolder}
    </Button>
  );
  // The document takes the whole workspace: no head row with the page trail stands above it.
  const editorView = () => (
    <AppWorkspace mobileSurface="flush" head={false}>
      <FilesPhoneNav {...navigation()} />
      {/* the head held the page's heading */}
      <h1 class="sr-only">{snapshot().editor?.entry.name ?? documentPlace().path.split("/").at(-1)}</h1>
      {/* over the document until the folder is there: the way back shows that it works on it */}
      <Show when={leaving()}>
        <div class="absolute inset-0 z-10 flex items-center justify-center bg-[color-mix(in_srgb,var(--k2b-surface)_80%,transparent)]">
          <Placeholder state="loading" variant="panel" description={t().loadingFiles} />
        </div>
      </Show>
      <AppWorkspace.Content>
        <Show
          when={snapshot().editor}
          keyed
          fallback={
            <AppWorkspace.Main class="flex min-h-0 flex-col gap-3 p-[var(--ui-space-shell)]" aria-busy={workspace.pending()}>
              <Show
                when={!workspace.pending()}
                fallback={centered(() => (
                  <Placeholder state="loading" variant="panel" description={b().editorLoading} action={backToFolder()} />
                ))}
              >
                {centered(() => (
                  <Placeholder
                    state="error"
                    variant="panel"
                    description={b().editorFailed}
                    action={backToFolder()}
                    onRetry={() => void go(retryHref(), true)}
                    illustration={<Illustration name="error" />}
                  />
                ))}
              </Show>
            </AppWorkspace.Main>
          }
        >
          {(launch) =>
            launch.kind === "markdown" ? (
              <MarkdownDocument
                launch={launch}
                leaves={(url) => `${url.pathname}${url.search}` !== workspace.committedSource()}
                onGuard={(guard) => {
                  editorGuard = guard;
                }}
                onBack={closeDocument}
              />
            ) : (
              <Editor launch={launch} onBack={closeDocument} />
            )
          }
        </Show>
      </AppWorkspace.Content>
    </AppWorkspace>
  );
  /** A page beside the sidebar that keeps its own head and scroll inside the column. */
  const page = (label: string, content: () => JSX.Element) => <FilesColumns label={label}>{content()}</FilesColumns>;
  const activityView = () => (
    <ActivityView
      env={historyEnv()}
      actions={activityActions}
      filters={activityFilters()}
      onFiltersChange={changeActivityFilters}
      bases={snapshot().bases.items.map((base) => ({ id: base.id, label: baseLabel(base, b(), locale()) }))}
      people={peopleOptions()}
      initial={snapshot().activity}
      load={async (request, signal) => {
        const loaded = await loadActivity(request, signal, h().activityFailed);
        notePeople(loaded.items);
        return loaded;
      }}
      loadChain={(entry, signal) => loadChain(entry, signal, h().chainFailed)}
      loadBatch={(entry, signal) => loadBatchContext(entry, signal, h().batchFailed)}
      retentionDays={props.retentionDays ?? 365}
      opened={{ initial: snapshot().marks ?? null, load: (signal) => loadRecent(signal, b().loadFailed) }}
    />
  );
  const favoritesView = () => (
    <FavoritesPage
      initial={snapshot().marks ?? null}
      bases={snapshot().bases.items.map((base) => ({ id: base.id, label: baseLabel(base, b(), locale()) }))}
      timeZone={props.timeZone ?? "UTC"}
      now={snapshot().now ?? new Date().toISOString()}
      onOpen={openMarked}
    />
  );
  const trashView = () => (
    <TrashView
      base={selected()!}
      onNavigate={onNavigate}
      onRestored={(path) => void go(filesUrl(selected()!.id, path.split("/").slice(0, -1).join("/"), null, path))}
    />
  );
  const overviewView = () => (
    <StorageOverview
      bases={snapshot().bases.items}
      issues={snapshot().bases.issues}
      favorites={snapshot().favoritesPreview}
      env={historyEnv()}
      onNavigate={onNavigate}
    />
  );
  const noStorage = () =>
    centered(() => (
      <Placeholder
        variant="panel"
        // each area that does not answer says why in its one sentence; without one the administration has to act
        description={
          snapshot()
            .bases.issues.map((issue) => `${t()[issue.area]}: ${issueMessage(issue.code, t)}`)
            .join(" ") || t().noStorageDescription
        }
        inlineAction={{
          href: retryHref(),
          replace: true,
          label: snapshot().bases.issues.length ? t().refresh : t().refreshPage,
          onNavigate,
        }}
        illustration={<Illustration name={snapshot().bases.issues.length ? "offline" : "folder"} />}
      />
    ));
  /** A way on from a place that could not be read: another try only where one can help. */
  const wayOn = () => {
    const code = workspace.failure() ? null : snapshot().errorCode;
    if (code === "signed_out") return { href: `/auth/login?redirectTo=${encodeURIComponent(retryHref())}`, label: b().signIn };
    if (!code || !LASTING.has(code)) return { href: retryHref(), replace: true, label: b().retry, onNavigate };
    const storage = selected();
    // A storage that is not in the list may be gone, not the person's to see, or its file server away: nothing here
    // tells them apart. The page is loaded again, which shows the same message until the storage is there.
    if (code === "not_found" && !storage) return { href: retryHref(), label: t().refresh };
    const inFolder = new URL(retryHref(), "https://files.invalid").searchParams.get("path");
    const inside = storage && inFolder ? filesUrl(storage.id) : "/app/filesv2";
    return { href: inside, replace: true, label: b().backToFiles, onNavigate };
  };
  /** A place without a listing: it loads, could not be read, moved away, or its storage is not there. */
  const stateView = () => (
    <AppWorkspace.Main class="flex min-h-0 flex-col gap-3 p-[var(--ui-space-shell)]" aria-busy={workspace.pending()}>
      <Show
        when={!workspace.pending()}
        fallback={centered(() => <Placeholder state="loading" variant="panel" description={t().loadingFiles} />)}
      >
        <Show
          when={!problem()}
          fallback={centered(() => (
            <Placeholder
              state="error"
              variant="panel"
              description={workspace.failure() ? t().loadFailed : issueMessage(snapshot().errorCode, t)}
              inlineAction={wayOn()}
              illustration={<Illustration name="error" />}
            />
          ))}
        >
          <Show
            when={snapshot().moved}
            keyed
            fallback={
              <Show when={selected()} fallback={noStorage()}>
                {(base) => (
                  <Show
                    when={base().status === "existing"}
                    fallback={centered(() => (
                      <Placeholder
                        variant="panel"
                        state={base().status === "conflict" || base().status === "unknown" ? "error" : "empty"}
                        description={issueMessage(base().reason ?? base().status, t)}
                        inlineAction={{ href: retryHref(), replace: true, label: t().refresh, onNavigate }}
                        illustration={<Illustration name={base().status === "missing" ? "missing" : "error"} />}
                      />
                    ))}
                  >
                    <For each={snapshot().bases.issues}>
                      {(issue) => (
                        <InlineGuidance tone="info">
                          <strong>{t()[issue.area]}: </strong>
                          {issueMessage(issue.code, t)}
                        </InlineGuidance>
                      )}
                    </For>
                  </Show>
                )}
              </Show>
            }
          >
            {(moved) => <MovedHere moved={moved} />}
          </Show>
        </Show>
      </Show>
    </AppWorkspace.Main>
  );
  const listing = (directory: () => NonNullable<WorkspaceSnapshot["directory"]>) => (
    <Browser
      directory={directory()}
      listPlace={listPlace}
      bases={snapshot().bases.items}
      after={after()}
      source={snapshot().source}
      onLoadMore={async () => {
        const url = new URL(workspace.committedSource(), window.location.origin);
        url.searchParams.set("pages", String((snapshot().directory?.loadedPages ?? 1) + 1));
        setPreserveSelection(true);
        try {
          await go(`${url.pathname}${url.search}`, true);
        } finally {
          setPreserveSelection(false);
        }
        if (workspace.failure()) throw new Error(workspace.failure()!.message);
      }}
      detail={snapshot().detail}
      preferences={props.preferences}
      issues={snapshot().bases.issues}
      onSelectionSource={(source) => {
        workspace.rememberSource(source);
        setContextSource(source);
      }}
      onMarksChanged={(entry, favorite) => noteFavorite(directory().base.id, entry, favorite)}
      unmarked={(path) => quick.gone({ baseId: directory().base.id, path })}
      onPathsLeft={quick.leave}
      pending={workspace.pending()}
      preserveSelection={preserveSelection()}
      error={workspace.failure()?.message}
      notice={cursorNotice() ? b().cursorReset : undefined}
      onReread={() => void reread()}
      onRetry={() => void go(retryHref(), true)}
      onOpenDirectory={(path) => void go(filesUrl(directory().base.id, path, null, null, null, currentBrowse()))}
      pendingSearch={pendingSearch()}
      onSearch={(search) => go(filesUrl(directory().base.id, directory().path, null, null, search, currentBrowse()), true)}
      onSearchHistory={(query) => void go(activityUrl({ q: query }))}
      history={{
        env: historyEnv(),
        initial: snapshot().history,
        actions: { onOpen: openHistoryTarget, onRecheck: activityActions.onRecheck },
        activityHref: (baseId, path, scope) => activityUrl({ baseId, path, ...(scope === "folder" ? { scope } : {}) }),
      }}
      onBrowseChange={(options) => void go(filesUrl(directory().base.id, directory().path, null, null, null, options), true)}
      onChanged={(selectPath) => {
        // An in-place change keeps the selected file, its search and all loaded directory pages.
        const source = workspace.committedSource();
        if (selectPath && new URL(source, window.location.origin).searchParams.get("file") === selectPath) return go(source, true);
        return go(filesUrl(directory().base.id, directory().path, null, selectPath ?? null, currentSearch(), currentBrowse()), true);
      }}
      onShare={async (entries) => {
        const shown = directory();
        const defaultTitle =
          entries.length === 1
            ? entries[0]!.name
            : `${shown.path.split("/").at(-1) || baseLabel(shown.base, b(), locale())} (${entries.length})`;
        const dialog = await importOnDemand(() => import("./ShareDialog"));
        void dialog?.openShareDialog({ baseId: shown.base.id, entries, defaultTitle });
      }}
      editor={snapshot().bases.editor}
      onEdit={openDocument}
      onNavigate={onNavigate}
      uploads={uploads}
    />
  );
  return (
    <>
      <UploadSurface queue={uploads} />
      <Show when={currentView() !== "edit"} fallback={editorView()}>
        <FilesFrame nav={navigation()} widths={props.widths}>
          <Show when={currentView() !== "activity"} fallback={page(b().activity, activityView)}>
            <Show when={currentView() !== "favorites"} fallback={page(b().favorites, favoritesView)}>
              <Show when={!(currentView() === "trash" && selected()?.status === "existing")} fallback={page(start().trash, trashView)}>
                <Show when={!overview() || !!problem()} fallback={page(b().allStorage, overviewView)}>
                  <Show when={snapshot().directory} fallback={page(t().files, stateView)}>
                    {listing}
                  </Show>
                </Show>
              </Show>
            </Show>
          </Show>
        </FilesFrame>
      </Show>
    </>
  );
}
