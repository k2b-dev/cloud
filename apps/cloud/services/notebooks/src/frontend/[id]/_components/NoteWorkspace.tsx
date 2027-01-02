import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { Canvas, Empty, Illustration, Pane, Workspace } from "@k2b/ui/v2";
import { batch, type Component, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import type { NoteLook } from "../../../lib/note-appearance";
import type { PageTemplateSummary } from "../../../lib/page-templates";
import type { NoteHeadData } from "../../../service/note-head";
import { PlaceholderButton } from "../../lib/editor/placeholders/PlaceholderButton.port";
import { notebookWorkspaceMessages } from "../messages";
import { ACTIVE_HEADING_EVENT, type ActiveHeadingEventDetail, DETAIL_PANEL_STATE_EVENT, NOTE_SOFT_NAVIGATED_EVENT } from "./detail/events";
import NoteDetails, { type NoteDetailsProps } from "./detail/NoteDetails";
import { afterEarlyPress } from "./editor/early-input";
import { loadNoteEditor } from "./editor/load-editor";
import type { NoteEditorProps } from "./editor/NoteEditor";
import NotePreview from "./editor/NotePreview";
import type { EarlyView } from "./editor/note-preview";
import { ContentsButton } from "./head/ContentsButton";
import { HeadPanels } from "./head/HeadPanels";
import { HeadStrokes } from "./head/HeadStrokes";
import { createNoteHead, type NoteHeadStore } from "./head/head-store";
import NoteLookHead from "./look/NoteLook";
import { createNoteLook, type LookImage } from "./look/note-look";
import NotePillRow, { NotePagePill, type NotePageProps } from "./NotePageControls";
import NotebookSidebarBody from "./sidebar/NotebookSidebarBody";
import { useNotebookSidebar } from "./sidebar/notebook-sidebar-state";
import type { NotebookContext } from "./sidebar/types";
import { TemplateStrip } from "./template/TemplateStrip.port";

export type NoteWorkspaceProps = {
  ctx: NotebookContext;
  /** Write ("edit") or Read-only ("read"). */
  mode: "edit" | "read";
  /** Edit is offered only to writers of a note that is not locked. */
  canEdit: boolean;
  /** The open note, or none (an empty notebook, or no note chosen yet). */
  note: NoteView | null;
  /** The sentence in the note's place while the notebook has notes and none is open. */
  emptyText: string;
};

type InitialDetail = NoteEditorProps["initialDetail"];
type InitialAnnotations = NonNullable<NoteEditorProps["initialAnnotations"]>;

export type NoteView = {
  /** What the strip above a template says; null for a note. */
  template: PageTemplateSummary | null;
  /** The note's Markdown, once in the page however many parts of it read it. */
  text: string | null;
  /** What the editor opens with. */
  editor: Omit<NoteEditorProps, "initialContent" | "initialDetail" | "initialAnnotations"> & {
    initialDetail: Omit<InitialDetail, "contentMd" | "head">;
    /** The comments' text is left out where it is the note's. */
    initialAnnotations: (Omit<InitialAnnotations, "text"> & { text?: string }) | null;
  };
  /** The note's first view as the server drew it; it stands until the editor has loaded in the browser. */
  early: EarlyView;
  /** The note's symbol and cover, and the images of the note a cover can be chosen from. */
  look: NoteLook;
  images: LookImage[];
  /** The note's details; absent where the page shows none. */
  details: Omit<NoteDetailsProps, "contentMd" | "attachments"> | null;
  /** What stands under its title, with its panels, and the server's time it was read at. */
  head: NoteHeadData;
  now: string;
};

const editorProps = ({ text, editor, head, template }: NoteView): NoteEditorProps => ({
  ...editor,
  template: !!template,
  initialContent: text,
  initialDetail: { ...editor.initialDetail, contentMd: text, head },
  initialAnnotations: editor.initialAnnotations && { ...editor.initialAnnotations, text: editor.initialAnnotations.text ?? text ?? "" },
});

/** The note's page: its look and text, and one bar over the bottom with the writing tools and the page's own half. */
export default function NoteWorkspace(props: NoteWorkspaceProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const sidebar = useNotebookSidebar({ ctx: props.ctx, editorToolbar: props.mode === "edit" });
  // The editor opens other notes of the notebook in place; the sidebar follows it, and so does the pill's views.
  const note = () => sidebar.currentNoteId() ?? props.note?.editor.noteId ?? "";
  const [detailsOpen, setDetailsOpen] = createSignal(props.note?.details?.initiallyOpen ?? false);
  /** What stands under the title of the note the editor opened in place, once it did. */
  const [openedHead, setOpenedHead] = createSignal<NoteHeadData>();
  /** The heading the reader is at, as the editor sees it. */
  const [heading, setHeading] = createSignal<string | null>(null);

  // The editor loads after the first picture: the server and the first browser render both show the preview.
  const [Editor, setEditor] = createSignal<Component<NoteEditorProps>>();
  /** How often the editor failed to load; a load that works starts over. */
  const [failures, setFailures] = createSignal(0);
  const failed = () => failures() > 0;
  const [loading, setLoading] = createSignal(false);
  let surface: HTMLDivElement | undefined;
  const loadEditor = async () => {
    if (!props.note || loading()) return;
    setLoading(true);
    try {
      const loaded = await loadNoteEditor(props.note.editor, props.note.text ?? "");
      // A press that began in the early view ends there.
      await new Promise<void>(afterEarlyPress);
      // The text keeps its place: the editor starts below the room the message took, however often it wrapped.
      const notice = surface?.querySelector<HTMLElement>(".nb-editor-error");
      if (notice) surface?.style.setProperty("--nb-retry-space", `${notice.offsetHeight}px`);
      batch(() => {
        setEditor(() => loaded);
        setFailures(0);
      });
    } catch (error) {
      console.warn("[notebooks] Could not load the note editor", error);
      setFailures((count) => count + 1);
    } finally {
      setLoading(false);
    }
  };
  // Without the editor the note stays readable: nothing on the page offers to write until the retry worked.
  const mode = () => (failed() ? "read" : props.mode);
  onMount(() => {
    void loadEditor();
    const onState = (event: Event) => setDetailsOpen((event as CustomEvent<{ isOpen: boolean }>).detail.isOpen);
    const onNote = (event: Event) => {
      setOpenedHead((event as CustomEvent<{ head: NoteHeadData }>).detail.head);
      // Two notes may have a heading of the same name.
      setHeading(null);
      surface?.style.removeProperty("--nb-retry-space");
    };
    const onHeading = (event: Event) => setHeading((event as CustomEvent<ActiveHeadingEventDetail>).detail.id);
    window.addEventListener(ACTIVE_HEADING_EVENT, onHeading);
    window.addEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    window.addEventListener(NOTE_SOFT_NAVIGATED_EVENT, onNote);
    onCleanup(() => {
      window.removeEventListener(ACTIVE_HEADING_EVENT, onHeading);
      window.removeEventListener(DETAIL_PANEL_STATE_EVENT, onState);
      window.removeEventListener(NOTE_SOFT_NAVIGATED_EVENT, onNote);
    });
  });

  const offersFirstNote = () => sidebar.canWrite && !sidebar.tree.total();

  const page = (view: NoteView, head: NoteHeadStore): NotePageProps => ({
    notebookId: props.ctx.notebook.id,
    noteId: note,
    mode: mode(),
    canEdit: props.canEdit && !failed(),
    canWrite: view.editor.canWrite,
    me: view.editor.userId,
    hasDetails: !!view.details,
    initialDetailsOpen: view.details?.initiallyOpen ?? false,
    detailsOpen,
    contents: () => <ContentsButton headings={head.headings} current={() => head.headingOf(heading())} onOpen={head.openHeading} />,
    initialRich: view.editor.initialRichMode !== "source",
    template: !!view.template,
    ...(view.template
      ? {}
      : {
          favorite: () => sidebar.favorites.isFavorite({ id: note() }),
          toggleFavorite: () => void sidebar.favorites.toggleFavorite({ id: note() }),
        }),
    // the tree holds the open note's row; its question names the subnotes that go with it
    deleteNote: () => {
      const node = sidebar.canDeleteNotes() ? sidebar.tree.findNote(note()) : undefined;
      return node && (() => void sidebar.actions.handleDelete(node));
    },
  });

  return (
    <>
      {/* k2b-ui gap: Nav tree – the phone menu keeps the v1 navigation with the whole tree and its note menus. */}
      <WorkspaceNavigationProvider navigation={sidebar.mobileNavigation} label={props.ctx.notebook.name} />
      <Workspace
        // k2b-ui gap: Nav tree (link + fold, lazy levels, drag and drop) – the v1 sidebar body stands in the slot.
        sidebar={<NotebookSidebarBody sidebar={sidebar} />}
        // The details take their room only while open; closed, the note has the whole width (no empty column).
        detail={props.note?.details && detailsOpen() ? 300 : undefined}
      >
        <Show
          when={props.note}
          fallback={
            <Pane label={props.ctx.notebook.name}>
              <Empty
                illustration={<Illustration name={props.ctx.sidebarTree.total === 0 ? "welcome" : "preview"} />}
                text={offersFirstNote() ? t().firstNoteOffer : props.ctx.sidebarTree.total === 0 ? t().notesAppear : props.emptyText}
                inlineAction={offersFirstNote() ? { label: t().firstNote, onClick: () => sidebar.actions.handleCreateNote() } : undefined}
              />
            </Pane>
          }
        >
          {(view) => {
            // one look for the note's preview and its editor, so the swap between them changes nothing above the title
            const look = createNoteLook({
              notebookId: props.ctx.notebook.id,
              noteId: view().editor.noteId,
              look: view().look,
              images: view().images,
              locale,
            });
            // one store for what stands under the title too: the preview and the editor draw its markup
            const head = createNoteHead({
              notebookId: props.ctx.notebook.id,
              data: () => openedHead() ?? view().head,
              locale,
              timeZone: props.ctx.dateConfig.timeZone ?? "UTC",
              now: view().now,
              me: view().editor.userId,
              live: true,
              writes: () => mode() === "edit" && view().editor.canWrite,
            });
            const lookHead = () => (
              <NoteLookHead
                store={look}
                canEdit={props.mode === "edit" && props.canEdit}
                unavailable={failed()}
                me={view().editor.userId}
              />
            );
            return (
              <Pane.Split>
                <Pane label={view().editor.noteTitle || t().untitled}>
                  {/* The note takes the whole height of its pane; the editor keeps its own scroller. */}
                  <Canvas label={t().editorSurface} height="fill">
                    <div
                      ref={surface}
                      class="notebook-document-surface nb-note flex flex-1 min-w-0 min-h-0 flex-col"
                      data-comments=""
                      data-template={view().template ? "" : undefined}
                      data-detail-open={detailsOpen() ? "" : undefined}
                      data-comment-cards={view().editor.initialAnnotations?.items.some((item) => item.state === "open") ? "" : undefined}
                    >
                      <Show when={view().template}>
                        {(template) => (
                          <TemplateStrip
                            notebookId={props.ctx.notebook.id}
                            template={sidebar.pageTemplates().find((known) => known.id === template().id) ?? template()}
                            onDeleted={() => swapPage(`/app/notebooks/${props.ctx.notebook.id}`)}
                          >
                            <PlaceholderButton author={view().editor.displayName} />
                          </TemplateStrip>
                        )}
                      </Show>
                      <Show when={!isServer && Editor()}>
                        {(Loaded) => {
                          const Loaded_ = Loaded();
                          const editing = createMemo(() => editorProps(view()));
                          return (
                            <Loaded_
                              {...editing()}
                              noteHead={(noteId) => (head.noteId() === noteId ? head.html() : null)}
                              lookHead={lookHead}
                              pagePill={(comments) => <NotePagePill {...page(view(), head)} look={look.look} comments={comments} />}
                            />
                          );
                        }}
                      </Show>
                      <NotePreview
                        noteId={view().editor.noteId}
                        view={view().early}
                        blocks={view().editor.early?.blocks?.blocks}
                        mode={view().editor.initialRichMode}
                        readOnly={!!view().editor.readOnly}
                        noteHead={head.html()}
                        historyIncomplete={view().editor.historyIncomplete}
                        head={lookHead()}
                        onRetry={failed() ? () => void loadEditor() : undefined}
                        // A release replaces the page's code files, so the same import then fails for good: from the
                        // second failure on, only a fresh page can bring the editor.
                        onReload={failures() > 1 ? () => window.location.reload() : undefined}
                        retrying={loading()}
                      />
                      <Show when={props.mode === "read" || !Editor()}>
                        <NotePillRow {...page(view(), head)} look={look.look} />
                      </Show>
                      <HeadPanels
                        head={head}
                        surface={() => surface}
                        currentUserId={view().editor.userId}
                        dateConfig={props.ctx.dateConfig}
                        canWrite={view().editor.canWrite}
                      />
                      <HeadStrokes
                        head={head}
                        surface={() => surface}
                        scroller={() => surface?.querySelector<HTMLElement>(".k2b-scroll-area") ?? undefined}
                        current={head.headingOf(heading())}
                        onOpen={head.openHeading}
                      />
                    </div>
                  </Canvas>
                </Pane>
                <Show when={view().details}>
                  {(details) => (
                    <NoteDetails {...details()} template={!!view().template} contentMd={view().text} attachments={head.files.shown()} />
                  )}
                </Show>
              </Pane.Split>
            );
          }}
        </Show>
      </Workspace>
    </>
  );
}
