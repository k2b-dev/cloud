import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { makeOpener, TAG_REGEX } from "@k2b/editor/markdown";
import { swapPage } from "@k2b/ssr/nav";
import { type TableHost, tablesIn } from "@k2b/ui/text-editor";
import type { Table } from "@k2b/ui/text-editor/model";
import { tagTone } from "../../../lib/tag-tone";
import { notebookWorkspaceMessages } from "../../[id]/messages";
import { pickTag } from "./tag-picker";

type Occurrence = { name: string; from: number; to: number; group?: string[] };

/** A run belongs to one source line. A word, punctuation or a cell divider ends it. */
export const tagOccurrences = (text: string, excluded: (from: number, to: number) => boolean): Occurrence[] => {
  const found: Occurrence[] = [];
  let group: string[] = [];
  for (const match of text.matchAll(TAG_REGEX)) {
    const from = match.index + match[1]!.length;
    const to = from + 1 + match[2]!.length;
    if (excluded(from, to)) continue;
    const last = found.at(-1);
    if (!last || !/^[ \t]+$/.test(text.slice(last.to, from))) group = [];
    else last.group = undefined;
    const name = match[2]!.toLowerCase();
    group.push(name);
    found.push({ name, from, to, group: group.length > 1 ? group : undefined });
  }
  return found;
};

const button = (label: string, icon: string, action: () => void) => {
  const el = document.createElement("button");
  el.type = "button";
  el.setAttribute("aria-label", label);
  el.title = label;
  const i = document.createElement("i");
  i.setAttribute("aria-hidden", "true");
  i.className = "ti ti-" + icon;
  el.append(i);
  el.onmousedown = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };
  el.onkeydown = (e) => e.stopPropagation();
  el.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    action();
  };
  return el;
};

export const inlineTag = (
  notebookId: string,
  tag: string,
  group: readonly string[] | undefined,
  /** The editor for a tag in the text; for a tag in a drawn block, where the block's own source starts now. */
  source: EditorView | { start: () => number | undefined; offset: number; length: number },
) => {
  const t = notebookWorkspaceMessages.resolve([document.documentElement.lang]).t;
  const span = document.createElement("span");
  span.className = "k2-ui nb-inline-tag";
  span.contentEditable = "false";
  span.dataset.tone = String(tagTone(tag));
  const link = document.createElement("a");
  link.className = "cm-tag-pill";
  link.href = `/app/notebooks/${notebookId}/tags/${encodeURIComponent(tag)}`;
  link.title = t.showNotesWithTag({ tag });
  link.textContent = "#" + tag;
  const open = () => void swapPage(link.href);
  if (source instanceof EditorView) makeOpener(link, source, open);
  else {
    link.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    link.onkeydown = (e) => e.stopPropagation();
    link.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      open();
    };
  }
  span.append(link);

  // The decoration may have moved since it was created. Resolve its current
  // source only on activation. A notice is rebuilt when its source moves.
  const current = () => {
    const root = span.closest<HTMLElement>(".cm-editor");
    const view = root && EditorView.findFromDOM(root);
    if (!view || !span.isConnected || view.state.readOnly) return;
    const { doc } = view.state;
    const block = source instanceof EditorView ? null : source;
    const start = block ? block.start() : view.posAtDOM(span);
    if (start === undefined) return;
    const from = start + (block?.offset ?? 0);
    const to = from + tag.length + 1;
    if (doc.sliceString(from, to).toLowerCase() !== "#" + tag) return;
    const bounds = block ? { from: start, to: start + block.length } : doc.lineAt(from);
    return { view, doc, from, to, bounds };
  };
  const remove = button(t.removeInlineTag({ tag }), "x", () => {
    const target = current();
    if (!target) return;
    const { view, doc, from, to, bounds } = target;
    const right = to < bounds.to && doc.sliceString(to, to + 1) === " ";
    const left =
      !right && from > bounds.from && doc.sliceString(from - 1, from) === " " && doc.sliceString(bounds.from, from).trim() !== "";
    view.dispatch({
      changes: { from: from - Number(left), to: to + Number(right) },
      annotations: isolateHistory.of("full"),
      userEvent: "delete",
    });
    view.focus();
  });
  remove.className = "cm-tag-remove";
  span.append(remove);
  if (group) span.append(addTagButton(notebookId, group, current));
  return span;
};

export const addTagButton = (notebookId: string, group: readonly string[], current: () => { view: EditorView; to: number } | undefined) => {
  const t = notebookWorkspaceMessages.resolve([document.documentElement.lang]).t;
  const add = button(t.addInlineTag, "plus", () => {
    const target = current();
    if (target && !target.view.state.readOnly) pickTag(target.view, add, target.to, group, notebookId);
  });
  add.className = "cm-tag-add";
  add.append(t.inlineTag);
  return add;
};

// A notice and an unfocused cell are block widgets. Work on the already
// rendered text, keeping formatting, links and code intact. The source, not
// the displayed width of an escaped pipe or a bold span, gives the offsets.
// A notice is drawn again when it moves, so it starts at `from`; a cell stays drawn and passes `start`.
export const tagBody =
  (notebookId: string) =>
  (body: HTMLElement, raw: string, from: number, start: () => number | undefined = () => from) => {
    if (!raw.includes("#")) return;
    const protectedSpans = Array.from(raw.matchAll(/`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\)/g));
    const occurrences = tagOccurrences(raw, (from) => protectedSpans.some((m) => m.index <= from && from < m.index + m[0].length));
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const hits: { node: Text; index: number; name: string }[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node instanceof Text) || node.parentElement?.closest("code, a:not(.cm-tag-pill)")) continue;
      for (const m of node.data.matchAll(TAG_REGEX)) hits.push({ node, index: m.index + m[1]!.length, name: m[2]!.toLowerCase() });
    }
    // An unsupported rendering must never edit a different occurrence.
    if (hits.length !== occurrences.length || hits.some((h, i) => h.name !== occurrences[i]!.name)) return;
    for (let i = hits.length - 1; i >= 0; i--) {
      const { node, index, name } = hits[i]!;
      const match = occurrences[i]!;
      const el = inlineTag(notebookId, name, match.group, { start, offset: match.from, length: raw.length });
      const old = node.parentElement?.closest(".cm-tag-pill");
      if (old) old.replaceWith(el);
      else {
        const token = node.splitText(index);
        token.splitText(name.length + 1);
        token.replaceWith(el);
      }
    }
  };

export const taggedCells = (notebookId: string, render: NonNullable<TableHost["renderCell"]>): NonNullable<TableHost["renderCell"]> => {
  const decorate = tagBody(notebookId);
  return (element, raw, table, row, column) => {
    render(element, raw, table, row, column);
    if (!raw.includes("#") || raw.startsWith("=")) return;
    const cellIn = (table: Table) => table.lines[row === 0 ? 0 : row + 1]?.cells[column];
    const cell = cellIn(table);
    if (!cell) return;
    // Every edit asks for the cell again, and an equal one stays. An edit may have moved it, so its place is looked up.
    decorate(element, raw, cell.from, () => {
      const wrap = element.closest<HTMLElement>(".k2b-ste-table");
      const view = wrap && EditorView.findFromDOM(wrap.closest<HTMLElement>(".cm-editor")!);
      if (!view) return undefined;
      const start = view.posAtDOM(wrap);
      const drawn = tablesIn(view.state).find(({ from }) => from === start);
      return drawn && cellIn(drawn)?.from;
    });
  };
};
