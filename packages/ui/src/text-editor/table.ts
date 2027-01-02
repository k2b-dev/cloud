/**
 * Editable table grid for the formatted view.
 *
 * A Markdown table is replaced by a grid whose cells are only drawn. One input
 * field belongs to the grid and lies over the cell that a person has chosen: it
 * takes every key, and what it holds turns into the minimal text change inside
 * that cell's Markdown range (see markdown-table.ts), so the stored format stays
 * Markdown and concurrent edits merge at character level.
 *
 * Rules that keep it stable:
 *  - the grid and its field stand in the page as long as the table does: another
 *    shape adds and removes rows and cells and never draws the grid anew;
 *  - a chosen cell leaves the field empty, so typing, dictation and input methods
 *    begin with the first key; an open one shows its source there;
 *  - remote text for the cell waits while an IME composition runs;
 *  - every structural action is one transaction, so one undo step, and so is
 *    everything that a person writes in one cell.
 */
import { history, historyKeymap, isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  Annotation,
  type ChangeDesc,
  ChangeSet,
  Compartment,
  EditorSelection,
  EditorState,
  type Extension,
  Facet,
  MapMode,
  Prec,
  StateField,
  Text,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { isComposingKey } from "@k2b/stdlib/browser";
import { type Deferred, deferredParts, loadDeferredParts } from "./clipboard";
import { clipboardLoading } from "./clipboard-loading";
import type { CommandName } from "./format";
import { formatLabels, type InlineFormat } from "./format-labels";
import { markdownLanguage } from "./language";
import * as T from "./markdown-table";
import { CELLS, escapeHtml, firstRow, hasHeader } from "./table-lines";
import type { Owed } from "./table-moves";
import { actionAllowed } from "./table-ops";
import { scanTables, type TableScan, tableIssues } from "./table-scan";

export type TableTarget = { tableFrom: number; rowFrom: number; columnFrom: number; row: number; column: number };
/** Resolve a server-returned identity against the current document immediately before focus. */
export type TableFocusTarget = () => TableTarget | null;
export type TableHost = {
  undo: () => void;
  redo: () => void;
  boundary: () => void;
  /**
   * True only while an undo or a redo of this person changes the text, also when a server made that change. False while it is
   * still on its way. Without this function, a cell that is not found after an undo leaves no cell chosen, and no text is lost.
   */
  isUndoing?: () => boolean;
  /** Opens an undo step; the returned function closes it as one, whatever pauses or other people's changes came between. */
  groupUndo?: () => () => void;
  /** Runs a change that no undo takes back: letters follow their cell when somebody else moves it. */
  withoutUndo?: (change: () => void) => void;
  cellLabel: (row: number, column: number, name?: string) => string;
  sourceLabels?: () => {
    edit: string;
    valid: string;
    invalid: string;
    changed: string;
    structural: string;
    applying?: string;
    applyFailed?: string;
    done: string;
    discard: string;
    continue: string;
    line?: (line: number) => string;
    separator?: (header: number, separator: number) => string;
    extra?: (line: number) => string;
    complete?: string;
  };
  actionLabel?: (
    action: "rowMenu" | "columnMenu" | "addRow" | "addColumn" | "emptyCell" | "table" | "tableMenu" | "writeFormula" | "cellContent",
  ) => string;
  /** The editor is read-only only until its document has opened: a grid keeps the look of an editable one until then. */
  settling?: () => boolean;
  /** Respect a host's personal Tab-for-focus preference inside cells too. */
  tabMovesFocus?: () => boolean;
  /** Capture durable anchors synchronously, then send the action to the owning server. */
  structure?: {
    available: () => boolean;
    perform: (action: MenuAction, target: TableTarget) => Promise<TableFocusTarget | void>;
    /** Resolves only after the confirmed update is applied; rejects without discarding the draft. */
    replaceSource?: (
      target: TableTarget,
      expected: string,
      source: string,
      caret: { row: number; column: number },
    ) => Promise<TableFocusTarget | void>;
  };
  /** `action`: what the person asked for, when a part of the editor did not load or the text changed before it was there. */
  onError: (
    code: "structureUnavailable" | "structureFailed" | "pasteTooLarge" | "textTooLarge" | "cellRemoved" | "notLoaded" | "notApplied",
    action?: CommandName | MenuAction | "editMarkdown",
  ) => void;
  onRecovery: (text: string) => void;
  /** The focus of a cell is separate from CodeMirror contentDOM focus; collaboration maps these offsets to its own cursor. */
  onCellSelection?: (selection: { anchor: number; head: number } | null) => void;
  onDroppedImages?: (count: number, files: File[]) => void;
  maxLength: number;
  maxPasteCells: number;
  /** App-owned presentation, e.g. formula results. Called only outside the active cell. */
  renderCell?: (element: HTMLElement, raw: string, table: T.Table, row: number, column: number) => void;
  /**
   * An app with formulas edits them where rows or columns change their place or a column gets another title. Above its
   * tables stands the line with the address and the formula of the chosen cell.
   */
  formulas?: {
    move: T.MoveFormulas;
    rename: T.RenameFormulas;
  };
};
export type MenuAction = T.MenuAction;

export const tableHost = Facet.define<TableHost, TableHost | null>({ combine: (v) => v[0] ?? null });
export const hostOf = (view: EditorView) => view.state.facet(tableHost);

export type Spot = { r: number; c: number };
/** What a person writes in the chosen cell: from the first letter, or from opening it, until they leave it. */
export type Edit = {
  /** Typing replaced the content, so the arrow keys go on to the next cell. */
  over: boolean;
  /** The source that the field showed last and its place then, with every change since. A short row may lack the cell. */
  base: string;
  from: number | null;
  desc: ChangeDesc;
  /** Takes back what this person wrote here and keeps what others did; for the document as it is now. */
  back: ChangeSet;
  wrote: boolean;
  caret: [number, number];
  /** Until the next moment, while the field holds more than its cell. */
  owed?: Owed;
  /** The title of a column before the first change, for the formulas that name it. */
  title?: { title: string; start: T.Table; shown: Set<string> };
  closeUndo?: () => void;
};
/** The chosen cells of one table: `a` takes the letters, and the range goes on to `b`. */
export type Choice = {
  table: number;
  a: Spot;
  b: Spot;
  edit?: Edit;
  /** An input method writes, or the text waits in the field; see `Waiting`. */
  composing?: boolean | "waits";
  /** Where the caret was when something else took the focus from an open cell: it opens there again. */
  reopen?: number;
  /** Where the person writes, also when its table is gone. */
  field?: HTMLElement;
  /** The field has the focus, also when CodeMirror just drew its table anew. */
  held?: boolean;
};
const choices = new WeakMap<EditorView, Choice>();
/** While the server moves a row or a column for this person: `leave` takes the text of a cell that they leave. */
type Waiting = { leave: (view: EditorView) => void; follow: (update: ViewUpdate) => void };
const waits = new WeakMap<EditorView, Waiting>();
/** The table itself writes or selects, so the choice is already right. */
const writing = new WeakSet<EditorView>();
/** Where the person was when they asked for an undo. */
const undoing = new WeakMap<EditorView, Choice | undefined>();
/** A change that the table makes in itself, also where its last row ends. */
const inTable = Annotation.define<true>();

const scans = new WeakMap<Text, TableScan>();
/** One reading serves everybody who asks about the same document; every edit makes a new one. */
const scanOf = (doc: Text): TableScan => {
  const scan = scans.get(doc) ?? scanTables(doc.toString());
  scans.set(doc, scan);
  return scan;
};
/** Problems in the tables of this document that must stay visible before formatted output is sent. */
export const tableIssuesIn = (state: EditorState) => tableIssues(scanOf(state.doc));

/** Shared table coordinates for this immutable document. Treat the result as read-only. */
export const tablesIn = (state: EditorState): T.Table[] => scanOf(state.doc).tables;

const tableIndex = (view: EditorView, dom: HTMLElement): number => {
  if (!dom.isConnected || !view.dom.contains(dom)) return -1;
  const pos = view.posAtDOM(dom);
  return tablesIn(view.state).findIndex((t) => pos >= t.from && pos <= t.to);
};
const currentTable = (view: EditorView, dom: HTMLElement): T.Table | null => tablesIn(view.state)[tableIndex(view, dom)] ?? null;
/** The grid element of the n-th table, looked up again: CodeMirror may have replaced it. */
const findWrap = (view: EditorView, index: number): HTMLElement | null =>
  [...view.contentDOM.querySelectorAll<HTMLElement>(".k2b-ste-table")].find((el) => tableIndex(view, el) === index) ?? null;

/** Where a cell stands: its table, row and column. */
export type Place = Spot & { table: number; moved?: true };
type Hit = { table: T.Table; r: number; c: number; cell: T.Cell };
const cellAtPos = (state: EditorState, pos: number): Hit | null => {
  for (const table of tablesIn(state)) {
    if (pos < table.from || pos > table.to) continue;
    for (let r = 0; r < T.rowCount(table); r++) {
      const line = T.gridLine(table, r)!;
      if (pos < line.from || pos > line.to) continue;
      const before = line.pipes.filter((p) => p < pos).length;
      const c = Math.max(0, Math.min(line.cells.length - 1, line.leadingPipe ? before - 1 : before));
      const cell = line.cells[c];
      return cell ? { table, r, c, cell } : null;
    }
  }
  return null;
};

/** Render the same Markdown tokens as prose, keeping code and escaped markers literal. */
export const renderInline = (raw: string) => {
  const text = raw;
  const tree = markdownLanguage.parser.parse(text);
  const render = (node: typeof tree.topNode): string => {
    const tags: Record<string, [string, string, string[]]> = {
      StrongEmphasis: ["<strong>", "</strong>", ["EmphasisMark"]],
      Emphasis: ["<em>", "</em>", ["EmphasisMark"]],
      Strikethrough: ["<s>", "</s>", ["StrikethroughMark"]],
      InlineCode: ['<code class="k2b-ste-code">', "</code>", ["CodeMark"]],
      Link: ['<span class="k2b-ste-link">', "</span>", ["LinkMark", "URL", "LinkTitle"]],
    };
    if (node.name === "Escape") return escapeHtml(text.slice(node.from + 1, node.to));
    const spec = tags[node.name];
    let result = spec?.[0] ?? "";
    let from = node.from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      result += escapeHtml(node.name === "InlineCode" ? T.displayCell(text.slice(from, child.from)) : text.slice(from, child.from));
      if (!spec?.[2].includes(child.name)) result += render(child);
      from = child.to;
    }
    const tail = text.slice(from, node.to);
    return result + escapeHtml(node.name === "InlineCode" ? T.displayCell(tail) : tail) + (spec?.[1] ?? "");
  };
  return render(tree.topNode);
};

const renderCell = (view: EditorView, element: HTMLElement, raw: string, table: T.Table, row: number, column: number) => {
  const render = hostOf(view)?.renderCell;
  if (render) render(element, raw, table, row, column);
  else element.innerHTML = renderInline(raw);
};

const cellAt = (dom: HTMLElement, r: number, c: number) => dom.querySelector<HTMLElement>(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`);

/**
 * While a person writes in the line above a table: its input, which has the focus and the caret, by the field of the table.
 * The field holds the same text all the time, so only the focus and the caret have to ask for the input. `table-line.ts`
 * fills this.
 */
const inputs = new WeakMap<HTMLElement, HTMLElement>();
const inputOf = (field: HTMLElement) => inputs.get(field) ?? field;

const selectionOffsets = (field: HTMLElement): [number, number] => {
  const el = inputOf(field);
  const selection = document.getSelection();
  const offset = (node: Node | null | undefined, at = 0) => {
    if (!node || !el.contains(node)) return null;
    const range = document.createRange();
    range.selectNodeContents(el);
    range.setEnd(node, at);
    return range.toString().length;
  };
  const anchor = offset(selection?.anchorNode, selection?.anchorOffset) ?? el.textContent!.length;
  return [anchor, offset(selection?.focusNode, selection?.focusOffset) ?? anchor];
};

const placeSelection = (field: HTMLElement, anchor: number, head = anchor) => {
  const el = inputOf(field);
  if (el.textContent !== field.textContent) el.textContent = field.textContent;
  el.focus({ preventScroll: true });
  const selection = el.ownerDocument.getSelection();
  const text = el.firstChild;
  if (!selection) return;
  if (text?.nodeType === Node.TEXT_NODE) {
    const length = text.textContent?.length ?? 0;
    selection.setBaseAndExtent(text, Math.max(0, Math.min(anchor, length)), text, Math.max(0, Math.min(head, length)));
  } else selection.setBaseAndExtent(el, 0, el, 0);
};

const shapeOf = (t: T.Table) => `${T.rowCount(t)}x${T.width(t)}:${firstRow(t)}`;
const renderedDocuments = new WeakMap<HTMLElement, Text>();
/**
 * The height a table was last drawn with, handed from widget to widget while its shape stays. `id` is the same one as long
 * as the table stands.
 */
type DrawnHeight = { shape: string; height: number | null; id: object };
const drawnHeights = new WeakMap<HTMLElement, DrawnHeight>();
/**
 * How far the grid may reach left of the text: its grips stand there, so its left line stands on the edge of the
 * paragraphs. It never reaches past the first ancestor that clips, which would cut the grips.
 */
const bleed = ({ contentDOM: content }: EditorView): number => {
  const start = content.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(content).paddingLeft);
  let limit = 0;
  for (let element = content.parentElement; element; element = element.parentElement)
    if (getComputedStyle(element).overflowX !== "visible") {
      limit = element.getBoundingClientRect().left + element.clientLeft;
      break;
    }
  // `--k2b-ste-gutter`
  return Math.max(0, Math.min(20, Math.floor(start - limit)));
};
/** Says that columns go on behind an edge of the grid. */
const showEdges = (wrap: HTMLElement, left: number, width: number, total: number) => {
  wrap.toggleAttribute("data-scrolled", left > 0);
  wrap.toggleAttribute("data-more", left + width < total - 1);
};
/** The size at which a grid last got rid of an old scrollbar. */
const settled = new WeakMap<HTMLElement, string>();
const measureScroll = (view: EditorView, wrap: HTMLElement): void =>
  view.requestMeasure({
    key: wrap,
    read: () => ({
      left: wrap.scrollLeft,
      width: wrap.clientWidth,
      total: wrap.scrollWidth,
      bleed: bleed(view),
      height: blockOf(wrap).getBoundingClientRect().height / view.scaleY,
    }),
    write: ({ left, width, total, bleed, height }) => {
      if (!wrap.isConnected) return;
      const size = `${[width, total, height]}`;
      if (total <= width && settled.get(wrap) !== size) {
        // When a grid fits again, WebKit can leave the lines below moved down by the height of the scrollbar that is gone.
        // Nothing in the grid tells, so every new size makes it lay out once without a scrollbar.
        settled.set(wrap, size);
        wrap.style.overflowX = "hidden";
        void wrap.offsetHeight;
        wrap.style.overflowX = "";
        measureScroll(view, wrap);
      }
      const drawn = drawnHeights.get(wrap);
      // A hidden editor has no height to remember.
      if (drawn && height > 0) drawn.height = height;
      showEdges(wrap, left, width, total);
      const parts = deferredParts();
      parts?.fitTable(view, tableTools, wrap, width);
      parts?.attachLine(view, tableTools, wrap);
      if (wrap.style.getPropertyValue("--k2b-ste-bleed") === `${bleed}px`) return;
      wrap.style.setProperty("--k2b-ste-bleed", `${bleed}px`);
      // The grid has another width now, so its height and its scrollbar can be others too.
      measureScroll(view, wrap);
    },
  });

/** The grid with the line above it, where the host has formulas. The line stays out of what scrolls sideways. */
const blockOf = (wrap: HTMLElement) => wrap.closest<HTMLElement>(".k2b-ste-block") ?? wrap;
const wrapIn = (dom: HTMLElement) => dom.querySelector<HTMLElement>(":scope > .k2b-ste-table") ?? dom;

class GridWidget extends WidgetType {
  constructor(
    readonly table: T.Table,
    readonly readOnly: boolean,
    readonly drawn: DrawnHeight,
    /** The height of the line above the grid. */
    readonly line: number,
  ) {
    super();
  }
  // Always update the existing DOM on document/refresh transactions. A shape
  // deferred during composition must be patched even when the next table value
  // is equal; app-owned formulas may also depend on cells outside this table.
  override toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "k2b-ste-table";
    wrap.contentEditable = "false";
    wrap.dataset.shape = shapeOf(this.table);
    wrap.append(buildGrid(view, this.table, wrap));
    const host = hostOf(view);
    const block = host?.formulas ? document.createElement("div") : wrap;
    if (block !== wrap) {
      block.className = "k2b-ste-block";
      block.innerHTML = lineHtml(host);
      block.append(wrap);
    }
    listen(view, wrap);
    renderedDocuments.set(wrap, view.state.doc);
    drawnHeights.set(wrap, this.drawn);
    setEditable(wrap, !this.readOnly, view);
    measureScroll(view, wrap);
    // Text in the final font can be narrower, and nothing else would measure the grid again.
    void document.fonts?.ready.then(() => measureScroll(view, wrap));
    return block;
  }
  override updateDOM(block: HTMLElement, view: EditorView, from: this) {
    // A person writes in the field of this element, so no other table may go on with it.
    if (from.drawn.id !== this.drawn.id) return false;
    const dom = wrapIn(block);
    drawnHeights.set(dom, this.drawn);
    measureScroll(view, dom);
    const shape = shapeOf(this.table);
    const reshaped = dom.dataset.shape !== shape;
    if (reshaped) {
      dom.dataset.shape = shape;
      reshape(view, this.table, dom);
    }
    // Host formulas depend on document changes, not selection-only effects.
    patchGrid(view, this.table, dom, reshaped || renderedDocuments.get(dom) !== view.state.doc);
    renderedDocuments.set(dom, view.state.doc);
    setEditable(dom, !this.readOnly, view);
    if (reshaped) tell(dom, "k2b-ste-table-structure", { rows: T.rowCount(this.table), columns: this.table.columns });
    return true;
  }
  override destroy(block: HTMLElement) {
    const dom = wrapIn(block);
    sources.get(dom)?.remove();
    sources.delete(dom);
    queueMicrotask(() => homeless.get(fieldOf(dom))?.(REST_MS));
  }
  override ignoreEvent() {
    return true;
  }
  // Every rebuild replaces the widget, and CodeMirror then takes this height for tables outside the drawn range too.
  // A guess there would shift every line below them, so a table that was drawn keeps its real height.
  override get estimatedHeight() {
    return this.drawn.height ?? (T.rowCount(this.table) - firstRow(this.table)) * 37 + 47 + this.line;
  }
}

/** The Markdown of a table while a person edits it in place of the grid; see `table-source.ts`. */
type SourceSession = {
  element: HTMLElement;
  editor: EditorView;
  pending: boolean;
  setEditable: (on: boolean) => void;
  /** The table goes. What was not brought into the note comes back to the person. */
  remove: () => void;
};
const sources = new WeakMap<HTMLElement, SourceSession>();

/**
 * Runs something that no first key needs. That part loads as soon as a text has a table. An action that comes earlier
 * waits for it, and goes on only while `still` says that it finds what it was meant for.
 */
export const later = (
  view: EditorView,
  action: Parameters<TableHost["onError"]>[1],
  still: () => boolean,
  run: (parts: Deferred) => void,
): Promise<void> | void => {
  const parts = deferredParts();
  if (parts) return run(parts);
  const failed = (code: "structureFailed" | "notLoaded") => {
    if (view.dom.isConnected) hostOf(view)?.onError(code, action);
  };
  return loadDeferredParts().then(
    () => (view.dom.isConnected && still() ? run(deferredParts()!) : failed("structureFailed")),
    () => failed("notLoaded"),
  );
};

/** Opens the Markdown of one table in its place. */
export const editTableSource = (view: EditorView, wrap: HTMLElement): void =>
  void later(
    view,
    "editMarkdown",
    () => wrap.isConnected,
    ({ openTableSource }) => openTableSource(view, wrap, sourceTools()),
  );

const setEditable = (wrap: HTMLElement, on: boolean, view: EditorView) => {
  // While the document opens, the grid keeps the look and the room of one that can be edited.
  const looksEditable = on || hostOf(view)?.settling?.() === true;
  sources.get(wrap)?.setEditable(on);
  wrap.querySelectorAll<HTMLButtonElement>(".k2b-ste-grip, .k2b-ste-table-add button").forEach((button) => {
    const structure = hostOf(view)?.structure;
    // A row can already be asked for while the document opens: the host keeps the press until then.
    const usable = button.classList.contains("k2b-ste-addRow") ? looksEditable : on;
    button.disabled = !usable || (button.classList.contains("k2b-ste-addColumn") && !!structure && !structure.available());
    button.hidden = !looksEditable;
  });
  const block = blockOf(wrap);
  // A reader has no line.
  if (block !== wrap) (block.firstElementChild as HTMLElement).hidden = !looksEditable;
  const grid = wrap.querySelector("table");
  const readonly = looksEditable ? "0" : "1";
  if (wrap.dataset.readonly !== readonly) wrap.dataset.readonly = readonly;
  // The rest stays until this changes. A new grid does not have it yet.
  if (grid?.getAttribute("aria-readonly") === String(!on)) return;
  grid?.setAttribute("aria-readonly", String(!on));
  // The menus and a paste load now, so they are there before anybody needs them. A focus tries again.
  // WebKit would hold back the page's `load` event for them, so they come after it.
  const preload = () =>
    void loadDeferredParts().then(
      () => measureScroll(view, wrap),
      () => {},
    );
  if (looksEditable)
    if (document.readyState === "complete") preload();
    else addEventListener("load", preload, { once: true });
  const field = fieldOf(wrap);
  const waited = field.contentEditable === "false";
  field.contentEditable = on ? "plaintext-only" : "false";
  if (on && field.contentEditable !== "plaintext-only") field.contentEditable = "true";
  field.tabIndex = on ? 0 : -1;
  field.setAttribute("aria-hidden", String(!on));
  // Without the field, a person reads, selects and copies in the cells themselves.
  const focused = wrap.ownerDocument.activeElement;
  const pressed = focused instanceof HTMLElement && focused.matches(".k2b-ste-cell") && wrap.contains(focused) ? focused : null;
  dressCells(view, wrap, on);
  if (!on) return;
  // Regaining access goes on where the person was, before typing can go anywhere else.
  if (focused === field) {
    // New rows and columns come here too, and the field just goes on.
    if (!waited) return;
    field.blur();
    field.focus({ preventScroll: true });
  } else if (pressed) queueMicrotask(() => pressed.isConnected && choose(view, wrap, spotOf(pressed)));
};

/** Only a reader can focus a cell. For a writer the field says where they are. */
const dressCells = (view: EditorView, wrap: HTMLElement, on: boolean) =>
  wrap.querySelectorAll<HTMLElement>(".k2b-ste-cell").forEach((cell, index) => {
    for (const [name, value] of [
      ["role", "textbox"],
      // Exactly one grid entry point.
      ["tabindex", index ? "-1" : "0"],
      ["aria-label", on ? "" : labelOf(view, wrap, spotOf(cell))],
      ["aria-readonly", "true"],
      ["aria-keyshortcuts", "Shift+F10"],
    ] as const)
      if (on) cell.removeAttribute(name);
      else cell.setAttribute(name, value);
  });

/** As wide as the widest row, so text beyond the header's columns stays visible (never hidden). */
const cells = (t: T.Table) => {
  const columns = T.width(t);
  return Array.from({ length: T.rowCount(t) }, (_, r) => Array.from({ length: columns }, (_, c) => T.gridLine(t, r)?.cells[c]?.text ?? ""));
};

export type GridText = Pick<TableHost, "cellLabel" | "actionLabel">;

/** The line above a table while none of its cells is chosen. `table-line.ts` adds the address and the content. */
export const lineHtml = (text: GridText | null, shown = true): string =>
  `<div class="k2b-ste-line"${shown ? "" : " hidden"}><span class="k2b-ste-line-name">${escapeHtml(text?.actionLabel?.("table") ?? "")}</span><button type="button" class="k2b-ste-line-menu" aria-label="${escapeHtml(text?.actionLabel?.("tableMenu") ?? "")}" aria-haspopup="menu"><i class="ti ti-dots" aria-hidden="true"></i></button></div>`;

/** A grid's table, its input field and its add buttons. The cells are still empty; `table-html.ts` fills them for a page. */
export const gridHtml = (t: T.Table, text: GridText | null): string => {
  const label = (action: Parameters<NonNullable<TableHost["actionLabel"]>>[0], fallback: string) =>
    escapeHtml(text?.actionLabel?.(action) ?? fallback);
  // Grips sit in the gutters outside the grid and stay out of the Tab order; Shift+F10 is the key path.
  // Full icon names: icon subsets keep only the names that appear in the bundle.
  const grip = (kind: "rowMenu" | "columnMenu", fallback: string, icon: string, c: number, place: string = kind) =>
    `<button type="button" tabindex="-1" class="k2b-ste-grip k2b-ste-${place}" data-c="${c}" aria-label="${label(kind, fallback)}" aria-haspopup="menu"><i class="ti ${icon}" aria-hidden="true"></i></button>`;
  const rows = cells(t).map((row, r) => {
    if (r < firstRow(t)) return "";
    const tag = r === 0 ? "th" : "td";
    const drawn = row.map((raw, c) => {
      // A cell beyond the header's columns: email renderers drop it, so it is marked for review.
      const extra = c >= t.columns && (T.gridLine(t, r)?.cells.length ?? 0) > c ? ' data-extra="1"' : "";
      const placeholder = r === 1 && c === 0 && !raw ? ` data-placeholder="${label("emptyCell", "Type or paste cells")}"` : "";
      return `<${tag} style="text-align: ${t.align[c] ?? "left"}"${extra} role="${r === 0 ? "columnheader" : "gridcell"}"><div class="k2b-ste-cell" data-r="${r}" data-c="${c}"${placeholder}></div>${c === 0 ? grip("rowMenu", "Row menu", "ti-grip-vertical", c) : ""}${r === firstRow(t) ? grip("columnMenu", "Column menu", "ti-grip-horizontal", c) : ""}${r ? "" : grip("columnMenu", "Column menu", "ti-chevron-down", c, "columnArrow")}</${tag}>`;
    });
    return `<tr data-r="${r}" role="row">${drawn.join("")}</tr>`;
  });
  const plus = '<i class="ti ti-plus" aria-hidden="true"></i>';
  const row = label("addRow", "Row");
  // The parser of a page puts rows into a table body of its own.
  return `<table role="grid"><tbody>${rows.join("")}</tbody></table><div class="k2b-ste-field" role="textbox" spellcheck="true" aria-keyshortcuts="Shift+F10"></div><span class="k2b-ste-announcement" aria-live="polite"></span><div class="k2b-ste-table-add"><button type="button" class="k2b-ste-addRow" aria-label="+ ${row}">${plus}${row}</button><button type="button" class="k2b-ste-addColumn" aria-label="${label("addColumn", "Column")}">${plus}</button></div>`;
};

/** The parts of a grid; its cells are still empty. */
const gridParts = (view: EditorView, t: T.Table, wrap: HTMLElement) => {
  const template = document.createElement("template");
  template.innerHTML = gridHtml(t, hostOf(view));
  wrap.dataset.header = String(hasHeader(t));
  return document.importNode(template.content, true);
};
const buildGrid = (view: EditorView, t: T.Table, wrap: HTMLElement) => {
  const parts = gridParts(view, t, wrap);
  fillCells(view, t, parts, true);
  return parts;
};

/** Another number of rows or columns. Until the later part keeps everything that stays, the whole table is drawn anew. */
const reshape = (view: EditorView, t: T.Table, wrap: HTMLElement) => {
  const [table, next] = [wrap, gridParts(view, t, wrap)].map((part) => part.querySelector("table")!);
  const parts = deferredParts();
  if (parts) parts.reshapeTable(table!, next!);
  else table!.replaceWith(next!);
};

/** Draws the cells whose text changed; `all` also asks for those that may depend on other cells. */
const fillCells = (view: EditorView, t: T.Table, root: ParentNode, all: boolean) => {
  const grid = cells(t);
  const host = hostOf(view);
  root.querySelectorAll<HTMLElement>(".k2b-ste-cell").forEach((el) => {
    const { r, c } = spotOf(el);
    const raw = grid[r]?.[c] ?? "";
    if (el.dataset.raw === raw) {
      if (!all || !host?.renderCell) return;
      // The host may read more than this cell, so every result is made again. Only another one changes the page.
      const next = el.cloneNode(false) as HTMLElement;
      renderCell(view, next, raw, t, r, c);
      if (next.isEqualNode(el)) return;
    }
    el.dataset.raw = raw;
    renderCell(view, el, raw, t, r, c);
  });
};

const patchGrid = (view: EditorView, t: T.Table, dom: HTMLElement, refreshPresentation: boolean) => {
  fillCells(view, t, dom, refreshPresentation);
  dom.querySelectorAll<HTMLElement>(".k2b-ste-cell").forEach((el) => {
    const { r, c } = spotOf(el);
    const parent = el.parentElement!;
    const align = t.align[c] ?? "left";
    if (parent.style.textAlign !== align) parent.style.textAlign = align;
    if (el.hasAttribute("aria-label")) el.setAttribute("aria-label", labelOf(view, dom, { r, c }));
    parent.toggleAttribute("data-extra", c >= t.columns && (T.gridLine(t, r)?.cells.length ?? 0) > c);
  });
};

const hasFocus = (field: HTMLElement) => field.ownerDocument.activeElement === inputOf(field);
const fieldOf = (wrap: HTMLElement) => wrap.querySelector<HTMLElement>(":scope > .k2b-ste-field")!;
const spotOf = (cell: HTMLElement): Spot => ({ r: Number(cell.dataset.r), c: Number(cell.dataset.c) });
const cellOf = (t: T.Table | undefined, { r, c }: Spot) => t && T.gridLine(t, r)?.cells[c];
/** Letters on their way can make a table unreadable for a moment. Its number is that of another one then, so there is none. */
const chosenWrap = (view: EditorView) => {
  const choice = choices.get(view);
  return choice && !deferredParts()?.isTorn(view.state, tablesIn) ? findWrap(view, choice.table) : null;
};
const tableOf = (view: EditorView) => {
  const choice = choices.get(view);
  return choice && tablesIn(view.state)[choice.table];
};

/** `join` keeps the change in the undo step of the one before it, however long ago that was; `first` begins one. */
type Step = "join" | "first" | "whole";
const dispatchChanges = (
  view: EditorView,
  edits: readonly T.Change[] | ChangeSet,
  step: Step,
  selection?: { anchor: number; head: number },
) => {
  const changes =
    edits instanceof ChangeSet
      ? edits
      : view.state.changes(
          [...edits].sort((a, b) => a.from - b.from).map((change) => ({ ...change, insert: Text.of(change.insert.split("\n")) })),
        );
  if (changes.empty || view.state.readOnly) return false;
  const host = hostOf(view);
  if (changes.newLength > (host?.maxLength ?? Infinity)) {
    host?.onError("textTooLarge");
    return false;
  }
  if (step !== "join") host?.boundary();
  own(view, () =>
    view.dispatch({
      changes,
      selection,
      annotations: [inTable.of(true), ...(step === "join" ? [] : [isolateHistory.of(step === "whole" ? "full" : "before")])],
      // CodeMirror's own history joins this event to the step before it.
      userEvent: step === "join" ? "input.type.compose" : step === "whole" ? "input.table.structure" : "input.type.table",
    }),
  );
  if (step === "whole") host?.boundary();
  return true;
};

const own = (view: EditorView, run: () => void) => {
  writing.add(view);
  try {
    run();
  } finally {
    writing.delete(view);
  }
};

const titleOf = (table: T.Table | undefined, c: number) => T.displayCell(table?.lines[0]?.cells[c]?.text ?? "");
/** Formulas name a column by its title, so they take over the new one once it is complete. */
const renameTitle = (view: EditorView, c: number, edit: NonNullable<Edit["title"]>) => {
  const table = tableOf(view);
  const rename = hostOf(view)?.formulas?.rename;
  if (rename && table && titleOf(table, c) !== edit.title) dispatchChanges(view, rename(table, c, edit), "join");
};

/** The text of the chosen cell, which the first dictated words replace as typed ones do; null while no cell is only chosen. */
export const chosenText = (view: EditorView): { from: number; to: number } | null => {
  const choice = choices.get(view);
  const cell = choice?.held && !choice.edit ? cellOf(tableOf(view), choice.a) : undefined;
  return cell ? { from: cell.from, to: cell.to } : null;
};

/** Begins to write in the chosen cell. */
const begin = (view: EditorView, choice: Choice, over: boolean): Edit => {
  const cell = cellOf(tableOf(view), choice.a);
  const { length } = view.state.doc;
  choice.b = choice.a;
  choice.reopen = undefined;
  choice.edit = {
    over,
    base: cell?.text ?? "",
    from: cell?.from ?? null,
    desc: ChangeSet.empty(length).desc,
    back: ChangeSet.empty(length),
    wrote: false,
    caret: [0, 0],
  };
  return choice.edit;
};

/** Browsers write a trailing or doubled space as U+00A0; a typed no-break space between words stays. */
const textOf = (field: HTMLElement) => (field.textContent ?? "").replace(/\u00a0(?=\s|$)|(?<=\s|^)\u00a0/g, " ");

const recover = (view: EditorView, text: string, error?: "cellRemoved") =>
  queueMicrotask(() => {
    const host = hostOf(view);
    if (text) host?.onRecovery(text);
    if (error) host?.onError(error);
  });

/** How long after the last letter a person gets back what they typed. */
const REST_MS = 1_000;
/** The fields whose cell is gone. What a person still types there comes back after this time; without one, that ends. */
const homeless = new WeakMap<HTMLElement, (after?: number) => void>();

/** Brings what the field holds into the note. */
const commit = (view: EditorView) => {
  const choice = choices.get(view),
    wrap = chosenWrap(view),
    table = tableOf(view);
  if (!choice || !wrap || !table) return;
  const field = fieldOf(wrap);
  const edit = choice.edit ?? begin(view, choice, true);
  if (waits.has(view)) {
    choice.composing = "waits";
    return show(view, wrap);
  }
  const { base, from, desc } = edit;
  const next = textOf(field);
  // The table can be drawn anew before the next moment, and the next letter has to go on here.
  edit.caret = selectionOffsets(field);
  const [anchorAt, headAt] = edit.caret;
  let changes: ChangeSet;
  /** The source of the cell with only this change, and where a place in it stands afterwards. */
  let local: string;
  let place: (at: number) => number;
  if (from === null) {
    local = T.escapeCell(next);
    const change = T.addCell(table, choice.a.r, choice.a.c, local);
    changes = view.state.changes(change ?? []);
    const start = change ? change.from + change.insert.length - 2 - local.length : 0;
    place = (at) => start + at;
  } else {
    const [change] = T.cellChanges(base, next, from);
    local = change ? base.slice(0, change.from - from) + change.insert + base.slice(change.to - from) : base;
    const localSet = ChangeSet.of(change ?? [], desc.length);
    // What others wrote meanwhile stays, and comes first where both wrote in the same place.
    changes = localSet.map(desc);
    const others = desc.mapDesc(localSet.desc, true);
    place = (at) => others.mapPos(localSet.mapPos(from, -1) + at, 1);
  }
  if (!changes.empty) {
    const host = hostOf(view);
    if (!edit.wrote) {
      if (choice.a.r === 0) edit.title = { title: titleOf(table, choice.a.c), start: table, shown: new Set() };
      edit.closeUndo = host?.groupUndo?.();
    }
    const map = T.cellDisplayMap(local);
    const position = (offset: number) => place(map.offsets[offset] ?? local.length);
    if (!dispatchChanges(view, changes, edit.wrote ? "join" : "first", { anchor: position(anchorAt), head: position(headAt) })) {
      recover(view, next);
      show(view, wrap);
      refresh(view, wrap);
      return;
    }
    edit.wrote = true;
    // The field's full extent, including a just-typed trailing space: the Markdown parser trims padding and cannot tell it apart.
    const start = from === null ? place(0) : changes.mapPos(desc.mapPos(from, -1), -1);
    const end = from === null ? start + local.length : changes.mapPos(desc.mapPos(from + base.length, 1), 1);
    sync(view, edit, start, end);
    const hit = cellAtPos(view.state, start);
    if (!hit) {
      // The key ended the row, as `~~~` does, or erasing its only letter. The person writes on in the text, at the caret.
      choices.delete(view);
      field.textContent = "";
      hide(wrap);
      view.focus();
      return;
    }
    edit.title?.shown.add(titleOf(hit.table, hit.c));
  }
  show(view, wrap);
  // What another person wrote during a composition.
  if (!edit.desc.empty) refresh(view, wrap);
  else if (T.displayCell(edit.base) !== next) write(field, edit, view.state.selection.main);
  queueSelection(view);
};

/** From now on the field stands for this part of the note. */
const sync = (view: EditorView, edit: Edit, from: number, to: number) => {
  edit.from = from;
  edit.base = view.state.sliceDoc(from, to);
  edit.desc = ChangeSet.empty(view.state.doc.length).desc;
};

/** Shows the source of the cell in the field, with the selection that the note has in it. */
const write = (field: HTMLElement, edit: Edit, { anchor, head }: { anchor: number; head: number }) => {
  const { text, offsets } = T.cellDisplayMap(edit.base);
  const offset = (pos: number) => {
    const at = offsets.findIndex((n) => n >= pos - (edit.from ?? 0));
    return at < 0 ? text.length : at;
  };
  edit.caret = [offset(anchor), offset(head)];
  if (field.textContent !== text) field.textContent = text;
  if (hasFocus(field)) placeSelection(field, ...edit.caret);
};

/** Where the caret of the field is in the note. Letters on their way can be missing there, or were just taken from another cell. */
const caretOf = ({ base, caret, desc, from }: Edit) =>
  caret.map((at) => desc.mapPos(Math.min(from! + (T.cellDisplayMap(base).offsets[at] ?? base.length), desc.length), 1));

/** After somebody else's change in the cell, or one that a command made: the field follows, and so does the caret. */
const refresh = (view: EditorView, wrap: HTMLElement, selection?: { anchor: number; head: number }) => {
  const { edit } = choices.get(view)!;
  if (!edit || edit.from === null) return;
  const { base, from, desc } = edit;
  const [anchor, head] = caretOf(edit);
  const next = selection ?? { anchor: anchor!, head: head! };
  sync(view, edit, desc.mapPos(from, -1), desc.mapPos(from + base.length, 1));
  write(fieldOf(wrap), edit, next);
};

/** Cells that the person left before the part arrived that can follow their letters. */
const left = new WeakMap<EditorView, (Place & { text: string })[]>();

/** Ends the writing in a cell; everything written there is one undo step. Says whether there was anything. */
const finish = (view: EditorView): boolean => {
  const choice = choices.get(view);
  if (choice?.composing) {
    // WebKit can end a composition after the field lost the focus.
    choice.composing = false;
    if (choice.edit || choice.field?.textContent) (waits.get(view)?.leave ?? commit)(view);
  }
  const edit = choice?.edit;
  if (!choice || !edit) return false;
  choice.edit = undefined;
  if (choice.field) choice.field.textContent = "";
  if (!edit.wrote) return false;
  const at = { ...choice.a, table: choice.table };
  const parts = deferredParts();
  if (parts) parts.leaveCell(view, edit, at);
  else left.set(view, [...(left.get(view) ?? []), { ...at, text: T.displayCell(edit.base) }]);
  if (edit.title) renameTitle(view, choice.a.c, edit.title);
  if (edit.closeUndo) edit.closeUndo();
  else hostOf(view)?.boundary();
  return true;
};

/** Escape brings back what stood in the cell. What somebody else changed there meanwhile stays. */
const cancel = (view: EditorView, wrap: HTMLElement, choice: Choice, edit: Edit) => {
  choice.composing = false;
  if (edit.wrote) own(view, () => view.dispatch({ changes: edit.back, annotations: inTable.of(true), userEvent: "input.type.compose" }));
  // The old title is back, so no formula has to follow.
  edit.title = undefined;
  finish(view);
  choose(view, wrap, choice.a);
};

/**
 * The one answer to where a cell stands after a change that somebody else made; null when it is gone. `moved`: its text was
 * written anew there, as a row or a column that moves is, and nothing that counted in the old place leads to it.
 */
const follow = (update: ViewUpdate, index: number, spot: Spot): Place | null => {
  const { changes, startState, state } = update;
  const parts = deferredParts();
  if (parts) return parts.followCell(update, tableTools, index, spot);
  // Only that part can find a row that was written anew. Until then the cell counts as gone.
  const table = tablesIn(startState)[index];
  const line = table && T.gridLine(table, spot.r);
  const cell = line?.cells[spot.c];
  const same = cell && [line!.from, ...line!.pipes].every((pos) => changes.mapPos(pos, 1, MapMode.TrackAfter) !== null);
  const hit = same ? cellAtPos(state, changes.mapPos(cell.from, 1)) : null;
  return hit && { ...hit, table: tablesIn(state).indexOf(hit.table) };
};

/** After every update: the choice stays with its cell, wherever others move it, and the field with its text. */
const followChanges = EditorView.updateListener.of((update: ViewUpdate) => {
  const { view } = update;
  const parts = deferredParts();
  parts?.followLetters(update, tableTools);
  const mine = writing.has(view);
  const cells = left.get(view);
  if (cells && !mine && update.docChanged)
    left.set(
      view,
      // Once the server has all letters, it moves them with their cell.
      hostOf(view)?.structure?.available() === false
        ? cells.filter((cell) => {
            const at = follow(update, cell.table, cell);
            return at ? Object.assign(cell, at) : recover(view, cell.text, "cellRemoved");
          })
        : [],
    );
  const choice = choices.get(view);
  const selected = !mine && update.transactions.some((tr) => tr.selection !== undefined);
  if (!choice) return void (selected && toCaret(update));
  const { edit } = choice;
  let at = !mine && update.docChanged ? follow(update, choice.table, choice.a) : null;
  if (at?.moved) {
    if (!parts!.moveEdit(update, tableTools, choice, at)) at = null;
  } else if (edit && update.docChanged) {
    const [from, to] = edit.from === null ? [] : [edit.desc.mapPos(edit.from, -1), edit.desc.mapPos(edit.from + edit.base.length, 1)];
    // A completion or dictated words are this person's own as well.
    const typed =
      from !== undefined && update.transactions.some((tr) => tr.isUserEvent("input")) && !!update.changes.touchesRange(from, to);
    edit.back = mine || typed ? update.changes.invert(update.startState.doc).compose(edit.back) : edit.back.map(update.changes.desc);
    edit.wrote ||= typed;
    edit.desc = edit.desc.composeDesc(update.changes.desc);
  }
  if (mine) return;
  const active = view.dom.ownerDocument.activeElement;
  // The focus is somewhere else already, and its event comes after this update.
  if (choice.held && active && active !== view.dom.ownerDocument.body && !active.matches(".k2b-ste-field, .k2b-ste-line-input"))
    choice.held = false;
  // The person went on in the text, so a later caret in this cell is a new one.
  if (selected && !choice.held && !edit) return void choices.delete(view);
  if (update.docChanged) {
    if (!at) {
      lose(view, choice);
      return void (selected && toCaret(update));
    }
    const b = follow(update, choice.table, choice.b);
    choice.table = at.table;
    choice.a = { r: at.r, c: at.c };
    choice.b = b && b.table === at.table ? { r: b.r, c: b.c } : choice.a;
  }
  const wrap = chosenWrap(view);
  if (!wrap) return;
  const field = fieldOf(wrap);
  // CodeMirror drew the table anew, and the browser dropped the focus with the old one.
  if (choice.held && !hasFocus(field)) inputOf(field).focus({ preventScroll: true });
  if (update.docChanged && choice.field?.dataset.state) {
    show(view, wrap);
    if (choice.held) tellCell(wrap, choice);
  }
  // The browser may have moved the caret and not said so yet.
  if (edit && !choice.composing && hasFocus(field)) edit.caret = selectionOffsets(field);
  if (edit && !edit.owed && !choice.composing && (update.docChanged || selected))
    refresh(view, wrap, selected ? update.state.selection.main : undefined);
  if (!edit?.wrote && selected && choice.held) toCaret(update, choice);
});

/**
 * Undo says where its change was, and the choice goes there. It is this person's own step, but it can come a moment later:
 * who chose another cell since, or has letters in the field, stays there. Without `choice`, their cell is gone.
 */
const toCaret = ({ state, view }: ViewUpdate, choice?: Choice) =>
  queueMicrotask(() => {
    const field = view.dom.ownerDocument.activeElement as HTMLElement;
    const hit = cellAtPos(state, state.selection.main.head);
    const target = hit && findWrap(view, tablesIn(state).indexOf(hit.table));
    const asked = undoing.get(view);
    undoing.delete(view);
    if (
      hit &&
      target &&
      choices.get(view) === choice &&
      (choice ? choice.held && !choice.composing && (asked ?? choice) === choice : homeless.has(field) && !field.textContent) &&
      (hit.r !== choice?.a.r || hit.c !== choice.a.c || target !== chosenWrap(view))
    )
      choose(view, target, hit);
    // The change was elsewhere. The person stays in the table, so the caret of the note comes back here.
    else syncSelection(view);
  });

/**
 * The chosen cell is gone. What was typed never goes to another one: the person gets it back and sees why. It can happen in
 * the middle of a word, so the field takes the rest as well, and gives it back whenever the person stops for a moment.
 */
const lose = (view: EditorView, choice: Choice) => {
  const { field, edit } = choice;
  const wrap = field?.dataset.state && field.parentElement;
  const told = choice.composing || edit;
  const text = field && (choice.composing || edit?.wrote) ? textOf(field) : "";
  choices.delete(view);
  edit?.closeUndo?.();
  if (!wrap) return;
  // What comes now goes into the field, because the line above has no cell any more.
  inputs.delete(field);
  field.textContent = "";
  hide(wrap);
  if (told) recover(view, choice.held ? "" : text, "cellRemoved");
  let timer: ReturnType<typeof setTimeout>;
  const give = () => {
    const rest = textOf(field);
    field.textContent = "";
    // Who had only chosen the cell hears of it with the first letters.
    recover(view, rest, rest && !told ? "cellRemoved" : undefined);
  };
  homeless.set(field, (after) => {
    clearTimeout(timer);
    if (after) {
      timer = setTimeout(give, after);
      if (field.isConnected || !choice.held) return;
      // The table is gone as well. Out of sight, but still there for the letters that come.
      field.style.cssText = "height:1px;overflow:hidden";
      view.dom.append(field);
      placeSelection(field, field.textContent!.length);
    } else {
      homeless.delete(field);
      give();
      if (field.parentElement === view.dom) field.remove();
    }
  });
  // A menu can still give the focus back.
  if (!choice.held) return;
  field.textContent = text;
  placeSelection(field, text.length);
  homeless.get(field)!(REST_MS);
};

/** Freezes the widths, so that nothing moves while a person writes. */
const size = (grid: HTMLTableElement) => {
  if (grid.dataset.sized) return;
  const widths = Array.from(grid.rows[0]?.cells ?? []).map((cell) => cell.getBoundingClientRect().width);
  if (!widths.every((width) => width > 0)) return;
  const columns = document.createElement("colgroup");
  for (const width of widths) {
    const column = document.createElement("col");
    column.style.width = `${width}px`;
    columns.append(column);
  }
  grid.prepend(columns);
  grid.style.width = `${widths.reduce((sum, width) => sum + width, 0)}px`;
  grid.style.tableLayout = "fixed";
  grid.dataset.sized = "1";
};

const areaOf = ({ a, b, edit }: Choice) => {
  const to = edit ? a : b;
  return { r0: Math.min(a.r, to.r), r1: Math.max(a.r, to.r), c0: Math.min(a.c, to.c), c1: Math.max(a.c, to.c) };
};

/** Lays the field over the chosen cells. It reads the page, so it comes after everything that changes it. */
const place = (view: EditorView, wrap: HTMLElement) => {
  const field = fieldOf(wrap);
  const choice = choices.get(view);
  if (!choice || !field.dataset.state) return;
  const { r0, r1, c0, c1 } = areaOf(choice);
  const first = cellAt(wrap, r0, c0)?.getBoundingClientRect(),
    last = cellAt(wrap, r1, c1)?.getBoundingClientRect();
  if (!first || !last) return;
  const box = wrap.getBoundingClientRect();
  const top = (first.top - box.top) / view.scaleY;
  Object.assign(field.style, {
    left: `${(first.left - box.left) / view.scaleX + wrap.scrollLeft}px`,
    top: `${top}px`,
    width: `${(last.right - first.left) / view.scaleX}px`,
    minHeight: `${(last.bottom - first.top) / view.scaleY}px`,
    // A source longer than its result hangs over the rows below, and never makes the grid scroll.
    maxHeight: choice.edit ? `${wrap.clientHeight - top}px` : "",
    // The first column stays above the others while they scroll, and the field, which comes after the grid, above it.
    zIndex: c0 ? "1" : "2",
  });
  deferredParts()?.cutFrame(wrap, field);
};

const labelOf = (view: EditorView, wrap: HTMLElement, { r, c }: Spot) =>
  hostOf(view)?.cellLabel(r, c, titleOf(currentTable(view, wrap) ?? undefined, c)) ?? `${r + 1}, ${c + 1}`;

const hide = (wrap: HTMLElement) => {
  delete fieldOf(wrap).dataset.state;
  delete wrap.dataset.activeR;
  delete wrap.dataset.activeC;
  delete wrap.dataset.range;
  for (const name of ["aria-selected", "data-current"])
    wrap.querySelectorAll(`[${name}]`).forEach((element) => element.removeAttribute(name));
};

/** Draws the choice. */
const show = (view: EditorView, wrap: HTMLElement) => {
  const choice = choices.get(view)!;
  const { a, edit } = choice;
  const field = fieldOf(wrap);
  const cell = cellAt(wrap, a.r, a.c);
  // If the table was drawn anew, what the person wrote goes along, also what the note does not have yet.
  if (choice.field !== field) field.textContent = choice.field?.textContent ?? "";
  choice.field = field;
  hide(wrap);
  if (!cell) return;
  size(wrap.querySelector("table")!);
  const { r0, r1, c0, c1 } = areaOf(choice);
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cellAt(wrap, r, c)?.parentElement!.setAttribute("aria-selected", "true");
  Object.assign(wrap.dataset, { activeR: a.r, activeC: a.c });
  if (r0 !== r1 || c0 !== c1) wrap.dataset.range = "";
  wrap
    .querySelectorAll(`tr[data-r="${a.r}"] .k2b-ste-rowMenu, .k2b-ste-columnMenu[data-c="${a.c}"]`)
    .forEach((grip) => grip.setAttribute("data-current", ""));
  const label = labelOf(view, wrap, choice.b);
  field.setAttribute("aria-label", edit ? label : `${label}: ${cellAt(wrap, choice.b.r, choice.b.c)?.textContent ?? ""}`);
  const state = edit || choice.composing ? (edit && !edit.over ? "open" : "over") : "chosen";
  if (edit || choice.composing) {
    const style = getComputedStyle(cell);
    for (const name of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textAlign", "padding"] as const)
      field.style[name] = style[name];
  }
  field.dataset.state = state;
  place(view, wrap);
};

/** What the menus and the bar of the editor listen to. */
const tell = (wrap: HTMLElement, name: string, detail?: object) => wrap.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
/** The menus and the bar of the editor act on this cell, and a formula shows its result once it is open. */
const tellCell = (wrap: HTMLElement, { a }: Choice) => tell(wrap, "k2b-ste-cell-focus", { cell: cellAt(wrap, a.r, a.c) });
/** Chooses a cell, or the cells from `a` to `b`. Every key goes to it from here on. */
const choose = (view: EditorView, wrap: HTMLElement, a: Spot, b = a) => {
  finish(view);
  homeless.get(fieldOf(wrap))?.();
  const t = currentTable(view, wrap);
  if (!t) return;
  const old = chosenWrap(view);
  if (old) hide(old);
  // No step at all still stays inside the table.
  const choice: Choice = { table: tableIndex(view, wrap), a: step(t, a, 0, 0), b: step(t, b, 0, 0) };
  choices.set(view, choice);
  const field = fieldOf(wrap);
  const moved = hasFocus(field);
  own(view, () => field.focus({ preventScroll: true }));
  choice.held = hasFocus(field);
  show(view, wrap);
  // The field keeps the focus, so nothing else tells a screen reader that the cell is another one.
  if (moved) field.nextElementSibling!.textContent = field.getAttribute("aria-label");
  bringIntoView(view, wrap, choice.b);
  tellCell(wrap, choice);
  queueSelection(view);
};

const bringIntoView = (view: EditorView, wrap: HTMLElement, { r, c }: Spot) => {
  const el = cellAt(wrap, r, c);
  if (!el) return;
  const bounds = wrap.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  if (c) {
    const frozen = bounds.left + (wrap.querySelector("tr > :first-child")?.getBoundingClientRect().width ?? 0);
    if (box.left < frozen) wrap.scrollLeft -= frozen - box.left;
    else if (box.right > bounds.right - 24) wrap.scrollLeft += box.right - bounds.right + 24;
  }
  const margins = view.state.facet(EditorView.scrollMargins).map((margin) => margin(view));
  const most = (side: "top" | "bottom") => Math.max(0, ...margins.map((margin) => margin?.[side] ?? 0));
  el.style.scrollMargin = `${most("top") + (deferredParts()?.lineRoom(wrap) ?? 0)}px 0 ${most("bottom")}px`;
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
  el.style.scrollMargin = "";
};

/** Opens the chosen cell with the caret at `offset` in its source, or at the end. */
const open = (view: EditorView, wrap: HTMLElement, offset?: number) => {
  const choice = choices.get(view);
  if (!choice) return;
  const edit = begin(view, choice, false);
  const text = T.displayCell(edit.base);
  const field = fieldOf(wrap);
  field.textContent = text;
  show(view, wrap);
  const at = offset ?? text.length;
  edit.caret = [at, at];
  placeSelection(field, at);
  tellCell(wrap, choice);
  queueSelection(view);
};

/** The row of totals stays the last one; the host marks it when it draws it. */
const lastRow = (wrap: HTMLElement | null, t: T.Table) => {
  const last = T.rowCount(t) - 1;
  return wrap?.querySelector(`tr[data-r="${last}"] [data-notebook-total]`) ? last - 1 : last;
};

export const tableActionEnabled = (view: EditorView, wrap: HTMLElement, action: MenuAction): boolean => {
  const t = currentTable(view, wrap);
  if (!t || view.state.readOnly) return false;
  const { r, c } = menuSpot(view, wrap, t);
  if (!actionAllowed(t, r, c, action)) return false;
  const structure = hostOf(view)?.structure;
  return !structure || structure.available() || (action === "rowBelow" && r >= lastRow(wrap, t));
};

/** Copies a whole table. While the part for it is loading, a browser can refuse the clipboard: the caller says so then. */
export const copyTable = (view: EditorView, wrap: HTMLElement, format: "table" | "markdown"): Promise<void> => {
  const parts = deferredParts();
  return parts ? parts.copyTable(view, tableTools, wrap, format) : loadDeferredParts().then(() => copyTable(view, wrap, format));
};

/** Where an action of a menu happens: in the chosen cell of this table, or else where the table begins. */
const menuSpot = (view: EditorView, wrap: HTMLElement, t: T.Table): Spot =>
  chosenWrap(view) === wrap ? choices.get(view)!.a : { r: firstRow(t), c: 0 };

/** `follow`: the cell that the action leads to is chosen afterwards. */
export const runMenuAction = (view: EditorView, wrap: HTMLElement, action: MenuAction, follow = true) => {
  const t = currentTable(view, wrap);
  if (!t) return;
  const { r, c } = menuSpot(view, wrap, t);
  runTableAction(view, t.from, r, c, action, { follow });
};

/** Structural actions also work in source mode, without a mounted table widget. */
export const runTableAction = (
  view: EditorView,
  tableFrom: number,
  r: number,
  c: number,
  action: MenuAction,
  /** `false` when the gesture already moved the caret out of the table: the result must not pull it back. */
  options: { follow?: boolean } = {},
) => {
  const at = () => tablesIn(view.state).findIndex((table) => table.from === tableFrom);
  const index = at();
  const t = tablesIn(view.state)[index];
  // A new row at the end is safe without the server, and the next letters already belong into it.
  if (!t || view.state.readOnly || action !== "rowBelow" || r < lastRow(findWrap(view, index), t)) {
    const choice = choices.get(view);
    const { doc } = view.state;
    // Others may write until it runs. The chosen cell moves along with that, any other place only counts in this text.
    const chosen = choice?.table === index && choice.a.r === r && choice.a.c === c ? choice : null;
    // It ends the writing, and the next letter would then replace what the person typed since.
    const written = chosen?.field?.textContent;
    return void later(
      view,
      action,
      () => (chosen ? choices.get(view) === chosen && chosen.field?.textContent === written : view.state.doc.eq(doc)),
      ({ changeTable }) => {
        const from = chosen ? tableOf(view)!.from : tableFrom;
        changeTable(view, tableTools, from, chosen?.a.r ?? r, chosen?.a.c ?? c, action, options);
      },
    );
  }
  // The formulas take over a changed title first.
  finish(view);
  const now = tablesIn(view.state)[at()];
  if (!now) return;
  // The new row lies between two others, so it never overlaps what changes in a formula.
  const formulas = hostOf(view)?.formulas?.move(now, { kind: "insert", axis: "row", at: r + 1 }) ?? [];
  if (!dispatchChanges(view, [...formulas, ...T.insertRow(now, r)], "whole")) return;
  const wrap = findWrap(view, at());
  if (wrap && options.follow !== false) choose(view, wrap, { r: r + 1, c });
};

const copyCells = (view: EditorView, { clipboardData: data }: ClipboardEvent): boolean => {
  const choice = choices.get(view),
    t = tableOf(view);
  if (!choice || !t || choice.edit || !data) return false;
  const area = areaOf(choice);
  const raw = cells(t)
    .slice(area.r0, area.r1 + 1)
    .map((row) => row.slice(area.c0, area.c1 + 1));
  data.setData(CELLS, JSON.stringify(raw));
  const parts = deferredParts();
  if (parts) parts.copyShown(view, tableTools, data, t, area);
  // A copy cannot wait. Until the parts are there it holds the source of the cells, which has neither tabs nor lines.
  else data.setData("text/plain", raw.map((row) => row.join("\t")).join("\n"));
  return true;
};

const clearCells = (view: EditorView, wrap: HTMLElement) => {
  const choice = choices.get(view),
    t = tableOf(view);
  if (!choice || !t) return;
  const { r0, r1, c0, c1 } = areaOf(choice);
  const { a, b } = choice;
  const changes: T.Change[] = [];
  for (let r = r0; r <= r1; r++)
    for (let c = c0; c <= c1; c++) {
      const cell = cellOf(t, { r, c });
      if (cell) changes.push(...T.cellChanges(cell.text, "", cell.from));
    }
  writeCells(view, t, changes);
  choose(view, wrap, a, b);
};

/** Changes several cells at once. Formulas take over the titles among them. */
const writeCells = (view: EditorView, t: T.Table, changes: T.Change[]) => {
  if (!dispatchChanges(view, changes, "whole")) return;
  const now = tableOf(view);
  for (let c = 0; now && c < t.columns; c++)
    if (titleOf(now, c) !== titleOf(t, c)) renameTitle(view, c, { title: titleOf(t, c), start: t, shown: new Set([titleOf(now, c)]) });
};

/** Undo and redo end the writing, and the field goes to the cell that they changed. An open cell stays open. */
const runHistory = (view: EditorView, wrap: HTMLElement, step: "undo" | "redo") => {
  const edit = choices.get(view)?.edit;
  finish(view);
  if (edit && !edit.over) open(view, wrap, edit.caret[1]);
  undoing.set(view, choices.get(view));
  hostOf(view)?.[step]();
  if (wrap.isConnected && choices.has(view)) show(view, wrap);
};

/** The next cell in one direction; `far` goes to the edge. */
const step = (t: T.Table, { r, c }: Spot, down: number, right: number, far?: boolean): Spot => ({
  r: Math.max(firstRow(t), Math.min(T.rowCount(t) - 1, far && down ? down * Infinity : r + down)),
  c: Math.max(0, Math.min(T.width(t) - 1, far && right ? right * Infinity : c + right)),
});

/** An arrow key in the text of an open cell. From its first and last place the browser would go on into the note. */
const moveInText = (view: EditorView, field: HTMLElement, { key, shiftKey, ctrlKey, metaKey }: KeyboardEvent) => {
  const line = key === "ArrowDown" || key === "ArrowUp";
  const on = key === "ArrowDown" || key === "ArrowRight";
  const [anchor] = selectionOffsets(field);
  const selection = field.ownerDocument.getSelection()!;
  own(view, () => {
    const by = metaKey ? "lineboundary" : line ? "line" : ctrlKey ? "word" : "character";
    selection.modify(shiftKey ? "extend" : "move", line ? (on ? "forward" : "backward") : on ? "right" : "left", by);
    if (field.contains(selection.focusNode)) return;
    const edge = on ? field.textContent!.length : 0;
    field.focus({ preventScroll: true });
    placeSelection(field, shiftKey ? anchor : edge, edge);
  });
};

const pressKey = (view: EditorView, wrap: HTMLElement, event: KeyboardEvent) => {
  const { key, shiftKey, altKey } = event;
  const field = fieldOf(wrap);
  // A host completion or snippet handled this key.
  if (event.defaultPrevented || isComposingKey(event) || sources.get(wrap)?.element.contains(event.target as Node)) return;
  const t = currentTable(view, wrap);
  if (!t) return;
  const mod = event.metaKey || event.ctrlKey;
  const choice = choices.get(view);
  if (key === "ContextMenu" || (key === "F10" && shiftKey)) {
    event.preventDefault();
    const cell = choice && cellAt(wrap, choice.a.r, choice.a.c);
    if (cell) tell(wrap, "k2b-ste-cell-menu", { cell });
    return;
  }
  // Preserve native selection, copy and navigation for a reader, and the keys of the grid's buttons.
  if (view.state.readOnly || event.target !== inputOf(field)) return;
  const down = Number(key === "ArrowDown") - Number(key === "ArrowUp"),
    right = Number(key === "ArrowRight") - Number(key === "ArrowLeft");
  const arrow = down !== 0 || right !== 0;
  const taken = () => {
    event.preventDefault();
    event.stopPropagation();
  };
  // Past the end of the field, WebKit deletes on in the note.
  const end = key === "Backspace" ? 0 : key === "Delete" ? field.textContent!.length : -1;
  if ((!choice || choice.edit) && selectionOffsets(field).every((offset) => offset === end)) return taken();
  if (!choice) {
    // The chosen cell is gone, and the first key chooses again.
    if (arrow || key === "Tab" || key === "Enter") {
      taken();
      choose(view, wrap, { r: 0, c: 0 });
    }
    return;
  }
  const { a, b, edit } = choice;
  /** Goes on from the chosen cell, or takes the cells up to there with Shift. */
  const go = (down: number, right: number, far?: boolean) => {
    const to = step(t, shiftKey ? b : a, down, right, far);
    choose(view, wrap, shiftKey ? a : to, to);
  };
  if (mod && !altKey) {
    const letter = key.toLowerCase();
    const format = ({ b: "bold", i: "italic", k: "link" } as const)[letter];
    if (letter === "a" && !shiftKey) {
      taken();
      // Nested contenteditables do not scope native Select All consistently.
      if (edit) placeSelection(field, 0, field.textContent!.length);
      else choose(view, wrap, { r: 0, c: 0 }, { r: Infinity, c: Infinity });
    } else if (format) {
      taken();
      formatActiveCell(view, format);
    } else if (letter === "z" || letter === "y") {
      taken();
      runHistory(view, wrap, letter === "y" || shiftKey ? "redo" : "undo");
    } else if (!shiftKey && (key === "Home" || key === "End")) {
      // The note's start or end; the browser would only move inside the field.
      taken();
      if (key === "End" && t.to === view.state.doc.length) return leave(view, wrap, "after");
      view.focus();
      view.dispatch({ selection: { anchor: key === "Home" ? 0 : view.state.doc.length }, scrollIntoView: true });
    } else if (arrow && edit) {
      taken();
      moveInText(view, inputOf(field), event);
    } else if (arrow) {
      taken();
      go(down, right, true);
    }
    return;
  }
  if (altKey) {
    if (!arrow || shiftKey) return;
    taken();
    const action = down ? (down > 0 ? "moveRowDown" : "moveRowUp") : right > 0 ? "moveColRight" : "moveColLeft";
    return runTableAction(view, t.from, a.r, a.c, action);
  }
  if (key === "Tab") {
    if (hostOf(view)?.tabMovesFocus?.()) return;
    taken();
    const width = T.width(t);
    const at = a.r * width + a.c + (shiftKey ? -1 : 1);
    if (at >= T.rowCount(t) * width) return runTableAction(view, t.from, lastRow(wrap, t), 0, "rowBelow");
    choose(view, wrap, at < firstRow(t) * width ? a : { r: Math.floor(at / width), c: at % width });
  } else if (key === "Enter") {
    taken();
    // A cell holds one line.
    if (edit && !shiftKey) choose(view, wrap, step(t, a, 1, 0));
    else if (!edit) open(view, wrap);
  } else if (key === "Escape") {
    // It closes a menu that opened without taking the focus, and the cell stays as it is.
    if (field.ownerDocument.querySelector("[data-keep-focus]")) return;
    taken();
    if (edit) cancel(view, wrap, choice, edit);
    else leave(view, wrap, "after");
  } else if (arrow) {
    // While a formula is written, the arrow keys move in it.
    taken();
    if (edit && (!edit.over || shiftKey || field.textContent!.startsWith("="))) return moveInText(view, inputOf(field), event);
    if (down && !shiftKey && step(t, a, down, 0).r === a.r) leave(view, wrap, down < 0 ? "before" : "after");
    else go(down, right);
  } else if (!edit) {
    if (key === "Home" || key === "End") {
      taken();
      go(0, key === "Home" ? -1 : 1, true);
    } else if (key === "F2") {
      taken();
      open(view, wrap);
    } else if (key === "Delete" || key === "Backspace") {
      taken();
      clearCells(view, wrap);
    }
  }
};

const cellIn = (target: EventTarget | null) =>
  target instanceof Element ? target.closest("th, td")?.querySelector<HTMLElement>(".k2b-ste-cell") : null;
/** Another cell of the same press. A pointer that hardly moved still clicks, also when the text moved below it. */
const DRAGS = 5;
const pressCell = (view: EditorView, wrap: HTMLElement, cell: HTMLElement, event: MouseEvent) => {
  const at = spotOf(cell);
  const choice = choices.get(view);
  const here = choice && chosenWrap(view) === wrap && choice.held;
  const same = here && choice.a.r === at.r && choice.a.c === at.c && choice.b.r === at.r && choice.b.c === at.c;
  event.preventDefault();
  if (event.shiftKey && here) choose(view, wrap, choice.a, at);
  // Without that part the caret goes to the end.
  else if (same && !choice.edit)
    return open(view, wrap, deferredParts()?.offsetAt(cell, T.displayCell(cell.dataset.raw ?? ""), event.clientX, event.clientY));
  else choose(view, wrap, at);
  const { a } = choices.get(view) ?? { a: at };
  const page = wrap.ownerDocument.defaultView!;
  const drag = (move: MouseEvent) => {
    // The first move after the release ends it.
    if (!move.buttons || !wrap.isConnected) return page.removeEventListener("mousemove", drag);
    if (Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < DRAGS) return;
    const over = cellIn(wrap.ownerDocument.elementFromPoint(move.clientX, move.clientY));
    const now = choices.get(view);
    if (!over || !wrap.contains(over) || !now || now.edit) return;
    const to = spotOf(over);
    if (to.r !== now.b.r || to.c !== now.b.c) choose(view, wrap, event.shiftKey ? a : now.a, to);
  };
  page.addEventListener("mousemove", drag);
};

/** The focus leaves the field or the line above. Between the two the person goes on writing. */
const leaveField = (view: EditorView, wrap: HTMLElement, { relatedTarget }: FocusEvent) => {
  const field = fieldOf(wrap);
  queueMicrotask(() => {
    // CodeMirror drew the table anew (see `followChanges`), or only the window lost the focus.
    if (!wrap.isConnected || hasFocus(field) || relatedTarget === inputOf(field)) return;
    const choice = choices.get(view);
    // The element can draw the next table by now, and the choice has the focus in another field.
    if (choice) choice.held = field.ownerDocument.activeElement === choice.field;
    // A menu gives the focus back, so the cell stays as it is.
    const to = relatedTarget ?? field.ownerDocument.activeElement;
    if (to instanceof Element && to.closest('[role="menu"], [role="dialog"], dialog, [popover]')) return;
    const end = () => {
      if (hasFocus(field)) return;
      inputs.delete(field);
      if (choice && choices.get(view) === choice && chosenWrap(view) === wrap) {
        const { edit } = choice;
        finish(view);
        // The next letter goes on where the person was, and never replaces what they wrote.
        if (edit) choice.reopen = edit.caret[1];
      }
      hide(wrap);
      field.nextElementSibling!.textContent = "";
      tell(wrap, "k2b-ste-cell-blur");
      if (!choices.get(view)?.held) hostOf(view)?.onCellSelection?.(null);
    };
    // A command that writes in the open cell can take the focus into the text and give it back at once.
    const caret = choice?.edit && view.hasFocus && cellAtPos(view.state, view.state.selection.main.head);
    if (caret && caret.r === choice.a.r && caret.c === choice.a.c) setTimeout(end);
    else end();
  });
};

/** What a person writes in the field, or in the input of the line above. */
const listenInput = (view: EditorView, wrap: HTMLElement, input: HTMLElement) => {
  const field = fieldOf(wrap);
  /**
   * The field always holds what stands in the input. Only the one of the two with the caret counts: an input method can
   * still end in the other one, whose text the note has already.
   */
  const taken = () => {
    if (inputOf(field) !== input) return false;
    if (input !== field) field.textContent = input.textContent;
    return true;
  };
  input.addEventListener("compositionstart", () => {
    const choice = choices.get(view);
    if (!choice || view.state.readOnly || !taken()) return;
    choice.composing = true;
    show(view, wrap);
  });
  // A table that goes takes the focus from its field, which gets it back at once. A press elsewhere leads somewhere.
  input.addEventListener("blur", ({ relatedTarget }) => {
    if (inputOf(field) !== input) return;
    if (relatedTarget) homeless.get(field)?.();
    else setTimeout(() => hasFocus(field) || homeless.get(field)?.());
  });
  input.addEventListener("compositionend", () => {
    if (!taken()) return;
    homeless.get(field)?.(REST_MS);
    const choice = choices.get(view);
    if (!choice?.composing) return;
    choice.composing = false;
    if (choice.edit || field.textContent) commit(view);
    else show(view, wrap);
  });
  input.addEventListener("beforeinput", (event) => {
    const { inputType } = event;
    const choice = choices.get(view);
    if (view.state.readOnly || !(choice || homeless.has(field))) return event.preventDefault();
    if (inputType === "historyUndo" || inputType === "historyRedo") {
      event.preventDefault();
      runHistory(view, wrap, inputType === "historyUndo" ? "undo" : "redo");
    } else if (/^insert(Paragraph|LineBreak)/.test(inputType)) event.preventDefault();
    else if (choice && !choice.edit && !choice.composing && inputType.startsWith("delete")) {
      // A phone sends no key for it.
      event.preventDefault();
      clearCells(view, wrap);
    }
  });
  input.addEventListener("input", (event) => {
    if (!taken()) return;
    homeless.get(field)?.(REST_MS);
    // During composition the text is provisional; the browser owns the field.
    const choice = choices.get(view);
    if (choice && !choice.composing && !(event as InputEvent).isComposing) commit(view);
  });
  // Without a selection of its own, WebKit asks first whether there is anything to copy.
  for (const name of ["beforecopy", "beforecut"] as const)
    input.addEventListener(name, (event) => {
      if (!choices.get(view)?.edit) event.preventDefault();
    });
  input.addEventListener("copy", (event) => copyCells(view, event) && event.preventDefault());
  input.addEventListener("cut", (event) => {
    if (view.state.readOnly || !copyCells(view, event)) return;
    event.preventDefault();
    clearCells(view, wrap);
  });
  input.addEventListener("paste", (event) => {
    event.preventDefault();
    const parts = deferredParts();
    if (parts) return parts.pasteCells(view, tableTools, wrap, event);
    // `clipboardLoading` keeps everything else until the parts are there.
    const text = event.clipboardData?.getData("text/plain");
    if (text && !view.state.readOnly) document.execCommand("insertText", false, text);
  });
};

/** Every event of a grid. The cells and the grips come and go, so the grid listens for them. */
const listen = (view: EditorView, wrap: HTMLElement) => {
  const field = fieldOf(wrap);
  const block = blockOf(wrap);
  block.addEventListener("mousedown", (event) => {
    const target = event.target as Element;
    if (target.closest(".k2b-ste-grip, .k2b-ste-table-add, .k2b-ste-line-menu")) return event.preventDefault();
    const cell = cellIn(target);
    if (cell && event.button === 0 && !view.state.readOnly) pressCell(view, wrap, cell, event);
  });
  block.addEventListener("click", (event) => {
    const button = (event.target as Element).closest(".k2b-ste-grip, .k2b-ste-table-add button, .k2b-ste-line-menu");
    const t = button && currentTable(view, wrap);
    if (!t) return;
    if (button.matches(".k2b-ste-addRow")) runTableAction(view, t.from, lastRow(wrap, t), 0, "rowBelow");
    else if (button.matches(".k2b-ste-addColumn")) runTableAction(view, t.from, T.rowCount(t) - 1, t.columns - 1, "colRight");
    else if (button.matches(".k2b-ste-line-menu")) {
      const { r, c } = menuSpot(view, wrap, t);
      tell(wrap, "k2b-ste-cell-menu", { cell: cellAt(wrap, r, c), anchor: button, scope: "table" });
    } else {
      const cell = cellIn(button)!;
      const at = spotOf(cell);
      const scope = button.matches(".k2b-ste-rowMenu") ? "row" : "column";
      choose(view, wrap, at, scope === "row" ? { r: at.r, c: Infinity } : { r: Infinity, c: at.c });
      tell(wrap, "k2b-ste-cell-menu", { cell, anchor: button, scope });
    }
  });
  wrap.addEventListener("contextmenu", (event) => {
    const choice = choices.get(view);
    const cell = event.target === field ? choice && cellAt(wrap, choice.a.r, choice.a.c) : cellIn(event.target);
    if (!cell) return;
    event.preventDefault();
    if (view.state.readOnly) cell.focus({ preventScroll: true });
    else if (cell.parentElement!.ariaSelected !== "true") choose(view, wrap, spotOf(cell));
    const menu = () => {
      if (cell.isConnected) tell(wrap, "k2b-ste-cell-menu", { cell, x: event.clientX, y: event.clientY });
    };
    const parts = deferredParts();
    if (parts) parts.afterRelease(view, event, menu);
    else menu();
  });
  for (const name of ["pointerover", "pointerleave"] as const)
    wrap.addEventListener(name, ({ target }) => deferredParts()?.hoverCell(wrap, field, cellIn(target)));
  wrap.addEventListener("scroll", () => {
    showEdges(wrap, wrap.scrollLeft, wrap.clientWidth, wrap.scrollWidth);
    place(view, wrap);
  });
  wrap.addEventListener("keydown", (event) => pressKey(view, wrap, event));
  wrap.addEventListener("focusin", ({ target }) => {
    if (target instanceof HTMLElement && target.matches(".k2b-ste-cell")) {
      const a = spotOf(target);
      const choice = { table: tableIndex(view, wrap), a, b: a };
      choices.set(view, choice);
      Object.assign(wrap.dataset, { activeR: a.r, activeC: a.c });
      return void tellCell(wrap, choice);
    }
    const choice = choices.get(view);
    // The element of a table that is gone can draw the next one. The letters on their way do not belong into that.
    if (target !== field || homeless.has(field) || writing.has(view) || view.state.readOnly) return;
    // From elsewhere: back to the choice, or to the cell where the note has its caret, or to the first one.
    const hit = cellAtPos(view.state, view.state.selection.main.head);
    const caret = hit && findWrap(view, tablesIn(view.state).indexOf(hit.table)) === wrap ? hit : null;
    if (choice && chosenWrap(view) === wrap && (choice.edit || !caret || (caret.r === choice.a.r && caret.c === choice.a.c))) {
      choice.held = true;
      if (choice.reopen !== undefined) return open(view, wrap, choice.reopen);
      show(view, wrap);
      if (choice.edit) placeSelection(field, ...choice.edit.caret);
      tellCell(wrap, choice);
    } else {
      choose(view, wrap, caret ?? { r: 0, c: 0 });
      // A command, such as a paste, left the caret in the text of this cell, so the next letter goes there.
      const { from, to } = view.state.selection.main;
      if (!caret || (from <= caret.cell.from && to >= caret.cell.to)) return;
      open(view, wrap);
      write(field, choices.get(view)!.edit!, view.state.selection.main);
    }
  });
  wrap.addEventListener("focusout", (event) => {
    if (event.target === field || (event.target instanceof Element && event.target.matches(".k2b-ste-cell"))) leaveField(view, wrap, event);
  });
  listenInput(view, wrap, field);
};

/** Formats the selection in the open cell, or everything in the chosen ones, instead of the hidden caret of the text. */
export const formatActiveCell = (view: EditorView, name: InlineFormat): boolean => {
  const wrap = chosenWrap(view);
  if (!wrap || (view.state.readOnly && !sources.get(wrap)?.element.contains(view.dom.ownerDocument.activeElement))) return false;
  const choice = choices.get(view);
  const field = fieldOf(wrap);
  // Who types on while it waits means these letters.
  const before = { text: textOf(field), caret: selectionOffsets(field) };
  later(
    view,
    typeof name === "string" ? name : undefined,
    () => choices.get(view) === choice,
    ({ formatCells }) => formatCells(view, tableTools, wrap, name, before),
  );
  return true;
};

/** The note's selection stands where the person is in the table, for commands, completions and other people's cursors. */
const syncSelection = (view: EditorView) => {
  const choice = choices.get(view),
    wrap = chosenWrap(view);
  const field = wrap && fieldOf(wrap);
  if (!choice || !field || choice.composing || !hasFocus(field) || view.state.readOnly) return;
  const { edit } = choice;
  const end = cellOf(tableOf(view), choice.a)?.to;
  if (edit) edit.caret = selectionOffsets(field);
  const [anchor, head] = !edit ? [end, end] : edit.from === null ? [] : caretOf(edit);
  if (anchor === undefined || head === undefined) return;
  const selection = { anchor, head };
  if (anchor !== view.state.selection.main.anchor || head !== view.state.selection.main.head) own(view, () => view.dispatch({ selection }));
  hostOf(view)?.onCellSelection?.(selection);
};
const pendingSelection = new WeakSet<EditorView>();
const queueSelection = (view: EditorView) => {
  if (pendingSelection.has(view)) return;
  pendingSelection.add(view);
  queueMicrotask(() => {
    pendingSelection.delete(view);
    syncSelection(view);
  });
};

const enterTable = (view: EditorView, down: boolean) => {
  const selection = view.state.selection.main;
  if (!selection.empty) return false;
  const line = view.state.doc.lineAt(selection.head);
  if (view.state.doc.lineAt(view.moveVertically(selection, down).head).number === line.number) return false;
  const tables = tablesIn(view.state);
  const index = tables.findIndex((t) =>
    down
      ? t.from > line.to && view.state.doc.lineAt(t.from).number === line.number + 1
      : t.to < line.from && view.state.doc.lineAt(t.to).number === line.number - 1,
  );
  const wrap = findWrap(view, index);
  if (!wrap) return false;
  if (view.state.readOnly) {
    // A reader goes into the first or the last row, whose cells take the focus themselves.
    [...wrap.querySelectorAll<HTMLElement>('.k2b-ste-cell[data-c="0"]')].at(down ? 0 : -1)?.focus();
    return true;
  }
  choose(view, wrap, { r: down ? 0 : Infinity, c: 0 });
  return true;
};

const leave = (view: EditorView, wrap: HTMLElement, where: "before" | "after") => {
  finish(view);
  const t = currentTable(view, wrap);
  if (!t) return;
  // An EOF table needs an actual paragraph to receive the caret.
  if (where === "after" && t.to === view.state.doc.length && !view.state.readOnly)
    dispatchChanges(view, [{ from: t.to, to: t.to, insert: "\n\n" }], "first");
  const anchor = where === "before" ? Math.max(0, t.from - 1) : Math.min(view.state.doc.length, t.to + 1);
  view.focus();
  own(view, () => view.dispatch({ selection: { anchor }, scrollIntoView: true }));
};

const decorate = (state: EditorState, previous: DecorationSet = Decoration.none, changes?: ChangeDesc): DecorationSet => {
  const old: DrawnHeight[] = [];
  const starts: number[] = [];
  const host = state.facet(tableHost);
  const line = host?.formulas && (!state.readOnly || host.settling?.()) ? 30 : 0;
  for (const cursor = previous.iter(); cursor.value; cursor.next()) {
    old.push(cursor.value.spec.widget.drawn);
    starts.push(changes!.mapPos(cursor.from, 1));
  }
  return Decoration.set(
    tablesIn(state).map((t, index, { length }) => {
      const shape = shapeOf(t);
      // While no table comes or goes, each one keeps its place among them, also when all of it is written anew.
      const known = old[old.length === length ? index : starts.lastIndexOf(t.from)];
      const widget = new GridWidget(t, state.readOnly, known?.shape === shape ? known : { shape, height: null, id: known?.id ?? {} }, line);
      return Decoration.replace({ widget, block: true }).range(t.from, t.to);
    }),
    true,
  );
};

/**
 * Markdown takes a line that touches a table as one of its rows, and other lines there can end the table. What a person
 * writes beside a table is text, also when it begins with a pipe, so an empty line keeps the two apart.
 */
const keepTextBeside = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(inTable) || !["input", "delete", "move"].some((event) => tr.isUserEvent(event))) return tr;
  const old = tablesIn(tr.startState).filter((table) => {
    let near = false,
      inside = false;
    tr.changes.iterChangedRanges((from, to) => {
      near ||= from <= table.to + 2 && to >= table.from - 2;
      inside ||= from < table.to && to > table.from;
    });
    return !inside && (near || tr.changes.touchesRange(table.from, table.to));
  });
  if (!old.length) return tr;
  const { startState, newDoc: doc } = tr;
  const now = scanOf(doc).tables;
  const blank = (text: string) => !text.trim();
  const gaps = new Map<number, string>();
  for (const table of old) {
    const from = tr.changes.mapPos(table.from, 1),
      to = tr.changes.mapPos(table.to, -1);
    const first = doc.lineAt(from),
      last = doc.lineAt(to);
    const next = last.number < doc.lines ? doc.line(last.number + 1) : null;
    const same = now.find((other) => other.from === from);
    if (same?.to !== to) {
      const glued = doc.sliceString(to, last.to);
      // Without a pipe at its end the last cell goes on.
      if (!blank(glued)) table.lines.at(-1)!.trailingPipe && gaps.set(to, "\n\n");
      else if (next && !blank(next.text)) gaps.set(to, "\n");
    }
    if (!same) {
      if (!blank(doc.sliceString(first.from, from))) gaps.set(from, "\n\n");
      else if (first.number > 1 && !blank(doc.line(first.number - 1).text)) gaps.set(first.from, "\n");
    }
    // The empty line below the table got its first letter, so the block after it needs another one.
    const below = startState.doc.lineAt(table.to).number + 1;
    if (below >= startState.doc.lines || !blank(startState.doc.line(below).text)) continue;
    const block = startState.doc.line(below + 1);
    const line = doc.lineAt(tr.changes.mapPos(block.from, 1));
    if (!blank(block.text) && line.number > last.number + 1 && !blank(doc.line(line.number - 1).text)) gaps.set(line.from, "\n");
  }
  if (!gaps.size) return tr;
  const changes = [...gaps].map(([from, insert]) => ({ from, insert }));
  // Taking the empty line away brings it back, so nothing happens.
  const result = ChangeSet.of(changes, doc.length).apply(doc);
  if (result.eq(startState.doc)) return [];
  return [tr, { changes, sequential: true }];
});

export const tableGrid = (): Extension => [
  clipboardLoading(hostOf, syncSelection),
  Prec.highest(
    keymap.of([
      { key: "ArrowDown", run: (view) => enterTable(view, true) },
      { key: "ArrowUp", run: (view) => enterTable(view, false) },
    ]),
  ),
  ViewPlugin.define((view) => {
    const selection = () => {
      const choice = choices.get(view);
      if (choice?.edit && !choice.composing) queueSelection(view);
    };
    view.dom.ownerDocument.addEventListener("selectionchange", selection);
    // The editor's width decides how far grids may reach beside the text and whether more columns follow.
    const resize =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            for (const wrap of view.contentDOM.querySelectorAll<HTMLElement>(".k2b-ste-table")) measureScroll(view, wrap);
          });
    resize?.observe(view.dom);
    return {
      destroy() {
        resize?.disconnect();
        view.dom.ownerDocument.removeEventListener("selectionchange", selection);
        choices.delete(view);
        hostOf(view)?.onCellSelection?.(null);
      },
    };
  }),
  StateField.define<DecorationSet>({
    create: (state) => decorate(state),
    update: (value, tr) =>
      tr.docChanged || tr.startState.readOnly !== tr.state.readOnly || syntaxTree(tr.startState) !== syntaxTree(tr.state)
        ? decorate(tr.state, value, tr.changes)
        : value,
    provide: (field) => [EditorView.decorations.from(field), EditorView.atomicRanges.of((view) => view.state.field(field))],
  }),
  keepTextBeside,
  followChanges,
];

/** What `table-changes.ts` uses of this file and its libraries. */
export const tableTools = {
  areaOf,
  bringIntoView,
  cellAt,
  cellAtPos,
  cellChanges: T.cellChanges,
  cellDisplayMap: T.cellDisplayMap,
  chosenWrap,
  cellOf,
  cells,
  ChangeSet,
  choices,
  choose,
  commit,
  currentTable,
  dispatchChanges,
  EditorSelection,
  EditorState,
  fieldOf,
  findTables: T.findTables,
  findWrap,
  finish,
  follow,
  formatLabels,
  inputOf,
  inputs,
  inTable,
  isolateHistory,
  leaveField,
  listenInput,
  lose,
  MapMode,
  open,
  own,
  placeSelection,
  pressKey,
  queueSelection,
  recover,
  renderCell,
  scrollMargins: EditorView.scrollMargins,
  selectionOffsets,
  show,
  sources,
  sync,
  tableHost,
  tableOf,
  tablesIn,
  Text,
  textOf,
  titleOf,
  waits,
  write,
  writeCells,
  writing,
};
export type TableTools = typeof tableTools;

/** What `table-source.ts` uses. A function, so that an editor without that part does not carry it. */
const sourceTools = () => ({
  ...tableTools,
  ...{ displayCell: T.displayCell, scanTables, shapeOf, tableIssues },
  ...{ Compartment, EditorView, history, historyKeymap, keymap },
});
export type SourceTools = ReturnType<typeof sourceTools>;
