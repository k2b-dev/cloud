import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { type DecorateBody, escapeHtml, makeOpener, mapHtmlText, TAG_REGEX } from "@k2b/editor/markdown";
import { swapPage } from "@k2b/ssr/nav";
import type { TableHost } from "@k2b/ui/text-editor";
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

/** Where a tag inside a rendered block stands in the note: the tag's own start and the block of text around it. */
type TagSource = { from: number; start: number; end: number };

const messages = (locale: string) => notebookWorkspaceMessages.resolve([locale]).t;
const buttonHtml = (name: string, label: string, icon: string, text = "") =>
  `<button type="button" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}" class="${name}"><i aria-hidden="true" class="ti ti-${icon}"></i>${escapeHtml(text)}</button>`;

const addTagHtml = (locale: string) => buttonHtml("cm-tag-add", messages(locale).addInlineTag, "plus", messages(locale).inlineTag);

/** The end of a run of tags, which holds its add button. */
export const tagGroupEndHtml = (locale: string) => `<span class="k2-ui nb-inline-tag">${addTagHtml(locale)}</span>`;

export const inlineTagHtml = (notebookId: string, tag: string, locale: string, group?: readonly string[], source?: TagSource) => {
  const t = messages(locale);
  const place = source
    ? ` data-from="${source.from}" data-start="${source.start}" data-end="${source.end}"${group ? ` data-group="${escapeHtml(group.join(" "))}"` : ""}`
    : "";
  return `<span class="k2-ui nb-inline-tag" contenteditable="false" data-tone="${tagTone(tag)}"${place}><a class="cm-tag-pill" href="/app/notebooks/${escapeHtml(notebookId)}/tags/${encodeURIComponent(tag)}" title="${escapeHtml(t.showNotesWithTag({ tag }))}">#${escapeHtml(tag)}</a>${buttonHtml("cm-tag-remove", t.removeInlineTag({ tag }), "x")}${group ? addTagHtml(locale) : ""}</span>`;
};

const connectButton = (el: HTMLButtonElement, action: () => void) => {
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
};

/** The tag's link and its remove button. A tag of the text itself passes its editor; one in a rendered block finds it. */
export const connectInlineTag = (span: HTMLElement, notebookId: string, tag: string, editor?: EditorView) => {
  const link = span.querySelector<HTMLAnchorElement>("a.cm-tag-pill")!;
  const open = () => void swapPage(link.href);
  if (editor) makeOpener(link, editor, open);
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

  // The decoration may have moved since it was created. Resolve its current
  // source only on activation. A rendered block is rebuilt when its source moves.
  const current = () => {
    const root = span.closest<HTMLElement>(".cm-editor");
    const view = root && EditorView.findFromDOM(root);
    if (!view || !span.isConnected || view.state.readOnly) return;
    const { doc } = view.state;
    const from = editor ? view.posAtDOM(span) : Number(span.dataset.from);
    const to = from + tag.length + 1;
    if (doc.sliceString(from, to).toLowerCase() !== "#" + tag) return;
    const bounds = editor ? doc.lineAt(from) : { from: Number(span.dataset.start), to: Number(span.dataset.end) };
    return { view, doc, from, to, bounds };
  };
  connectButton(span.querySelector<HTMLButtonElement>(".cm-tag-remove")!, () => {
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
  if (span.dataset.group) connectAddTag(span, notebookId, span.dataset.group.split(" "), current);
};

export const connectAddTag = (
  span: HTMLElement,
  notebookId: string,
  group: readonly string[],
  current: () => { view: EditorView; to: number } | undefined,
) => {
  const add = span.querySelector<HTMLButtonElement>(".cm-tag-add")!;
  connectButton(add, () => {
    const target = current();
    if (target && !target.view.state.readOnly) pickTag(target.view, add, target.to, group, notebookId);
  });
};

// A notice and an unfocused cell are block widgets. Work on the already
// rendered text, keeping formatting, links and code intact. The source, not
// the displayed width of an escaped pipe or a bold span, gives the offsets.
export const tagBody = (notebookId: string, locale: () => string): DecorateBody => ({
  html: (body, raw, start) => {
    if (!raw.includes("#")) return body;
    const protectedSpans = Array.from(raw.matchAll(/`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\)/g));
    const occurrences = tagOccurrences(raw, (from) => protectedSpans.some((m) => m.index <= from && from < m.index + m[0].length));
    // A table cell links its tags already; here the tag takes the link's place.
    const plain = body.replace(/<a [^>]*class="cm-tag-pill[^"]*"[^>]*>([^<]*)<\/a>/g, "$1");
    const found: string[] = [];
    const html = mapHtmlText(plain, /^<(?:code|a)[\s>]/, (text) => {
      let drawn = "";
      let last = 0;
      for (const m of text.matchAll(TAG_REGEX)) {
        const at = m.index + m[1]!.length;
        const name = m[2]!.toLowerCase();
        const match = occurrences[found.push(name) - 1];
        if (match?.name !== name) continue;
        drawn +=
          escapeHtml(text.slice(last, at)) +
          inlineTagHtml(notebookId, name, locale(), match.group, { from: start + match.from, start, end: start + raw.length });
        last = at + name.length + 1;
      }
      return last ? drawn + escapeHtml(text.slice(last)) : null;
    });
    // An unsupported rendering must never edit a different occurrence.
    return found.length === occurrences.length && found.every((name, i) => name === occurrences[i]!.name) ? html : body;
  },
  connect: (body) => {
    for (const span of body.querySelectorAll<HTMLElement>(".nb-inline-tag"))
      connectInlineTag(span, notebookId, span.querySelector(".cm-tag-pill")!.textContent!.slice(1));
  },
});

type CellPresentation = {
  cellHtml: (raw: string, table: Table, row: number, column: number) => string;
  connectCell: (element: HTMLElement) => void;
};

/** A table's cells with the note's tags, as HTML and as the grid's `renderCell`. */
export const taggedCells = (notebookId: string, locale: () => string, cells: CellPresentation) => {
  const tags = tagBody(notebookId, locale);
  const cellHtml = (raw: string, table: Table, row: number, column: number) => {
    const html = cells.cellHtml(raw, table, row, column);
    const cell = raw.startsWith("=") ? undefined : table.lines[row === 0 ? 0 : row + 1]?.cells[column];
    return cell ? tags.html(html, raw, cell.from) : html;
  };
  const renderCell: NonNullable<TableHost["renderCell"]> = (element, raw, table, row, column) => {
    element.innerHTML = cellHtml(raw, table, row, column);
    cells.connectCell(element);
    tags.connect(element);
  };
  return { cellHtml, renderCell };
};
