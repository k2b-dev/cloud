/**
 * Clean paste: HTML from Word, Google Docs or web pages becomes the editor's
 * small Markdown set. Styles, classes, fonts, colours and images are dropped.
 * Tab-separated text (Excel, Sheets, Numbers) becomes a table.
 */
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { convertHtml, parseClipboardHtml } from "./clipboard-html";
import type { PendingPaste } from "./clipboard-loading";
import type { PasteTools } from "./paste";
import { CELLS, type Table } from "./table-lines";
import { mayWrite } from "./table-moves";
import { parseTsv, tableFromGrid } from "./table-ops";

/** What a clipboard holds, for the text and for a table; or that it is too large, before anything is converted. */
export function inspectClipboard(
  data: DataTransfer,
  limits: { maxLength: number; maxPasteCells: number },
  findTables: (text: string) => Table[],
): { error: "textTooLarge" | "pasteTooLarge" } | { text: string; html: string; images: number; files: File[]; tsv: string[][] | null } {
  const text = data.getData("text/plain");
  const html = data.getData("text/html");
  if (text.length > limits.maxLength || html.length > limits.maxLength) return { error: "textTooLarge" } as const;
  const tsv = parseTsv(text);
  let cells = tsv ? tsv.length * tsv.reduce((width, row) => Math.max(width, row.length), 0) : 0;
  for (const table of findTables(text))
    cells += (table.lines.length - 1) * table.lines.reduce((width, row) => Math.max(width, row.cells.length), 0);
  const files = Array.from(data.files).filter((file) => file.type.startsWith("image/"));
  let images = files.length;
  if (html) {
    const dom = parseClipboardHtml(html);
    images = Math.max(images, dom.querySelectorAll("img").length);
    let htmlCells = 0;
    for (const table of dom.querySelectorAll("table")) {
      const rows = [...table.querySelectorAll("tr")];
      htmlCells += rows.length * rows.reduce((width, row) => Math.max(width, row.querySelectorAll("td,th").length), 0);
    }
    cells = Math.max(cells, htmlCells);
  }
  if (cells > limits.maxPasteCells) return { error: "pasteTooLarge" } as const;
  return { text, html, images, files, tsv };
}

const inCode = (state: EditorState, { ensureSyntaxTree, syntaxTree }: PasteTools): boolean => {
  const { from, to } = state.selection.main;
  const lineEnd = state.doc.lineAt(from).to;
  // Read as far as the selection however long it takes: half a tree would format a paste into code. Without a language
  // there is nothing to read.
  const tree = ensureSyntaxTree(state, Math.max(to, lineEnd), Infinity) ?? syntaxTree(state);
  for (const pos of [from, lineEnd]) {
    for (let node: typeof tree.topNode | null = tree.resolve(pos, -1); node; node = node.parent) {
      if (to > node.to) continue;
      if (node.name === "CodeBlock") return true;
      // An indented block's first node starts after its leading indentation.
      // Only that block may be inferred from the rest of the current line.
      if (pos !== from) continue;
      if (node.name === "InlineCode") {
        const marks = node.getChildren("CodeMark");
        const first = marks[0];
        const last = marks[marks.length - 1];
        if (first && last && from >= first.to && to <= last.from) return true;
      }
      if (node.name === "FencedCode") {
        const marks = node.getChildren("CodeMark");
        const first = marks[0];
        const last = marks[marks.length - 1];
        if (!first || !last) continue;
        const start = state.doc.lineAt(first.to).to + 1;
        const end = marks.length > 1 ? state.doc.lineAt(last.from).from : node.to;
        if (from >= start && to <= end) return true;
      }
    }
  }
  return false;
};

/** A paste into the text; false when the browser's own way does the same. */
export const pasteText = (
  event: ClipboardEvent,
  view: EditorView,
  tools: PasteTools,
  onDroppedImages?: (count: number, files: File[]) => void,
  plain = false,
): boolean => {
  const data = event.clipboardData;
  if (view.state.readOnly || !data) return false;
  const host = view.state.facet(tools.tableHost);
  const clipboard = inspectClipboard(
    data,
    { maxLength: host?.maxLength ?? Infinity, maxPasteCells: plain ? Infinity : (host?.maxPasteCells ?? 2000) },
    tools.findTables,
  );
  if ("error" in clipboard) {
    event.preventDefault();
    host?.onError(clipboard.error);
    return true;
  }
  const { html, text, tsv: grid, images, files } = clipboard;
  if (images) onDroppedImages?.(images, files);
  if (plain) {
    if (images && !text) {
      event.preventDefault();
      return true;
    }
    return false;
  }
  const code = inCode(view.state, tools);
  if (code && text) return false;
  let insert: string | null = null;
  if (html) {
    const converted = convertHtml(html, code);
    if (converted) {
      insert = converted.markdown;
    }
  }
  if (insert === null && grid?.length) insert = tableFromGrid(grid);
  if (insert === null) {
    if (images && !text) {
      event.preventDefault();
      return true;
    }
    return false;
  }
  event.preventDefault();
  const block = !code && insert.includes("\n") && /^(\||#|>|- |\d+\. |```)/m.test(insert);
  const { from, to } = view.state.selection.main;
  if (block) {
    // A block never glues onto the text around it: a table row must not swallow the next paragraph.
    const doc = view.state.doc;
    const before = doc.sliceString(Math.max(0, from - 2), from);
    const after = doc.sliceString(to, Math.min(doc.length, to + 2));
    const lead = from === 0 || before === "\n\n" ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    const trail = to === doc.length || after === "\n\n" ? "" : after.startsWith("\n") ? "\n" : "\n\n";
    insert = `${lead}${insert}${trail}`;
  }
  view.dispatch(view.state.replaceSelection(insert), { userEvent: "input.paste", scrollIntoView: true });
  return true;
};

/** Where a paste that waited goes now. It moves along with every change in the text. */
const pasteTarget = ({ selection, since }: PendingPaste) => {
  /** False when somebody replaced the selected text, or the person selected something else. */
  let valid = true;
  let edited = false;
  for (const tr of since.flatMap((update) => update.transactions))
    if (tr.docChanged) {
      const { ranges } = selection;
      tr.changes.iterChangedRanges((from, to) => {
        if (ranges.some((range) => from < range.to && to > range.from)) valid = false;
      });
      selection = selection.map(tr.changes, -1);
      edited = true;
    } else if (tr.selection && !tr.state.selection.eq(selection)) valid = false;
  return { selection, valid, edited };
};

/** Brings in a paste that waited for this part, where it was meant to go. After a newer step of the person they get it back. */
export const replayPaste = (view: EditorView, queued: PendingPaste, syncSelection?: (view: EditorView) => void): void => {
  // Publish a native cell selection before deciding if a newer gesture took over.
  if (view.dom.isConnected) syncSelection?.(view);
  const { target, text, shown, focused, range, clipboard, since } = queued;
  const { selection, valid, edited } = pasteTarget(queued);
  const current = view.dom.ownerDocument.getSelection();
  const currentRange = current?.rangeCount ? current.getRangeAt(0) : null;
  const sameRange =
    !range ||
    (currentRange &&
      range.startContainer === currentRange.startContainer &&
      range.endContainer === currentRange.endContainer &&
      range.startOffset === currentRange.startOffset &&
      range.endOffset === currentRange.endOffset);
  if (
    !valid ||
    view.state.readOnly ||
    view.dom.ownerDocument.activeElement !== focused ||
    (!edited && !sameRange) ||
    !(target instanceof HTMLElement) ||
    !target.isConnected
  )
    return queued.recover();
  // Over a cell, or over several of them, it would take along what anybody wrote in the table meanwhile.
  const field = target.closest(".k2b-ste-field");
  const [html, plain, copied] = ["text/html", "text/plain", CELLS].map((type) => clipboard.getData(type));
  const cells = field && (!text || copied || /<table/i.test(html!) || parseTsv(plain!));
  if (cells && !mayWrite(view, field.parentElement?.textContent ?? undefined, [shown || ""])) return queued.recover();
  // Both prose and table cells follow an explicit mapped source selection.
  // Keep later typing's caret by mapping it through the replay transaction.
  const caret = view.state.selection;
  const before = since.length;
  if (edited) view.dispatch({ selection });
  target.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
  if (!caret.eq(selection)) view.dispatch({ selection: since.slice(before).reduce((place, { changes }) => place.map(changes, 1), caret) });
};
