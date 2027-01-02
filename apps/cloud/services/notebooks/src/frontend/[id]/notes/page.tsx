/**
 * The notebook's notes as one filtered list — `/app/notebooks/<id>/notes`. It replaces the tag page: a tag is one
 * filter of this list. The declaration in `query.ts` reads the address; the service filters with the person's access.
 */

import { type AuthContext, expectUserBackedActor, getDateConfig, getLocale } from "@k2b/cloud/server";
import { get } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import { notebooksService } from "@/service";
import { ssr } from "../../../config";
import { NOTES_PER_PAGE } from "../../../lib/notes-list";
import { requestedPresentationMode } from "../../../lib/presentation-url";
import { parseSidebarFilter, withSidebarFilter } from "../../../lib/sidebar-filter";
import { workspacePermissions } from "../../../permissions";
import { notebooksPageMessages } from "../../messages";
import RememberNotebook from "../_components/RememberNotebook.island";
import { parseNavigationHidden, parseSettings } from "../_components/settings/NotebookSettingsStore";
import { LISTING_HEADER, type Listing, type ListingResponse, listingContext } from "../_components/sidebar/listing-context";
import WorkspaceEventBridge from "../_components/sidebar/WorkspaceEventBridge.island";
import ListingWorkspace from "../ListingWorkspace.island";
import { notebookWorkspaceMessages } from "../messages";
import { listingFavorites, loadSidebarWithoutNote, projectNotebook } from "../page-data";
import { notesListMessages } from "./messages";
import { notesHref, notesQuery, parseNotesAddress } from "./query";

export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const t = notebookWorkspaceMessages.resolve([locale]).t;
  const words = notesListMessages.resolve([locale]).t;
  const page = notebooksPageMessages.resolve([locale]).t;
  const user = expectUserBackedActor(c);
  const url = new URL(c.req.url);

  const found = await notebooksService.notebook.getByShortId({ shortId: c.req.param("id")! });
  if (!found) return ssr.error(c, 404, { action: { label: page.notebooks, href: "/app/notebooks" } });
  const permissions = workspacePermissions(c);
  const permission = await notebooksService.notebook.permission.get({ notebookId: found.id, permissions });
  if (permission === "none")
    return ssr.error(c, 403, { description: t.accessDeniedDescription, action: { label: page.notebooks, href: "/app/notebooks" } });

  c.header("Vary", LISTING_HEADER, { append: true });
  const paneOnly = c.req.header(LISTING_HEADER) === "1";
  const cookieHeader = c.req.header("Cookie");
  const settings = parseSettings(cookieHeader, found.shortId);
  const [notebook, tags, shell] = await Promise.all([
    paneOnly ? found : notebooksService.notebook.get({ id: found.id }),
    paneOnly && !url.searchParams.has("tag") ? [] : notebooksService.tag.listForNotebook({ notebookId: found.id }),
    paneOnly
      ? null
      : Promise.all([
          notebooksService.workspaceEvents.latestCursor({ notebookId: found.id }),
          notebooksService.attachment.count({ notebookId: found.id }),
          permission === "read" ? null : notebooksService.note.trash.count({ notebookId: found.id }),
          get<string>("app.url"),
        ]),
  ]);
  if (!notebook) return ssr.error(c, 404, { action: { label: page.notebooks, href: "/app/notebooks" } });

  const query = notesQuery(locale, tags);
  const address = parseNotesAddress(query, url.searchParams);
  const mode = requestedPresentationMode(url.searchParams);
  const sidebarFilter = parseSidebarFilter(url.searchParams, true);
  const dateConfig = getDateConfig(c);
  const now = new Date();
  const [list, sidebar] = await Promise.all([
    notebooksService.pages.list({
      notebookId: notebook.id,
      userId: user.id,
      favorite: address.state.filters.favorite,
      tag: address.state.filters.tag ?? null,
      search: address.state.search ?? null,
      sort: address.state.sort.field,
      direction: address.state.sort.direction,
      offset: (address.page - 1) * NOTES_PER_PAGE,
      limit: NOTES_PER_PAGE,
    }),
    paneOnly
      ? null
      : loadSidebarWithoutNote({ notebook, userId: user.id, sort: settings.treeSort, locale, filter: sidebarFilter, permissions }),
  ]);
  const pages = Math.max(1, Math.ceil(list.total / NOTES_PER_PAGE));
  // A deletion or an old link can leave the requested page past the end; open the last page instead.
  if (address.page > pages)
    return c.redirect(withSidebarFilter(notesHref(notebook.shortId, query, address.state, pages, mode), sidebarFilter));

  const ignored =
    address.issues.length > 0
      ? address.issues.map((issue) => (issue.param ? `${issue.param}=${issue.value}` : issue.code)).join(", ")
      : null;
  const tag = address.state.filters.tag;
  const title = tag ? `#${tag} · ${notebook.name}` : `${words.notes} · ${notebook.name}`;
  const listing = {
    kind: "notes",
    state: address.state,
    page: address.page,
    total: list.total,
    items: list.items,
    ignored,
    mode,
    graphBack: c.req.path + url.search,
    now: now.toISOString(),
  } satisfies Listing;
  if (!shell || !sidebar) {
    const stars = await notebooksService.note.favorites.listIds({
      notebookId: notebook.id,
      userId: user.id,
      shortIds: list.items.map((row) => row.shortId),
    });
    const favorites = new Set(stars.map((row) => row.noteId));
    c.header("Cache-Control", "private, no-store");
    return c.json({
      notebookId: notebook.shortId,
      userId: user.id,
      permission,
      dateConfig,
      presentationMode: mode,
      title,
      listing: { ...listing, items: list.items.map((row) => ({ ...row, favorite: favorites.has(row.shortId) })) },
    } satisfies ListingResponse);
  }

  const [workspaceCursor, attachmentCount, trashCount, appUrl] = shell;
  const ctx = listingContext({
    notebook: projectNotebook(notebook),
    ...sidebar,
    favoriteNoteIds: await listingFavorites(notebook.id, user.id, sidebar, list.items),
    selectedNoteId: null,
    userId: user.id,
    settings,
    navigationHidden: parseNavigationHidden(cookieHeader),
    permission,
    attachmentCount,
    trashCount,
    tags,
    workspaceCursor,
    dateConfig,
    sidebarFilter,
    presentationMode: mode,
  });
  c.get("page").title = title;
  return () => (
    <Layout
      c={c}
      fullPage
      fullWidth
      ui="v2"
      context={{ scope: { type: "notebooks.notebook", id: notebook.shortId } }}
      printHint={page.printHint}
      title={[
        { title: page.start, href: "/" },
        { title: page.notebooks, href: "/app/notebooks" },
        { title: notebook.name, href: `/app/notebooks/${notebook.shortId}` },
        { title: tag ? `#${tag}` : words.notes },
      ]}
    >
      <RememberNotebook notebookId={notebook.shortId} />
      <WorkspaceEventBridge notebookId={notebook.shortId} appUrl={appUrl} initialCursor={workspaceCursor} />
      <ListingWorkspace ctx={ctx} listing={listing} />
    </Layout>
  );
});
