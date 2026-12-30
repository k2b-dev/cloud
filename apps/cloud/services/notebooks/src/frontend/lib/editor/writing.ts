import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { editListItem } from "@k2b/editor/markdown";
import type { SyntaxNode } from "@lezer/common";
import { notebookExcludedRanges } from "../../../lib/drawn-parts";

const level = (node: SyntaxNode) => Number(/^(?:ATX|Setext)Heading([1-6])$/.exec(node.name)?.[1] ?? 0);

function sectionEnd(node: SyntaxNode) {
  const depth = level(node);
  let last = node;
  if (depth) while (last.nextSibling && (!level(last.nextSibling) || level(last.nextSibling) > depth)) last = last.nextSibling;
  return last;
}

function previous(node: SyntaxNode) {
  const depth = level(node);
  let prev = node.prevSibling;
  if (depth) while (prev && (!level(prev) || level(prev) > depth)) prev = prev.prevSibling;
  return prev;
}

/** Preserve the blank lines between siblings. Moving never deletes and recreates the active text in Yjs. */
export function editBlock(view: EditorView, direction: -1 | 1 | "duplicate") {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length !== 1) return;
  const { anchor, head, from, to } = state.selection.main;
  const tree = ensureSyntaxTree(state, state.doc.length, 50);
  const current = tree?.topNode.childAfter(state.doc.lineAt(from).from);
  if (!current || current.from > from) return;
  if (current.name === "BulletList" || current.name === "OrderedList") {
    editListItem(direction)(view);
    return;
  }
  if (!level(current) && current.name !== "Paragraph") return;
  const start = state.doc.lineAt(current.from).from;
  const last = sectionEnd(current);
  const end = state.doc.lineAt(last.to).to;
  if (to > end) return;
  const protectedBlock = (a: number, b: number) =>
    notebookExcludedRanges(state.doc.toString()).some((range) => range.from < b && range.to > a);
  if (direction === "duplicate") {
    if (protectedBlock(start, end)) return;
    const insert = "\n\n" + state.sliceDoc(start, end);
    view.dispatch({
      changes: { from: end, insert },
      selection: { anchor: anchor + insert.length, head: head + insert.length },
      scrollIntoView: true,
      userEvent: "input.copyline",
    });
    return;
  }
  const other = direction === -1 ? previous(current) : last.nextSibling;
  if (!other || level(other) !== level(current) || (!level(current) && other.name !== "Paragraph")) return;
  const before = state.doc.lineAt(other.from).from;
  const after = state.doc.lineAt(sectionEnd(other).to).to;
  if (protectedBlock(Math.min(before, start), Math.max(end, after))) return;
  const delta = direction === -1 ? before - start : after - end;
  const changes =
    direction === -1
      ? [
          { from: before, to: start },
          { from: end, insert: state.sliceDoc(after, start) + state.sliceDoc(before, after) },
        ]
      : [
          { from: start, insert: state.sliceDoc(before, after) + state.sliceDoc(end, before) },
          { from: end, to: after },
        ];
  view.dispatch({ changes, selection: { anchor: anchor + delta, head: head + delta }, scrollIntoView: true, userEvent: "move.line" });
}
