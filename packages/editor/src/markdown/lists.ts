import type { EditorState, Extension, Range, Transaction } from "@codemirror/state";
import { Facet, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type WidgetType } from "@codemirror/view";
import { changedMarkdownBlocks, intersectsMarkdownSpans } from "./_lib/changed-blocks";
import { markdownEditorFocused, revealedSelection, treeOrDocChanged } from "./_lib/cursor-zone-field";
import { escapeHtml } from "./_lib/escape-html";
import { type DrawnPart, HtmlWidget } from "./_lib/html-widget";
import {
  type ExcludedSpan,
  excludedSpans,
  type ListItem,
  type ListItemKind,
  type ListStructure,
  listExcludedRanges,
  listItemAtLine,
  listStructure,
  type MarkdownRangeOptions,
  orderedLabel,
} from "./_lib/list-structure";

class ListGutterWidget extends HtmlWidget {
  constructor(
    private readonly depth: number,
    private readonly kind: ListItemKind,
    private readonly label: string,
    private readonly checked: boolean,
    private readonly name: string,
  ) {
    super();
  }

  override eq(other: WidgetType) {
    return (
      other instanceof ListGutterWidget &&
      this.name === other.name &&
      this.depth === other.depth &&
      this.kind === other.kind &&
      this.label === other.label &&
      this.checked === other.checked
    );
  }

  override drawn(state: EditorState, from: number, to: number): DrawnPart[] {
    return this.kind === "task" ? [{ kind: "task", done: this.checked, from: from + state.sliceDoc(from, to).lastIndexOf("[") }] : [];
  }

  override html() {
    const named = this.kind === "task" && this.name !== "";
    const guides = Array.from(
      { length: this.depth },
      (_, level) => `<span class="custom-list-guide" style="--list-level: ${level}"></span>`,
    ).join("");
    const marker = (kind: ListItemKind, content: string) => `<span class="custom-list-marker custom-list-marker-${kind}">${content}</span>`;
    // As in Book, a numbered checklist item shows its number and then its box.
    const number = this.label ? marker("ordered", escapeHtml(this.label)) : "";
    const point =
      this.kind === "task"
        ? marker(
            "task",
            `<input type="checkbox" class="custom-list-task-marker" tabindex="-1" ${named ? `aria-label="${escapeHtml(this.name)}"` : 'aria-hidden="true"'}${this.checked ? " checked" : ""}>`,
          )
        : this.label
          ? ""
          : marker("bullet", `<span class="custom-list-dot custom-list-dot-${this.depth % 3}"></span>`);
    return `<span class="custom-list-gutter"${named ? "" : ' aria-hidden="true"'}>${guides}${number}${point}</span>`;
  }

  override ignoreEvent(event: Event) {
    return this.kind === "task" ? false : super.ignoreEvent(event);
  }
}

const decorated = (state: EditorState, item: ListItem): boolean =>
  /[ \t]/.test(state.sliceDoc(item.taskTo ?? item.markerTo, (item.taskTo ?? item.markerTo) + 1));

const selectionParent = (state: EditorState, structure: ListStructure): number => {
  const cursor = revealedSelection(state)?.main;
  if (!cursor) return -1;
  const index = listItemAtLine(structure, state.doc.lineAt(cursor.head).number);
  return structure.items[index]?.parent ?? -1;
};

const activeGuides = (state: EditorState, structure: ListStructure, parent: number): DecorationSet => {
  const item = structure.items[parent];
  if (!item) return Decoration.none;
  const ranges: Range<Decoration>[] = [];
  const decoration = Decoration.line({ attributes: { style: `--list-active-level: ${item.depth}` } });
  for (let index = parent + 1; index < item.subtreeEnd; index++) {
    const child = structure.items[index]!;
    if (decorated(state, child)) ranges.push(decoration.range(child.from));
  }
  return Decoration.set(ranges, true);
};

type ListState = {
  excluded: readonly ExcludedSpan[] | undefined;
  structure: ListStructure;
  decorations: DecorationSet;
  atomicRanges: DecorationSet;
  active: DecorationSet;
  parent: number;
};

/** What a screen reader calls the box of a task. Without a name the box stays out of its way. */
const taskLabel = Facet.define<string, string>({ combine: (labels) => labels[0] ?? "" });

const build = (state: EditorState, cached?: readonly ExcludedSpan[], incremental?: { value: ListState; tr: Transaction }): ListState => {
  let excluded = cached;
  const spans = incremental ? changedMarkdownBlocks(incremental.tr) : undefined;
  // Notebook blocks are outside Markdown's grammar. Read their source only when lists exist.
  const readExcluded = () => (excluded ??= excludedSpans(state));
  let structure: ListStructure;
  if (incremental && spans) {
    const map = (position: number) => incremental.tr.changes.mapPos(position);
    const items: ListItem[] = incremental.value.structure.items
      .filter((item) => !intersectsMarkdownSpans(spans, map(item.markerFrom), map(item.markerTo)))
      .map((item) => ({
        ...item,
        from: map(item.from),
        to: map(item.to),
        line: state.doc.lineAt(map(item.from)).number,
        markerFrom: map(item.markerFrom),
        markerTo: map(item.markerTo),
        contentFrom: map(item.contentFrom),
        taskFrom: item.taskFrom === null ? null : map(item.taskFrom),
        taskTo: item.taskTo === null ? null : map(item.taskTo),
        listFrom: map(item.listFrom),
      }));
    for (const span of spans) items.push(...listStructure(state, readExcluded, span).items);
    items.sort((a, b) => a.from - b.from);
    const parents: number[] = [];
    for (let index = 0; index < items.length; index++) {
      const item = items[index]!;
      while (parents.length > item.depth) items[parents.pop()!]!.subtreeEnd = index;
      item.parent = parents.at(-1) ?? -1;
      parents.push(index);
    }
    for (const index of parents) items[index]!.subtreeEnd = items.length;
    structure = { items };
  } else structure = listStructure(state, readExcluded);
  const ranges: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  for (const item of structure.items) {
    if (spans && !intersectsMarkdownSpans(spans, item.from, item.contentFrom)) continue;
    if (!decorated(state, item)) continue;
    ranges.push(
      Decoration.line({
        attributes: {
          class: `custom-list custom-list-${item.kind}${item.checked ? " custom-list-task-checked" : ""}`,
          style: `--list-depth: ${item.depth}${item.ordered && item.kind === "task" ? "; --list-markers: 2" : ""}`,
        },
      }).range(item.from),
    );
    const label = item.ordinal === null ? "" : orderedLabel(item.ordinal, item.orderedDepth);
    const gutter = Decoration.replace({
      widget: new ListGutterWidget(item.depth, item.kind, label, item.checked, state.facet(taskLabel)),
    }).range(item.from, item.contentFrom);
    ranges.push(gutter);
    atomic.push(gutter);
  }
  const parent = selectionParent(state, structure);
  const update = (previous: DecorationSet, add: Range<Decoration>[]) => {
    let result = previous.map(incremental!.tr.changes);
    if (spans!.length)
      result = result.update({
        filterFrom: spans![0]!.from,
        filterTo: spans!.at(-1)!.to,
        filter: (from, to) => !intersectsMarkdownSpans(spans!, from, from === to ? from + 1 : to),
      });
    return result.update({ add, sort: true });
  };
  return {
    excluded,
    structure,
    decorations: incremental ? update(incremental.value.decorations, ranges) : Decoration.set(ranges, true),
    atomicRanges: incremental ? update(incremental.value.atomicRanges, atomic) : Decoration.set(atomic, true),
    active: activeGuides(state, structure, parent),
    parent,
  };
};

const linePrefix = (line: string) => line.match(/^\s*(?:(?:[-+*]|\d+[.)]|#{1,6})(?:\s+|$))*(?:[=*_~-]+\s*$)?/)?.[0] ?? "";

const exclusionSyntax = (line: string) => /:::|`{3}|~{3}|[@#<>|\r]/.test(line) || /^\s*(?:[-*_]\s*){3,}$/.test(line);

/** Whether an edit may begin, end or move a block whose source stays literal. */
export const exclusionsChanged = (tr: Transaction): boolean => {
  let changed = false;
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (changed) return;
    const before = tr.startState.doc.lineAt(fromA);
    const after = tr.newDoc.lineAt(fromB);
    // Splitting/joining lines changes container boundaries and named-block lookahead.
    if (tr.startState.doc.lineAt(toA).number !== before.number || tr.newDoc.lineAt(toB).number !== after.number) {
      changed = true;
      return;
    }
    // literalMarkdownLines also consumes lists, quotes, HTML and indented code.
    // Their boundaries can change even when an edit is far from a directive.
    const beforePrefix = linePrefix(before.text);
    const afterPrefix = linePrefix(after.text);
    changed =
      exclusionSyntax(before.text) ||
      exclusionSyntax(after.text) ||
      beforePrefix !== afterPrefix ||
      (before.text.slice(beforePrefix.length).trim().length === 0) !== (after.text.slice(afterPrefix.length).trim().length === 0);
  });
  return changed;
};

export const listStateField = StateField.define<ListState>({
  create: build,
  update(value, tr) {
    if (tr.startState.facet(listExcludedRanges) !== tr.state.facet(listExcludedRanges)) return build(tr.state);
    if (tr.docChanged) {
      // Include inserted text at either edge, including EOF of an unclosed directive.
      const excluded = value.excluded?.map((span) => ({
        from: tr.changes.mapPos(span.from, -1),
        to: tr.changes.mapPos(span.to, 1),
      }));
      return exclusionsChanged(tr) ? build(tr.state) : build(tr.state, excluded, { value, tr });
    }
    // Parser progress changes the list tree, but not the source-scanned spans.
    if (treeOrDocChanged(tr)) return build(tr.state, value.excluded, { value, tr });
    const parent = selectionParent(tr.state, value.structure);
    return {
      ...value,
      decorations: value.decorations.map(tr.changes),
      atomicRanges: value.atomicRanges.map(tr.changes),
      active: parent === value.parent ? value.active.map(tr.changes) : activeGuides(tr.state, value.structure, parent),
      parent,
    };
  },
  provide(field) {
    return [
      markdownEditorFocused,
      EditorView.decorations.from(field, (value) => value.decorations),
      EditorView.decorations.from(field, (value) => value.active),
      EditorView.atomicRanges.of((view) => view.state.field(field).atomicRanges),
    ];
  },
});

const taskBox = (event: Event): HTMLElement | null => {
  const box = event.target instanceof Element ? event.target.closest<HTMLElement>(".custom-list-task-marker") : null;
  return box?.getAttribute("type") === "checkbox" ? box : null;
};

const toggleTask = (view: EditorView, box: HTMLElement) => {
  if (view.state.readOnly) return;
  const line = view.state.doc.lineAt(view.posAtDOM(box));
  const structure = view.state.field(listStateField).structure;
  const item = structure.items[listItemAtLine(structure, line.number)];
  if (!item || item.taskFrom === null || item.taskTo === null) return;
  const focused = view.dom.ownerDocument.activeElement === box;
  view.dispatch({ changes: { from: item.taskFrom, to: item.taskTo, insert: item.checked ? "[ ]" : "[x]" } });
  if (!focused || box.isConnected) return;
  // The line is drawn anew with another box, and the next key is for the same task.
  const { node } = view.domAtPos(line.from);
  const row = (node instanceof Element ? node : node.parentElement)?.closest(".cm-line");
  row?.querySelector<HTMLElement>(".custom-list-task-marker")?.focus({ preventScroll: true });
};

const taskPress = ViewPlugin.define(() => ({}), {
  eventHandlers: {
    mousedown(event, view) {
      const box = taskBox(event);
      if (!box) return;
      toggleTask(view, box);
      return true;
    },
    // Cancelling mousedown does not stop the box's own toggle on click. The box shows what the note says and nothing else.
    click(event, view) {
      if (!(event.target instanceof Element) || !event.target.closest(".custom-list-task-marker")) return;
      event.preventDefault();
      // The space key and code click without a pointer. A pointer has done it as it went down.
      const box = event.detail === 0 ? taskBox(event) : null;
      if (box) toggleTask(view, box);
      return true;
    },
  },
});

const listTheme = EditorView.theme({
  ".custom-list": {
    "--list-step": "1.625rem",
    position: "relative",
    paddingLeft: "calc(var(--list-step) * (var(--list-depth) + var(--list-markers, 1))) !important",
    textIndent: "calc(var(--list-step) * (var(--list-depth) + var(--list-markers, 1)) * -1)",
  },
  "@media (max-width: 640px)": { ".custom-list": { "--list-step": "1.375rem" } },
  ".custom-list *": { textIndent: "0" },
  ".custom-list-gutter": {
    display: "inline-flex",
    justifyContent: "flex-end",
    verticalAlign: "top",
    height: "1lh",
    width: "calc(var(--list-step) * (var(--list-depth) + var(--list-markers, 1)))",
    userSelect: "none",
  },
  ".custom-list-guide": {
    position: "absolute",
    top: "0",
    bottom: "0",
    width: "1px",
    left: "calc(var(--list-step) * var(--list-level) + var(--list-step) / 2 - 0.5px)",
    background: "var(--k2b-text, currentColor)",
    pointerEvents: "none",
    opacity:
      "calc(0.14 + 0.24 * clamp(0, 1 - (var(--list-level) - var(--list-active-level, -9)) * (var(--list-level) - var(--list-active-level, -9)), 1))",
  },
  ".custom-list-marker": {
    flex: "none",
    boxSizing: "border-box",
    width: "var(--list-step)",
    height: "1lh",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: "var(--k2b-text-muted)",
  },
  ".custom-list-marker-ordered": {
    justifyContent: "flex-end",
    paddingRight: "0.375rem",
    fontVariantNumeric: "tabular-nums",
    color: "var(--k2b-text-secondary)",
    whiteSpace: "nowrap",
  },
  ".custom-list-dot": { boxSizing: "border-box", width: "0.375rem", height: "0.375rem", borderRadius: "50%", background: "currentColor" },
  ".custom-list-dot-1": { width: "0.4rem", height: "0.4rem", background: "none", border: "1.5px solid currentColor" },
  ".custom-list-dot-2": { width: "0.35rem", height: "0.35rem", borderRadius: "1px" },
  // Not the native box: it ignores border-radius, so it could not match the @k2b/ui checkbox.
  ".custom-list-task-marker": {
    appearance: "none",
    boxSizing: "border-box",
    width: "1rem",
    height: "1rem",
    margin: "0",
    border: "1px solid var(--k2b-border-strong)",
    borderRadius: "0.25rem",
    background: "var(--k2b-surface)",
    boxShadow: "none",
    cursor: "pointer",
  },
  ".custom-list-task-marker::before": { display: "none" },
  ".custom-list-task-marker:checked": {
    borderColor: "var(--k2b-action-solid)",
    backgroundColor: "var(--k2b-action-solid)",
    // Two gradient strokes, not an image: a host's img-src policy may refuse a data: URL, and an input has no reliable pseudo-element in every engine.
    backgroundImage:
      "linear-gradient(45deg, transparent 27%, #fff 29.5%, #fff 49.2%, transparent 51.7%), linear-gradient(135deg, transparent 41.1%, #fff 43.6%, #fff 60.6%, transparent 63.1%)",
    backgroundPosition: "23.08% 0, 68.97% 0",
    backgroundRepeat: "no-repeat",
    backgroundSize: "22% 100%, 42% 100%",
    forcedColorAdjust: "none",
  },
  ".custom-list-task-checked": {
    color: "var(--k2b-placeholder-color)",
    textDecoration: "line-through",
    textDecorationColor: "color-mix(in srgb, currentColor 60%, transparent)",
  },
});

export type ListsOptions = MarkdownRangeOptions & {
  /** Names the box of a task for screen readers, which then also say whether the task is done. */
  taskLabel?: string;
};

export const listsExtension = (options: ListsOptions = {}): Extension => [
  options.taskLabel ? taskLabel.of(options.taskLabel) : [],
  options.excludedRanges ? listExcludedRanges.of(options.excludedRanges) : [],
  listStateField,
  taskPress,
  listTheme,
];
