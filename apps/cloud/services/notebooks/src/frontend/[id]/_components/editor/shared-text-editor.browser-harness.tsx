import { caretIntoTableCell, createEditor, tableCellCompletions } from "@k2b/editor";
import { noteLinkPreview } from "../../../lib/editor/note-link-autocomplete";
import { sectionFolding } from "../../../lib/editor/section-folding";
import { tagBody, taggedCells } from "../../../lib/editor/tag-inline";
/**
 * The Notebook editor composition from NoteEditor.tsx around the shared
 * @k2b/ui TextEditor, with an in-page server and a second person instead of
 * the WebSocket provider. Keep the extension list in step with NoteEditor.
 */

import { isolateHistory } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { createSharedTextActionHistory } from "@k2b/cloud/browser/shared-text";
import { isolateYjsHistory, remoteCursors } from "@k2b/editor/collab";
import {
  createNotebookTablePresentation,
  extractNotebookDirectiveRanges,
  listCommandsExtension,
  localChartPreviews,
  markdownEditorFocused,
  notebookSourceFormulasExtension,
  placeMarkdownCaret,
  refreshMarkdownDecorationsEffect,
} from "@k2b/editor/markdown";
import { encoding } from "@k2b/stdlib";
import { AppWorkspace, Button, installAppWorkspaceController, LocaleProvider, NoticeCard, ScrollArea } from "@k2b/ui";
import { type MenuAction, TextEditor, type TextEditorControls } from "@k2b/ui/text-editor";
import * as T from "@k2b/ui/text-editor/model";
import { createSignal, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import { yCollab } from "y-codemirror.next";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { blocksField } from "../../../../../../../../../packages/editor/src/markdown/_lib/drawn-blocks";
import { notebookChartOptions } from "../../../../lib/chart-options";
import type { NoteTableActionRequest } from "../../../../lib/table-actions";
import { notebookTableOptions } from "../../../../lib/table-options";
import { editor } from "../../../lib/editor";
import { notebookListOptions, notebookMermaidOptions, notebookUrlOptions } from "../../../lib/editor/notebook-options";
import { createQueryBlockPreviews } from "../../../lib/editor/query-blocks";
import { cellFormattingKeys, outsideTable, tableCellPresence, tableCellSearch } from "../../../lib/editor/shared-editor";
import { notebookWorkspaceMessages } from "../../messages";
import { drawnBesideNew } from "./drawn-beside-new.browser-harness";
import EditorToolbar, { formattingKeymap } from "./EditorToolbar";
import { caretFormat, insertTable, sameCaretFormat, startTagAtEnd } from "./editor-actions";
import {
  countEditorWork,
  type EditorWork,
  mountBareEditor,
  steadyClock,
  timeKeys,
  timeUntil,
  watchTasks,
} from "./editor-work.browser-harness";
import { keepReadingPosition } from "./reading-position";
import { slashCommandsExtension } from "./slash-commands";
import { createNotebookTableStructure, NOTE_EDITOR_MAX_LENGTH, type UnknownTableAction } from "./table-structure";

type ServerMode = "apply" | "reject" | "unknown" | "accepted-failure";

const params = new URLSearchParams(window.location.search);
const locale = params.get("locale") ?? "en";
const t = notebookWorkspaceMessages.resolve([locale]).t;
const initial =
  window.noteText ??
  params.get("doc") ??
  [
    "# Budget",
    "",
    "@costs",
    "| Item | Hours | Cost |",
    "| --- | ---: | ---: |",
    "| Design | 2 | =Hours*50 |",
    "| Build | 3 | =Hours*50 |",
    "",
    "After the table.",
  ].join("\n");

// Local editor, the server's replica and a second person, connected like the live stream.
const doc = new Y.Doc();
const ytext = doc.getText("codemirror");
ytext.insert(0, initial);
const server = new Y.Doc();
Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
const peer = new Y.Doc();
Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
const undoManager = new Y.UndoManager(ytext);
const awareness = new Awareness(doc);
awareness.setLocalStateField("user", { userId: "u1", name: "Lena", color: "#2563eb" });
const peerAwareness = new Awareness(peer);
peerAwareness.setLocalStateField("user", { userId: "u2", name: "Paul", color: "#0a7f5a" });
peerAwareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) =>
  applyAwarenessUpdate(awareness, encodeAwarenessUpdate(peerAwareness, [...added, ...updated, ...removed]), "remote"),
);

const [structureRevision, setStructureRevision] = createSignal(0);
const bump = () => setStructureRevision((value) => value + 1);
const actions = createSharedTextActionHistory(doc, undoManager, bump);
let online = true;
let mode: ServerMode = "apply";
let posts = 0;
const uploads: string[] = [];
const serverSession = crypto.randomUUID();

doc.on("update", (update: Uint8Array, origin: unknown) => {
  if (origin === "remote" || actions.isRemoteOrigin(origin)) return;
  Y.applyUpdate(server, update, "remote");
  Y.applyUpdate(peer, update, "remote");
});
peer.on("update", (update: Uint8Array, origin: unknown) => {
  if (origin === "remote") return;
  Y.applyUpdate(server, update, "remote");
  actions.apply(update);
});

const respond = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
/** The server's half of POST table-action: plan against anchors, publish to the stream, then answer. */
const post = async (request: NoteTableActionRequest) => {
  posts++;
  await new Promise((resolve) => setTimeout(resolve, 20));
  if (mode === "reject")
    return respond(409, { message: "The table changed. Check it and try again.", code: "table_target_rejected", accepted: false });
  if (mode === "unknown") return respond(500, { message: null, code: "table_action_outcome_unknown", accepted: null });
  const response = await fetch("/fixture-table-action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ session: serverSession, state: encoding.toBase64(Y.encodeStateAsUpdate(server)), request }),
  });
  const result: unknown = await response.json();
  if (!response.ok) return respond(response.status, result);
  if (
    !result ||
    typeof result !== "object" ||
    !("update" in result) ||
    typeof result.update !== "string" ||
    !("cursor" in result) ||
    typeof result.cursor !== "string" ||
    !("retained" in result) ||
    typeof result.retained !== "boolean"
  )
    throw new Error("Invalid fixture receipt");
  const update = encoding.fromBase64(result.update);
  Y.applyUpdate(server, update, "remote");
  Y.applyUpdate(peer, update, "remote");
  actions.apply(update, request.actionId, result.cursor, result.retained);
  if (mode === "accepted-failure")
    return respond(500, { message: "Saved later.", code: "table_action_persist_failed", accepted: true, cursor: "2", receipt: null });
  return respond(200, { changed: true, cursor: result.cursor, receipt: null, focus: "focus" in result ? result.focus : null });
};

/** The second person's own table actions, planned by the same server. */
const peerStructure = createNotebookTableStructure({
  ytext: peer.getText("codemirror"),
  provider: {
    canStructure: () => true,
    restoreRevision: () => "1",
    beginAction: () => ({ applied: Promise.resolve(), cancel() {} }),
    setInverseHandler() {},
  },
  post,
  notify: (message) => {
    throw new Error(message);
  },
  fallback: () => "The second person's table action failed",
  onUnknown() {},
});

function Harness() {
  const [view, setView] = createSignal<EditorView>();
  const [controls, setControls] = createSignal<TextEditorControls>();
  const [rich, setRich] = createSignal(true);
  let scrollPort: HTMLDivElement | undefined;
  const changeRichMode = (next: boolean) => {
    const current = view();
    const restore = current && scrollPort ? keepReadingPosition(current, scrollPort, { selection: true }) : null;
    setRich(next);
    if (restore) queueMicrotask(() => current?.dom.isConnected && restore());
  };
  const [readOnly, setReadOnly] = createSignal(false);
  const [unknown, setUnknown] = createSignal<UnknownTableAction | null>(null);
  const [format, setFormat] = createSignal(caretFormat(EditorState.create()), { equals: sameCaretFormat });
  const decorateNotice = tagBody("Book01", () => locale);
  const presentation = createNotebookTablePresentation({ ...notebookTableOptions("Book01"), locale: () => locale });

  const structure = createNotebookTableStructure({
    ytext,
    provider: {
      canStructure: () => online && !actions.hasPending(),
      restoreRevision: () => "1",
      beginAction: (id) => actions.begin(id),
      setInverseHandler: (handler) => actions.setInverseHandler(handler),
    },
    track: structureRevision,
    post,
    notify: (message) => controls()?.notify(message),
    fallback: () => t.tableActionFailed,
    onUnknown: (action) => setUnknown(action),
  });

  // Charts draw from the note's own tables here, the other blocks from what the test brings by their source; the
  // application loads the same previews from its server.
  const blockPreviews = createQueryBlockPreviews({
    notebookId: "Book01",
    noteId: "Note01",
    readOnly: false,
    initialMarkdown: initial,
    view,
    enabled: rich,
    locale: () => locale,
    load: async (markdown) => {
      if (window.notePreviewsWait) await new Promise(() => {});
      const text = markdown ?? ytext.toString();
      const result = localChartPreviews(text, locale, notebookChartOptions, (diagnostic) => diagnostic.code);
      for (const { from, to, line } of extractNotebookDirectiveRanges(text)) {
        const html = window.noteDrawings?.[text.slice(from, to)];
        if (html !== undefined) result.blocks.push({ line, html });
      }
      return result;
    },
  });

  // Same order and modes as NoteEditor.tsx.
  let openTablePicker = () => {};
  const extensions = createEditor();
  extensions.use(blockPreviews.listener);
  extensions.use(cellFormattingKeys(controls));
  extensions.use(tableCellSearch);
  extensions.use(() => yCollab(ytext, null, { undoManager }));
  extensions.use(() => isolateYjsHistory(undoManager));
  extensions.use(() => remoteCursors(ytext, awareness));
  extensions.use(tableCellPresence(ytext, awareness));
  extensions.use(editor.basicExtensions());
  extensions.use(
    slashCommandsExtension({ notebookId: "Book01", notebookName: "Budget", locale, openTablePicker: () => openTablePicker() }),
  );
  extensions.use(() => formattingKeymap({ notebookId: "Book01" }));
  extensions.use(editor.markdownExtension());
  extensions.use(editor.searchTheme());
  extensions.use(() =>
    readOnly()
      ? []
      : [
          listCommandsExtension(notebookListOptions),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet) setFormat(caretFormat(update.state));
          }),
        ],
  );
  extensions.use(() => {
    const dark = document.documentElement.classList.contains("dark");
    if (rich()) return dark ? editor.customDarkInit() : editor.customLightInit();
    return dark ? editor.rawDarkInit() : editor.rawLightInit();
  });
  extensions.use(editor.noteScroller);
  extensions.use(() => (rich() ? [] : [lineNumbers(), notebookSourceFormulasExtension({ locale: () => locale })]));
  extensions.use(() =>
    rich()
      ? [
          presentation.extension,
          caretIntoTableCell,
          tableCellCompletions,
          editor.imageExtension(notebookUrlOptions("Book01")),
          editor.listsExtension(notebookListOptions),
          editor.infoBlocksExtension(locale, decorateNotice),
          editor.dataBlocksExtension(locale),
          blockPreviews.extension,
          editor.namedBlocksExtension(),
          editor.linksExtension(notebookUrlOptions("Book01")),
          noteLinkPreview("Book01", locale),
          editor.markupExtension(),
          sectionFolding(t),
          editor.markExtension(),
          editor.subSupExtension(),
          editor.ligaturesExtension(notebookListOptions),
          editor.initialMarkdownDecorationRefreshExtension(),
          editor.pointerSelectionMarkdownRefreshExtension(),
          editor.mermaidExtension({ ...notebookMermaidOptions, locale }),
          editor.katexExtension(locale),
          editor.codeFontExtension(),
          editor.tagPillExtension("Book01", locale),
        ]
      : [],
  );

  // NoteEditor uploads clipboard files from the surface; the harness records them instead.
  const onPaste = (event: ClipboardEvent) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (!files.length) return;
    event.preventDefault();
    const current = view();
    if (current) {
      const after = outsideTable(current.state, current.state.selection.main.head);
      if (after !== current.state.selection.main.head) current.dispatch({ selection: { anchor: after } });
    }
    uploads.push(...files.map((file) => file.name));
  };

  onMount(() => {
    window.noteHarness = {
      addTag: () => startTagAtEnd(view()!),
      ready: () => {
        const current = view();
        return !!(
          current?.dom.isConnected &&
          controls() &&
          !current.dom.closest("[hidden]") &&
          current.dom.closest(".k2b-text-editor")?.getAttribute("aria-busy") === "false"
        );
      },
      dispose: () => dispose(),
      text: () => ytext.toString(),
      editorText: () => view()?.state.doc.toString() ?? "",
      setRich: changeRichMode,
      setReadOnly,
      setOnline(value) {
        online = value;
        bump();
      },
      setServer(next) {
        mode = next;
      },
      posts: () => posts,
      countWork: (typing) => countEditorWork(view()!, () => document.querySelector(".notebooks-editor-toolbar"), [ytext], typing),
      blockDrift() {
        const current = view();
        if (!current) throw new Error("Editor not ready");
        // CodeMirror places every line from its height map; each drawn block must sit where the map says.
        const children = [...current.contentDOM.children].filter((child) => !child.classList.contains("cm-gap"));
        // A block that begins behind an indentation shares its line with it.
        const blocks = current.viewportLineBlocks.flatMap((block) => (Array.isArray(block.type) ? block.type : [block]));
        return blocks.flatMap((block, index) => {
          const child = children[index];
          const box = child?.getBoundingClientRect();
          // A relative offset moves only the drawing, not the lines after it.
          const style = child && getComputedStyle(child);
          const offset = style?.position === "relative" ? Number.parseFloat(style.top) || 0 : 0;
          const top = box ? Math.round(box.top - offset - current.documentTop - block.top) : null;
          const height = box ? Math.round(box.height - block.height) : null;
          // A rounding pixel is no drift.
          return top !== null && height !== null && Math.abs(top) <= 1 && Math.abs(height) <= 1
            ? []
            : [{ block: child?.className ?? "missing", top, height }];
        });
      },
      estimates: () =>
        view()!
          .state.facet(EditorView.decorations)
          .flatMap((set) => {
            const heights: number[] = [];
            if (typeof set !== "function")
              for (let cursor = set.iter(); cursor.value; cursor.next()) {
                const { widget } = cursor.value.spec;
                if (widget?.block?.drawing) heights.push(widget.estimatedHeight);
              }
            return heights;
          }),
      mounts: () => editorMounts,
      uploads: () => [...uploads],
      undo: async () => {
        await actions.undo();
      },
      redo: async () => {
        await actions.redo();
      },
      peerType(after, insert) {
        const text = peer.getText("codemirror");
        const at = text.toString().indexOf(after);
        if (at < 0) throw new Error(`Missing peer target: ${after}`);
        text.insert(at + after.length, insert);
      },
      edit(from, to, insert, by) {
        const release = steadyClock();
        try {
          if (by === "me")
            view()!.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.type" });
          else
            peer.transact(() => {
              const text = peer.getText("codemirror");
              text.delete(from, to - from);
              text.insert(from, insert);
            });
        } finally {
          release();
        }
      },
      reset(note) {
        const text = peer.getText("codemirror");
        // In two steps, so that nothing open, marked or folded finds a place in the new text.
        text.delete(0, text.length);
        text.insert(0, note);
        undoManager.clear();
        undoManager.stopCapturing();
      },
      undoStep() {
        undoManager.captureTimeout = Number.POSITIVE_INFINITY;
        undoManager.stopCapturing();
      },
      async readAgain(how) {
        const current = view()!;
        if (how === "click" || !current.state.field(markdownEditorFocused)) {
          current.dispatch({ effects: refreshMarkdownDecorationsEffect.of() });
          return;
        }
        // CodeMirror tells both changes of the focus a moment later.
        const told = () => new Promise<void>((resolve) => setTimeout(resolve, 30));
        current.focus();
        await told();
        current.contentDOM.blur();
        while (current.state.field(markdownEditorFocused)) await told();
      },
      besideNew() {
        // The second editor shares the undo history, and takes its own edits, which are these ones, out of it as it closes.
        const undone = [...undoManager.trackedOrigins];
        const drawn = drawnBesideNew(view()!);
        for (const origin of undone) undoManager.addTrackedOrigin(origin);
        return drawn;
      },
      blocks() {
        const { state } = view()!;
        const { drawn, mark, marked, open } = state.field(blocksField);
        const { from, to } = state.selection.main;
        return {
          drawn: drawn.map(({ source }) => source),
          places: drawn.map(({ from, to }) => [from, to] as const),
          marked: marked?.source ?? null,
          keeps: !!mark,
          open: open.map((source) => state.sliceDoc(source.from, source.to)),
          selected: state.sliceDoc(from, to),
          caret: to,
        };
      },
      blockWrites(from, to, insert) {
        view()!.dispatch({ changes: { from, to, insert }, annotations: isolateHistory.of("full"), userEvent: "input.block" });
      },
      peerReplace(find, insert) {
        const text = peer.getText("codemirror");
        const at = text.toString().indexOf(find);
        if (at < 0) throw new Error(`Missing peer target: ${find}`);
        peer.transact(() => {
          text.delete(at, find.length);
          text.insert(at, insert);
        });
      },
      shared() {
        const cursor: unknown = awareness.getLocalState()?.cursor;
        const head = typeof cursor === "object" && cursor && "head" in cursor ? cursor.head : null;
        const place = head ? Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(head), peer) : null;
        return {
          texts: [ytext, server.getText("codemirror"), peer.getText("codemirror")].map((text) => text.toString()),
          caret: place ? place.index : null,
        };
      },
      copyAll() {
        const current = view()!;
        // A cell of a table copies its own text.
        current.focus();
        current.dispatch({ selection: { anchor: 0, head: current.state.doc.length } });
        const data = new DataTransfer();
        const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data });
        // WebKit leaves it out of an event that a script makes.
        if (event.clipboardData !== data) Object.defineProperty(event, "clipboardData", { value: data });
        current.contentDOM.dispatchEvent(event);
        return data.getData("text/plain");
      },
      async peerTable(action, column) {
        const table = T.findTables(peer.getText("codemirror").toString())[0]!;
        const line = table.lines[0]!;
        await peerStructure.perform(action, {
          tableFrom: table.from,
          rowFrom: line.from,
          columnFrom: line.cells[column]!.from,
          row: 0,
          column,
        });
      },
      peerCursor(inside, color = "#0a7f5a") {
        peerAwareness.setLocalStateField("user", { userId: "u2", name: "Paul", color });
        const text = peer.getText("codemirror");
        const at = text.toString().indexOf(inside);
        if (at < 0) throw new Error(`Missing peer cursor target: ${inside}`);
        const head = Y.createRelativePositionFromTypeIndex(text, at + 1);
        peerAwareness.setLocalStateField("cursor", { anchor: head, head });
      },
      insertTable(rows, cols) {
        const current = view();
        if (!current) throw new Error("Editor not ready");
        current.focus();
        return insertTable(current, { rows, cols }, locale);
      },
      placeCaret(text, offset, selectedLength = 0, inSource = false) {
        if (!window.noteHarness.ready()) throw new Error("Editor runtime is not ready");
        const current = view();
        const from = current?.state.doc.toString().indexOf(text) ?? -1;
        if (!current || from < 0) throw new Error(`Missing caret target: ${text}`);
        current.focus();
        if (!current.hasFocus) throw new Error("Caret placement did not focus the visible editor");
        // Record native focus in the selection transaction. Browser tests also
        // cover Enter followed immediately by typing on Android.
        current.dispatch({
          selection: { anchor: from + offset, head: from + offset + selectedLength },
          effects: inSource ? placeMarkdownCaret.of() : [],
        });
      },
      showText(text) {
        const current = view()!;
        const at = current.state.doc.toString().indexOf(text);
        if (at < 0) throw new Error(`Missing text: ${text}`);
        current.dispatch({ effects: EditorView.scrollIntoView(at, { y: "start", yMargin: 40 }) });
      },
      async settle() {
        for (let frame = 0; frame < 4; frame++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      },
    };
  });

  return (
    <LocaleProvider locale={locale}>
      <div class="notebook-editor-frame flex flex-1 min-h-0 min-w-0 flex-col">
        <Show when={unknown()}>
          {(action) => (
            <NoticeCard
              role="status"
              tone="warning"
              title={t.tableActionUnknownTitle}
              detail={action().message ?? t.tableActionUnknownDetail}
            >
              <Button size="sm" variant="ghost" onClick={() => action().stopWaiting()}>
                {t.tableActionStopWaiting}
              </Button>
            </NoticeCard>
          )}
        </Show>
        <ScrollArea ref={scrollPort} class="relative min-h-0 flex-1" onPaste={onPaste}>
          <TextEditor
            label={t.editorSurface}
            initialValue={ytext.toString()}
            mode={rich() ? "formatted" : "source"}
            onModeChange={(mode) => changeRichMode(mode === "formatted")}
            readOnly={readOnly()}
            presentation={() => []}
            toolbar={false}
            extensions={extensions.extension()}
            maxLength={NOTE_EDITOR_MAX_LENGTH}
            host={{
              undo: async () => {
                await actions.undo();
              },
              redo: () => {
                void actions.redo();
              },
              boundary: () => undoManager.stopCapturing(),
              groupUndo: () => actions.groupUndo(),
              structure,
              renderCell: taggedCells("Book01", () => locale, presentation).renderCell,
              formulas: presentation.formulas,
            }}
            onDroppedImages={(count, files) => files.length >= count}
            onReady={(controller, next) => {
              editorMounts++;
              extensions.attach(controller.view, { controller, controls: next });
              setControls(next);
              setView(controller.view);
            }}
          />
        </ScrollArea>
        <EditorToolbar
          connected={true}
          editor={extensions}
          notebookId="Book01"
          noteId="Note01"
          format={format()}
          onUndo={() => {
            void actions.undo();
          }}
          onRedo={() => {
            void actions.redo();
          }}
          onTablePickerReady={(open) => {
            openTablePicker = open;
          }}
          table={controls()}
        />
      </div>
    </LocaleProvider>
  );
}

export type NoteHarness = {
  ready: () => boolean;
  addTag: () => void;
  dispose: () => void;
  text: () => string;
  editorText: () => string;
  setRich: (rich: boolean) => void;
  setReadOnly: (readOnly: boolean) => void;
  setOnline: (online: boolean) => void;
  setServer: (mode: ServerMode) => void;
  posts: () => number;
  /** Counts the editor's work until the returned function is called. */
  countWork: (typing: boolean) => () => EditorWork;
  /** Drawn blocks whose position or height differs from CodeMirror's height map, in whole pixels. */
  blockDrift: () => { block: string; top: number | null; height: number | null }[];
  /** The height of each block that is drawn in place of its source, as the editor knows it before it is drawn. */
  estimates: () => number[];
  mounts: () => number;
  uploads: () => string[];
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  /** What this person writes from here to the next call is one step to undo. Otherwise the time between two edits decides. */
  undoStep: () => void;
  peerType: (after: string, insert: string) => void;
  /** One edit in the text, by this person or by the second one. */
  edit: (from: number, to: number, insert: string, by: "me" | "peer") => void;
  /** The second person replaces the whole note, and nothing is left to undo. */
  reset: (note: string) => void;
  /** What a click does once its button is up, or what leaving the editor does: both read the note again. */
  readAgain: (how: "click" | "leave") => Promise<void>;
  /** What the editor draws now, and what one shows that is built from the same text and selection. */
  besideNew: () => { open: string[]; built: string[] };
  /**
   * The sources of the blocks of `drawn-blocks.ts` as this view has them, what is selected, and where the caret is.
   * `keeps`: a mark is there, also while its text is no block.
   */
  blocks: () => {
    drawn: string[];
    places: (readonly [from: number, to: number])[];
    marked: string | null;
    keeps: boolean;
    open: string[];
    selected: string;
    caret: number;
  };
  /** A block changes its own source, as the menu of a map does. */
  blockWrites: (from: number, to: number, insert: string) => void;
  /** What leaves this view: the text of this person, of the server and of the other person, and the caret that others see. */
  shared: () => { texts: string[]; caret: number | null };
  /** Selects the whole note and copies it. */
  copyAll: () => string;
  /** The second person writes something else in one place. */
  peerReplace: (find: string, insert: string) => void;
  peerTable: (action: MenuAction, column: number) => Promise<void>;
  peerCursor: (inside: string, color?: string) => void;
  insertTable: (rows: number, cols: number) => Promise<void>;
  /** `inSource` opens the source of a drawn block there, as a link to a line does. */
  placeCaret: (text: string, offset: number, selectedLength?: number, inSource?: boolean) => void;
  /** Scrolls the text to the top of the page area, without moving the caret. */
  showText: (text: string) => void;
  settle: () => Promise<void>;
};

declare global {
  interface Window {
    /** The note's text, when it is too long for the address. */
    noteText?: string;
    /** What the server draws for a contents, query or map block, by the block's source. */
    noteDrawings?: Record<string, string>;
    /** The previews never arrive. */
    notePreviewsWait?: boolean;
    /** Set with `?bare` instead of the Notebook editor. */
    bareEditor?: { placeCaret: (text: string) => void };
    editorTimes: { keys: typeof timeKeys; until: typeof timeUntil; watchTasks: typeof watchTasks };
    noteHarness: NoteHarness;
  }
}

window.editorTimes = { keys: timeKeys, until: timeUntil, watchTasks };

let editorMounts = 0;
const [navigationHidden, setNavigationHidden] = createSignal(false);
// `workspace` puts the editor where the notebook page does: beside the resizable navigation, in the document surface.
const dispose = params.has("bare")
  ? mountBareEditor(document.getElementById("root")!, initial)
  : params.has("workspace")
    ? (() => {
        const stop = installAppWorkspaceController();
        const unmount = render(
          () => (
            <LocaleProvider locale={locale}>
              {/* As on the note page: no head; the toolbar holds the navigation button. */}
              <AppWorkspace mobileSurface="flush" class="notebooks-workspace flex-1 min-h-0" head={false}>
                <AppWorkspace.Sidebar
                  id="notebook-navigation"
                  class="notebook-sidebar"
                  label="Navigation"
                  resizable
                  defaultSize={256}
                  hidden={navigationHidden()}
                  onHiddenChange={setNavigationHidden}
                >
                  <nav class="p-3 text-sm">Budget</nav>
                </AppWorkspace.Sidebar>
                <AppWorkspace.Content>
                  <AppWorkspace.Main scroll={false}>
                    <div
                      class="notebook-document-surface nb-note flex flex-1 min-w-0 min-h-0 flex-col"
                      data-comments=""
                      data-full-width={params.has("fullWidth") ? "" : undefined}
                    >
                      <Harness />
                    </div>
                  </AppWorkspace.Main>
                </AppWorkspace.Content>
              </AppWorkspace>
            </LocaleProvider>
          ),
          document.getElementById("root")!,
        );
        return () => {
          unmount();
          stop();
        };
      })()
    : render(
        () => (
          // the note page's surface, which scopes the tool pill (note.port.css)
          <div class="notebook-document-surface nb-note flex flex-1 min-w-0 min-h-0 flex-col">
            <Harness />
          </div>
        ),
        document.getElementById("root")!,
      );
