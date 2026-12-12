import { getLiveDictationStatus } from "@k2b/cloud/ai";
import type { AuthContext } from "@k2b/cloud/server";
import { getLocale } from "@k2b/cloud/server";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../config";
import { katexStylesHref } from "../../lib/katex-assets";
import { notebooksPageMessages } from "../messages";
import { buildNoteUrl } from "../params";
import BookPage from "./_components/book/BookPage";
import BookGraphWorkspace from "./_components/graph/BookGraphWorkspace.island";
import NotebookGraphWorkspace from "./_components/graph/NotebookGraphWorkspace.island";
import { parseGraphViewState } from "./_components/graph/view-state";
import NotebookCommands from "./_components/NotebookCommands.island";
import NoteComposeCommand from "./_components/NoteComposeCommand.island";
import NoteWorkspace from "./_components/NoteWorkspace.island";
import RememberNotebook from "./_components/RememberNotebook.island";
import WorkspaceEventBridge from "./_components/sidebar/WorkspaceEventBridge.island";
import VersionsWorkspace from "./_components/versions/VersionsWorkspace.island";
import { loadNotebookPageData } from "./page-data";

export default ssr<AuthContext>(async (c) => {
  const { t } = notebooksPageMessages.resolve([getLocale(c)]);
  const data = await loadNotebookPageData(c);

  if (data.kind === "not_found") return ssr.error(c, 404, { action: { label: t.notebooks, href: "/app/notebooks" } });

  if (data.kind === "access_denied")
    return ssr.error(c, 403, { description: t.accessDeniedDescription, action: { label: t.notebooks, href: "/app/notebooks" } });

  if (data.kind === "redirect") return c.redirect(data.href);

  if (data.isGraphMode && data.graphShell === "book") {
    c.get("page").title = data.selectedNote?.title ?? data.notebook.name;
    return () => (
      <Layout
        context={{ scope: { type: "notebooks.notebook", id: data.notebook.id } }}
        c={c}
        fullPage
        fullWidth
        ui="v2"
        title={data.notebook.name}
      >
        <RememberNotebook notebookId={data.notebook.id} />
        {/* Like Book and the workspace, the page follows live changes, and a revoked grant or an ended session reloads it. */}
        <WorkspaceEventBridge notebookId={data.notebook.id} appUrl={data.appUrl} initialCursor={data.ctx.workspaceCursor} />
        <BookGraphWorkspace
          navigator={{
            userId: data.ctx.userId,
            notebookId: data.notebook.id,
            notebookName: data.notebook.name,
            notebookIcon: data.notebook.icon,
            selectedNoteId: data.selectedNote?.id ?? null,
            navigation: data.bookNavigation,
            tags: data.ctx.tags,
            currentHref: data.selectedNote
              ? buildNoteUrl(data.notebook.id, data.selectedNote.id, "book")
              : `/app/notebooks/${data.notebook.id}?mode=book`,
            canWrite: data.canWrite,
            locked: !!data.selectedNote?.lockedAt,
            current: "graph",
            graphBack: data.graphBack,
          }}
          notebookId={data.notebook.id}
          notebookName={data.notebook.name}
          selectedNoteId={data.selectedNote?.id ?? null}
          graph={data.graph ?? null}
          from="book"
          backHref={data.graphBack}
          view={data.graphView ?? parseGraphViewState(new URLSearchParams())}
          now={data.now}
          timeZone={data.dateConfig.timeZone ?? "UTC"}
        />
      </Layout>
    );
  }

  if (data.isBookMode) {
    c.get("page").title = data.selectedNote?.title ?? data.notebook.name;
    return () => (
      <Layout
        context={{ scope: { type: "notebooks.notebook", id: data.notebook.id } }}
        printHint={t.printHint}
        c={c}
        fullPage
        fullWidth
        ui="v2"
        title={data.notebook.name}
        // on the phone the shell bar names the notebook (and opens its pages)
        headTitle="page"
      >
        <link rel="stylesheet" href={katexStylesHref} />
        <RememberNotebook notebookId={data.notebook.id} />
        <NoteComposeCommand notebookId={data.notebook.id} canWrite={data.canWrite} />
        {/* Like the workspace, Book follows live changes, and a revoked grant or an ended session reloads it. */}
        <WorkspaceEventBridge notebookId={data.notebook.id} appUrl={data.appUrl} initialCursor={data.ctx.workspaceCursor} />
        <BookPage
          userId={data.ctx.userId}
          notebookId={data.notebook.id}
          notebookName={data.notebook.name}
          notebookIcon={data.notebook.icon}
          selectedNoteId={data.selectedNote?.id ?? null}
          navigation={data.bookNavigation}
          tags={data.ctx.tags}
          html={data.bookHtml}
          noteTitle={data.selectedNote?.title ?? null}
          currentHref={data.currentHref}
          canWrite={data.canWrite}
          locked={!!data.selectedNote?.lockedAt}
          historyIncomplete={data.selectedNote?.historyIncomplete ?? false}
          cursor={data.ctx.workspaceCursor}
          fullWidth={data.ctx.fullWidth}
          openComments={data.bookOpenComments}
          authors={data.bookAuthors}
          updatedAt={data.selectedNote?.updatedAt ?? null}
          now={data.now}
        />
      </Layout>
    );
  }

  const {
    user,
    notebook,
    isVersionsMode,
    isGraphMode,
    canWrite,
    selectedNoteId,
    selectedNote,
    selectedRouteState,
    tocItems,
    namedBlocks,
    readonlyMode,
    graph,
    versionHistory,
    ctx,
    appUrl,
    currentHref,
    detailPanelOpen,
    showDetailPanel,
    panelAttachments,
    backlinks,
    backlinksTotal,
    relations,
    accessVisible,
    initialCommentsPage,
    initialAnnotations,
    dateConfig,
  } = data;
  const showsEditorToolbar = !!selectedNote && !isVersionsMode && !isGraphMode && !readonlyMode;
  // The microphone shows only where dictation can start: a live model is set up and this person may use it.
  const liveDictation = showsEditorToolbar && (await getLiveDictationStatus(c.get("accessSubject"))).available;
  const title = [
    { title: t.start, href: "/" },
    { title: t.notebooks },
    // Version history and the graph carry their own way back to the note, so the shell adds none there.
    { title: notebook.name, ...(isVersionsMode || isGraphMode ? {} : { href: `/app/notebooks/${notebook.id}` }) },
    ...(selectedNote ? [{ title: selectedNote.title }] : []),
  ];
  if (isVersionsMode && selectedNoteId)
    return () => (
      <Layout
        context={{ scope: { type: "notebooks.notebook", id: data.notebook.id } }}
        printHint={t.printHint}
        c={c}
        fullPage
        fullWidth
        ui="v2"
        title={title}
      >
        <link rel="stylesheet" href={katexStylesHref} />
        <RememberNotebook notebookId={notebook.id} />
        <NotebookCommands notebookId={notebook.id} notebookName={notebook.name} canWrite={canWrite} ownsSearchNavigation />
        {/* Live changes reach the page through one workspace socket; version history edits no note. */}
        <WorkspaceEventBridge notebookId={notebook.id} appUrl={appUrl} initialCursor={ctx.workspaceCursor} initialNoteId={null} />
        <VersionsWorkspace
          ctx={ctx}
          noteId={selectedNote?.id ?? selectedNoteId}
          noteTitle={selectedNote?.title ?? ""}
          noteIcon={selectedNote?.icon ?? null}
          noteCreatedAt={selectedNote?.createdAt}
          isLocked={!!selectedNote?.lockedAt}
          currentContentMd={selectedNote?.contentMd ?? null}
          dateConfig={dateConfig}
          initialVersions={versionHistory?.versions}
          initialTotal={versionHistory?.total}
          initialVersionId={c.req.query("version") || null}
        />
      </Layout>
    );
  if (!isVersionsMode && !isGraphMode)
    return () => (
      <Layout
        context={{ scope: { type: "notebooks.notebook", id: data.notebook.id } }}
        printHint={t.printHint}
        c={c}
        fullPage
        fullWidth
        ui="v2"
        title={title}
      >
        <link rel="stylesheet" href={katexStylesHref} />
        <RememberNotebook notebookId={notebook.id} />
        <NotebookCommands notebookId={notebook.id} notebookName={notebook.name} canWrite={canWrite} ownsSearchNavigation={!selectedNote} />
        {/* Live changes reach the page through one workspace socket; a note connects its own only while it is edited. */}
        <WorkspaceEventBridge
          notebookId={notebook.id}
          appUrl={appUrl}
          initialCursor={ctx.workspaceCursor}
          initialNoteId={selectedNote?.id ?? null}
        />
        <NoteWorkspace
          ctx={ctx}
          mode={readonlyMode ? "read" : "edit"}
          canEdit={canWrite && !selectedNote?.lockedAt}
          emptyText={ctx.sidebarTree.total === 0 ? t.noNotes : t.selectNote}
          note={
            selectedNote
              ? {
                  editor: {
                    noteId: selectedNote.id,
                    noteTitle: selectedNote.title,
                    notebookId: notebook.id,
                    noteLockedAt: selectedNote.lockedAt,
                    historyIncomplete: selectedNote.historyIncomplete,
                    notebookName: notebook.name,
                    appUrl,
                    userId: user.id,
                    displayName: user.displayName,
                    initialContent: selectedNote.contentMd,
                    initialPanelOpen: detailPanelOpen,
                    initialRichMode: ctx.settings.richMode,
                    readOnly: readonlyMode,
                    canWrite,
                    liveDictation,
                    initialAnnotations,
                    lastChange: { by: selectedRouteState?.noteAuthors?.lastEditedBy ?? null, at: selectedNote.updatedAt },
                    now: data.now,
                    initialHref: currentHref,
                    initialDetail: {
                      initialActivity: selectedRouteState?.initialActivity ?? null,
                      noteAuthors: selectedRouteState?.noteAuthors ?? { createdBy: null, lastEditedBy: null },
                      noteId: selectedNote.id,
                      noteTitle: selectedNote.title,
                      contentMd: selectedNote.contentMd,
                      createdAt: selectedNote.createdAt,
                      updatedAt: selectedNote.updatedAt,
                      lockedAt: selectedNote.lockedAt,
                      historyIncomplete: selectedNote.historyIncomplete,
                      isLocked: !!selectedNote.lockedAt,
                      tocItems,
                      taskProgress: selectedRouteState?.taskProgress ?? { done: 0, total: 0 },
                      attachments: panelAttachments,
                      backlinks,
                      backlinksTotal,
                      relations,
                      namedBlocks,
                      look: { icon: selectedNote.icon ?? null, cover: selectedNote.cover ?? null },
                    },
                  },
                  look: { icon: selectedNote.icon ?? null, cover: selectedNote.cover ?? null },
                  images: panelAttachments.filter((attachment) => attachment.kind === "image"),
                  preview: {
                    text: selectedNote.contentMd ?? "",
                    annotations: initialAnnotations ?? null,
                    me: user.id,
                    mode: ctx.settings.richMode,
                    historyIncomplete: selectedNote.historyIncomplete,
                  },
                  details: showDetailPanel
                    ? {
                        presentationMode: ctx.presentationMode,
                        initialActivity: selectedRouteState?.initialActivity ?? null,
                        noteAuthors: selectedRouteState?.noteAuthors,
                        mode: readonlyMode ? "read" : "edit",
                        initiallyOpen: readonlyMode ? true : detailPanelOpen,
                        fullWidth: ctx.fullWidth,
                        tocItems,
                        taskProgress: selectedRouteState?.taskProgress ?? { done: 0, total: 0 },
                        attachments: panelAttachments,
                        backlinks,
                        backlinksTotal,
                        relations,
                        accessVisible,
                        canManageAccess: data.permission === "admin",
                        namedBlocks,
                        currentNotebookId: notebook.id,
                        notebookId: notebook.id,
                        noteId: selectedNote.id,
                        noteTitle: selectedNote.title,
                        noteIcon: selectedNote.icon,
                        contentMd: selectedNote.contentMd,
                        createdAt: selectedNote.createdAt,
                        updatedAt: selectedNote.updatedAt,
                        lockedAt: selectedNote.lockedAt,
                        historyIncomplete: selectedNote.historyIncomplete,
                        isLocked: !!selectedNote.lockedAt,
                        canWrite,
                        currentUserId: user.id,
                        initialCommentsPage: initialCommentsPage ?? undefined,
                        dateConfig,
                        now: new Date().toISOString(),
                      }
                    : null,
                }
              : null
          }
        />
      </Layout>
    );
  // Links: the notebook's graph, opened from a note or the sidebar.
  return () => (
    <Layout
      context={{ scope: { type: "notebooks.notebook", id: data.notebook.id } }}
      printHint={t.printHint}
      c={c}
      fullPage
      fullWidth
      ui="v2"
      title={title}
    >
      <RememberNotebook notebookId={notebook.id} />
      <NotebookCommands notebookId={notebook.id} notebookName={notebook.name} canWrite={canWrite} ownsSearchNavigation />
      {/* Live changes reach the page through one workspace socket; the graph edits no note. */}
      <WorkspaceEventBridge notebookId={notebook.id} appUrl={appUrl} initialCursor={ctx.workspaceCursor} initialNoteId={null} />
      {/* without a graph, the frame says so and keeps the way back */}
      <NotebookGraphWorkspace
        ctx={ctx}
        notebookId={notebook.id}
        notebookName={notebook.name}
        selectedNoteId={selectedNoteId}
        graph={graph ?? null}
        from={ctx.presentationMode}
        backHref={data.graphBack}
        graphBack={data.graphBack}
        view={data.graphView ?? parseGraphViewState(new URLSearchParams())}
        now={data.now}
        timeZone={data.dateConfig.timeZone ?? "UTC"}
      />
    </Layout>
  );
});
