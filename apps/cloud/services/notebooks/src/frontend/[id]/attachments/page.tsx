/**
 * Notebook attachments overview page — `/app/notebooks/<id>/attachments`.
 *
 * Path-based (NOT a `?mode=` query) so the URL stays clean and deep-linkable.
 * Search + pagination via SSR — the search in the head opens the same URL with
 * `?search=` set, and the page handler renders the filtered list. KISS:
 * no client-side filter, results stay deterministic.
 */

import { type AuthContext, expectUserBackedActor, getDateConfig, getLocale, getTimeZone } from "@k2b/cloud/server";
import { get } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import { toPublicAttachment } from "@/api/public-resources";
import { notebooksService } from "@/service";
import { ssr } from "../../../config";
import { requestedPresentationMode } from "../../../lib/presentation-url";
import { parseSidebarFilter } from "../../../lib/sidebar-filter";
import { workspacePermissions } from "../../../permissions";
import { notebooksPageMessages } from "../../messages";
import { buildAttachmentsUrl } from "../../params";
import RememberNotebook from "../_components/RememberNotebook.island";
import { parseNavigationHidden, parseSettings } from "../_components/settings/NotebookSettingsStore";
import { LISTING_HEADER, type Listing, type ListingResponse, listingContext } from "../_components/sidebar/listing-context";
import WorkspaceEventBridge from "../_components/sidebar/WorkspaceEventBridge.island";
import ListingWorkspace from "../ListingWorkspace.island";
import { notebookWorkspaceMessages } from "../messages";
import { listingFavorites, loadSidebarWithoutNote, projectNotebook } from "../page-data";
import { ATTACHMENTS_PER_PAGE } from "./attachment-figures";

const parsePage = (raw: string | undefined): number => {
  const n = Number.parseInt(raw ?? "1", 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
};

export default ssr<AuthContext>(async (c) => {
  const t = notebookWorkspaceMessages.resolve([getLocale(c)]).t;
  const printHint = notebooksPageMessages.resolve([getLocale(c)]).t.printHint;
  const user = expectUserBackedActor(c);
  const notebookShortId = c.req.param("id")!;
  const search = (c.req.query("search") ?? "").trim();
  const type = c.req.query("type");
  const fileType = type === "image" || type === "pdf" || type === "sheet" ? type : undefined;
  const page = parsePage(c.req.query("page"));

  const notebook = await notebooksService.notebook.getByShortId({ shortId: notebookShortId });
  if (!notebook) return ssr.error(c, 404, { action: { label: "Notebooks", href: "/app/notebooks" } });
  const notebookId = notebook.id;

  const permissions = workspacePermissions(c);
  const permission = await notebooksService.notebook.permission.get({ notebookId, permissions });
  if (permission === "none")
    return ssr.error(c, 403, { description: t.accessDeniedDescription, action: { label: "Notebooks", href: "/app/notebooks" } });
  // Readers only use Book; inline attachment links remain available there.
  if (permission === "read") return c.redirect(`/app/notebooks/${notebook.shortId}?mode=book`);

  c.header("Vary", LISTING_HEADER, { append: true });
  const paneOnly = c.req.header(LISTING_HEADER) === "1";
  const cookieHeader = c.req.header("Cookie");
  const settings = parseSettings(cookieHeader, notebook.shortId);

  // Queries in parallel:
  //   1. Filtered + paginated attachments for the grid (current page only)
  //   2. The notebook's attachment figures, independent of the active search: the hero (count, uploads per day)
  //      and the sidebar's "Attachments" badge always reflect the notebook's actual size, not the current view.
  const workspaceCursor = paneOnly ? null : await notebooksService.workspaceEvents.latestCursor({ notebookId });
  const dateConfig = getDateConfig(c);
  const now = new Date();
  const [paginatedResult, figures, shell] = await Promise.all([
    notebooksService.attachment.listPaginated({
      notebookId,
      pagination: { page, perPage: ATTACHMENTS_PER_PAGE },
      filter: { query: search || undefined, type: fileType },
    }),
    notebooksService.figures.attachments({ notebookId, timeZone: getTimeZone(c), now }),
    paneOnly
      ? null
      : Promise.all([
          notebooksService.notebook.get({ id: notebookId }),
          notebooksService.tag.listForNotebook({ notebookId }),
          notebooksService.note.trash.count({ notebookId }),
          get<string>("app.url"),
        ]),
  ]);
  const totalPages = Math.max(1, Math.ceil(paginatedResult.total / paginatedResult.perPage));
  if (page > totalPages) {
    // A deletion or an old link can leave the requested page past the end; open the last page instead.
    const url = new URL(c.req.url);
    if (totalPages === 1) url.searchParams.delete("page");
    else url.searchParams.set("page", String(totalPages));
    return c.redirect(url.pathname + url.search);
  }
  const presentationMode = requestedPresentationMode(new URL(c.req.url).searchParams);
  const baseHref = buildAttachmentsUrl(notebook.shortId, presentationMode);

  const listing = {
    kind: "attachments",
    attachments: paginatedResult.items.map((attachment) => ({
      ...toPublicAttachment(attachment, notebook.shortId),
      source: attachment.source,
    })),
    total: paginatedResult.total,
    figures,
    fileType,
    search,
    page: paginatedResult.page,
    baseHref,
    graphBack: c.req.path + new URL(c.req.url).search,
    now: now.toISOString(),
  } satisfies Listing;
  if (!shell) {
    c.header("Cache-Control", "private, no-store");
    return c.json({
      notebookId: notebook.shortId,
      userId: user.id,
      permission,
      dateConfig,
      presentationMode,
      title: t.attachments,
      listing,
    } satisfies ListingResponse);
  }

  const [snapshotNotebook, tags, trashCount, appUrl] = shell;
  if (!snapshotNotebook) return ssr.error(c, 404);
  const publicNotebook = projectNotebook(snapshotNotebook);
  const sidebarFilter = parseSidebarFilter(new URL(c.req.url).searchParams);
  const sidebar = await loadSidebarWithoutNote({
    notebook: snapshotNotebook,
    userId: user.id,
    sort: settings.treeSort,
    locale: getLocale(c),
    filter: sidebarFilter,
    permissions,
  });
  const ctx = listingContext({
    notebook: publicNotebook,
    ...sidebar,
    favoriteNoteIds: await listingFavorites(notebook.id, user.id, sidebar),
    selectedNoteId: null,
    userId: user.id,
    settings,
    navigationHidden: parseNavigationHidden(cookieHeader),
    permission,
    attachmentCount: figures.count,
    trashCount,
    tags,
    workspaceCursor,
    dateConfig,
    sidebarFilter,
    presentationMode,
  });

  return () => (
    <Layout
      printHint={printHint}
      c={c}
      fullPage
      fullWidth
      ui="v2"
      context={{ scope: { type: "notebooks.notebook", id: notebook.shortId } }}
      title={[
        { title: t.start, href: "/" },
        { title: t.notebooks },
        { title: snapshotNotebook.name, href: `/app/notebooks/${notebook.shortId}` },
        { title: t.attachments },
      ]}
    >
      <RememberNotebook notebookId={notebook.shortId} />
      <WorkspaceEventBridge notebookId={notebook.shortId} appUrl={appUrl} initialCursor={workspaceCursor} />
      <ListingWorkspace ctx={ctx} listing={listing} />
    </Layout>
  );
});
