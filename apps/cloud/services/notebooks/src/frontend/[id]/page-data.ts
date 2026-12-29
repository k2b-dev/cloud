import type { CapabilityCaller } from "@k2b/cloud/capabilities/server";
import { hasRole } from "@k2b/cloud/contracts";
import { type AuthContext, type Authorized, authorizedId, expectUserBackedActor, getDateConfig, getLocale } from "@k2b/cloud/server";
import { get, logger } from "@k2b/cloud/services";
import { loadCodeLanguages } from "@k2b/editor/markdown";
import { extractNamedBlockSummaries } from "@k2b/editor/markdown/lib/named-blocks";
import type { Context } from "hono";
import { toPublicNotebook } from "@/api/public-resources";
import { isPresentationMode, type PresentationMode, resolvePresentationMode } from "@/lib/presentation-mode";
import { requestedPresentationMode } from "@/lib/presentation-url";
import { parseQueryPages, QUERY_PAGES_PARAM } from "@/lib/query-blocks";
import { parseSidebarFilter, type SidebarFilter } from "@/lib/sidebar-filter";
import { SIDEBAR_PAGE_SIZE, type SidebarTreeState } from "@/lib/sidebar-tree";
import { notebooksService } from "@/service";
import { countOpenAnnotations } from "@/service/annotation-count";
import * as annotations from "@/service/annotations";
import * as attachments from "@/service/attachments";
import { loadEarlyBlocks, readBookNote } from "@/service/book";
import type { Note } from "@/service/notes";
import { loadSelectedNoteRouteState, type SelectedNoteRouteState } from "@/service/route-state";
import { type NotebookPermissions, workspacePermissions } from "../../permissions";
import { buildAttachmentContentUrl, extractAttachmentIds } from "../lib/editor/attachment-url";
import { buildNoteUrl } from "../params";
import { extractTocFromMarkdown } from "./_components/detail/toc";
import { drawEarlyView, earlyText, earlyViewNeedsBlocks } from "./_components/editor/early-view";
import type { EarlyBlocks } from "./_components/editor/NoteEditor";
import { type EarlyView, editorText } from "./_components/editor/note-preview";
import { parseGraphViewState } from "./_components/graph/view-state";
import { parseDetailPanelOpen, parseFullWidth, parseNavigationHidden, parseSettings } from "./_components/settings/NotebookSettingsStore";
import type { NotebookContext } from "./_components/sidebar/types";
import { type LastChange, titleMetaHtml } from "./_components/title-meta";

const log = logger("notebooks:page");
/** How long the page waits for the drawings of the note's blocks. After it the editor asks for them, as it does for a draft. */
const EARLY_BLOCKS_WAIT_MS = 500;
/** Images the first view may hold; the size of each is read from its file. */
const EARLY_IMAGES = 40;

type SelectedNote = SelectedNoteRouteState["note"];
type PageOptions = {
  title?: string;
  description?: string;
  theme?: "light" | "dark";
};
type NotebookPageContext = Context<AuthContext & { Variables: { page: Partial<PageOptions> } }>;

export async function loadNotebookPageData(c: NotebookPageContext) {
  const user = expectUserBackedActor(c);
  const notebookShortId = c.req.param("id")!;

  let notebook = await notebooksService.notebook.getByShortId({ shortId: notebookShortId });
  if (!notebook) return { kind: "not_found" as const };

  const requested = notebook.id;
  const permissions = workspacePermissions(c);
  // Capture the cursor before the snapshot (below), beside the access check: events published while the snapshot loads
  // may replay redundantly, but an event can never be skipped between SSR and the browser subscription. That is why
  // the notebook is read twice: once to find it and its access, once as the snapshot after the cursor.
  const [admitted, workspaceCursor] = await Promise.all([
    permissions.context.require(permissions.rule, requested, "read"),
    notebooksService.workspaceEvents.latestCursor({ notebookId: requested }),
  ]);
  if (!admitted.ok) return { kind: "access_denied" as const };
  const notebookId = authorizedId(admitted.data, permissions.rule, "read");
  const permission = await permissions.context.level(permissions.rule, notebookId);
  if (permission === "none") return { kind: "access_denied" as const };

  const isAdmin = permission === "admin";
  const canWrite = permission === "write" || isAdmin;
  const mode = c.req.query("mode");
  const isVersionsMode = canWrite && mode === "versions";
  const isGraphMode = mode === "graph";
  const from = c.req.query("from");
  const graphFrom = isGraphMode ? (permission === "read" ? "book" : isPresentationMode(from) ? from : undefined) : undefined;
  const graphShell = isGraphMode ? (graphFrom === "book" ? "book" : "workspace") : undefined;
  const snapshotNotebook = await notebooksService.notebook.get({ id: notebookId });
  if (!snapshotNotebook) return { kind: "not_found" as const };
  notebook = snapshotNotebook;
  const graphBack = isGraphMode ? parseGraphBack(c.req.query("back"), notebook.shortId) : undefined;
  const locale = getLocale(c);
  const publicNotebook = projectNotebook(notebook);
  // A lock only turns Write into Read-only, so Book is known before a note is chosen.
  const isBookMode =
    resolvePresentationMode({ permission, requestedMode: mode, defaultPresentationMode: notebook.defaultPresentationMode }) === "book" &&
    !isVersionsMode &&
    !isGraphMode;
  const readsBook = isBookMode || graphShell === "book";

  const cookieHeader = c.req.header("Cookie");
  const settings = parseSettings(cookieHeader, notebook.shortId);
  const sidebarScope = { notebookId, sort: settings.treeSort, locale, homepageId: notebook.homepageNoteId };
  const detailPanelOpen = parseDetailPanelOpen(cookieHeader);
  const noteParam = c.req.param("noteId");
  const resolvedNote = await resolveSelectedNote({
    notebookId,
    noteParam,
    graphNoteParam: isGraphMode ? c.req.query("note") : undefined,
    lastNoteId: settings.lastNoteId,
    homepageNoteId: notebook.homepageNoteShortId,
    // Book opens where its sidebar starts; elsewhere the first note of the top level in the notebook order.
    firstNoteId: () =>
      readsBook
        ? notebooksService.note.sidebar.firstNote({ ...sidebarScope, sort: "title", book: true })
        : notebooksService.note.sidebar.firstNote({ ...sidebarScope, sort: "title", homepageId: null }),
  });
  const selectedNoteId = resolvedNote?.shortId ?? null;
  if (noteParam && !selectedNoteId) return { kind: "not_found" as const };
  // the note the page shows, read once for this request; Book reads its own document view
  const selectedRow =
    resolvedNote && !resolvedNote.row ? await readNoteInNotebook(notebookId, resolvedNote.shortId) : (resolvedNote?.row ?? null);

  const selected = await loadSelectedNote({
    proof: admitted.data,
    rule: permissions.rule,
    requestId: c.req.header("x-request-id")?.slice(0, 200) ?? crypto.randomUUID(),
    notebookShortId: notebook.shortId,
    selectedNoteId,
    selectedRow,
    geoCaller: { cookie: c.req.header("Cookie"), authorization: c.req.header("Authorization"), locale, signal: c.req.raw.signal },
    isVersionsMode,
    canWrite,
    userId: user.id,
    bypassAccess: hasRole(user, "admin"),
    permission,
    requestedMode: mode,
    defaultPresentationMode: notebook.defaultPresentationMode,
    locale,
    queryPages: parseQueryPages(c.req.query(QUERY_PAGES_PARAM)),
  });
  if (noteParam && !selected.note) return { kind: "not_found" as const };

  if (!noteParam && selected.note && !isGraphMode) {
    return {
      kind: "redirect" as const,
      href: `${buildNoteUrl(notebook.shortId, selected.note.id)}${new URL(c.req.url).search}`,
    };
  }

  const presentationMode = resolvePresentationMode({
    permission,
    requestedMode: mode,
    defaultPresentationMode: notebook.defaultPresentationMode,
    locked: !!selected.note?.lockedAt,
  });
  const readonlyMode = presentationMode !== "write";
  /** The note as the editor will show it, for the first view and its blocks. */
  const text = editorText(selected.note?.contentMd ?? "", readonlyMode);
  const selectedCommentNote = selectedRow && selected.note && !isVersionsMode && !isGraphMode && !isBookMode ? selectedRow : null;
  const selectedInternalId = selectedRow?.id ?? null;
  const sidebarFilter = parseSidebarFilter(new URL(c.req.url).searchParams);
  const showDetailPanel = !!selected.note && !isVersionsMode && !isGraphMode && !isBookMode;
  const showsEditor = !!selected.note && !isVersionsMode && !isGraphMode && !isBookMode;
  // Everything below depends only on the notebook and the note read above, so it loads in one step.
  const [
    earlyBlocks,
    graph,
    versionHistory,
    attachmentCount,
    tags,
    favoriteRows,
    pageTemplates,
    initialAnnotations,
    bookNavigation,
    sidebarTree,
    sidebarList,
    appUrl,
    bookOpenComments,
    bookAuthors,
  ] = await Promise.all([
    showsEditor && selected.note && selectedRow && settings.richMode === "rich"
      ? readEarlyBlocks({
          proof: admitted.data,
          rule: permissions.rule,
          notebookId,
          notebookShortId: notebook.shortId,
          noteId: selectedRow.id,
          noteShortId: selected.note.id,
          userId: user.id,
          locale,
          text,
          linkMode: readonlyMode ? "readonly" : "write",
          bypassAccess: hasRole(user, "admin"),
          geoCaller: { cookie: cookieHeader, authorization: c.req.header("Authorization"), locale, signal: c.req.raw.signal },
        })
      : null,
    isGraphMode ? notebooksService.notebook.graphView({ notebookId, noteId: selected.internalNoteId }) : null,
    isVersionsMode && selected.note && selected.internalNoteId
      ? notebooksService.note.versions
          .list({ noteId: selected.internalNoteId, pagination: { page: 1, perPage: 20, offset: 0 } })
          .catch(() => null)
      : null,
    // Book and its graph have their own navigation. Only tags are shared with the workspace sidebar.
    readsBook ? 0 : notebooksService.attachment.count({ notebookId }),
    notebooksService.tag.listForNotebook({ notebookId }),
    readsBook ? [] : notebooksService.note.favorites.listIds({ notebookId, userId: user.id }),
    readsBook ? null : notebooksService.pageTemplate.list({ notebookId, permissions, locale }),
    // The margin's comments arrive with the page, so its first render already shows them where they belong.
    selectedCommentNote && selected.note
      ? annotations
          .list(
            selected.note.id,
            {},
            {
              permissions,
              actor: c.get("actor"),
              accessSubject: c.get("accessSubject"),
              locale: getLocale(c),
              requestId: c.req.raw.headers.get("x-request-id")?.slice(0, 200) ?? crypto.randomUUID(),
              signal: c.req.raw.signal,
            },
          )
          .then((result) => (result.ok ? result.data : null))
          .catch(() => null)
      : null,
    readsBook ? loadBookNavigation(notebook, selectedInternalId, locale) : EMPTY_NAVIGATION,
    readsBook ? EMPTY_NAVIGATION : notebooksService.note.sidebar.tree({ ...sidebarScope, selectedNoteId: selectedInternalId }),
    readsBook ? null : loadFirstListPage(notebookId, user.id, sidebarFilter),
    get<string>("app.url"),
    // Without the count Book just leaves out its comments entry; the note itself still opens.
    isBookMode && selected.internalNoteId ? countOpenAnnotations(selected.internalNoteId).catch(() => 0) : 0,
    isBookMode && selected.internalNoteId
      ? notebooksService.activity.noteAuthors({ noteId: selected.internalNoteId }).catch(() => null)
      : null,
  ]);
  const publicVersionHistory = versionHistory
    ? { ...versionHistory, versions: versionHistory.versions.map((version) => ({ ...version, noteId: selected.note!.id })) }
    : null;
  const ctx: NotebookContext = {
    notebook: publicNotebook,
    sidebarTree,
    sidebarList,
    selectedNoteId,
    userId: user.id,
    settings,
    navigationHidden: parseNavigationHidden(cookieHeader),
    fullWidth: parseFullWidth(cookieHeader),
    permission,
    attachmentCount,
    favoriteNoteIds: favoriteRows.map((row) => row.noteId),
    tags,
    pageTemplates: pageTemplates?.ok ? pageTemplates.data : [],
    workspaceCursor,
    dateConfig: getDateConfig(c),
    sidebarFilter,
    presentationMode: isGraphMode ? graphFrom : requestedPresentationMode(new URL(c.req.url).searchParams),
  };

  const requestUrl = new URL(c.req.url);
  /** One base for relative dates, so the server render and the browser show the same text. */
  const now = new Date().toISOString();
  const lastChange: LastChange = { by: selected.routeState?.noteAuthors.lastEditedBy ?? null, at: selected.note?.updatedAt ?? null };
  if (showsEditor) await loadCodeLanguages(earlyText(text));
  const view: EarlyView = showsEditor
    ? drawEarlyView({
        text,
        mode: settings.richMode,
        notebookId: notebook.shortId,
        locale,
        editable: !readonlyMode,
        titleMeta: titleMetaHtml(lastChange, { now, timeZone: ctx.dateConfig.timeZone ?? "UTC", locale }),
        annotations: initialAnnotations,
        me: user.id,
        blocks: earlyBlocks?.blocks ?? undefined,
        imageSize: (url) => earlyBlocks?.imageSizes[url],
      })
    : { parts: [], lines: 0, lastNumber: "" };

  return {
    kind: "ok" as const,
    user,
    notebook: publicNotebook,
    permission,
    canWrite,
    isVersionsMode,
    isGraphMode,
    graphFrom,
    graphShell,
    graphBack,
    graphView: isGraphMode ? parseGraphViewState(new URL(c.req.url).searchParams) : undefined,
    now,
    lastChange,
    early: { view, blocks: earlyBlocks },
    selectedNoteId,
    selectedNote: selected.note,
    selectedRouteState: selected.routeState,
    tocItems: selected.tocItems,
    namedBlocks: selected.namedBlocks,
    readonlyMode,
    presentationMode,
    isBookMode,
    bookNavigation,
    bookHtml: selected.bookHtml,
    graph,
    versionHistory: publicVersionHistory,
    ctx,
    appUrl,
    currentHref: `${requestUrl.pathname}${requestUrl.search}`,
    detailPanelOpen,
    showDetailPanel,
    panelAttachments: selected.routeState?.panelAttachments ?? [],
    backlinks: selected.routeState?.backlinks ?? [],
    backlinksTotal: selected.routeState?.backlinksTotal ?? 0,
    relations: selected.routeState?.relations ?? { outgoing: [], tags: [] },
    initialAnnotations,
    // Without the count Book just leaves out its comments entry; the note itself still opens.
    bookOpenComments,
    // Book's head names who wrote the note and who changed it last; without them it leaves the line out.
    bookAuthors,
    dateConfig: ctx.dateConfig,
  };
}

/**
 * What the note's first view needs beside its text: the blocks as Book draws them for this reader, and the sizes of the
 * images. A drawing that fails or takes too long is left to the editor, which asks for it and says so if it fails.
 */
async function readEarlyBlocks({
  proof,
  rule,
  notebookId,
  text,
  ...note
}: Omit<Parameters<typeof loadEarlyBlocks>[2], "early" | "markdown" | "pages"> & {
  proof: Authorized<NotebookPermissions["rule"], "read">;
  rule: NotebookPermissions["rule"];
  notebookId: string;
  text: string;
}): Promise<EarlyBlocks> {
  const early = earlyText(text);
  const images = extractAttachmentIds(early).slice(0, EARLY_IMAGES);
  const failed = (error: unknown) => {
    log.warn("Early view without its blocks or image sizes", { noteId: note.noteId, error });
    return null;
  };
  const [drawn, sizes] = await Promise.all([
    earlyViewNeedsBlocks(text)
      ? Promise.race([
          loadEarlyBlocks(proof, rule, { ...note, early, markdown: text, pages: new Map() }).catch(failed),
          Bun.sleep(EARLY_BLOCKS_WAIT_MS).then(() => null),
        ])
      : null,
    attachments.imageSizes({ notebookId, shortIds: images }).catch(failed),
  ]);
  return {
    blocks: drawn?.preview ?? null,
    complete: drawn?.complete ?? false,
    imageSizes: Object.fromEntries([...(sizes ?? [])].map(([id, size]) => [buildAttachmentContentUrl(note.notebookShortId, id), size])),
  };
}

function parseGraphBack(back: string | undefined, notebookShortId: string): string | undefined {
  if (!back?.startsWith("/") || back.startsWith("//") || back.startsWith("/\\")) return undefined;
  try {
    const url = new URL(back, "https://notebooks.invalid");
    const notebookPath = `/app/notebooks/${notebookShortId}`;
    if (url.origin !== "https://notebooks.invalid" || (url.pathname !== notebookPath && !url.pathname.startsWith(`${notebookPath}/`))) {
      return undefined;
    }
    return url.pathname + url.search;
  } catch {
    return undefined;
  }
}

/** A note of this notebook by its short id, or null when it is gone or belongs to another notebook. */
async function readNoteInNotebook(notebookId: string, shortId: string): Promise<Note | null> {
  const note = await notebooksService.note.getByShortId({ shortId });
  return note?.notebookId === notebookId ? note : null;
}

/**
 * The note the page opens: the one in the address, else the graph's, the last opened, the homepage or the first in the
 * order. Each candidate that is read comes back with its row, so the page reads the note no second time.
 */
async function resolveSelectedNote(params: {
  notebookId: string;
  noteParam: string | undefined;
  graphNoteParam: string | undefined;
  lastNoteId: string | null;
  homepageNoteId: string | null;
  firstNoteId: () => Promise<string | null> | string | null;
}): Promise<{ shortId: string; row: Note | null } | null> {
  const candidate = async (shortId: string | null | undefined) => {
    if (!shortId) return null;
    const row = await readNoteInNotebook(params.notebookId, shortId);
    return row ? { shortId: row.shortId, row } : null;
  };
  // An explicit link must never display another note under the requested URL.
  if (params.noteParam) return candidate(params.noteParam);
  const found =
    (await candidate(params.graphNoteParam)) ?? (await candidate(params.lastNoteId)) ?? (await candidate(params.homepageNoteId));
  if (found) return found;
  const first = await params.firstNoteId();
  return first ? { shortId: first, row: null } : null;
}

async function loadSelectedNote(params: {
  proof: Authorized<NotebookPermissions["rule"], "read">;
  rule: NotebookPermissions["rule"];
  requestId: string;
  geoCaller?: CapabilityCaller;
  notebookShortId: string;
  selectedNoteId: string | null;
  /** The note read once above (null when it is not in this notebook). */
  selectedRow: Note | null;
  isVersionsMode: boolean;
  canWrite: boolean;
  userId: string;
  bypassAccess: boolean;
  permission: string;
  requestedMode: string | undefined;
  defaultPresentationMode: PresentationMode;
  locale: string;
  /** The page each query of a Book page shows, from the address. */
  queryPages: ReadonlyMap<number, number>;
}): Promise<{
  internalNoteId: string | null;
  note: SelectedNote | null;
  routeState: SelectedNoteRouteState | null;
  tocItems: ReturnType<typeof extractTocFromMarkdown>;
  namedBlocks: ReturnType<typeof extractNamedBlockSummaries>;
  bookHtml: string | null;
}> {
  if (!params.selectedNoteId) {
    return { internalNoteId: null, note: null, routeState: null, tocItems: [], namedBlocks: [], bookHtml: null };
  }

  const notebookId = authorizedId(params.proof, params.rule, "read");
  const presentationMode = resolvePresentationMode({
    permission: params.permission,
    requestedMode: params.requestedMode,
    defaultPresentationMode: params.defaultPresentationMode,
    locked: false,
  });
  if (presentationMode === "book" && !params.isVersionsMode && params.requestedMode !== "graph") {
    const book = await readBookNote(params.proof, params.rule, {
      pages: params.queryPages,
      notebookShortId: params.notebookShortId,
      noteShortId: params.selectedNoteId,
      geoCaller: params.geoCaller,
      userId: params.userId,
      locale: params.locale,
      bypassAccess: params.bypassAccess,
    });
    if (!book) return { internalNoteId: null, note: null, routeState: null, tocItems: [], namedBlocks: [], bookHtml: null };
    return {
      internalNoteId: book.note.id,
      note: {
        id: book.note.shortId,
        title: book.note.title,
        contentMd: null,
        historyIncomplete: book.note.historyIncomplete,
        lockedAt: book.note.lockedAt,
        parentId: null,
        createdAt: book.note.createdAt,
        updatedAt: book.note.updatedAt,
        createdBy: book.note.createdBy,
        icon: book.note.icon,
        cover: book.note.cover,
      },
      routeState: null,
      tocItems: [],
      namedBlocks: [],
      bookHtml: book.document.html,
    };
  }

  if (params.requestedMode === "graph") {
    const note = params.selectedRow;
    if (!note) {
      return { internalNoteId: null, note: null, routeState: null, tocItems: [], namedBlocks: [], bookHtml: null };
    }
    return {
      internalNoteId: note.id,
      note: {
        id: note.shortId,
        title: note.title,
        lockedAt: note.lockedAt,
        historyIncomplete: note.historyIncomplete,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
        createdBy: note.createdBy,
        icon: note.icon,
        cover: note.cover,
        parentId: null,
        contentMd: null,
      },
      routeState: null,
      tocItems: [],
      namedBlocks: [],
      bookHtml: null,
    };
  }

  if (params.isVersionsMode) {
    const noteMeta = params.selectedRow;
    if (!noteMeta) {
      return { internalNoteId: null, note: null, routeState: null, tocItems: [], namedBlocks: [], bookHtml: null };
    }
    const note = {
      id: noteMeta.shortId,
      title: noteMeta.title,
      historyIncomplete: noteMeta.historyIncomplete,
      contentMd: noteMeta.contentMd,
      lockedAt: noteMeta.lockedAt,
      parentId: noteMeta.parentId
        ? ((await notebooksService.note.resolveIdsToShortIds({ ids: [noteMeta.parentId] })).get(noteMeta.parentId) ?? null)
        : null,
      createdAt: noteMeta.createdAt,
      updatedAt: noteMeta.updatedAt,
      createdBy: noteMeta.createdBy,
      icon: noteMeta.icon,
      cover: noteMeta.cover,
    };
    return {
      internalNoteId: noteMeta.id,
      note,
      routeState: null,
      tocItems: extractTocFromMarkdown(noteMeta.contentMd),
      namedBlocks: extractNamedBlockSummaries(noteMeta.contentMd),
      bookHtml: null,
    };
  }

  const routeState = await loadSelectedNoteRouteState({
    requestId: params.requestId,
    notebookId,
    notebookShortId: params.notebookShortId,
    noteId: params.selectedNoteId,
    note: params.selectedRow,
    canWrite: params.canWrite,
    userId: params.userId,
    bypassAccess: params.bypassAccess,
  });
  if (!routeState) return { internalNoteId: null, note: null, routeState: null, tocItems: [], namedBlocks: [], bookHtml: null };
  return {
    internalNoteId: params.selectedRow?.id ?? null,
    note: routeState.note,
    routeState,
    tocItems: routeState.tocItems,
    namedBlocks: routeState.namedBlocks,
    bookHtml: null,
  };
}

export const projectNotebook = toPublicNotebook;

/** Book's navigation on arrival: the way to the open page in the reading order, never the whole tree. */
export const loadBookNavigation = (notebook: { id: string; homepageNoteId: string | null }, selectedNoteId: string | null, locale = "en") =>
  notebooksService.note.sidebar.book({ notebookId: notebook.id, homepageId: notebook.homepageNoteId, locale, selectedNoteId });

export const EMPTY_NAVIGATION: SidebarTreeState = {
  total: 0,
  levels: [{ parentId: null, total: 0, offset: 0, items: [] }],
  expandedIds: [],
};

/** The sidebar of a notebook page that shows no note, such as the attachments or a tag. */
export const loadSidebarWithoutNote = async (params: {
  notebook: { id: string; homepageNoteId: string | null };
  userId: string;
  sort: NotebookContext["settings"]["treeSort"];
  locale: string;
  filter: SidebarFilter;
  permissions: NotebookPermissions;
}) => {
  const [sidebarTree, sidebarList, pageTemplates] = await Promise.all([
    notebooksService.note.sidebar.tree({
      notebookId: params.notebook.id,
      sort: params.sort,
      locale: params.locale,
      homepageId: params.notebook.homepageNoteId,
      selectedNoteId: null,
    }),
    loadFirstListPage(params.notebook.id, params.userId, params.filter),
    notebooksService.pageTemplate.list({ notebookId: params.notebook.id, permissions: params.permissions, locale: params.locale }),
  ]);
  return {
    sidebarTree,
    sidebarList,
    pageTemplates: pageTemplates.ok ? pageTemplates.data : [],
  };
};

/** The two listings need stars only for their own rows and the first windows of the sidebar. */
export const listingFavorites = async (
  notebookId: string,
  userId: string,
  sidebar: Awaited<ReturnType<typeof loadSidebarWithoutNote>>,
  rows: { shortId: string }[] = [],
) => {
  const ids = new Set(rows.map((row) => row.shortId));
  for (const level of sidebar.sidebarTree.levels) for (const note of level.items) ids.add(note.id);
  for (const note of sidebar.sidebarList?.items ?? []) ids.add(note.id);
  const favorites = await notebooksService.note.favorites.listIds({ notebookId, userId, shortIds: [...ids] });
  return favorites.map((row) => row.noteId);
};

/** The first page of the sidebar filter in the address, so the server and the first render show the same list. */
export const loadFirstListPage = (notebookId: string, userId: string, filter: SidebarFilter) =>
  filter.view
    ? notebooksService.note.sidebar.list({
        notebookId,
        userId,
        view: filter.view,
        tag: filter.view === "tag" ? filter.tag : undefined,
        offset: 0,
        limit: SIDEBAR_PAGE_SIZE,
      })
    : Promise.resolve(null);
