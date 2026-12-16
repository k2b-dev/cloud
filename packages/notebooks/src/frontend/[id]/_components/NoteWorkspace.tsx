import { WorkspaceNavigationProvider } from "@k2b/cloud/ssr/islands";
import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Bar, Canvas, Empty, Pane, Text, Workspace } from "@k2b/ui/v2";
import { batch, type Component, createSignal, onCleanup, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import type { AnnotationProjection } from "../../../lib/annotation-contracts";
import type { NoteLook } from "../../../lib/note-appearance";
import { notebookWorkspaceMessages } from "../messages";
import { DETAIL_PANEL_STATE_EVENT, NOTE_SOFT_NAVIGATED_EVENT } from "./detail/events";
import NoteDetails, { type NoteDetailsProps } from "./detail/NoteDetails";
import { loadNoteEditor } from "./editor/load-editor";
import type { NoteEditorProps } from "./editor/NoteEditor";
import NotePreview from "./editor/NotePreview";
import NoteLookHead from "./look/NoteLook";
import { createNoteLook, type LookImage } from "./look/note-look";
import NotePillRow, { NotePagePill, type NotePageProps, NotePageSheet } from "./NotePageControls";
import NoteViewMenu from "./NoteViewMenu";
import NotebookSidebarBody from "./sidebar/NotebookSidebarBody";
import { useNotebookSidebar } from "./sidebar/notebook-sidebar-state";
import type { NotebookContext } from "./sidebar/types";

export type NoteWorkspaceProps = {
  ctx: NotebookContext;
  /** Write ("edit") or Read-only ("read"). */
  mode: "edit" | "read";
  /** Edit is offered only to writers of a note that is not locked. */
  canEdit: boolean;
  /** The open note, or none (an empty notebook, or no note chosen yet). */
  note: NoteView | null;
  /** What stands in the note's place without one. */
  emptyText: string;
};

export type NoteView = {
  /** What the editor opens with; the server shows `preview` until the editor has loaded in the browser. */
  editor: NoteEditorProps;
  preview: { text: string; mode: "rich" | "source"; historyIncomplete: boolean; annotations: AnnotationProjection | null; me: string };
  /** The note's symbol and cover, and the images of the note a cover can be chosen from. */
  look: NoteLook;
  images: LookImage[];
  /** The note's details; absent where the page shows none. */
  details: NoteDetailsProps | null;
};

/**
 * A note on v2 (ported from cloud-dev/notebooks-editor-pill v1): the notebook's sidebar, a persistent note head,
 * one tool pill over the note's bottom edge with the writing tools, the views, the people here, the Details toggle
 * and the note's menu, and the details beside it. The
 * editor itself (@k2b/editor with its slash and bubble menus, comments and sync bars) keeps its behaviour; it loads in
 * the browser after the first picture, which the server draws as the note's preview and the pill's page half.
 */
export default function NoteWorkspace(props: NoteWorkspaceProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const sidebar = useNotebookSidebar({ ctx: props.ctx, editorToolbar: props.mode === "edit" });
  // The editor opens other notes of the notebook in place; the sidebar follows it, and so does the pill's views.
  const note = () => sidebar.currentNoteId() ?? props.note?.editor.noteId ?? "";
  const [detailsOpen, setDetailsOpen] = createSignal(props.note?.details?.initiallyOpen ?? false);

  // The editor loads after the first picture: the server and the first browser render both show the preview.
  const [Editor, setEditor] = createSignal<Component<NoteEditorProps>>();
  const [failed, setFailed] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const mode = () => (failed() ? "read" : props.mode);
  let surface: HTMLDivElement | undefined;
  const loadEditor = async () => {
    if (loading()) return;
    setLoading(true);
    try {
      const loaded = await loadNoteEditor();
      // Keep the first line in place even when the message wrapped on a narrow phone.
      const notice = surface?.querySelector<HTMLElement>(".nb-editor-error");
      if (notice) surface?.style.setProperty("--nb-retry-space", `${notice.offsetHeight}px`);
      batch(() => {
        setEditor(() => loaded);
        setFailed(false);
      });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  onMount(() => {
    if (props.note) void loadEditor();
    const onState = (event: Event) => setDetailsOpen((event as CustomEvent<{ isOpen: boolean }>).detail.isOpen);
    window.addEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    onCleanup(() => {
      window.removeEventListener(DETAIL_PANEL_STATE_EVENT, onState);
    });
  });

  const page = (view: NoteView): NotePageProps => ({
    notebookId: props.ctx.notebook.id,
    noteId: note,
    mode: props.mode,
    canEdit: props.canEdit,
    me: view.preview.me,
    hasDetails: !!view.details,
    initialDetailsOpen: view.details?.initiallyOpen ?? false,
    fullWidth: props.ctx.fullWidth,
    initialRich: view.editor.initialRichMode !== "source",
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
              <Empty icon="file-text" text={props.emptyText} />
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
              <NoteLookHead store={look} canEdit={props.mode === "edit" && props.canEdit} unavailable={failed()} me={view().preview.me} />
            );
            const [detail, setDetail] = createSignal(view().editor.initialDetail);
            onMount(() => {
              const onNote = (event: Event) => {
                setDetail((event as CustomEvent<NoteEditorProps["initialDetail"]>).detail);
                surface?.style.removeProperty("--nb-retry-space");
              };
              window.addEventListener(NOTE_SOFT_NAVIGATED_EVENT, onNote);
              onCleanup(() => window.removeEventListener(NOTE_SOFT_NAVIGATED_EVENT, onNote));
            });
            const current = () => {
              const entry = sidebar.tree.findNote(detail().noteId);
              return entry && entry.updatedAt >= detail().updatedAt ? entry : undefined;
            };
            const title = () => sidebar.titleOf(current() ?? { id: detail().noteId, title: detail().noteTitle }) || t().untitled;
            const changed = () => dates.formatDateTime(current()?.updatedAt ?? detail().updatedAt, props.ctx.dateConfig);
            return (
              <Pane.Split>
                <Pane
                  label={title()}
                  head={
                    <Bar
                      // RecordHead hides its metadata on the phone. Keep both lines available at every width.
                      start={
                        <Text title={title()}>
                          <Text weight="strong">{title()}</Text>
                          <br />
                          <Text type="meta" muted>
                            {t().updatedSort} {changed()}
                          </Text>
                        </Text>
                      }
                      end={
                        <NoteViewMenu
                          mode={mode()}
                          fullWidth={props.ctx.fullWidth}
                          initialRich={view().editor.initialRichMode !== "source"}
                          host={() => surface}
                        />
                      }
                    />
                  }
                >
                  {/* The note takes the whole height of its pane; the editor keeps its own scroller. */}
                  <Canvas label={t().editorSurface} height="fill">
                    <div
                      ref={surface}
                      class="notebook-document-surface nb-note flex flex-1 min-w-0 min-h-0 flex-col"
                      data-full-width={props.ctx.fullWidth ? "" : undefined}
                      data-comments=""
                      data-detail-open={detailsOpen() ? "" : undefined}
                    >
                      {/* The editor removes the server's preview when it mounts, keeping the reader's scroll position. In
                        Write it draws the whole pill; until then, and in Read, the workspace draws it. */}
                      <Show when={!isServer && Editor()}>
                        {(Loaded) => {
                          const Loaded_ = Loaded();
                          return (
                            <Loaded_
                              {...view().editor}
                              lookHead={lookHead}
                              pagePill={() => <NotePagePill {...page(view())} look={look.look} />}
                              pageSheet={(comments, writing) => (
                                <NotePageSheet {...page(view())} look={look.look} comments={comments} writing={writing} />
                              )}
                            />
                          );
                        }}
                      </Show>
                      <NotePreview
                        text={view().preview.text}
                        annotations={view().preview.annotations}
                        me={view().preview.me}
                        mode={view().preview.mode}
                        historyIncomplete={view().preview.historyIncomplete}
                        head={lookHead()}
                        onRetry={failed() ? loadEditor : undefined}
                        retrying={loading()}
                      />
                      <Show when={props.mode === "read" || !Editor()}>
                        <NotePillRow {...page(view())} mode={mode()} look={look.look} toolsUnavailable={failed()} />
                      </Show>
                    </div>
                  </Canvas>
                </Pane>
                <Show when={view().details}>{(details) => <NoteDetails {...details()} />}</Show>
              </Pane.Split>
            );
          }}
        </Show>
      </Workspace>
    </>
  );
}
