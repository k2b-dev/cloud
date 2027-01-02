import { caretIntoTableCell, createEditor, tableCellCompletions } from "@k2b/editor";
import { noteLinkPreview } from "../../../lib/editor/note-link-autocomplete";
import { sectionFolding } from "../../../lib/editor/section-folding";
import { tagBody, taggedCells } from "../../../lib/editor/tag-inline";
/**
 * The Notebook editor composition from NoteEditor.tsx around the shared
 * @k2b/ui TextEditor, with an in-page server and a second person instead of
 * the WebSocket provider. Keep the extension list in step with NoteEditor.
 */

import { syntaxParserRunning, syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { createSharedTextActionHistory } from "@k2b/cloud/browser/shared-text";
import { isolateYjsHistory, remoteCursors, withoutUndoStep } from "@k2b/editor/collab";
import {
  createNotebookTablePresentation,
  extractNotebookDirectiveRanges,
  listCommandsExtension,
  localChartPreviews,
  markdownEditorFocused,
  notebookSourceFormulasExtension,
  refreshMarkdownDecorationsEffect,
} from "@k2b/editor/markdown";
import { encoding } from "@k2b/stdlib";
import { AppWorkspace, Button, installAppWorkspaceController, LocaleProvider, NoticeCard, ScrollArea } from "@k2b/ui";
import { type MenuAction, runMenuAction, TextEditor, type TextEditorControls, tableHost, tablesIn } from "@k2b/ui/text-editor";
import * as T from "@k2b/ui/text-editor/model";
import { createSignal, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import { yCollab } from "y-codemirror.next";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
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
const actions = createSharedTextActionHistory(doc, undoManager, bump, undefined, () => !unconfirmed.length);
let online = true;
let mode: ServerMode = "apply";
let posts = 0;
/** What the person did in a table waits for the answer to an earlier action. */
let tableWaits = false;
const uploads: string[] = [];
/** What the server has already and this editor does not know yet: `update` alone comes from the second person. */
type Arrival = { update?: Uint8Array; receipt?: () => void; entry?: number };
let held: Arrival[] | undefined;
/** What else is kept back than table actions. */
let holdsText = false;
/** How long everything takes on its way, in each direction. */
let latency = 0;
/** How long the response to a table action takes on its way back. The live stream brings the change itself. */
let responds = 0;
/**
 * Changes of this editor that the server did not confirm yet. Each one says how many entries of the server's log the text
 * held when the oldest of them was typed, as the provider does it.
 */
const unconfirmed: number[] = [];
/** How many entries of the log this text holds, how many arrived, and how many there are. */
let holds = 0;
let arrived = 0;
let entries = 0;
/** An editor that was opened before the update takes a table action at once, also while own letters are on their way. */
const waits = params.get("waits") !== "no";
/** The signs that the table actions of the server took out of the note. */
let taken = "";
const later = (run: () => void, by = latency) => {
  if (by) setTimeout(run, by);
  else run();
};
const receive = (update: Uint8Array, entry = arrived, own: { actionId: string; cursor: string; retained: boolean } | null = null) => {
  arrived = Math.max(arrived, entry);
  if (actions.receive({ update, ...(own ?? { actionId: "" }) }, waits && unconfirmed.length > 0)) holds = arrived;
};
const settle = () => {
  if (!actions.isWaiting()) return;
  actions.settle();
  holds = arrived;
};
const land = ({ update, receipt, entry }: Arrival) => (receipt ? receipt() : update && receive(update, entry));
/** What is on its way to this editor, in the order of the stream. Nothing in it overtakes what was there before. */
const coming: Arrival[] = [];
const landAll = (count = coming.length) => coming.splice(0, count).forEach(land);
const come = (arrival: Arrival) => {
  coming.push(arrival);
  later(() => landAll(coming.indexOf(arrival) + 1));
};
const arrive = (arrival: Arrival, text = false) => {
  if (held && (!text || holdsText)) held.push(arrival);
  else come(arrival);
};
const serverSession = crypto.randomUUID();

const merge = (update: Uint8Array) => {
  Y.applyUpdate(server, update, "remote");
  Y.applyUpdate(peer, update, "remote");
};
/** Letters that do not know the last table actions go through the same code as in the room. */
const cross = (update: Uint8Array, base: number, then: (followed: Uint8Array, refused: boolean) => void) => {
  blocked = true;
  void inTurn(async () => {
    const response = await fetch("/fixture-late-input", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        session: serverSession,
        state: encoding.toBase64(Y.encodeStateAsUpdate(server)),
        update: encoding.toBase64(update),
        base,
      }),
    });
    const result: { update: string; entry: number; refused: boolean } = await response.json();
    const followed = encoding.fromBase64(result.update);
    merge(followed);
    entries = result.entry;
    then(followed, result.refused);
    blocked = false;
  });
};

doc.on("update", (update: Uint8Array, origin: unknown) => {
  if (origin === "remote" || actions.isRemoteOrigin(origin)) return;
  const base = unconfirmed[0] ?? holds;
  unconfirmed.push(base);
  const confirm = () => {
    unconfirmed.shift();
    if (!unconfirmed.length) settle();
    if (latency) bump();
  };
  // The echo comes in the order of the server, so never before what the server did earlier.
  const echo = () => {
    if (held?.length) held.push({ receipt: confirm });
    else come({ receipt: confirm });
  };
  later(() =>
    atServer(() => {
      if (base === entries) {
        merge(update);
        echo();
        return;
      }
      cross(update, base, (followed, refused) => {
        // The room ends the editor here. This one goes on as with a server that only merges, and there nothing waits.
        if (refused) arrive({ receipt: settle });
        arrive({ update: followed, entry: entries });
        echo();
      });
    }),
  );
});
peer.on("update", (update: Uint8Array, origin: unknown) => {
  if (origin === "remote") return;
  const base = entries;
  atServer(() => {
    if (base !== entries) return cross(update, base, (followed) => arrive({ update: followed, entry: entries }));
    Y.applyUpdate(server, update, "remote");
    if (held && holdsText) arrive({ update }, true);
    else come({ update });
  });
});

const respond = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
/** The server's half of POST table-action: plan against anchors, publish to the stream, then answer. */
const post = async (request: NoteTableActionRequest) => {
  posts++;
  await new Promise((resolve) => setTimeout(resolve, 20 + latency));
  const answer = await plan(request, true);
  if (responds) await new Promise((resolve) => setTimeout(resolve, responds));
  return answer;
};
/** The server does one thing after the other: it plans an action on the text that is still there when it writes it. */
let turn: Promise<unknown> = Promise.resolve();
let busy = false;
/** Letters that crossed a table action are on their way through the server, and later ones wait behind them. */
let blocked = false;
const queue: (() => void)[] = [];
const atServer = (run: () => void) => {
  if (busy || blocked) queue.push(run);
  else run();
};
const inTurn = <Result,>(work: () => Promise<Result>): Promise<Result> => {
  const answer = turn.then(async () => {
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
      while (!busy && !blocked && queue.length) queue.shift()!();
    }
  });
  turn = answer.catch(() => {});
  return answer;
};
const plan = (request: NoteTableActionRequest, mine: boolean) => inTurn(() => act(request, mine));
const act = async (request: NoteTableActionRequest, mine: boolean) => {
  if (mode === "reject")
    return respond(409, { message: "The table changed. Check it and try again.", code: "table_target_rejected", accepted: false });
  if (mode === "unknown") return respond(500, { message: null, code: "table_action_outcome_unknown", accepted: null });
  const state = Y.encodeStateAsUpdate(server);
  const response = await fetch("/fixture-table-action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ session: serverSession, state: encoding.toBase64(state), request }),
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
    typeof result.retained !== "boolean" ||
    !("entry" in result) ||
    typeof result.entry !== "number"
  )
    throw new Error("Invalid fixture receipt");
  const update = encoding.fromBase64(result.update);
  const planned = new Y.Doc();
  Y.applyUpdate(planned, state);
  const before = planned.getText("codemirror").toString();
  Y.applyUpdate(planned, update);
  const after = planned.getText("codemirror").toString();
  taken += [...before].filter((sign) => !after.includes(sign)).join("");
  Y.applyUpdate(server, update, "remote");
  Y.applyUpdate(peer, update, "remote");
  const { cursor, retained, entry } = result;
  entries = entry;
  arrive({ update, entry, ...(mine && { receipt: () => receive(update, entry, { actionId: request.actionId, cursor, retained }) }) });
  if (mode === "accepted-failure")
    return respond(500, { message: "Saved later.", code: "table_action_persist_failed", accepted: true, cursor: "2", receipt: null });
  return respond(200, { changed: true, cursor: result.cursor, receipt: null, focus: "focus" in result ? result.focus : null });
};

/** The second person's own table actions, planned by the same server. */
const peerStructure = createNotebookTableStructure({
  ytext: peer.getText("codemirror"),
  provider: {
    isLive: () => true,
    isAnswering: () => false,
    canStructure: () => true,
    restoreRevision: () => "1",
    beginAction: () => ({ applied: Promise.resolve(), cancel() {} }),
    setInverseHandler() {},
  },
  post: async (request) => {
    posts++;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return plan(request, false);
  },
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
      isLive: () => online,
      isAnswering: () => actions.isAnswering(),
      canStructure: () => online && !unconfirmed.length && !actions.isBusy(),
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
      mounts: () => editorMounts,
      uploads: () => [...uploads],
      undo: async () => {
        await view()!.state.facet(tableHost)?.undo();
      },
      redo: async () => {
        await view()!.state.facet(tableHost)?.redo();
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
        // With the caret in a table the field of the table takes the focus at once, and the note never had it.
        if (document.activeElement !== current.contentDOM) {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          current.dispatch({ effects: refreshMarkdownDecorationsEffect.of() });
          return;
        }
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
        const tables = tablesIn(state);
        const drawn: (readonly [from: number, to: number])[] = [];
        for (const set of state.facet(EditorView.decorations)) {
          if (typeof set === "function") continue;
          set.between(0, state.doc.length, (from, to, { spec }) => {
            // The caret goes into the cells of a table. Beside the caret's line one character of a source stands in a line
            // of no height.
            if (spec.block && spec.widget && from < to && !tables.some((table) => table.from <= from && to <= table.to))
              drawn.push([spec.inclusiveStart === false ? from - 1 : from, spec.inclusiveEnd === false ? to + 1 : to]);
          });
        }
        const { anchor, head } = state.selection.main;
        return { drawn: drawn.sort(([one], [other]) => one - other), anchor, head };
      },
      caret(anchor, head = anchor) {
        const current = view()!;
        current.focus();
        current.dispatch({ selection: { anchor, head }, userEvent: "select" });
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
      async peerTable(action, column, row = 0) {
        const table = T.findTables(peer.getText("codemirror").toString())[0]!;
        const line = T.gridLine(table, row)!;
        await peerStructure.perform(action, {
          tableFrom: table.from,
          rowFrom: line.from,
          columnFrom: table.lines[0]!.cells[column]!.from,
          row,
          column,
        });
      },
      hold(on, { text = false, once = false } = {}) {
        const arriving = held ?? [];
        held = on ? [] : undefined;
        holdsText = text;
        const updates = arriving.flatMap(({ update }) => update ?? []);
        // An own action ends with its own receipt.
        const together = once && updates.length && arriving.every(({ update, receipt }) => !update || !receipt);
        landAll();
        if (together) land({ update: Y.mergeUpdates(updates), entry: Math.max(...arriving.map(({ entry }) => entry ?? 0)) });
        for (const arrival of arriving) if (!together || arrival.receipt) land(arrival);
      },
      delay(ms, response = ms) {
        latency = ms;
        responds = response;
      },
      act(action) {
        const wrap =
          document.activeElement?.closest<HTMLElement>(".k2b-ste-table") ?? document.querySelector<HTMLElement>(".k2b-ste-table")!;
        runMenuAction(view()!, wrap, action);
      },
      taken: () => taken,
      sent: () => !tableWaits && !unconfirmed.length && !actions.isBusy(),
      peerText: () => peer.getText("codemirror").toString(),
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
      placeCaret(text, offset, selectedLength = 0) {
        if (!window.noteHarness.ready()) throw new Error("Editor runtime is not ready");
        const current = view();
        const from = current?.state.doc.toString().indexOf(text) ?? -1;
        if (!current || from < 0) throw new Error(`Missing caret target: ${text}`);
        current.focus();
        if (!current.hasFocus) throw new Error("Caret placement did not focus the visible editor");
        // Record native focus in the selection transaction. Browser tests also
        // cover Enter followed immediately by typing on Android.
        current.dispatch({ selection: { anchor: from + offset, head: from + offset + selectedLength } });
      },
      showText(text) {
        const current = view()!;
        const at = current.state.doc.toString().indexOf(text);
        if (at < 0) throw new Error(`Missing text: ${text}`);
        current.dispatch({ effects: EditorView.scrollIntoView(at, { y: "start", yMargin: 40 }) });
      },
      async drawn() {
        const current = view()!;
        const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        while (syntaxTree(current.state).length < current.state.doc.length) {
          if (!syntaxParserRunning(current)) throw new Error("The editor gave up reading the note");
          await frame();
        }
        await frame();
        await frame();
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
              redo: async () => {
                await actions.redo();
              },
              boundary: () => undoManager.stopCapturing(),
              isUndoing: () => actions.isUndoing(),
              groupUndo: () => actions.groupUndo(),
              withoutUndo: (change) => withoutUndoStep(undoManager, change),
              structure,
              renderCell: taggedCells("Book01", () => locale, presentation).renderCell,
              formulas: presentation.formulas,
              onWaiting: (waits) => {
                tableWaits = waits;
              },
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
          onUndo={() => void view()?.state.facet(tableHost)?.undo()}
          onRedo={() => void view()?.state.facet(tableHost)?.redo()}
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
  /** The places of the blocks that this view draws in place of their source, and its selection. */
  blocks: () => { drawn: (readonly [from: number, to: number])[]; anchor: number; head: number };
  /** Puts the caret, or a selection, at a place of the text, as the person does with a key. */
  caret: (anchor: number, head?: number) => void;
  /** The second person writes something else in one place. */
  peerReplace: (find: string, insert: string) => void;
  peerTable: (action: MenuAction, column: number, row?: number) => Promise<void>;
  /**
   * Keeps the table actions of the server back, and then lets them all arrive one right after the other. `text`: also what
   * the second person writes. `once`, at the end: all of the second person's changes arrive as a single one.
   */
  hold: (on: boolean, options?: { text?: boolean; once?: boolean }) => void;
  /**
   * From now on everything takes this long to the server, and as long back. `response`: how long the response to a table
   * action takes, when it comes before or after the change on the live stream.
   */
  delay: (ms: number, response?: number) => void;
  /** The entry of the table menu for the chosen cell. */
  act: (action: MenuAction) => void;
  /** Every sign that a table action took out of the note, as the server had it then. */
  taken: () => string;
  /** Whether the server confirmed everything that this person did. */
  sent: () => boolean;
  /** The note as the second person has it. */
  peerText: () => string;
  peerCursor: (inside: string, color?: string) => void;
  insertTable: (rows: number, cols: number) => Promise<void>;
  placeCaret: (text: string, offset: number, selectedLength?: number) => void;
  /** Scrolls the text to the top of the page area, without moving the caret. */
  showText: (text: string) => void;
  /** Waits until the editor has read the text to its end and shows what it draws from it. It puts a text that takes it
   *  longer than 20 ms aside and reads on up to half a second later. Until then a block shows its source. */
  drawn: () => Promise<void>;
  settle: () => Promise<void>;
};

declare global {
  interface Window {
    /** The note's text, when it is too long for the address. */
    noteText?: string;
    /** What the server draws for a contents, query or map block, by the block's source. */
    noteDrawings?: Record<string, string>;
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
                    <div class="notebook-document-surface nb-note flex flex-1 min-w-0 min-h-0 flex-col" data-comments="">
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
