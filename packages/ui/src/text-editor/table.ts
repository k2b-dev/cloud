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
import {
  convertClipboardHtml,
  htmlClipboardReady,
  inspectClipboard,
  loadHtmlClipboard,
  openTableSource,
  parseClipboardHtml,
} from "./clipboard";
import { clipboardLoading } from "./clipboard-loading";
import { formatLabels, formatMarker, type InlineFormat, inlineFormat } from "./format";
import { markdownLanguage } from "./language";
import * as T from "./markdown-table";
import { scanTables, type TableScan, tableIssues } from "./table-scan";

export type TableTarget = { tableFrom: number; rowFrom: number; columnFrom: number; row: number; column: number };
/** Resolve a server-returned identity against the current document immediately before focus. */
export type TableFocusTarget = () => TableTarget | null;
export type TableHost = {
  undo: () => void;
  redo: () => void;
  boundary: () => void;
  /** Opens an undo step; the returned function closes it as one, whatever pauses or other people's changes came between. */
  groupUndo?: () => () => void;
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
  actionLabel?: (action: "rowMenu" | "columnMenu" | "addRow" | "addColumn" | "emptyCell") => string;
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
  onError: (code: "structureUnavailable" | "structureFailed" | "pasteTooLarge" | "textTooLarge" | "cellRemoved") => void;
  onRecovery: (text: string) => void;
  /** The focus of a cell is separate from CodeMirror contentDOM focus; collaboration maps these offsets to its own cursor. */
  onCellSelection?: (selection: { anchor: number; head: number } | null) => void;
  onDroppedImages?: (count: number, files: File[]) => void;
  maxLength: number;
  maxPasteCells: number;
  /** App-owned presentation, e.g. formula results. Called only outside the active cell. */
  renderCell?: (element: HTMLElement, raw: string, table: T.Table, row: number, column: number) => void;
  /** An app with formulas edits them where rows or columns change their place or a column gets another title. */
  formulas?: {
    move: T.MoveFormulas;
    rename: T.RenameFormulas;
  };
};
export type MenuAction = T.MenuAction;

export const tableHost = Facet.define<TableHost, TableHost | null>({ combine: (v) => v[0] ?? null });

type Spot = { r: number; c: number };
/** What a person writes in the chosen cell: from the first letter, or from opening it, until they leave it. */
type Edit = {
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
  /** The title of a column before the first change, for the formulas that name it. */
  title?: { title: string; start: T.Table; shown: Set<string> };
  closeUndo?: () => void;
};
/** The chosen cells of one table: `a` takes the letters, and the range goes on to `b`. */
type Choice = {
  table: number;
  a: Spot;
  b: Spot;
  edit?: Edit;
  composing?: boolean;
  /** The field has the focus, also when CodeMirror just drew its table anew. */
  held?: boolean;
  /** This person asked for the change that comes next, so the choice may go to a neighbor without a word. */
  expected?: boolean;
};
const choices = new WeakMap<EditorView, Choice>();
/** The table itself writes or selects, so the choice is already right. */
const writing = new WeakSet<EditorView>();
/** A change that the table makes in itself, also where its last row ends. */
const inTable = Annotation.define<true>();
const pendingContextMenus = new WeakMap<EditorView, AbortController>();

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

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[ch]};`);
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
  const render = view.state.facet(tableHost)?.renderCell;
  if (render) render(element, raw, table, row, column);
  else element.innerHTML = renderInline(raw);
};

const cellAt = (dom: HTMLElement, r: number, c: number) => dom.querySelector<HTMLElement>(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`);

const selectionOffsets = (el: HTMLElement): [number, number] => {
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

const placeSelection = (el: HTMLElement, anchor: number, head = anchor) => {
  el.focus({ preventScroll: true });
  const selection = el.ownerDocument.getSelection();
  const text = el.firstChild;
  if (!selection) return;
  if (text?.nodeType === Node.TEXT_NODE) {
    const length = text.textContent?.length ?? 0;
    selection.setBaseAndExtent(text, Math.max(0, Math.min(anchor, length)), text, Math.max(0, Math.min(head, length)));
  } else selection.setBaseAndExtent(el, 0, el, 0);
};

export const hasHeader = (t: T.Table) => t.lines[0]!.cells.some((cell) => cell.text.length > 0);
const firstRow = (t: T.Table) => (hasHeader(t) ? 0 : 1);
const shapeOf = (t: T.Table) => `${T.rowCount(t)}x${T.width(t)}:${firstRow(t)}`;
const renderedDocuments = new WeakMap<HTMLElement, Text>();
/** The height a table was last drawn with, handed from widget to widget while its shape stays. */
type DrawnHeight = { shape: string; height: number | null };
const drawnHeights = new WeakMap<HTMLElement, DrawnHeight>();
const paddingLeft = (element: HTMLElement | null) => (element ? Number.parseFloat(getComputedStyle(element).paddingLeft) : 0);
/**
 * How far the grid may reach left of the text: its grip gutter and the first
 * cell's padding sit there, so cell text lines up with the paragraphs. It
 * never reaches past the first ancestor that clips, which would cut the grips.
 */
const bleed = (view: EditorView, wrap: HTMLElement): number => {
  const content = view.contentDOM;
  // A plain line: one of a list or a quote is indented. Without any, an empty one says where the text begins.
  let line = content.querySelector<HTMLElement>(':scope > [class="cm-line"]');
  const probe = line ? null : wrap.appendChild(document.createElement("div"));
  if (probe) {
    probe.className = "cm-line";
    line = probe;
  }
  const wanted = paddingLeft(wrap) + paddingLeft(wrap.querySelector(".k2b-ste-cell")) - paddingLeft(line);
  probe?.remove();
  const start = content.getBoundingClientRect().left + paddingLeft(content);
  let limit = 0;
  for (let element = content.parentElement; element; element = element.parentElement)
    if (getComputedStyle(element).overflowX !== "visible") {
      limit = element.getBoundingClientRect().left + element.clientLeft;
      break;
    }
  return Math.max(0, Math.min(wanted, Math.floor(start - limit)));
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
      bleed: bleed(view, wrap),
      height: wrap.getBoundingClientRect().height / view.scaleY,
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
      wrap.toggleAttribute("data-scrolled", left > 0);
      wrap.toggleAttribute("data-more", left + width < total - 1);
      if (wrap.style.getPropertyValue("--k2b-ste-bleed") === `${bleed}px`) return;
      wrap.style.setProperty("--k2b-ste-bleed", `${bleed}px`);
      // The grid has another width now, so its height and its scrollbar can be others too.
      measureScroll(view, wrap);
    },
  });

class GridWidget extends WidgetType {
  constructor(
    readonly table: T.Table,
    readonly readOnly: boolean,
    readonly drawn: DrawnHeight,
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
    listen(view, wrap);
    renderedDocuments.set(wrap, view.state.doc);
    drawnHeights.set(wrap, this.drawn);
    setEditable(wrap, !this.readOnly, view);
    measureScroll(view, wrap);
    // Text in the final font can be narrower, and nothing else would measure the grid again.
    void document.fonts?.ready.then(() => measureScroll(view, wrap));
    return wrap;
  }
  override updateDOM(dom: HTMLElement, view: EditorView) {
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
    if (reshaped)
      dom.dispatchEvent(
        new CustomEvent("k2b-ste-table-structure", {
          bubbles: true,
          detail: { rows: T.rowCount(this.table), columns: this.table.columns },
        }),
      );
    return true;
  }
  override destroy(dom: HTMLElement) {
    const source = sources.get(dom);
    if (source) {
      const draft = source.editor.state.doc.toString();
      if (draft !== source.base) queueMicrotask(() => source.recover(draft));
      source.cleanup();
      source.editor.destroy();
      sources.delete(dom);
    }
  }
  override ignoreEvent() {
    return true;
  }
  // Every rebuild replaces the widget, and CodeMirror then takes this height for tables outside the drawn range too.
  // A guess there would shift every line below them, so a table that was drawn keeps its real height.
  override get estimatedHeight() {
    return this.drawn.height ?? (T.rowCount(this.table) - firstRow(this.table)) * 41 + 16;
  }
}

type SourceSession = {
  element: HTMLElement;
  editor: EditorView;
  base: string;
  recover: (text: string) => void;
  readOnly: Compartment;
  cleanup: () => void;
  pending: boolean;
};
const sources = new WeakMap<HTMLElement, SourceSession>();

/**
 * What the source editor uses of this file and its libraries: with imports of its own, the bundler would split them all.
 * A function, so that an editor without the source editor does not carry them.
 */
const sourceTools = () => ({
  ...{ Compartment, EditorState, EditorView, history, historyKeymap, keymap },
  ...{ applyChanges: T.applyChanges, cellChanges: T.cellChanges, completeColumns: T.completeColumns, displayCell: T.displayCell },
  ...{ findTables: T.findTables, gridLine: T.gridLine, rowCount: T.rowCount, scanTables, shapeOf, tableIssues },
  ...{ cellAtPos, currentTable, sources, tableHost },
  chosen: (view: EditorView) => choices.get(view)?.a,
  choose: (view: EditorView, wrap: HTMLElement, spot: Spot) => choose(view, wrap, spot),
  finish: (view: EditorView) => finish(view),
  focusTableTarget: (view: EditorView, target: TableTarget | null) => focusTableTarget(view, target),
  replace: (view: EditorView, changes: T.Change[]) => dispatchChanges(view, changes, "whole"),
});
export type SourceTools = ReturnType<typeof sourceTools>;
/** Opens the Markdown of one table in its place. That editor loads with the first focus. */
export const editTableSource = (view: EditorView, wrap: HTMLElement): void => {
  if (htmlClipboardReady()) return openTableSource(view, wrap, sourceTools());
  loadHtmlClipboard().then(
    () => wrap.isConnected && editTableSource(view, wrap),
    () => view.state.facet(tableHost)?.onError("structureFailed"),
  );
};

const setEditable = (wrap: HTMLElement, on: boolean, view: EditorView) => {
  // While the document opens, the grid keeps the look and the room of one that can be edited.
  const looksEditable = on || view.state.facet(tableHost)?.settling?.() === true;
  const source = sources.get(wrap);
  if (source && source.editor.state.readOnly !== (!on || source.pending))
    source.editor.dispatch({ effects: source.readOnly.reconfigure(EditorState.readOnly.of(!on || source.pending)) });
  wrap.querySelectorAll<HTMLButtonElement>(".k2b-ste-grip, .k2b-ste-table-add button").forEach((button) => {
    const structure = view.state.facet(tableHost)?.structure;
    // A row can already be asked for while the document opens: the host keeps the press until then.
    const usable = button.classList.contains("k2b-ste-addRow") ? looksEditable : on;
    button.disabled = !usable || (button.classList.contains("k2b-ste-addColumn") && !!structure && !structure.available());
    button.hidden = !looksEditable;
  });
  const grid = wrap.querySelector("table");
  const readonly = looksEditable ? "0" : "1";
  if (wrap.dataset.readonly !== readonly) wrap.dataset.readonly = readonly;
  // The rest stays until this changes. A new grid does not have it yet.
  if (grid?.getAttribute("aria-readonly") === String(!on)) return;
  grid?.setAttribute("aria-readonly", String(!on));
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
  wrap.querySelectorAll<HTMLElement>(".k2b-ste-cell").forEach((cell) => {
    if (on) for (const name of ["role", "tabindex", "aria-label", "aria-readonly", "aria-keyshortcuts"]) cell.removeAttribute(name);
    else {
      const { r, c } = spotOf(cell);
      cell.setAttribute("role", "textbox");
      cell.setAttribute("aria-readonly", "true");
      cell.setAttribute("aria-keyshortcuts", "Shift+F10");
      cell.setAttribute("aria-label", labelOf(view, wrap, { r, c }));
      // Exactly one grid entry point.
      cell.tabIndex = cell === wrap.querySelector(".k2b-ste-cell") ? 0 : -1;
    }
  });

/** As wide as the widest row, so text beyond the header's columns stays visible (never hidden). */
const cells = (t: T.Table) => {
  const columns = T.width(t);
  return Array.from({ length: T.rowCount(t) }, (_, r) => Array.from({ length: columns }, (_, c) => T.gridLine(t, r)?.cells[c]?.text ?? ""));
};

type GridText = Pick<TableHost, "cellLabel" | "actionLabel">;

/**
 * A grid's table and its add buttons. `page` draws the cells of a page without a browser: they have their content and
 * the same box, and none of what only editing needs.
 */
export const gridHtml = (t: T.Table, text: GridText | null, page?: (raw: string, row: number, column: number) => string): string => {
  const grid = cells(t);
  const label = (action: Parameters<NonNullable<TableHost["actionLabel"]>>[0], fallback: string) =>
    escapeHtml(text?.actionLabel?.(action) ?? fallback);
  // Grips sit in the gutters outside the grid and stay out of the Tab order; Shift+F10 is the key path.
  // Full icon names: icon subsets keep only the names that appear in the bundle.
  const grip = (kind: "rowMenu" | "columnMenu", c: number) =>
    page
      ? ""
      : `<button type="button" tabindex="-1" class="k2b-ste-grip k2b-ste-${kind}" data-c="${c}" aria-label="${label(kind, kind === "rowMenu" ? "Row menu" : "Column menu")}" aria-haspopup="menu"><i class="ti ${kind === "rowMenu" ? "ti-grip-vertical" : "ti-grip-horizontal"}" aria-hidden="true"></i></button>`;
  const rows = grid.map((row, r) => {
    if (r < firstRow(t)) return "";
    const tag = r === 0 ? "th" : "td";
    const drawn = row.map((raw, c) => {
      // A cell beyond the header's columns: email renderers drop it, so it is marked for review.
      const extra = c >= t.columns && (T.gridLine(t, r)?.cells.length ?? 0) > c ? ' data-extra="1"' : "";
      const placeholder = r === 1 && c === 0 && !raw ? ` data-placeholder="${label("emptyCell", "Type or paste cells")}"` : "";
      const place = page ? "" : ` data-r="${r}" data-c="${c}"`;
      const role = page ? "" : ` role="${r === 0 ? "columnheader" : "gridcell"}"`;
      return `<${tag} style="text-align: ${t.align[c] ?? "left"}"${extra}${role}><div class="k2b-ste-cell"${place}${placeholder}>${page?.(raw, r, c) ?? ""}</div>${c === 0 ? grip("rowMenu", c) : ""}${r === firstRow(t) ? grip("columnMenu", c) : ""}</${tag}>`;
    });
    return page ? `<tr>${drawn.join("")}</tr>` : `<tr data-r="${r}" role="row">${drawn.join("")}</tr>`;
  });
  const plus = '<i class="ti ti-plus" aria-hidden="true"></i>';
  const row = label("addRow", "Row");
  const field = page
    ? ""
    : '<div class="k2b-ste-field" role="textbox" spellcheck="true" aria-keyshortcuts="Shift+F10"></div><span class="k2b-ste-announcement" aria-live="polite"></span>';
  // The parser of a page puts rows into a table body of its own.
  return `<table${page ? "" : ' role="grid"'}><tbody>${rows.join("")}</tbody></table>${field}<div class="k2b-ste-table-add"><button type="button" class="k2b-ste-addRow" aria-label="+ ${row}">${plus}${row}</button><button type="button" class="k2b-ste-addColumn"${page ? " disabled" : ""} aria-label="${label("addColumn", "Column")}">${plus}</button></div>`;
};

/** The parts of a grid; its cells are still empty. */
const gridParts = (view: EditorView, t: T.Table, wrap: HTMLElement) => {
  const template = document.createElement("template");
  template.innerHTML = gridHtml(t, view.state.facet(tableHost));
  wrap.dataset.header = String(hasHeader(t));
  return document.importNode(template.content, true);
};
const buildGrid = (view: EditorView, t: T.Table, wrap: HTMLElement) => {
  const parts = gridParts(view, t, wrap);
  fillCells(view, t, parts, true);
  return parts;
};

/** Another number of rows or columns: what is new comes from a grid of that shape, and everything else stays where it is. */
const reshape = (view: EditorView, t: T.Table, wrap: HTMLElement) => {
  const next = gridParts(view, t, wrap).querySelector("table")!;
  const table = wrap.querySelector("table")!;
  const [body, fresh] = [table.tBodies[0]!, next.tBodies[0]!];
  if (table.rows[0]?.cells.length !== next.rows[0]?.cells.length && table.dataset.sized) {
    // Another number of columns finds its widths anew.
    table.querySelector("colgroup")?.remove();
    table.removeAttribute("style");
    delete table.dataset.sized;
  }
  const rowsOf = (part: Element) => part.querySelectorAll<HTMLTableRowElement>(":scope > tr");
  const rowOf = (part: Element, r?: string) => part.querySelector<HTMLTableRowElement>(`:scope > tr[data-r="${r}"]`);
  for (const row of rowsOf(body)) if (!rowOf(fresh, row.dataset.r)) row.remove();
  rowsOf(fresh).forEach((row, at) => {
    const old = rowOf(body, row.dataset.r);
    if (!old) return body.insertBefore(row, body.children[at] ?? null);
    while (old.cells.length > row.cells.length) old.lastElementChild!.remove();
    [...row.cells].forEach((cell, c) => {
      const same = old.cells[c];
      if (!same) return old.append(cell);
      // Only the first row has the handles of the columns.
      const [grip, wanted] = [same.querySelector(".k2b-ste-columnMenu"), cell.querySelector(".k2b-ste-columnMenu")];
      if (!wanted) grip?.remove();
      else if (!grip) same.append(wanted);
    });
  });
  // What is new has to learn whether it can be written in.
  table.removeAttribute("aria-readonly");
};

/** Draws the cells whose text changed; `all` also asks for those that may depend on other cells. */
const fillCells = (view: EditorView, t: T.Table, root: ParentNode, all: boolean) => {
  const grid = cells(t);
  const host = view.state.facet(tableHost);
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

const fieldOf = (wrap: HTMLElement) => wrap.querySelector<HTMLElement>(":scope > .k2b-ste-field")!;
const spotOf = (cell: HTMLElement): Spot => ({ r: Number(cell.dataset.r), c: Number(cell.dataset.c) });
const cellOf = (t: T.Table | undefined, { r, c }: Spot) => t && T.gridLine(t, r)?.cells[c];
const chosenWrap = (view: EditorView) => {
  const choice = choices.get(view);
  return choice ? findWrap(view, choice.table) : null;
};
const tableOf = (view: EditorView) => {
  const choice = choices.get(view);
  return choice && tablesIn(view.state)[choice.table];
};

/** `join` keeps the change in the undo step of the one before it, however long ago that was; `first` begins one. */
type Step = "join" | "first" | "whole";
const dispatchChanges = (view: EditorView, changes: readonly T.Change[], step: Step, selection?: { anchor: number; head: number }) => {
  if (!changes.length || view.state.readOnly) return false;
  const host = view.state.facet(tableHost);
  const length = view.state.doc.length + changes.reduce((n, c) => n + c.insert.length - (c.to - c.from), 0);
  if (length > (host?.maxLength ?? Infinity)) {
    host?.onError("textTooLarge");
    return false;
  }
  if (step !== "join") host?.boundary();
  own(view, () =>
    view.dispatch({
      changes: [...changes].sort((a, b) => a.from - b.from).map((change) => ({ ...change, insert: Text.of(change.insert.split("\n")) })),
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

/** The host's change for this choice is on its way. */
const expectChange = (view: EditorView) => {
  const choice = choices.get(view);
  if (choice) choice.expected = true;
};

const titleOf = (table: T.Table | undefined, c: number) => T.displayCell(table?.lines[0]?.cells[c]?.text ?? "");
/** Formulas name a column by its title, so they take over the new one once it is complete. */
const renameTitle = (view: EditorView, c: number, edit: NonNullable<Edit["title"]>) => {
  const table = tableOf(view);
  const rename = view.state.facet(tableHost)?.formulas?.rename;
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
    const host = view.state.facet(tableHost);
    if (text) host?.onRecovery(text);
    if (error) host?.onError(error);
  });

/** Brings what the field holds into the note. */
const commit = (view: EditorView) => {
  const choice = choices.get(view),
    wrap = chosenWrap(view),
    table = tableOf(view);
  if (!choice || !wrap || !table) return;
  const field = fieldOf(wrap);
  const edit = choice.edit ?? begin(view, choice, true);
  const { base, from, desc } = edit;
  const next = textOf(field);
  const [anchorAt, headAt] = selectionOffsets(field);
  let changes: T.Change[];
  /** The source of the cell with only this change, and where a place in it stands afterwards. */
  let local: string;
  let place: (at: number) => number;
  if (from === null) {
    local = T.escapeCell(next);
    changes = T.setCellText(table, choice.a.r, choice.a.c, local);
    const change = changes[0];
    const start = change ? change.from + change.insert.length - 2 - local.length : 0;
    place = (at) => start + at;
  } else {
    changes = T.mappedCellChanges(base, next, from, desc);
    const localChanges = T.cellChanges(base, next, from);
    local = T.applyChanges(
      base,
      localChanges.map((change) => ({ ...change, from: change.from - from, to: change.to - from })),
    );
    const localSet = ChangeSet.of(localChanges, desc.length);
    const others = desc.mapDesc(localSet.desc);
    place = (at) => others.mapPos(localSet.mapPos(from, -1) + at, 1);
  }
  if (changes.length) {
    const host = view.state.facet(tableHost);
    if (!edit.wrote) {
      if (choice.a.r === 0) edit.title = { title: titleOf(table, choice.a.c), start: table, shown: new Set() };
      edit.closeUndo = host?.groupUndo?.();
    }
    const map = T.cellDisplayMap(local);
    const position = (offset: number) => place(map.offsets[offset] ?? local.length);
    const before = view.state;
    if (!dispatchChanges(view, changes, edit.wrote ? "join" : "first", { anchor: position(anchorAt), head: position(headAt) })) {
      recover(view, next);
      show(view, wrap);
      refresh(view, wrap);
      return;
    }
    edit.wrote = true;
    // The field's full extent, including a just-typed trailing space: the Markdown parser trims padding and cannot tell it apart.
    const set = before.changes(changes);
    const start = from === null ? place(0) : set.mapPos(desc.mapPos(from, -1), -1);
    const end = from === null ? start + local.length : set.mapPos(desc.mapPos(from + base.length, 1), 1);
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
  if (field.ownerDocument.activeElement === field) placeSelection(field, ...edit.caret);
};

/** After somebody else's change in the cell, or one that a command made: the field follows, and so does the caret. */
const refresh = (view: EditorView, wrap: HTMLElement, selection?: { anchor: number; head: number }) => {
  const { edit } = choices.get(view)!;
  if (!edit || edit.from === null) return;
  const { base, from, desc } = edit;
  const { offsets } = T.cellDisplayMap(base);
  const caret = (at: number) => desc.mapPos(from + (offsets[at] ?? base.length), 1);
  const [anchor, head] = edit.caret;
  const next = selection ?? { anchor: caret(anchor), head: caret(head) };
  sync(view, edit, desc.mapPos(from, -1), desc.mapPos(from + base.length, 1));
  write(fieldOf(wrap), edit, next);
};

/** Ends the writing in a cell; everything written there is one undo step. Says whether there was anything. */
const finish = (view: EditorView): boolean => {
  const choice = choices.get(view);
  if (choice?.composing) {
    // WebKit can end a composition after the field lost the focus.
    choice.composing = false;
    commit(view);
  }
  const edit = choice?.edit;
  if (!choice || !edit) return false;
  choice.edit = undefined;
  const wrap = chosenWrap(view);
  if (wrap) fieldOf(wrap).textContent = "";
  if (!edit.wrote) return false;
  if (edit.title) renameTitle(view, choice.a.c, edit.title);
  if (edit.closeUndo) edit.closeUndo();
  else view.state.facet(tableHost)?.boundary();
  return true;
};

/** Escape brings back what stood in the cell. What somebody else changed there meanwhile stays. */
const cancel = (view: EditorView, wrap: HTMLElement, choice: Choice, edit: Edit) => {
  if (edit.wrote) own(view, () => view.dispatch({ changes: edit.back, annotations: inTable.of(true), userEvent: "input.type.compose" }));
  // The old title is back, so no formula has to follow.
  edit.title = undefined;
  finish(view);
  choose(view, wrap, choice.a);
};

/** Where a cell stands after a change that somebody else made; null when it is gone. */
const follow = (update: ViewUpdate, index: number, { r, c }: Spot): (Spot & { table: number; again: boolean }) | null => {
  const old = tablesIn(update.startState)[index];
  const line = old && T.gridLine(old, r);
  if (!old || !line) return null;
  const { doc } = update.state;
  const tables = tablesIn(update.state);
  const alive = (pos: number) => update.changes.mapPos(pos, 1, MapMode.TrackAfter);
  const source = (from: T.Line) => update.startState.sliceDoc(from.from, from.to);
  let start = alive(line.pipes[0] ?? line.from);
  let again = false;
  if (start === null) {
    // Moving a row deletes it and writes it again: the nearest equal one is this row.
    const text = source(line);
    const place = update.changes.mapPos(line.from);
    let near = Infinity;
    for (const table of tables)
      if (T.rowCount(table) === T.rowCount(old))
        for (const next of table.lines)
          if (doc.sliceString(next.from, next.to) === text && Math.abs(next.from - place) < near) {
            near = Math.abs(next.from - place);
            start = next.from;
          }
    if (start === null) return null;
    again = true;
  }
  const hit = cellAtPos(update.state, start + 1) ?? cellAtPos(update.state, start);
  if (!hit) return null;
  const at = { table: tables.indexOf(hit.table), r: hit.r, again };
  if (again) return { ...at, c };
  // A pipe tells the column. A row without this cell yet asks the line below the titles.
  const own = line.cells[c] ? line : old.lines[1]!;
  const next = line.cells[c] ? T.gridLine(hit.table, hit.r)! : hit.table.lines[1]!;
  const lead = Number(own.leadingPipe);
  const right = own.pipes[c + lead],
    left = own.pipes[c + lead - 1];
  const pipe = alive(right ?? left ?? own.from);
  if (pipe === null) return null;
  const column =
    right === undefined && left === undefined ? 0 : next.pipes.indexOf(pipe) - Number(next.leadingPipe) + Number(right === undefined);
  // Moving a column writes the texts of two neighbors into each other's cells.
  const texts = (table: T.Table, c: number) => table.lines.map((line) => line.cells[c]?.text).join("|");
  if (texts(hit.table, column) !== texts(old, c))
    for (const other of [column - 1, column + 1])
      if (texts(hit.table, other) === texts(old, c) && texts(hit.table, column) === texts(old, other - column + c))
        return { ...at, c: other, again: true };
  return column < 0 ? null : { ...at, c: column };
};

/** After every update: the choice stays with its cell, wherever others move it, and the field with its text. */
const followChanges = EditorView.updateListener.of((update: ViewUpdate) => {
  const { view } = update;
  const choice = choices.get(view);
  if (!choice) return;
  const { edit } = choice;
  const mine = writing.has(view);
  const selected = !mine && update.transactions.some((tr) => tr.selection !== undefined);
  if (edit && update.docChanged) {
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
  if (choice.held && active && active !== view.dom.ownerDocument.body && !active.matches(".k2b-ste-field")) choice.held = false;
  // The person went on in the text, so a later caret in this cell is a new one.
  if (selected && !choice.held && !edit) return void choices.delete(view);
  if (update.docChanged) {
    const at = follow(update, choice.table, choice.a);
    if (!at) return lose(view, choice);
    const b = follow(update, choice.table, choice.b);
    choice.table = at.table;
    choice.a = { r: at.r, c: at.c };
    choice.b = b && b.table === at.table ? { r: b.r, c: b.c } : choice.a;
    if (edit && at.again) {
      const cell = cellOf(tableOf(view), choice.a)!;
      sync(view, edit, cell.from, cell.to);
    }
  }
  const wrap = chosenWrap(view);
  if (!wrap) return;
  const field = fieldOf(wrap);
  if (choice.held && active !== field) {
    // CodeMirror drew the table anew, and the browser dropped the focus with the old one.
    if (edit) field.textContent = T.displayCell(edit.base);
    field.focus({ preventScroll: true });
  }
  // The browser may have moved the caret and not said so yet.
  if (edit && !choice.composing && active === field) edit.caret = selectionOffsets(field);
  if (edit && !choice.composing && (update.docChanged || selected)) refresh(view, wrap, selected ? update.state.selection.main : undefined);
  if (update.docChanged && field.dataset.state) {
    show(view, wrap);
    if (choice.held) tellCell(wrap, choice);
  }
  // Undo says where its change was.
  if (!edit && selected && choice.held)
    queueMicrotask(() => {
      const hit = cellAtPos(view.state, view.state.selection.main.head);
      const target = hit && findWrap(view, tablesIn(view.state).indexOf(hit.table));
      if (hit && target && choice.held && choices.get(view) === choice && (hit.r !== choice.a.r || hit.c !== choice.a.c || target !== wrap))
        choose(view, target, hit);
      // The change was elsewhere. The person stays in the table, so the caret of the note comes back here.
      else syncSelection(view);
    });
});

/** The chosen cell is gone. What was typed never goes to another one: the person gets it back and sees why. */
const lose = (view: EditorView, choice: Choice) => {
  const wrap = [...view.contentDOM.querySelectorAll<HTMLElement>(".k2b-ste-table")].find((wrap) => fieldOf(wrap).dataset.state);
  const field = wrap && fieldOf(wrap);
  const text = field && (choice.composing || choice.edit?.wrote) ? textOf(field) : "";
  choices.delete(view);
  if (!wrap || !field) return;
  field.textContent = "";
  hide(wrap);
  if (choice.expected && !text) queueMicrotask(() => wrap.isConnected && choice.held && choose(view, wrap, choice.a));
  else recover(view, text, "cellRemoved");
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
};

const labelOf = (view: EditorView, wrap: HTMLElement, { r, c }: Spot) =>
  view.state.facet(tableHost)?.cellLabel(r, c, titleOf(currentTable(view, wrap) ?? undefined, c)) ?? `${r + 1}, ${c + 1}`;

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
  hide(wrap);
  if (!cell) return;
  size(wrap.querySelector("table")!);
  const { r0, r1, c0, c1 } = areaOf(choice);
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) cellAt(wrap, r, c)?.parentElement!.setAttribute("aria-selected", "true");
  wrap.dataset.activeR = String(a.r);
  wrap.dataset.activeC = String(a.c);
  if (r0 !== r1 || c0 !== c1) wrap.dataset.range = "";
  wrap
    .querySelectorAll(`tr[data-r="${a.r}"] .k2b-ste-rowMenu, .k2b-ste-columnMenu[data-c="${a.c}"]`)
    .forEach((grip) => grip.setAttribute("data-current", ""));
  const label = labelOf(view, wrap, choice.b);
  field.setAttribute("aria-label", edit ? label : `${label}: ${cellAt(wrap, choice.b.r, choice.b.c)?.textContent ?? ""}`);
  const state = edit || choice.composing ? (edit && !edit.over ? "open" : "over") : "chosen";
  if (edit || choice.composing) {
    const { fontFamily, fontSize, fontWeight, lineHeight, letterSpacing, textAlign, padding } = getComputedStyle(cell);
    Object.assign(field.style, { fontFamily, fontSize, fontWeight, lineHeight, letterSpacing, textAlign, padding });
  }
  field.dataset.state = state;
  place(view, wrap);
};

/** The menus and the bar of the editor act on this cell, and a formula shows its result once it is open. */
const tellCell = (wrap: HTMLElement, { a }: Choice) =>
  wrap.dispatchEvent(new CustomEvent("k2b-ste-cell-focus", { bubbles: true, detail: { cell: cellAt(wrap, a.r, a.c) } }));
/** Chooses a cell, or the cells from `a` to `b`. Every key goes to it from here on. */
const choose = (view: EditorView, wrap: HTMLElement, a: Spot, b = a) => {
  finish(view);
  const t = currentTable(view, wrap);
  if (!t) return;
  const inside = ({ r, c }: Spot) => ({
    r: Math.max(firstRow(t), Math.min(r, T.rowCount(t) - 1)),
    c: Math.max(0, Math.min(c, T.width(t) - 1)),
  });
  const old = chosenWrap(view);
  if (old && old !== wrap) hide(old);
  const choice: Choice = { table: tableIndex(view, wrap), a: inside(a), b: inside(b) };
  choices.set(view, choice);
  const field = fieldOf(wrap);
  const moved = field.ownerDocument.activeElement === field;
  own(view, () => field.focus({ preventScroll: true }));
  choice.held = field.ownerDocument.activeElement === field;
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
  const frozen = c > 0 ? (wrap.querySelector("tr > :first-child")?.getBoundingClientRect().width ?? 0) : 0;
  if (c > 0 && box.left < bounds.left + frozen) wrap.scrollLeft -= bounds.left + frozen - box.left;
  else if (c > 0 && box.right > bounds.right - 16) wrap.scrollLeft += box.right - bounds.right + 16;
  const margins = view.state.facet(EditorView.scrollMargins).map((margin) => margin(view));
  const most = (side: "top" | "bottom") => Math.max(0, ...margins.map((margin) => margin?.[side] ?? 0));
  el.style.scrollMargin = `${most("top")}px 0 ${most("bottom")}px`;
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

/** The place in the source that is drawn at this point. */
const offsetAt = (cell: HTMLElement, x: number, y: number): number => {
  const raw = T.displayCell(cell.dataset.raw ?? "");
  const document = cell.ownerDocument;
  const caret = document.caretPositionFromPoint?.(x, y);
  const range = caret ? null : document.caretRangeFromPoint?.(x, y);
  const [node, offset] = caret ? [caret.offsetNode, caret.offset] : [range?.startContainer, range?.startOffset ?? 0];
  // The result of a formula has no place in its source.
  if (!node || !cell.contains(node) || raw.startsWith("=")) return raw.length;
  const before = document.createRange();
  before.selectNodeContents(cell);
  before.setEnd(node, offset);
  // The signs of the source are not drawn, so its letters are found one after another.
  let at = 0;
  for (const letter of before.toString()) {
    const next = raw.indexOf(letter, at);
    if (next < 0) return raw.length;
    at = next + letter.length;
  }
  return at;
};

/** The row of totals stays the last one; the host marks it when it draws it. */
const lastRow = (wrap: HTMLElement | null, t: T.Table) => {
  const last = T.rowCount(t) - 1;
  return wrap?.querySelector(`tr[data-r="${last}"] [data-notebook-total]`) ? last - 1 : last;
};

/** Source identities, never visual row indexes, decide menu and shortcut boundaries. */
const actionAllowed = (t: T.Table, r: number, c: number, action: MenuAction): boolean => {
  if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= T.rowCount(t) || c < 0 || c >= T.width(t)) return false;
  switch (action) {
    case "rowAbove":
    case "deleteRow":
      return r > 0;
    case "moveRowUp":
      return r > 1;
    case "moveRowDown":
      return r > 0 && r < T.rowCount(t) - 1;
    case "deleteCol":
      return t.columns > 1 || c >= t.columns;
    case "moveColLeft":
    case "moveColRight":
      return (
        c < t.columns && (action === "moveColLeft" ? c > 0 : c < t.columns - 1) && t.lines.every((line) => line.cells.length === t.columns)
      );
    case "toggleHeader":
      return hasHeader(t) || !!(t.lines[2]?.cells.some((cell) => cell.text) && t.lines[2].cells.length <= t.columns);
    default:
      return true;
  }
};

export const tableActionEnabled = (view: EditorView, wrap: HTMLElement, action: MenuAction): boolean => {
  const t = currentTable(view, wrap),
    choice = choices.get(view);
  if (!t || !choice || view.state.readOnly || !actionAllowed(t, choice.a.r, choice.a.c, action)) return false;
  const structure = view.state.facet(tableHost)?.structure;
  return !structure || structure.available() || (action === "rowBelow" && choice.a.r >= lastRow(wrap, t));
};

/** What a person reads in these cells, with computed values and without controls. */
const shownCells = (view: EditorView, t: T.Table, { r0, r1, c0, c1 }: ReturnType<typeof areaOf>) =>
  cells(t)
    .slice(r0, r1 + 1)
    .map((row, r) =>
      row.slice(c0, c1 + 1).map((raw, c) => {
        const element = view.dom.ownerDocument.createElement("div");
        renderCell(view, element, raw, t, r + r0, c + c0);
        element
          .querySelectorAll('button, [role="button"], [aria-hidden="true"], [hidden], script, style, template')
          .forEach((node) => node.remove());
        return element.textContent ?? "";
      }),
    );
const tsv = (grid: string[][]) =>
  grid.map((row) => row.map((value) => (/[\t\r\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)).join("\t")).join("\n");
const tableHtml = (grid: string[][], header: boolean) =>
  `<table>${grid
    .map((row, r) => {
      const tag = header && r === 0 ? "th" : "td";
      return `<tr>${row.map((value) => `<${tag}>${escapeHtml(value)}</${tag}>`).join("")}</tr>`;
    })
    .join("")}</table>`;

/** Copy the visible table through the browser clipboard, with spreadsheet and rich-text payloads. */
export const copyTable = async (view: EditorView, wrap: HTMLElement, format: "table" | "markdown"): Promise<void> => {
  const t = currentTable(view, wrap);
  if (!t) throw new Error("Table is no longer available");
  if (format === "markdown") {
    await navigator.clipboard.writeText(view.state.sliceDoc(t.from, t.to));
    return;
  }
  const grid = shownCells(view, t, { r0: firstRow(t), r1: T.rowCount(t) - 1, c0: 0, c1: T.width(t) - 1 });
  const text = tsv(grid);
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write)
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([tableHtml(grid, hasHeader(t))], { type: "text/html" }),
      }),
    ]);
  else await navigator.clipboard.writeText(text);
};

export const runMenuAction = (view: EditorView, wrap: HTMLElement, action: MenuAction) => {
  const t = currentTable(view, wrap);
  const choice = choices.get(view);
  if (t && choice) runTableAction(view, t.from, choice.a.r, choice.a.c, action);
};

/** No ordinal fallback: only a freshly resolved table/row/column can receive focus. */
const focusTableTarget = (view: EditorView, target: TableTarget | null) => {
  if (!target || !view.dom.isConnected || view.state.readOnly) return;
  const tables = tablesIn(view.state);
  const index = tables.findIndex((table) => table.from === target.tableFrom);
  const table = tables[index];
  if (
    !table ||
    target.row < firstRow(table) ||
    T.gridLine(table, target.row)?.from !== target.rowFrom ||
    table.lines[0]?.cells[target.column]?.from !== target.columnFrom
  )
    return;
  const wrap = findWrap(view, index);
  if (wrap) choose(view, wrap, { r: target.row, c: target.column });
};

/** How long an action waits for the server to have what was typed just before it. */
const SENT_WITHIN_MS = 3_000;

/** The server plans an action only in a text it knows, so an action right after typing waits for that. */
const whenSent = (view: EditorView, index: number, r: number, c: number, action: MenuAction, options: { follow?: boolean }) => {
  const read = () => {
    const table = tablesIn(view.state)[index];
    return table && { from: table.from, source: view.state.sliceDoc(table.from, table.to) };
  };
  const before = read()?.source;
  const until = Date.now() + SENT_WITHIN_MS;
  const focused = view.dom.ownerDocument.activeElement;
  const check = () => {
    const host = view.state.facet(tableHost);
    if (!host?.structure || !view.dom.isConnected) return;
    const table = read();
    // Another change came first: the row and column may be others now, and the person can press the keys again.
    if (!table || table.source !== before) return host.onError("structureFailed");
    const follow = options.follow !== false && view.dom.ownerDocument.activeElement === focused;
    if (host.structure.available()) runTableAction(view, table.from, r, c, action, { follow });
    else if (Date.now() < until) setTimeout(check, 50);
    else host.onError("structureUnavailable");
  };
  setTimeout(check, 50);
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
  // The formulas take over a changed title first, so the action moves formulas that name their columns.
  const wrote = finish(view);
  const tables = tablesIn(view.state);
  const index = tables.findIndex((table) => table.from === tableFrom);
  const t = tables[index];
  if (!t || view.state.readOnly || !actionAllowed(t, r, c, action)) return;
  const host = view.state.facet(tableHost);
  // F3 A: only a new row at the end is safe without the server.
  if (host?.structure && !(action === "rowBelow" && r >= lastRow(findWrap(view, index), t))) {
    if (wrote && !host.structure.available()) return whenSent(view, index, r, c, action, options);
    if (!host.structure.available()) {
      host.onError("structureUnavailable");
      return;
    }
    const row = T.gridLine(t, r);
    const column = t.lines[0]?.cells[Math.min(c, t.columns - 1)];
    if (!row || !column) {
      host.onError("structureFailed");
      return;
    }
    expectChange(view);
    // A new user gesture while waiting owns the caret. Remote redraws do not.
    const interactionRoot = view.dom;
    let follow = options.follow !== false,
      settled = false;
    const relinquish = () => {
      follow = false;
    };
    const finish = () => {
      settled = true;
      interactionRoot.removeEventListener("pointerdown", relinquish, true);
      interactionRoot.removeEventListener("keydown", relinquish, true);
    };
    queueMicrotask(() => {
      if (settled) return;
      interactionRoot.addEventListener("pointerdown", relinquish, true);
      interactionRoot.addEventListener("keydown", relinquish, true);
    });
    // Invocation is synchronous so a host can capture CRDT anchors before any await.
    try {
      void host.structure
        .perform(action, { tableFrom: t.from, rowFrom: row.from, columnFrom: column.from, row: r, column: c })
        .then((resolve) => {
          const focused = view.dom.ownerDocument.activeElement;
          const ownsFocus =
            !focused ||
            focused === view.dom.ownerDocument.body ||
            view.dom.contains(focused) ||
            focused.closest(".k2b-gesture-menu__sheet-menu");
          if (follow && ownsFocus && resolve) focusTableTarget(view, resolve());
        })
        .catch(() => host.onError("structureFailed"))
        .finally(finish);
    } catch {
      finish();
      host.onError("structureFailed");
    }
    return;
  }
  const ops: Record<MenuAction, (source: string, t: T.Table) => T.Change[]> = {
    completeColumns: (_, t) => T.completeColumns(t),
    rowAbove: (_, t) => T.insertRow(t, Math.max(0, r - 1)),
    rowBelow: (_, t) => T.insertRow(t, r),
    colLeft: (_, t) => T.insertColumn(t, c),
    colRight: (_, t) => T.insertColumn(t, c + 1),
    deleteRow: (_, t) => T.deleteRow(t, r),
    deleteCol: (_, t) => T.deleteColumn(t, c),
    moveRowUp: (source, t) => T.moveRow(source, t, r, r - 1),
    moveRowDown: (source, t) => T.moveRow(source, t, r, r + 1),
    moveColLeft: (_, t) => T.moveColumn(t, c, c - 1),
    moveColRight: (_, t) => T.moveColumn(t, c, c + 1),
    toggleHeader: (source, t) => T.toggleHeader(source, t),
    deleteTable: (_, t) => T.deleteTable(t),
    alignLeft: (_, t) => T.setAlign(t, c, "left"),
    alignCenter: (_, t) => T.setAlign(t, c, "center"),
    alignRight: (_, t) => T.setAlign(t, c, "right"),
  };
  const step = T.stepOf(t, action, r, c);
  const { cells, structure } = T.planWithCells(view.state.doc.toString(), t, (step && host?.formulas?.move(t, step)) ?? [], ops[action]);
  const next = {
    moveRowUp: [r - 1, c],
    moveRowDown: [r + 1, c],
    moveColLeft: [r, c - 1],
    moveColRight: [r, c + 1],
    toggleHeader: [hasHeader(t) ? r + 1 : Math.max(0, r - 1), c],
    rowAbove: [r === 0 ? 1 : r, c],
    rowBelow: [r + 1, c],
    colLeft: [r, c],
    colRight: [r, c + 1],
    deleteRow: [Math.max(1, r - 1), c],
    deleteCol: [r, Math.max(0, c - 1)],
  } as Record<string, [number, number]>;
  if (!dispatchChanges(view, [...cells, ...structure], "whole") || options.follow === false) return;
  if (action === "deleteTable") {
    choices.delete(view);
    view.focus();
    view.dispatch({ selection: { anchor: Math.min(t.from, view.state.doc.length) } });
    return;
  }
  const target = next[action] ?? [r, c];
  const wrap = findWrap(view, index);
  // A modal sheet makes the grid inert. The choice still follows, and the focus returns when the sheet closes.
  if (wrap) choose(view, wrap, { r: target[0]!, c: target[1]! });
};

/** The raw content of copied cells, beside what they show: a formula stays one. */
const CELLS = "application/x-k2b-cells";

const copyCells = (view: EditorView, event: ClipboardEvent): boolean => {
  const choice = choices.get(view),
    t = tableOf(view);
  if (!choice || !t || choice.edit || !event.clipboardData) return false;
  const area = areaOf(choice);
  const shown = shownCells(view, t, area);
  const one = area.r0 === area.r1 && area.c0 === area.c1;
  event.preventDefault();
  event.clipboardData.setData("text/plain", one ? shown[0]![0]! : tsv(shown));
  if (!one) event.clipboardData.setData("text/html", tableHtml(shown, area.r0 === 0));
  const raw = cells(t).slice(area.r0, area.r1 + 1);
  event.clipboardData.setData(CELLS, JSON.stringify(raw.map((row) => row.slice(area.c0, area.c1 + 1))));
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

/** Cells one paste may write; larger blocks are refused visibly instead of running thousands of transactions. */
const MAX_PASTE_CELLS = 2000;

/** `raw`: the cells hold source, as the table's own copy does, not the text a person reads. */
const pasteGrid = (view: EditorView, wrap: HTMLElement, at: Spot, grid: string[][], raw = false) => {
  const host = view.state.facet(tableHost);
  const cellCount = grid.reduce((n, row) => n + row.length, 0);
  if (view.state.readOnly) return;
  if (cellCount > (host?.maxPasteCells ?? MAX_PASTE_CELLS)) {
    host?.onError("pasteTooLarge");
    wrap.dispatchEvent(new CustomEvent("k2b-ste-paste-too-large", { bubbles: true, detail: { cells: cellCount, max: MAX_PASTE_CELLS } }));
    return;
  }
  const initial = currentTable(view, wrap);
  if (!initial) return;
  // One transaction gives paste a single undo step and avoids a partial paste.
  const before = view.state.sliceDoc(initial.from, initial.to);
  let text = before;
  let composed = ChangeSet.empty(text.length);
  let t = T.findTables(text)[0]!;
  const apply = (changes: T.Change[]) => {
    const set = ChangeSet.of(
      changes.map((change) => ({ ...change, insert: Text.of(change.insert.split("\n")) })),
      text.length,
    );
    text = set.apply(Text.of(text.split("\n"))).toString();
    composed = composed.compose(set);
    t = T.findTables(text)[0]!;
  };
  const columns = at.c + Math.max(...grid.map((row) => row.length));
  const wider = columns > initial.columns;
  while (t.columns < columns) apply(T.insertColumn(t, t.columns));
  const missing = at.r + grid.length - T.rowCount(t);
  if (missing > 0) apply(T.insertRow(t, T.rowCount(t) - 1).map((change) => ({ ...change, insert: change.insert.repeat(missing) })));
  if (grid.some((row, i) => T.gridLine(t, at.r + i)!.cells.length < at.c + row.length)) apply(T.completeColumns(t));
  apply(grid.flatMap((row, i) => row.flatMap((value, j) => T.setCellText(t, at.r + i, at.c + j, raw ? value : T.escapeCell(value)))));
  if (wider && host?.structure) {
    // Only the host adds columns to a table that others write in.
    const { available, replaceSource } = host.structure;
    if (!replaceSource || !available()) return host.onError("structureUnavailable");
    const [header] = initial.lines;
    expectChange(view);
    replaceSource({ tableFrom: initial.from, rowFrom: header!.from, columnFrom: header!.cells[0]!.from, row: 0, column: 0 }, before, text, {
      row: at.r,
      column: at.c,
    }).then(
      (resolve) => resolve && focusTableTarget(view, resolve()),
      () => host.onError("structureFailed"),
    );
    return;
  }
  const changes: T.Change[] = [];
  composed.iterChanges((from, to, _newFrom, _newTo, insert) =>
    changes.push({ from: initial.from + from, to: initial.from + to, insert: insert.toString() }),
  );
  writeCells(view, initial, changes);
  choose(view, wrap, at, { r: at.r + grid.length - 1, c: columns - 1 });
};

const paste = (view: EditorView, wrap: HTMLElement, event: ClipboardEvent) => {
  event.preventDefault();
  const data = event.clipboardData;
  const choice = choices.get(view);
  if (view.state.readOnly || !data || !choice) return;
  const host = view.state.facet(tableHost);
  const clipboard = inspectClipboard(data, { maxLength: host?.maxLength ?? Infinity, maxPasteCells: host?.maxPasteCells ?? 2000 });
  if ("error" in clipboard) return host?.onError(clipboard.error);
  const { html, text, images, files } = clipboard;
  if (images) host?.onDroppedImages?.(images, files);
  const copied: string[][] | null = data.getData(CELLS) ? JSON.parse(data.getData(CELLS)) : null;
  const grid = copied ?? (html ? htmlTableGrid(html) : null) ?? T.parseTsv(text);
  const inline = ((html && convertClipboardHtml(html, false)?.markdown) || text).replace(/\s*\r?\n\s*/g, " ");
  const { r0, r1, c0, c1 } = areaOf(choice);
  if (choice.edit && !(grid && (grid.length > 1 || grid[0]!.length > 1))) document.execCommand("insertText", false, inline);
  else if (grid && (grid.length > 1 || grid[0]!.length > 1)) {
    finish(view);
    pasteGrid(view, wrap, { r: r0, c: c0 }, grid, !!copied);
  } else if (copied || inline) {
    // One value fills every chosen cell.
    const value = copied?.[0]?.[0] ?? inline;
    pasteGrid(
      view,
      wrap,
      { r: r0, c: c0 },
      Array.from({ length: r1 - r0 + 1 }, () => Array.from({ length: c1 - c0 + 1 }, () => value)),
      !!copied,
    );
  }
};

/** Undo and redo end the writing, and the field goes to the cell that they changed. */
const runHistory = (view: EditorView, wrap: HTMLElement, step: "undo" | "redo") => {
  finish(view);
  expectChange(view);
  view.state.facet(tableHost)?.[step]();
  if (wrap.isConnected && choices.has(view)) show(view, wrap);
};

/** The next cell in one direction; `far` goes to the edge. */
const step = (t: T.Table, { r, c }: Spot, down: number, right: number, far = false): Spot => ({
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
    if (cell) wrap.dispatchEvent(new CustomEvent("k2b-ste-cell-menu", { bubbles: true, detail: { cell } }));
    return;
  }
  // Preserve native selection, copy and navigation for a reader, and the keys of the grid's buttons.
  if (view.state.readOnly || event.target !== field) return;
  const down = Number(key === "ArrowDown") - Number(key === "ArrowUp"),
    right = Number(key === "ArrowRight") - Number(key === "ArrowLeft");
  const arrow = down !== 0 || right !== 0;
  const taken = () => {
    event.preventDefault();
    event.stopPropagation();
  };
  if (!choice) {
    // The chosen cell is gone, and the first key chooses again.
    if (arrow || key === "Tab" || key === "Enter") {
      taken();
      choose(view, wrap, { r: 0, c: 0 });
    }
    return;
  }
  const { a, b, edit } = choice;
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
      moveInText(view, field, event);
    } else if (arrow) {
      taken();
      const to = step(t, shiftKey ? b : a, down, right, true);
      choose(view, wrap, shiftKey ? a : to, to);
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
    if (view.state.facet(tableHost)?.tabMovesFocus?.()) return;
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
    taken();
    if (edit) cancel(view, wrap, choice, edit);
    else leave(view, wrap, "after");
  } else if (arrow) {
    // While a formula is written, the arrow keys move in it.
    taken();
    if (edit && (!edit.over || shiftKey || field.textContent!.startsWith("="))) return moveInText(view, field, event);
    const to = step(t, shiftKey ? b : a, down, right);
    if (shiftKey) choose(view, wrap, a, to);
    else if (down && to.r === a.r) leave(view, wrap, down < 0 ? "before" : "after");
    else choose(view, wrap, to);
  } else if (!edit) {
    if (key === "Home" || key === "End") {
      taken();
      const to = step(t, shiftKey ? b : a, 0, key === "Home" ? -1 : 1, true);
      choose(view, wrap, shiftKey ? a : to, to);
    } else if (key === "F2") {
      taken();
      open(view, wrap);
    } else if (key === "Delete" || key === "Backspace") {
      taken();
      clearCells(view, wrap);
    }
  }
};

/** Another cell of the same press. A pointer that hardly moved still clicks, also when the text moved below it. */
const DRAGS = 5;
const pressCell = (view: EditorView, wrap: HTMLElement, cell: HTMLElement, event: MouseEvent) => {
  const at = spotOf(cell);
  const choice = choices.get(view);
  const here = choice && chosenWrap(view) === wrap && choice.held;
  const same = here && choice.a.r === at.r && choice.a.c === at.c && choice.b.r === at.r && choice.b.c === at.c;
  event.preventDefault();
  if (event.shiftKey && here) choose(view, wrap, choice.a, at);
  else if (same && !choice.edit) return open(view, wrap, offsetAt(cell, event.clientX, event.clientY));
  else choose(view, wrap, at);
  const { a } = choices.get(view) ?? { a: at };
  const page = wrap.ownerDocument.defaultView!;
  const drag = new AbortController();
  page.addEventListener("mouseup", () => drag.abort(), { signal: drag.signal });
  page.addEventListener(
    "mousemove",
    (move) => {
      if (!move.buttons || !wrap.isConnected) return drag.abort();
      if (Math.max(Math.abs(move.clientX - event.clientX), Math.abs(move.clientY - event.clientY)) < DRAGS) return;
      const over = wrap.ownerDocument
        .elementFromPoint(move.clientX, move.clientY)
        ?.closest("th, td")
        ?.querySelector<HTMLElement>(".k2b-ste-cell");
      const now = choices.get(view);
      if (!over || !wrap.contains(over) || !now || now.edit) return;
      const to = spotOf(over);
      if (to.r !== now.b.r || to.c !== now.b.c) choose(view, wrap, event.shiftKey ? a : now.a, to);
    },
    { signal: drag.signal },
  );
};

/** Every event of a grid. The cells and the grips come and go, so the grid listens for them. */
const listen = (view: EditorView, wrap: HTMLElement) => {
  const field = fieldOf(wrap);
  const cellIn = (target: EventTarget | null) =>
    target instanceof Element ? (target.closest("th, td")?.querySelector<HTMLElement>(".k2b-ste-cell") ?? null) : null;
  wrap.addEventListener("mousedown", (event) => {
    const target = event.target as Element;
    if (target.closest(".k2b-ste-grip, .k2b-ste-table-add")) return event.preventDefault();
    const cell = cellIn(target);
    if (cell && event.button === 0 && !view.state.readOnly) pressCell(view, wrap, cell, event);
  });
  wrap.addEventListener("click", (event) => {
    const button = (event.target as Element).closest(".k2b-ste-grip, .k2b-ste-table-add button");
    const t = button && currentTable(view, wrap);
    if (!t) return;
    if (button.matches(".k2b-ste-addRow")) runTableAction(view, t.from, lastRow(wrap, t), 0, "rowBelow");
    else if (button.matches(".k2b-ste-addColumn")) runTableAction(view, t.from, T.rowCount(t) - 1, t.columns - 1, "colRight");
    else {
      const cell = cellIn(button)!;
      const at = spotOf(cell);
      const scope = button.matches(".k2b-ste-rowMenu") ? "row" : "column";
      choose(view, wrap, at, scope === "row" ? { r: at.r, c: Infinity } : { r: Infinity, c: at.c });
      wrap.dispatchEvent(new CustomEvent("k2b-ste-cell-menu", { bubbles: true, detail: { cell, anchor: button, scope } }));
    }
  });
  wrap.addEventListener("contextmenu", (event) => {
    const choice = choices.get(view);
    const cell = event.target === field ? choice && cellAt(wrap, choice.a.r, choice.a.c) : cellIn(event.target);
    if (!cell) return;
    event.preventDefault();
    pendingContextMenus.get(view)?.abort();
    if (view.state.readOnly) cell.focus({ preventScroll: true });
    else if (cell.parentElement!.ariaSelected !== "true") choose(view, wrap, spotOf(cell));
    const menu = () => {
      if (cell.isConnected)
        wrap.dispatchEvent(new CustomEvent("k2b-ste-cell-menu", { bubbles: true, detail: { cell, x: event.clientX, y: event.clientY } }));
    };
    // WebKit fires contextmenu on right-button down. Opening a native popover
    // then lets that same press dismiss it on release. Chrome fires after up.
    if (event.button === 2 && (event.buttons & 2) !== 0) {
      const pending = new AbortController();
      const { signal } = pending;
      pendingContextMenus.set(view, pending);
      const document = wrap.ownerDocument;
      document.addEventListener(
        "mouseup",
        (release) => {
          if (release.button !== 2) return;
          pending.abort();
          menu();
        },
        { signal },
      );
      document.addEventListener("pointercancel", () => pending.abort(), { signal });
      document.defaultView?.addEventListener("blur", () => pending.abort(), { signal });
    } else menu();
  });
  wrap.addEventListener("pointerover", (event) => {
    const cell = cellIn(event.target);
    if (cell)
      wrap
        .querySelectorAll<HTMLElement>(".k2b-ste-columnMenu")
        .forEach((grip) => grip.toggleAttribute("data-hovered", grip.dataset.c === cell.dataset.c));
  });
  wrap.addEventListener("pointerleave", () => {
    wrap.querySelectorAll<HTMLElement>(".k2b-ste-columnMenu").forEach((grip) => delete grip.dataset.hovered);
  });
  wrap.addEventListener("scroll", () => {
    wrap.toggleAttribute("data-scrolled", wrap.scrollLeft > 0);
    wrap.toggleAttribute("data-more", wrap.scrollLeft + wrap.clientWidth < wrap.scrollWidth - 1);
    place(view, wrap);
  });
  wrap.addEventListener("keydown", (event) => pressKey(view, wrap, event));
  wrap.addEventListener("focusin", ({ target }) => {
    if (target instanceof HTMLElement && target.matches(".k2b-ste-cell")) {
      choices.set(view, { table: tableIndex(view, wrap), a: spotOf(target), b: spotOf(target) });
      wrap.dataset.activeR = target.dataset.r;
      wrap.dataset.activeC = target.dataset.c;
      wrap.dispatchEvent(new CustomEvent("k2b-ste-cell-focus", { bubbles: true, detail: { cell: target } }));
      return;
    }
    const choice = choices.get(view);
    if (target !== field || writing.has(view) || view.state.readOnly) return;
    // From elsewhere: back to the choice, or to the cell where the note has its caret, or to the first one.
    const hit = cellAtPos(view.state, view.state.selection.main.head);
    const caret = hit && findWrap(view, tablesIn(view.state).indexOf(hit.table)) === wrap ? hit : null;
    if (choice && chosenWrap(view) === wrap && (choice.edit || !caret || (caret.r === choice.a.r && caret.c === choice.a.c))) {
      choice.held = true;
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
  wrap.addEventListener("focusout", ({ target, relatedTarget }) => {
    if (target !== field && !(target instanceof Element && target.matches(".k2b-ste-cell"))) return;
    queueMicrotask(() => {
      // CodeMirror drew the table anew (see `followChanges`), or only the window lost the focus.
      if (!wrap.isConnected || field.ownerDocument.activeElement === field) return;
      const choice = choices.get(view);
      if (choice) choice.held = false;
      // A menu gives the focus back, so the cell stays as it is.
      const to = relatedTarget ?? field.ownerDocument.activeElement;
      if (to instanceof Element && to.closest('[role="menu"], [role="dialog"], dialog, [popover]')) return;
      const end = () => {
        if (field.ownerDocument.activeElement === field) return;
        if (choice && choices.get(view) === choice && chosenWrap(view) === wrap) finish(view);
        hide(wrap);
        field.nextElementSibling!.textContent = "";
        wrap.dispatchEvent(new CustomEvent("k2b-ste-cell-blur", { bubbles: true }));
        if (!choices.get(view)?.held) view.state.facet(tableHost)?.onCellSelection?.(null);
      };
      // A command that writes in the open cell can take the focus into the text and give it back at once.
      const caret = choice?.edit && view.hasFocus && cellAtPos(view.state, view.state.selection.main.head);
      if (caret && caret.r === choice.a.r && caret.c === choice.a.c) setTimeout(end);
      else end();
    });
  });
  /** The cell is gone, and an input method still wrote. */
  const giveBack = () => {
    recover(view, textOf(field));
    field.textContent = "";
  };
  field.addEventListener("compositionstart", () => {
    const choice = choices.get(view);
    if (!choice || view.state.readOnly) return;
    choice.composing = true;
    show(view, wrap);
  });
  field.addEventListener("compositionend", () => {
    const choice = choices.get(view);
    if (!choice) return giveBack();
    if (!choice.composing) return;
    choice.composing = false;
    if (choice.edit || field.textContent) commit(view);
    else show(view, wrap);
  });
  field.addEventListener("beforeinput", (event) => {
    const { inputType } = event;
    const choice = choices.get(view);
    if (view.state.readOnly || !choice) return event.preventDefault();
    if (inputType === "historyUndo" || inputType === "historyRedo") {
      event.preventDefault();
      runHistory(view, wrap, inputType === "historyUndo" ? "undo" : "redo");
    } else if (/^insert(Paragraph|LineBreak)/.test(inputType)) event.preventDefault();
    else if (!choice.edit && !choice.composing && inputType.startsWith("delete")) {
      // A phone sends no key for it.
      event.preventDefault();
      clearCells(view, wrap);
    }
  });
  field.addEventListener("input", (event) => {
    // During composition the text is provisional; the browser owns the field.
    if ((event as InputEvent).isComposing || choices.get(view)?.composing) return;
    if (choices.has(view)) commit(view);
    else giveBack();
  });
  // Without a selection of its own, WebKit asks first whether there is anything to copy.
  for (const name of ["beforecopy", "beforecut"] as const)
    field.addEventListener(name, (event) => {
      if (!choices.get(view)?.edit) event.preventDefault();
    });
  field.addEventListener("copy", (event) => copyCells(view, event));
  field.addEventListener("cut", (event) => {
    if (!view.state.readOnly && copyCells(view, event)) clearCells(view, wrap);
  });
  field.addEventListener("paste", (event) => paste(view, wrap, event));
};

/** Formats the selection in the open cell, or everything in the chosen ones, instead of the hidden caret of the text. */
export const formatActiveCell = (view: EditorView, name: InlineFormat): boolean => {
  const choice = choices.get(view);
  const wrap = chosenWrap(view);
  const table = tableOf(view);
  const source = wrap && sources.get(wrap);
  if (source?.element.contains(view.dom.ownerDocument.activeElement)) {
    if (!view.state.readOnly && !source.editor.state.readOnly) source.editor.dispatch(inlineFormat(source.editor.state, name));
    return true;
  }
  if (!choice || !wrap || !table || view.state.readOnly) return false;
  const { edit } = choice;
  const field = fieldOf(wrap);
  if (edit && field.ownerDocument.activeElement === field) edit.caret = selectionOffsets(field);
  let doc = view.state.doc;
  let first = ChangeSet.empty(doc.length);
  const ranges: ReturnType<typeof EditorSelection.range>[] = [];
  if (edit && edit.from !== null) {
    const { offsets } = T.cellDisplayMap(edit.base);
    const position = (offset: number) => edit.from! + (offsets[offset] ?? edit.base.length);
    ranges.push(EditorSelection.range(position(edit.caret[0]), position(edit.caret[1])));
  } else {
    const { r0, r1, c0, c1 } = areaOf(choice);
    const one = r0 === r1 && c0 === c1;
    let t = table;
    if (one && !cellOf(t, choice.a)) {
      // A short row gets its cell together with the format.
      first = view.state.changes(T.setCellText(t, r0, c0, ""));
      doc = first.apply(doc);
      t = T.findTables(doc.toString()).find(({ from }) => from === table.from)!;
    }
    const marker = formatMarker(name);
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        const cell = cellOf(t, { r, c });
        if (!cell || (!cell.text && !one)) continue;
        // A cell that has the format already loses it.
        const inside = marker && cell.text.length > 2 * marker.length && cell.text.startsWith(marker) && cell.text.endsWith(marker);
        const by = inside ? marker.length : 0;
        ranges.push(EditorSelection.range(cell.from + by, cell.to - by));
      }
  }
  if (!ranges.length) return true;
  const base = EditorState.create({
    doc,
    selection: EditorSelection.create(ranges),
    extensions: [EditorState.allowMultipleSelections.of(true), formatLabels.of(view.state.facet(formatLabels))],
  });
  const formatted = base.update(inlineFormat(base, name));
  const changes: T.Change[] = [];
  first.compose(formatted.changes).iterChanges((from, to, _a, _b, insert) => changes.push({ from, to, insert: insert.toString() }));
  // An empty cell and a link need more typing, so the cell opens for it.
  if (!edit && ranges.length === 1 && (ranges[0]!.empty || name === "link")) open(view, wrap);
  const now = choice.edit;
  const { anchor, head } = formatted.newSelection.main;
  if (!now) {
    writeCells(view, table, changes);
    show(view, wrap);
    return true;
  }
  now.title ??= choice.a.r === 0 ? { title: titleOf(table, choice.a.c), start: table, shown: new Set() } : undefined;
  if (!now.wrote) now.closeUndo = view.state.facet(tableHost)?.groupUndo?.();
  if (!dispatchChanges(view, changes, "whole", { anchor, head })) return true;
  now.wrote = true;
  const hit = cellAtPos(view.state, head);
  if (!hit) return true;
  now.title?.shown.add(titleOf(hit.table, hit.c));
  sync(view, now, hit.cell.from, hit.cell.to);
  show(view, wrap);
  fieldOf(wrap).focus({ preventScroll: true });
  write(fieldOf(wrap), now, { anchor, head });
  queueSelection(view);
  return true;
};

/** The note's selection stands where the person is in the table, for commands, completions and other people's cursors. */
const syncSelection = (view: EditorView) => {
  const choice = choices.get(view),
    wrap = chosenWrap(view);
  const field = wrap && fieldOf(wrap);
  if (!choice || !field || choice.composing || field.ownerDocument.activeElement !== field || view.state.readOnly) return;
  const { edit } = choice;
  let anchor: number | undefined, head: number | undefined;
  if (edit) {
    edit.caret = selectionOffsets(field);
    if (edit.from !== null) {
      const { offsets } = T.cellDisplayMap(edit.base);
      [anchor, head] = edit.caret.map((offset) => edit.from! + (offsets[offset] ?? edit.base.length));
    }
  } else {
    anchor = head = cellOf(tableOf(view), choice.a)?.to;
  }
  if (anchor === undefined || head === undefined) return;
  const selection = { anchor, head };
  if (anchor !== view.state.selection.main.anchor || head !== view.state.selection.main.head) own(view, () => view.dispatch({ selection }));
  view.state.facet(tableHost)?.onCellSelection?.(selection);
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

/** First `<table>` of pasted HTML as a grid (Excel, Sheets, Word, web pages). */
export const htmlTableGrid = (html: string): string[][] | null => {
  const doc = parseClipboardHtml(html);
  const table = doc.querySelector("table");
  if (!table) return null;
  const rows = [...table.querySelectorAll("tr")].map((tr) =>
    [...tr.querySelectorAll("th,td")].map((cell) => (cell.textContent ?? "").replace(/\s+/g, " ").trim()),
  );
  return rows.filter((row) => row.length).length ? rows.filter((row) => row.length) : null;
};

const decorate = (state: EditorState, previous: DecorationSet = Decoration.none, changes?: ChangeDesc): DecorationSet => {
  const drawn = new Map<number, DrawnHeight>();
  for (const cursor = previous.iter(); cursor.value; cursor.next()) {
    const widget = cursor.value.spec.widget;
    if (widget instanceof GridWidget) drawn.set(changes ? changes.mapPos(cursor.from, 1) : cursor.from, widget.drawn);
  }
  return Decoration.set(
    tablesIn(state).map((t) => {
      const shape = shapeOf(t);
      const known = drawn.get(t.from);
      const widget = new GridWidget(t, state.readOnly, known?.shape === shape ? known : { shape, height: null });
      return Decoration.replace({ widget, block: true }).range(t.from, t.to);
    }),
    true,
  );
};

/**
 * Markdown takes a line that touches a table as one of its rows, and other lines there can end the table. What a person
 * writes beside a table is text, so an empty line keeps the two apart. Only a line that begins with a pipe is a row.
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
  const starts = tablesIn(startState).map((table) => tr.changes.mapPos(table.from, 1));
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
      const row = next?.text.trimStart().startsWith("|") && !starts.includes(next.from);
      // Without a pipe at its end the last cell goes on.
      if (!blank(glued)) table.lines.at(-1)!.trailingPipe && gaps.set(to, "\n\n");
      else if (next && !blank(next.text) && !row) gaps.set(to, "\n");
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
  return result.eq(startState.doc) ? [] : [tr, { changes, sequential: true }];
});

export const tableGrid = (): Extension => [
  clipboardLoading((view) => view.state.facet(tableHost), syncSelection),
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
        pendingContextMenus.get(view)?.abort();
        pendingContextMenus.delete(view);
        view.dom.ownerDocument.removeEventListener("selectionchange", selection);
        choices.delete(view);
        view.state.facet(tableHost)?.onCellSelection?.(null);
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
