import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { useLocale } from "@k2b/ui";
import { Canvas, Empty, Illustration, Pane, Workspace } from "@k2b/ui/v2";
import { batch, type Component, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import type { NoteLook } from "../../../lib/note-appearance";
import { notebookWorkspaceMessages } from "../messages";
import { DETAIL_PANEL_STATE_EVENT, NOTE_SOFT_NAVIGATED_EVENT } from "./detail/events";
import NoteDetails, { type NoteDetailsProps } from "./detail/NoteDetails";
import { afterEarlyPress } from "./editor/early-input";
import { loadNoteEditor } from "./editor/load-editor";
import type { NoteEditorProps } from "./editor/NoteEditor";
import NotePreview from "./editor/NotePreview";
import type { EarlyView } from "./editor/note-preview";
import NoteLookHead from "./look/NoteLook";
import { createNoteLook, type LookImage } from "./look/note-look";
import NotePillRow, { NotePagePill, type NotePageProps } from "./NotePageControls";
import NotebookSidebarBody from "./sidebar/NotebookSidebarBody";
import { useNotebookSidebar } from "./sidebar/notebook-sidebar-state";
import type { NotebookContext } from "./sidebar/types";
import { type LastChange, titleMetaHtml } from "./title-meta";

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
  /** The note's Markdown, once in the page however many parts of it read it. */
  text: string | null;
  /** What the editor opens with. */
  editor: Omit<NoteEditorProps, "initialContent" | "initialDetail" | "initialAnnotations"> & {
    initialDetail: Omit<InitialDetail, "contentMd">;
    /** The comments' text is left out where it is the note's. */
    initialAnnotations: (Omit<InitialAnnotations, "text"> & { text?: string }) | null;
  };
  /** The note's first view as the server drew it; it stands until the editor has loaded in the browser. */
  early: EarlyView;
  /** The note's symbol and cover, and the images of the note a cover can be chosen from. */
  look: NoteLook;
  images: LookImage[];
  /** The note's details; absent where the page shows none. */
  details: Omit<NoteDetailsProps, "contentMd"> | null;
};

const editorProps = ({ text, editor }: NoteView): NoteEditorProps => ({
  ...editor,
  initialContent: text,
  initialDetail: { ...editor.initialDetail, contentMd: text },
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
  // The details follow each save; the line under the title says what they say.
  const [lastChange, setLastChange] = createSignal<{ noteId: string; change: LastChange }>();
  const liveChange = (noteId: string) => {
    const known = lastChange();
    return known?.noteId === noteId ? known.change : undefined;
  };

  // The editor loads after the first picture: the server and the first browser render both show the preview.
  const [Editor, setEditor] = createSignal<Component<NoteEditorProps>>();
  const timeZone = () => props.ctx.dateConfig.timeZone ?? "UTC";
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
    const onNote = () => surface?.style.removeProperty("--nb-retry-space");
    window.addEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    window.addEventListener(NOTE_SOFT_NAVIGATED_EVENT, onNote);
    onCleanup(() => {
      window.removeEventListener(DETAIL_PANEL_STATE_EVENT, onState);
      window.removeEventListener(NOTE_SOFT_NAVIGATED_EVENT, onNote);
    });
  });

  const offersFirstNote = () => sidebar.canWrite && !sidebar.tree.total();

  const page = (view: NoteView): NotePageProps => ({
    notebookId: props.ctx.notebook.id,
    noteId: note,
    mode: mode(),
    canEdit: props.canEdit && !failed(),
    canWrite: view.editor.canWrite,
    me: view.editor.userId,
    hasDetails: !!view.details,
    initialDetailsOpen: view.details?.initiallyOpen ?? false,
    fullWidth: props.ctx.fullWidth,
    initialRich: view.editor.initialRichMode !== "source",
    favorite: () => sidebar.favorites.isFavorite({ id: note() }),
    toggleFavorite: () => void sidebar.favorites.toggleFavorite({ id: note() }),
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
                      data-full-width={props.ctx.fullWidth ? "" : undefined}
                      data-comments=""
                      data-detail-open={detailsOpen() ? "" : undefined}
                    >
                      <Show when={!isServer && Editor()}>
                        {(Loaded) => {
                          const Loaded_ = Loaded();
                          const editing = createMemo(() => editorProps(view()));
                          return (
                            <Loaded_
                              {...editing()}
                              timeZone={timeZone()}
                              liveChange={liveChange}
                              lookHead={lookHead}
                              pagePill={(comments) => <NotePagePill {...page(view())} look={look.look} comments={comments} />}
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
                        titleMeta={titleMetaHtml(liveChange(view().editor.noteId), {
                          now: view().editor.now ?? new Date().toISOString(),
                          timeZone: timeZone(),
                          locale: locale(),
                        })}
                        historyIncomplete={view().editor.historyIncomplete}
                        head={lookHead()}
                        onRetry={failed() ? () => void loadEditor() : undefined}
                        // A release replaces the page's code files, so the same import then fails for good: from the
                        // second failure on, only a fresh page can bring the editor.
                        onReload={failures() > 1 ? () => window.location.reload() : undefined}
                        retrying={loading()}
                      />
                      <Show when={props.mode === "read" || !Editor()}>
                        <NotePillRow {...page(view())} look={look.look} />
                      </Show>
                    </div>
                  </Canvas>
                </Pane>
                <Show when={view().details}>
                  {(details) => (
                    <NoteDetails
                      {...details()}
                      contentMd={view().text}
                      onLastChange={(noteId, change) => setLastChange({ noteId, change })}
                    />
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
