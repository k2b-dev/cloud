import {
  type AuthContext,
  auth,
  getLocale,
  getTimeZone,
  getUserBackedActor,
  hasCredentialScope,
  REQUEST_IDLE_TIMEOUT_SECONDS,
  setRequestTimeout,
} from "@k2b/cloud/server";
import { AccountIdentityError } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import { FilegateError } from "@k2b/filegate";
import type { Context } from "hono";
import { filegateErrorCode } from "../api/filegate-error";
import { ssr } from "../config";
import { type BaseSummary, BrowseQuerySchema, EntryQuerySchema, type SearchQuery, SearchQuerySchema } from "../contracts";
import { requestCall } from "../files-call";
import { FilesError, filesService } from "../service";
import { readConfiguration } from "../service/configuration";
import { SEARCH_REQUEST_SECONDS } from "../service/search";
import { browserMessages } from "./browser-messages";
import { browseOptions, parsePreferences, viewFor } from "./browser-preferences";
import { directoryPageCount, directoryPages } from "./directory-pages";
import FilesFolder from "./folder/FilesFolder.island";
import { loadFolder } from "./folder/folder-page";
import { readFolderAddress } from "./folder/folder-query";
import { activityRequest, itemHistoryRequest, itemHistorySource, movedEntry } from "./history-requests";
import { filesMessages } from "./messages";
import { filesPageScope } from "./page-scope";
import { FAVORITES_PREVIEW } from "./StorageOverview";
import { searchRequest, searchState } from "./search-state";
import FilesShares from "./shares/FilesShares.island";
import { loadShares } from "./shares/shares-page";
import FilesStart from "./start/FilesStart.island";
import { startMessages } from "./start/start-messages";
import { loadStart } from "./start/start-page";
import { snapshotTitle } from "./trail";
import FilesTrash from "./trash/FilesTrash.island";
import { loadTrash } from "./trash/trash-page";
import { activityUrl, filesUrl, parseActivityFilters, showsFolder, showsOverview, showsStart, startRedirect, v2View } from "./urls";
import Workspace from "./Workspace.island";
import type { DirectoryView, WorkspaceSnapshot } from "./workspace-state";

/**
 * The first search page. A failed search keeps the search view with its error code, so the field and filters
 * stay usable to narrow it; a stale cursor still restarts the page.
 */
async function searchPage(c: Context, call: ReturnType<typeof requestCall>, base: BaseSummary, query: SearchQuery): Promise<DirectoryView> {
  setRequestTimeout(c, SEARCH_REQUEST_SECONDS);
  try {
    return await filesService.search(call, { baseId: base.id, ...query, signal: c.req.raw.signal });
  } catch (error) {
    if (!(error instanceof FilesError || error instanceof FilegateError) || error.code === "cursor_invalid") throw error;
    const code = error instanceof FilesError ? error.code : filegateErrorCode(error);
    return { base, path: query.path, items: [], next: null, query: query.q, scope: query.scope, total: null, failure: code };
  } finally {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
  }
}

export default ssr<AuthContext>(async (c) => {
  const { t } = filesMessages.resolve([getLocale(c)]);
  let url = new URL(c.req.url);
  // A storage or one of its folders is a v2 page of its own, with its own address (`folderQuery`: kind, search, order,
  // layout); it is read before the old page's options, which know none of it. An address it cannot serve falls back to
  // the old page with only its storage and path, so the old page says why.
  const requestedFolder = url.searchParams.get("base");
  if (requestedFolder && showsFolder(url.searchParams)) {
    const path = BrowseQuerySchema.shape.path.safeParse(url.searchParams.get("path") ?? undefined);
    if (!path.success) return ssr.error(c, 400);
    const file = EntryQuerySchema.shape.path.optional().safeParse(url.searchParams.get("file") ?? undefined);
    if (!file.success) return ssr.error(c, 400);
    const address = readFolderAddress(getLocale(c), url.searchParams);
    const folder = await loadFolder(requestCall(c), {
      baseId: requestedFolder,
      path: path.data,
      state: address.state,
      refused: address.refused,
      layout: url.searchParams.get("layout") ?? undefined,
      open: url.searchParams.getAll("open"),
      file: file.data ?? null,
      now: new Date().toISOString(),
      timeZone: getTimeZone(c),
    }).catch(() => null);
    if (folder)
      return () => (
        <Layout
          c={c}
          fullWidth
          fullPage
          ui="v2"
          headTitle="page"
          title={[
            { title: t.files },
            { title: folder.path.split("/").filter(Boolean).at(-1) ?? folder.base.name },
            // the file open beside the folder names the tab
            ...(folder.file && !folder.file.gone ? [{ title: folder.file.entry.name }] : []),
          ]}
        >
          <FilesFolder {...folder} />
        </Layout>
      );
    url = new URL(filesUrl(requestedFolder, path.data), url);
  }
  /** One parameter of the address the old page reads (after a folder's fallback: only its storage and path). */
  const param = (key: string) => url.searchParams.get(key) ?? undefined;
  // Activity reads its own `q`; only the folder views search files.
  const search = param("view") === "activity" ? null : searchState(url.searchParams);
  // A search orders and filters itself; only a folder reads the browse options.
  const fields = Object.fromEntries([...new Set(url.searchParams.keys())].map((key) => [key, param(key)]));
  const query = (search ? BrowseQuerySchema.pick({ path: true, after: true }) : BrowseQuerySchema).safeParse(fields);
  if (!query.success) return ssr.error(c, 400);
  let pages: number;
  try {
    pages = directoryPageCount(url.searchParams);
  } catch {
    return ssr.error(c, 400);
  }
  const requestedFile = param("file");
  const searchQuery = search ? SearchQuerySchema.safeParse({ ...searchRequest(search), ...query.data }) : null;
  if (searchQuery && !searchQuery.success) return ssr.error(c, 400);
  if (requestedFile && !EntryQuerySchema.safeParse({ path: requestedFile }).success) return ssr.error(c, 400);
  const requestedBase = param("base");
  const preferences = parsePreferences(c.req.header("cookie"));
  let browse = browseOptions(url.searchParams, viewFor(preferences, requestedBase ?? ""));
  const view = param("view");
  // Recent became Activity's "Me" (08.11.2026); old links and bookmarks keep working.
  if (view === "recent") return c.redirect(activityUrl({ actor: "me" }));
  // The favorites page became the first row of "Zuletzt" (02.12.2026), and an unknown view leads to the address
  // without it; the old overview is never drawn again.
  const leap = startRedirect(url.searchParams);
  if (leap) return c.redirect(leap);
  // "Zuletzt" is the start of Files on @k2b/ui v2; a page that cannot read the storages falls back to the old one,
  // which says why.
  if (showsStart(url.searchParams)) {
    const start = await loadStart(requestCall(c), {
      now: new Date().toISOString(),
      timeZone: getTimeZone(c),
      self: getUserBackedActor(c)?.id ?? null,
      allFavorites: param("favorites") === "all",
    }).catch(() => null);
    if (start)
      return () => (
        // the phone head names the page ("Zuletzt"), as the mockup does; the sidebar names the app
        <Layout
          c={c}
          fullWidth
          fullPage
          ui="v2"
          headTitle="page"
          title={[{ title: t.files }, { title: startMessages.resolve([getLocale(c)]).t.recent }]}
        >
          <FilesStart {...start} />
        </Layout>
      );
  }
  // the trash and the shares are v2 pages of their own, with the same fallback
  const v2Page = v2View(url.searchParams);
  if (v2Page === "trash") {
    const trashed = await loadTrash(requestCall(c), {
      baseId: requestedBase ?? null,
      now: new Date().toISOString(),
      timeZone: getTimeZone(c),
    }).catch(() => null);
    if (trashed)
      return () => (
        <Layout
          c={c}
          fullWidth
          fullPage
          ui="v2"
          headTitle="page"
          title={[{ title: t.files }, { title: startMessages.resolve([getLocale(c)]).t.trash }]}
        >
          <FilesTrash {...trashed} />
        </Layout>
      );
  }
  if (v2Page === "shares") {
    const shared = await loadShares(requestCall(c), {
      tab: param("tab") === "ended" ? "ended" : "active",
      open: param("share") ?? null,
      q: param("q") ?? "",
      now: new Date().toISOString(),
      timeZone: getTimeZone(c),
    }).catch(() => null);
    if (shared)
      return () => (
        <Layout
          c={c}
          fullWidth
          fullPage
          ui="v2"
          headTitle="page"
          title={[{ title: t.files }, { title: startMessages.resolve([getLocale(c)]).t.shares }]}
        >
          <FilesShares {...shared} />
        </Layout>
      );
  }
  const activityFilters = view === "activity" ? parseActivityFilters(url.searchParams) : undefined;
  if (activityFilters === null) return ssr.error(c, 400);
  const trashView = view === "trash";
  const editView = view === "edit" && !!requestedFile;
  const source = new URL(
    activityFilters
      ? activityUrl(activityFilters)
      : filesUrl(requestedBase, query.data.path, query.data.after, requestedFile, search, browse),
    "https://files.invalid",
  );
  if (pages > 1) source.searchParams.set("pages", String(pages));
  if (view === "trash" || view === "shares" || view === "favorites" || editView) source.searchParams.set("view", view);
  if (param("refreshed") === "true") source.searchParams.set("refreshed", "true");
  const timeZone = getTimeZone(c);
  const now = new Date().toISOString();
  const initial: WorkspaceSnapshot = {
    source: `${source.pathname}${source.search}`,
    bases: { items: [], issues: [], editor: null },
    selectedId: null,
    directory: null,
    errorCode: null,
    now,
  };
  // Retention is named when a history search finds nothing; an unreadable configuration keeps the default.
  const retentionDays = await readConfiguration().then(
    (config) => config.activityRetentionDays,
    () => 365,
  );
  try {
    initial.bases = await filesService.bases(requestCall(c));
    const overview = showsOverview(source.searchParams, initial.bases.items.length);
    const selected = overview
      ? undefined
      : activityFilters
        ? initial.bases.items.find((base) => base.id === activityFilters.baseId)
        : requestedBase && view !== "shares"
          ? initial.bases.items.find((base) => base.id === requestedBase)
          : (initial.bases.items.find((base) => base.status === "existing") ?? initial.bases.items[0]);
    if (requestedBase && !selected && view !== "shares") throw new FilesError("not_found", 404);
    initial.selectedId = selected?.id ?? null;
    browse = browseOptions(url.searchParams, viewFor(preferences, selected?.id ?? ""));
    if (!activityFilters && !search) for (const [key, value] of Object.entries(browse)) source.searchParams.set(key, String(value));
    initial.source = `${source.pathname}${source.search}`;
    if (activityFilters) {
      // The same request as the client's loader; a failed first page leaves the view to load and report it itself.
      const request = activityRequest(activityFilters, { now, timeZone });
      [initial.activity, initial.marks] = await Promise.all([
        filesService
          .activity(requestCall(c), request)
          .then((page) => ({ filters: activityFilters, page }))
          .catch(() => null),
        // "Me" also lists the files this person opened; without them it still shows the changes.
        activityFilters.actor === "me" ? filesService.recent(requestCall(c)).catch(() => undefined) : undefined,
      ]);
    } else if (view === "shares") initial.shares = await filesService.listShares(requestCall(c));
    else if (view === "favorites") initial.marks = await filesService.favorites(requestCall(c));
    else if (overview)
      // Favorites stand above the storage locations, so the first frame holds them and nothing below moves.
      initial.favoritesPreview = await filesService
        .favorites(requestCall(c), { limit: FAVORITES_PREVIEW + 1 })
        .then((items) => ({ items: items.slice(0, FAVORITES_PREVIEW), more: items.length > FAVORITES_PREVIEW }))
        .catch(() => null);
    else if (editView && selected?.status === "existing")
      initial.editor = await filesService.editor(requestCall(c), {
        baseId: selected.id,
        path: requestedFile!,
        canWrite: hasCredentialScope(auth.getAuthority(c), "filesv2", "write", "admin"),
      });
    else if (selected?.status === "existing" && !trashView) {
      initial.directory = await directoryPages(
        pages,
        query.data.after,
        (after) =>
          searchQuery?.success
            ? searchPage(c, requestCall(c), selected, { ...searchQuery.data, after })
            : filesService.list(requestCall(c), { baseId: selected.id, ...query.data, ...browse, after }),
        AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(REQUEST_IDLE_TIMEOUT_SECONDS * 1000)]),
      ).catch(async (error: unknown) => {
        const missing =
          (error instanceof FilesError && error.code === "not_found") || (error instanceof FilegateError && error.status === 404);
        if (!missing || !query.data.path || query.data.after) throw error;
        initial.moved = await movedLookup(c, selected.id, query.data.path);
        if (!initial.moved) throw error;
        c.status(404);
        return null;
      });
      if (requestedFile && initial.directory) {
        // Detail failures belong to the inspector, not the surrounding directory.
        initial.detail = await filesService.entry(requestCall(c), { baseId: selected.id, path: requestedFile }).catch(() => null);
        if (initial.detail) {
          const request = itemHistoryRequest(initial.detail.base, {
            ...initial.detail.entry,
            resourceId: initial.detail.entry.resourceId ?? initial.detail.resourceId,
          });
          initial.history = await filesService
            .activity(requestCall(c), request)
            .then((page) => ({ source: itemHistorySource(request), page }))
            .catch(() => null);
        }
      }
    }
  } catch (error) {
    if (
      (error instanceof FilesError || error instanceof FilegateError) &&
      error.code === "cursor_invalid" &&
      (query.data.after || pages > 1)
    ) {
      source.searchParams.delete("after");
      source.searchParams.delete("pages");
      source.searchParams.set("refreshed", "true");
      return c.redirect(`${source.pathname}${source.search}`);
    }
    if (error instanceof FilesError || error instanceof AccountIdentityError) {
      c.status(error.status);
      initial.errorCode = error.code;
    } else if (error instanceof FilegateError) {
      c.status(error.status === 404 ? 404 : 503);
      initial.errorCode = error.status === 404 ? "not_found" : "unavailable";
    } else throw error;
  }
  const locale = getLocale(c);
  const title = snapshotTitle(initial, t.files, browserMessages.resolve([locale]).t, locale);
  const scope = filesPageScope(initial) ?? undefined;
  return () => (
    <Layout context={{ scope }} c={c} title={title} fullWidth fullPage>
      <Workspace initial={initial} preferences={preferences} timeZone={timeZone} retentionDays={retentionDays} />
    </Layout>
  );
});

/** The reader's own projection decides what this person may learn about the old address; the chain re-checks the new one. */
async function movedLookup(c: Parameters<typeof requestCall>[0], baseId: string, path: string) {
  const page = await filesService.activity(requestCall(c), { baseId, path, scope: "item" }).catch(() => null);
  const entry = page ? movedEntry(page, path) : null;
  if (!entry) return null;
  const chain = await filesService.movementChain(requestCall(c), { activityId: entry.id, oldPath: path }).catch(() => null);
  return chain ? { baseId, path, entry, chain } : null;
}
