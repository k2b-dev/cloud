/**
 * Draws an editor state as HTML without a browser, line for line as CodeMirror draws it: the same rows, the same nesting
 * of marks, the same buffers around widgets. The decorations are the editor's own (`EditorView.decorations`) and a widget
 * writes its own markup (`HtmlWidget`), so there is no second description of how a note looks.
 *
 * A view plugin needs a view, so what it draws comes from an extension of its own here (`staticHighlighting`,
 * `staticSpecialChars`, `staticLigatures`).
 */
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, Prec, type Range, RangeSet, StateEffect, type Text } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { tableGridHtml, tablesIn } from "@k2b/ui/text-editor";
import type { Table } from "@k2b/ui/text-editor/model";
import { highlightTree, type Tag, tags } from "@lezer/highlight";
import { escapeHtml } from "./_lib/escape-html";
import { type DrawnPart, HtmlWidget } from "./_lib/html-widget";
import { SPECIAL_CHAR_REGEX } from "./_lib/inline-syntax";
import { markdownExtension } from "./markdown";

export type StaticRow = {
  html: string;
  /** The row's first line in the document, from 1. */
  line: number;
  /** Where the row ends in the document. */
  to: number;
};

const BUFFER = '<img class="cm-widgetBuffer" aria-hidden="true">';

const attributes = (spec: { class?: string; attributes?: Record<string, string> }, base = ""): string => {
  const { class: ownClass, ...rest } = spec.attributes ?? {};
  const classes = [base, ownClass, spec.class].filter(Boolean).join(" ");
  return `${classes ? ` class="${escapeHtml(classes)}"` : ""}${Object.entries(rest)
    .map(([name, value]) => ` ${name}="${escapeHtml(value)}"`)
    .join("")}`;
};

/**
 * A state whose Markdown is read to its end, however slow the machine is. CodeMirror reads a new text for some
 * milliseconds only, and a state keeps the decorations it made from a half-read text. So the text is read first, and
 * `extensions` come to a state that knows the whole tree. Its time grows with `doc`: for a picture, pass only its beginning.
 */
export const staticState = (doc: Text, extensions: Extension): EditorState => {
  const bare = EditorState.create({ doc, extensions: [markdownExtension(), EditorState.tabSize.of(2)] });
  ensureSyntaxTree(bare, doc.length, Number.POSITIVE_INFINITY);
  // A state takes over the finished tree only with a transaction.
  const read = bare.update({}).state;
  return read.update({ effects: StateEffect.appendConfig.of(extensions) }).state;
};

/** Rows from the start of the document up to `end`. A row the browser alone can draw ends the result before it. */
export const renderStaticRows = (state: EditorState, end = state.doc.length, lineClass = "cm-line"): StaticRow[] => {
  const rows: StaticRow[] = [];
  const lineAt = (position: number) => state.doc.lineAt(position).number;
  let stopped = false;
  /** Line decorations that wait for their line. */
  let pending: { class?: string; attributes?: Record<string, string> } | null = null;
  let line: { html: string; from: number; open: string[]; content: boolean; last: "mark" | "text" | "widget" | "buffer" | null } | null =
    null;
  /** The last inline widget, while it may still need a buffer after it. */
  let after: { side: "before" | "after" | null } | null = null;
  let covered = false;

  const append = (html: string, kind: "text" | "widget" | "buffer") => {
    line!.html += html;
    line!.last = line!.open.length ? "mark" : kind;
  };
  const flushBuffer = () => {
    if (after && after.side !== "after") {
      append(BUFFER, "buffer");
      after = null;
    }
  };
  const closeTo = (depth: number) => {
    while (line!.open.length > depth) line!.html += `</${/^<([a-z\d-]+)/i.exec(line!.open.pop()!)![1]}>`;
  };
  const startLine = (position: number) => {
    line = { html: "", from: position, open: [], content: false, last: null };
    line.html = `<div data-line="${lineAt(position)}"${attributes(pending ?? {}, lineClass)}>`;
    covered = true;
  };
  const endLine = (position: number) => {
    if (!line) return;
    flushBuffer();
    const needsBreak = !line.content || line.last === "widget";
    closeTo(0);
    rows.push({ html: `${line.html}${needsBreak ? "<br>" : ""}</div>`, line: lineAt(line.from), to: position });
    line = null;
    after = null;
  };
  /** `active` holds the innermost mark first. */
  const openMarks = (active: readonly Decoration[], openStart: number) => {
    const wanted = [...active].reverse().map(({ spec }) => `<${spec.tagName ?? "span"}${attributes(spec)}>`);
    let shared = 0;
    while (shared < openStart && shared < wanted.length && line!.open[shared] === wanted[shared]) shared++;
    closeTo(shared);
    for (const tag of wanted.slice(shared)) {
      line!.html += tag;
      line!.open.push(tag);
    }
  };

  const sets = state.facet(EditorView.decorations).flatMap((set) => (typeof set === "function" ? [] : [set]));
  RangeSet.spans<Decoration>(sets, 0, end, {
    point(from, to, decoration, active, openStart) {
      if (stopped) return;
      const { widget, block } = decoration.spec;
      if (from === to && !widget) {
        // A line decoration.
        const { class: name, attributes: more = {} } = decoration.spec;
        const { class: _class, ...values } = more;
        pending = {
          class: [pending?.class, more.class, name].filter(Boolean).join(" "),
          attributes: {
            ...pending?.attributes,
            ...values,
            ...(pending?.attributes?.style && values.style ? { style: `${pending.attributes.style};${values.style}` } : {}),
          },
        };
        return;
      }
      if (widget && !(widget instanceof HtmlWidget)) {
        stopped = true;
        return;
      }
      const html = widget ? widget.html(state) : block ? "<div></div>" : "<span></span>";
      // CodeMirror marks every widget as not editable; without a widget the element stays plain.
      if (block) {
        if (decoration.startSide > 0 && !covered) startLine(from);
        endLine(from);
        rows.push({ html: html.replace(/^<[a-z\d-]+/i, `$& data-line="${lineAt(from)}"`), line: lineAt(from), to });
        covered = from < to ? decoration.endSide > 0 : decoration.startSide > 0;
      } else {
        if (!line) startLine(from);
        const side = from < to ? null : decoration.startSide > 0 ? "after" : "before";
        const adjacent = after !== null && side !== null && after.side === side;
        if (!adjacent) flushBuffer();
        openMarks(active, openStart);
        if (!adjacent && side !== "before") append(BUFFER, "buffer");
        append(html, "widget");
        if (to > from) line!.content = true;
        after = { side };
      }
      pending = null;
    },
    span(from, to, active, openStart) {
      if (stopped) return;
      for (let position = from; position < to; ) {
        const source = state.doc.lineAt(position);
        if (position === source.to) {
          if (!covered) startLine(position);
          endLine(position);
          covered = false;
          position++;
        } else {
          const text = state.sliceDoc(position, Math.min(to, source.to));
          if (!line) startLine(position);
          flushBuffer();
          openMarks(active, position === from ? openStart : active.length);
          append(escapeHtml(text), "text");
          line!.content = true;
          after = null;
          position += text.length;
        }
        pending = null;
      }
    },
  });
  if (!stopped) {
    if (!covered) startLine(end);
    endLine(end);
  }
  return rows;
};

/**
 * The marks CodeMirror's highlighter draws. `classes` names the classes of a syntax tag. Bold text is a `strong` here, so
 * the page's HTML says so to whoever reads it without the stylesheet.
 */
export const staticHighlighting = (classes: (tags: readonly Tag[]) => string | null): Extension =>
  Prec.high(
    EditorView.decorations.compute(["doc"], (state) => {
      const marks: Range<Decoration>[] = [];
      const known = new Map<string, Decoration>();
      const bold = classes([tags.strong]);
      highlightTree(syntaxTree(state), { style: classes }, (from, to, classes) => {
        let mark = known.get(classes);
        if (!mark) {
          mark = Decoration.mark({ class: classes, tagName: bold && classes.includes(bold) ? "strong" : undefined });
          known.set(classes, mark);
        }
        marks.push(mark.range(from, to));
      });
      return Decoration.set(marks);
    }),
  );

/** The names CodeMirror gives the characters it draws a sign for; the others show their number. */
const SPECIAL_CHAR_NAMES: Record<number, string> = {
  0: "null",
  7: "bell",
  8: "backspace",
  10: "newline",
  11: "vertical tab",
  13: "carriage return",
  27: "escape",
  8203: "zero width space",
  8206: "left-to-right mark",
  8207: "right-to-left mark",
  8232: "line separator",
  8233: "paragraph separator",
  8237: "left-to-right override",
  8238: "right-to-left override",
  8294: "left-to-right isolate",
  8295: "right-to-left isolate",
  8297: "pop directional isolate",
  65279: "zero width no-break space",
  65532: "object replacement",
};

class SpecialChar extends HtmlWidget {
  constructor(private readonly code: number) {
    super();
  }
  override html(state: EditorState) {
    const name = escapeHtml(`${state.phrase("Control character")} ${SPECIAL_CHAR_NAMES[this.code] ?? `0x${this.code.toString(16)}`}`);
    const sign = this.code >= 32 ? "\u2022" : this.code === 10 ? "\u2424" : String.fromCharCode(0x2400 + this.code);
    return `<span title="${name}" aria-label="${name}" class="cm-specialChar">${sign}</span>`;
  }
}

/** The signs the editor draws for characters a person cannot see, such as a soft hyphen (`highlightSpecialChars`). */
export const staticSpecialChars: Extension = EditorView.decorations.compute(["doc"], (state) =>
  Decoration.set(
    [...state.doc.toString().matchAll(SPECIAL_CHAR_REGEX)].flatMap((match) =>
      // The ends of the lines are none of them.
      match[0] === "\n"
        ? []
        : [Decoration.replace({ widget: new SpecialChar(match[0].codePointAt(0)!) }).range(match.index, match.index + match[0].length)],
    ),
  ),
);

type StaticTables = {
  /** The person may write in the text: the grid keeps the room of its controls. */
  editable: boolean;
  /** The editor of this text calculates, so the line above each table stands here as well. */
  formulas?: boolean;
  cellHtml: (raw: string, table: Table, row: number, column: number) => string;
  /** The links and files its cells draw. */
  drawn: (state: EditorState, table: Table) => DrawnPart[];
  locale: string;
};

class StaticGrid extends HtmlWidget {
  constructor(
    private readonly table: Table,
    private readonly options: StaticTables,
  ) {
    super();
  }
  override html() {
    return tableGridHtml(this.table, this.options);
  }
  override drawn(state: EditorState) {
    return this.options.drawn(state, this.table);
  }
}

/** The shared table grid of a formatted text, as the editor draws it. */
export const staticTables = (options: StaticTables): Extension =>
  EditorView.decorations.compute(["doc"], (state) =>
    Decoration.set(
      tablesIn(state).map((table) =>
        Decoration.replace({ widget: new StaticGrid(table, options), block: true }).range(table.from, table.to),
      ),
      true,
    ),
  );
