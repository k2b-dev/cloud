import { hasRole } from "@k2b/cloud/contracts";
import { type AuthContext, expectUserBackedActor, getDateConfig, getLocale } from "@k2b/cloud/server";
import { get } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import type { Context } from "hono";
import { notebooksService } from "@/service";
import { renderTrashedNote } from "@/service/book";
import { ssr } from "../../../config";
import { katexStylesHref } from "../../../lib/katex-assets";
import { requestedPresentationMode } from "../../../lib/presentation-url";
import { parseSidebarFilter } from "../../../lib/sidebar-filter";
import { workspacePermissions } from "../../../permissions";
import { notebooksPageMessages } from "../../messages";
import { buildTrashUrl } from "../../params";
import RememberNotebook from "../_components/RememberNotebook.island";
import { parseNavigationHidden, parseSettings } from "../_components/settings/NotebookSettingsStore";
import { listingContext } from "../_components/sidebar/listing-context";
import WorkspaceEventBridge from "../_components/sidebar/WorkspaceEventBridge.island";
import { listingFavorites, loadSidebarWithoutNote, projectNotebook } from "../page-data";
import { trashMessages } from "./messages";
import TrashWorkspace, { type TrashView } from "./TrashWorkspace.island";

const TRASH_PER_PAGE = 50;

type PageContext = Context<AuthContext & { Variables: { page: { title?: string } } }>;

/**
 * The trash of a notebook, or one note in it. People who may only read the notebook see no trash; a link to a note in
 * it tells them where the note is, and nothing of its text. Null when the note is not in the trash.
 */
export const renderTrashPage = async (c: PageContext, noteShortId: string | null) => {
  const locale = getLocale(c);
  const t = trashMessages.resolve([locale]).t;
  const page = notebooksPageMessages.resolve([locale]).t;
  const user = expectUserBackedActor(c);
  const toNotebooks = { action: { label: t.notebooks, href: "/app/notebooks" } };

  const found = await notebooksService.notebook.getByShortId({ shortId: c.req.param("id")! });
  if (!found) return ssr.error(c, 404, toNotebooks);
  const permissions = workspacePermissions(c);
  const permission = await notebooksService.notebook.permission.get({ notebookId: found.id, permissions });
  if (permission === "none") return ssr.error(c, 403, { description: page.accessDeniedDescription, ...toNotebooks });
  const notebookHref = `/app/notebooks/${found.shortId}`;
  if (permission === "read") {
    if (!noteShortId) return c.redirect(`${notebookHref}?mode=book`);
    return (await notebooksService.note.trash.has({ notebookId: found.id, shortId: noteShortId }))
      ? ssr.error(c, 404, {
          title: t.inTrash,
          description: t.readerDescription,
          action: { label: t.openNotebook, href: notebookHref, icon: "notebook" },
        })
      : null;
  }

  // the cursor comes before everything the page shows, so no change in between is missed
  const workspaceCursor = await notebooksService.workspaceEvents.latestCursor({ notebookId: found.id });
  const notebook = await notebooksService.notebook.get({ id: found.id });
  if (!notebook) return ssr.error(c, 404, toNotebooks);
  let view: TrashView;
  if (noteShortId) {
    const note = await notebooksService.note.trash.get({ notebookId: found.id, shortId: noteShortId });
    if (!note) return null;
    const { contentMd, internalId, ...shown } = note;
    const html = contentMd.trim()
      ? await renderTrashedNote({
          notebookId: found.id,
          notebookShortId: found.shortId,
          note: { internalId, id: note.id, contentMd },
          userId: user.id,
          locale,
          bypassAccess: hasRole(user, "admin"),
          geoCaller: {
            cookie: c.req.header("Cookie"),
            authorization: c.req.header("Authorization"),
            locale,
            signal: c.req.raw.signal,
          },
        })
      : "";
    view = { kind: "note", note: shown, html };
  } else {
    const list = await notebooksService.note.trash.list({ notebookId: found.id, pagination: { limit: TRASH_PER_PAGE, offset: 0 } });
    view = { kind: "list", first: { ...list, page: 1, hasNext: list.items.length < list.total }, perPage: TRASH_PER_PAGE };
  }

  const cookieHeader = c.req.header("Cookie");
  const settings = parseSettings(cookieHeader, found.shortId);
  const search = new URL(c.req.url).searchParams;
  const sidebarFilter = parseSidebarFilter(search);
  const [attachmentCount, tags, appUrl, sidebar] = await Promise.all([
    notebooksService.attachment.count({ notebookId: found.id }),
    notebooksService.tag.listForNotebook({ notebookId: found.id }),
    get<string>("app.url"),
    loadSidebarWithoutNote({
      notebook,
      userId: user.id,
      sort: settings.treeSort,
      locale,
      filter: sidebarFilter,
      permissions,
      canWrite: true,
    }),
  ]);
  const ctx = listingContext({
    notebook: projectNotebook(notebook),
    ...sidebar,
    favoriteNoteIds: await listingFavorites(notebook.id, user.id, sidebar),
    selectedNoteId: null,
    userId: user.id,
    settings,
    navigationHidden: parseNavigationHidden(cookieHeader),
    permission,
    attachmentCount,
    tags,
    workspaceCursor,
    dateConfig: getDateConfig(c),
    sidebarFilter,
    presentationMode: requestedPresentationMode(search),
  });
  const noteTitle = view.kind === "note" ? view.note.title || t.untitled : null;
  c.get("page").title = `${noteTitle ?? t.trash} · ${notebook.name}`;
  return () => (
    <Layout
      c={c}
      fullPage
      fullWidth
      ui="v2"
      context={{ scope: { type: "notebooks.notebook", id: notebook.shortId } }}
      printHint={page.printHint}
      title={[
        { title: t.start, href: "/" },
        { title: t.notebooks, href: "/app/notebooks" },
        { title: notebook.name, href: notebookHref },
        { title: t.trash, ...(noteTitle ? { href: buildTrashUrl(notebook.shortId) } : {}) },
        ...(noteTitle ? [{ title: noteTitle }] : []),
      ]}
    >
      <link rel="stylesheet" href={katexStylesHref} />
      <RememberNotebook notebookId={notebook.shortId} />
      <WorkspaceEventBridge notebookId={notebook.shortId} appUrl={appUrl} initialCursor={workspaceCursor} />
      <TrashWorkspace ctx={ctx} view={view} />
    </Layout>
  );
};
