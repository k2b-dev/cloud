import { history, redo, undo } from "@codemirror/commands";
import { forceParsing } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createEditor } from "@k2b/editor";
import {
  basicExtensions,
  fadeScrollMarginsExtension,
  listCommandsExtension,
  listsExtension,
  markdownExtension,
  noteScroller,
} from "@k2b/editor/markdown";
import { AppWorkspace, LocaleProvider, ScrollArea } from "@k2b/ui";
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import { notebooksYjs } from "../../../../lib/yjs";
import { notebookListOptions } from "../../../lib/editor/notebook-options";
import { notebookWorkspaceMessages } from "../../messages";
import type { SyncStateEventDetail } from "../detail/events";
import { NotePagePill } from "../NotePageControls";
import { createNotePeople } from "../NotePeople";
import { createNoteActions } from "../note-actions";
import EditorToolbar, { formattingKeymap, pillScrollPadding } from "./EditorToolbar";
import { caretFormat, sameCaretFormat } from "./editor-actions";
import { createSyncEnded, SyncEndedBar } from "./sync-ended";

const locale = new URLSearchParams(window.location.search).get("locale") ?? "en";

function Harness() {
  let host!: HTMLDivElement;
  let scrollPort: HTMLDivElement | undefined;
  const [view, setView] = createSignal<EditorView>();
  const editorState = createEditor();
  createEffect(() => {
    const current = view();
    if (current) editorState.attach(current);
  });
  const [toolbarMounted, setToolbarMounted] = createSignal(true);
  // A device copy the pill offers to keep or discard, as after a reload with pending text.
  const [deviceCopy, setDeviceCopy] = createSignal(false);
  const [connected, setConnected] = createSignal(true);
  const [unsent, setUnsent] = createSignal(false);
  const [syncState, setSyncState] = createSignal<SyncStateEventDetail>({ connected: true, lastSavedAt: null });
  const [reconnects, setReconnects] = createSignal(0);
  const dateConfig = { locale, timeZone: "UTC" };
  let pending = false;
  const sync = createSyncEnded({
    messages: () => notebookWorkspaceMessages.resolve([locale]).t,
    hasUnsentChanges: () => pending,
    resume: () => {},
    focusEditor: () => view()?.focus(),
  });
  // Match NoteEditor: formats follow document and selection transactions, suppressing equal values.
  const [format, setFormat] = createSignal(caretFormat(EditorState.create()), { equals: sameCaretFormat });

  onMount(() => {
    const editor = new EditorView({
      parent: host,
      state: EditorState.create({
        extensions: [
          basicExtensions(),
          history(),
          formattingKeymap({ notebookId: "Book01" }),
          markdownExtension(),
          listCommandsExtension(notebookListOptions),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet) setFormat(caretFormat(update.state));
          }),
          listsExtension(notebookListOptions),
          noteScroller,
          fadeScrollMarginsExtension(() => scrollPort),
        ],
      }),
    });
    setView(editor);
    onCleanup(() => editor.destroy());

    const harness = {
      loadDocument(markdown: string) {
        editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: markdown }, selection: { anchor: 0 } });
        forceParsing(editor, markdown.length, 5000);
      },
      placeCaret(text: string, offset: number) {
        const from = editor.state.doc.toString().indexOf(text);
        if (from < 0 || offset < 0 || offset > text.length) throw new Error(`Invalid caret target: ${text}, offset ${offset}`);
        editor.dispatch({ selection: { anchor: from + offset }, scrollIntoView: true });
        editor.focus();
      },
      select(text: string) {
        const from = editor.state.doc.toString().indexOf(text);
        if (from < 0) throw new Error(`Invalid selection target: ${text}`);
        editor.dispatch({ selection: { anchor: from, head: from + text.length }, scrollIntoView: true });
        editor.focus();
      },
      read() {
        return {
          doc: editor.state.doc.toString(),
          anchor: editor.state.selection.main.anchor,
          head: editor.state.selection.main.head,
          hasFocus: editor.hasFocus,
        };
      },
      caretRect(): { top: number; bottom: number } | null {
        const rect = editor.coordsAtPos(editor.state.selection.main.head);
        return rect ? { top: rect.top, bottom: rect.bottom } : null;
      },
      blur() {
        editor.contentDOM.blur();
      },
      endSync(code: string, unsent: boolean, recovery = false) {
        const known = Object.values(notebooksYjs.errorCode).find((value) => value === code);
        if (!known) throw new Error(`Unknown sync error: ${code}`);
        pending = unsent;
        setDeviceCopy(recovery);
        sync.end({ code: known, message: code });
      },
      resumeSync() {
        sync.ready();
      },
      sending(next: { unsent: boolean; connected?: boolean; lastSavedAt?: string }) {
        setUnsent(next.unsent);
        setConnected(next.connected ?? true);
        setSyncState({ connected: next.connected ?? true, lastSavedAt: next.lastSavedAt ?? null });
      },
      reconnects: () => reconnects(),
      async remountToolbar() {
        setToolbarMounted(false);
        // Let the test open the keyboard while no toolbar is listening.
        await Promise.resolve();
        setToolbarMounted(true);
      },
      async settle() {
        await document.fonts.ready;
        // Allow CodeMirror measurements and Solid's DOM updates to finish; never refocus after a toolbar press.
        for (let frame = 0; frame < 5; frame++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      },
    };
    window.toolbarHarness = harness;
  });

  // `?shell=1` places the frame in a full note page: the workspace with its notebook sidebar and the main column.
  const shell = new URLSearchParams(window.location.search).get("shell") === "1";
  // `?page=1` hands the pill its page half, as the note page does: the views, the people here and the note's menu.
  const pageHalf = new URLSearchParams(window.location.search).get("page") === "1";
  const people = createNotePeople({ me: "me", noteId: () => "Note01" });
  const [favorite, setFavorite] = createSignal(false);
  const actions = createNoteActions({
    notebookId: "Book01",
    note: { noteId: "Note01", noteTitle: "Cold chain", contentMd: "", lockedAt: null, historyIncomplete: false },
    mode: () => "edit",
    canWrite: true,
    favorite,
    toggleFavorite: () => setFavorite((marked) => !marked),
    deleteNote: () => undefined,
  });
  const pagePill = () =>
    pageHalf ? (
      <NotePagePill
        notebookId="Book01"
        noteId={() => "Note01"}
        mode="edit"
        canEdit
        people={people}
        dateConfig={dateConfig}
        actions={actions}
        initialRich
        comments={{ open: 2, onOpen: () => {} }}
        look={() => ({ icon: "emoji:📦", cover: { kind: "image", value: "Att001" } })}
      />
    ) : undefined;
  const frame = () => (
    // The same surface and frame as the note page (NoteWorkspace, NoteEditor): the pill floats over the note's bottom edge.
    <div data-comments="" class="notebook-document-surface nb-note flex flex-1 min-w-0 min-h-0 flex-col">
      <div class="notebook-editor-frame relative flex flex-1 min-h-0 min-w-0 flex-col" data-notebook-pills="">
        <ScrollArea ref={scrollPort} style={{ "scroll-padding-block": pillScrollPadding }} class="flex-1 min-h-0" data-editor-scroller>
          <div ref={host} />
        </ScrollArea>
        <Show when={toolbarMounted()}>
          <Show
            when={sync.ended()}
            fallback={
              <EditorToolbar
                connected={connected()}
                unsent={unsent()}
                sync={{ state: syncState(), dateConfig, onReconnect: () => setReconnects((count) => count + 1) }}
                editor={editorState}
                notebookId="Book01"
                noteId="Note01"
                format={format()}
                // as on the note page, which always offers the comments: the page pill stands at the end
                comments={{ open: 2, onOpen: () => {} }}
                page={pagePill()}
                onUndo={() => {
                  const editor = view();
                  if (editor) undo(editor);
                }}
                insert={{ notebookId: "Book01", notebookName: "Budget", locale, openTablePicker: () => {} }}
                onRedo={() => {
                  const editor = view();
                  if (editor) redo(editor);
                }}
              />
            }
          >
            {(ended) => (
              <SyncEndedBar
                ended={ended()}
                sync={sync}
                markdown={() => view()?.state.doc.toString() ?? ""}
                noteHref={() => "/app/notebooks/Book01/Note01"}
                lastSavedAt={syncState().lastSavedAt}
                dateConfig={dateConfig}
                page={pagePill()}
                recovery={deviceCopy() ? { kept: false, canKeep: true, keep: () => undefined, discard: () => undefined } : undefined}
              />
            )}
          </Show>
        </Show>
      </div>
    </div>
  );

  return (
    <Show when={shell} fallback={frame()}>
      <AppWorkspace mobileSurface="flush" class="h-full" resizable={false}>
        <AppWorkspace.Sidebar id="notebook-navigation" defaultSize={256} label="Notizbuch">
          <nav data-notebook-tree>Überblick · Wareneingang · Kühlkette Sommer 2026</nav>
        </AppWorkspace.Sidebar>
        <AppWorkspace.Content>
          <AppWorkspace.Main scroll={false}>{frame()}</AppWorkspace.Main>
        </AppWorkspace.Content>
      </AppWorkspace>
    </Show>
  );
}

export type ToolbarHarness = {
  loadDocument: (markdown: string) => void;
  placeCaret: (text: string, offset: number) => void;
  select: (text: string) => void;
  read: () => { doc: string; anchor: number; head: number; hasFocus: boolean };
  caretRect: () => { top: number; bottom: number } | null;
  blur: () => void;
  endSync: (code: string, unsent: boolean, recovery?: boolean) => void;
  resumeSync: () => void;
  /** Edits on their way (and the connection), as the editor reports them to the pill. */
  sending: (next: { unsent: boolean; connected?: boolean; lastSavedAt?: string }) => void;
  /** How often the bar's "Reconnect" was pressed. */
  reconnects: () => number;
  remountToolbar: () => Promise<void>;
  settle: () => Promise<void>;
};

declare global {
  interface Window {
    toolbarHarness: ToolbarHarness;
    keyboard: {
      set: (values: { offsetTop?: number; height?: number; scale?: number }) => void;
      show: (top: number, height: number) => void;
      hide: () => void;
    };
  }
}

render(
  () => (
    <LocaleProvider locale={locale}>
      <Harness />
    </LocaleProvider>
  ),
  document.getElementById("root")!,
);
