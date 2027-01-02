/** Notebook presentation only. The public grid owns editing, focus, history and source writes. */
import { completionStatus } from "@codemirror/autocomplete";
import { ensureSyntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin } from "@codemirror/view";
import { type TableHost, tablesIn } from "@k2b/ui/text-editor";
import { displayCell, type Table } from "@k2b/ui/text-editor/model";
import { isFormula } from "../formula";
import { moveTableFormulas, renameTableColumn } from "../formula-references";
import { parseFormula } from "../formula-syntax";
import { pointInFormula, readTableFormula } from "../formula-writing";
import { refreshMarkdownDecorationsEffect } from "./_lib/cursor-zone-field";
import { formulaAtCaret } from "./_lib/formula-caret";
import type { DrawnPart } from "./_lib/html-widget";
import { connectReferences } from "./_lib/inline-references";
import { linkDefinitions, type NamedAddress } from "./_lib/link-target";
import { applyLigatures } from "./ligatures";
import {
  cellReferences,
  createPrettyTablePresentation,
  formatFormulaError,
  formatFormulaValue,
  type PrettyTableData,
  type PrettyTableOptions,
} from "./pretty-table";
import { functionHelp } from "./table-formulas";
import { formulaPreviewWidget } from "./tables";

export type TablePresentationOptions = Omit<PrettyTableOptions, "locale" | "named"> & {
  /** Pass the inherited UI locale accessor, not a separate locale signal. */
  locale?: () => string;
  /** Opens a file of a cell; without it the browser follows the file's address. */
  openLink?: (url: string, ref: string, label: string) => void;
};

/** Padding belongs exclusively to the evaluated view. Original header indexes and source stay intact. */
const presentationData = (table: Table): PrettyTableData => {
  const width = table.lines.reduce((width, line) => Math.max(width, line.cells.length), table.columns);
  const values = (line: Table["lines"][number] | undefined) =>
    Array.from({ length: width }, (_, column) => displayCell(line?.cells[column]?.text ?? ""));
  return { headers: values(table.lines[0]), rows: table.lines.slice(2).map(values), align: table.align };
};

/** The note around each table. The grid hands over its tables alone. */
const noteOf = new WeakMap<Table, EditorState>();
const tablesOfNote = StateField.define<null>({
  create: (state) => rememberTables(state),
  update: (_, tr) => (tr.docChanged ? rememberTables(tr.state) : null),
});
const rememberTables = (state: EditorState) => {
  for (const table of tablesIn(state)) noteOf.set(table, state);
  return null;
};
/**
 * Finds the addresses that the cells of a note name by a word. The grid draws its cells after an edit and not again when
 * the parser gets further, so the note is read to its end, once and only if it has such an address.
 */
const addressesOf = (state: EditorState): NamedAddress => {
  let known: ReturnType<typeof linkDefinitions> | undefined;
  return (word) => {
    known ??= state.doc.toString().includes("]:")
      ? linkDefinitions(state, ensureSyntaxTree(state, state.doc.length, 200) ?? undefined)
      : new Map();
    return known.get(word);
  };
};

const presentationTheme = EditorView.theme({
  // One flat chip right below the edited cell, above the page so the table's scroll area never cuts it.
  ".cm-notebook-active-result": {
    position: "fixed",
    inset: "auto",
    margin: "0",
    display: "flex",
    alignItems: "baseline",
    gap: "6px",
    width: "max-content",
    height: "auto",
    maxWidth: "min(20rem, calc(100vw - 16px))",
    overflow: "visible",
    padding: "4px 8px",
    border: "0",
    borderRadius: "var(--k2b-radius-control)",
    boxShadow: "none",
    background: "var(--k2b-surface-muted)",
    color: "var(--k2b-text-secondary)",
    font: "12.5px/1.4 var(--k2b-font-sans)",
    whiteSpace: "normal",
    overflowWrap: "anywhere",
    // A press goes to the cell below it, which a formula may want.
    pointerEvents: "none",
  },
  ".cm-notebook-active-result[data-error]": { background: "var(--k2b-danger-surface)", color: "var(--k2b-danger-text)" },
  ".cm-notebook-active-result > .ti": { flex: "none", alignSelf: "center" },

  ".k2b-ste-table .k2b-ste-cell > .md-table-cell": { padding: "0", minHeight: "0" },
  ".k2b-ste-table .k2b-ste-cell > .md-table-cell.md-formula-error": {
    display: "inline-block",
    padding: "0 6px",
    borderRadius: "var(--k2b-radius-control)",
    fontFamily: "var(--k2b-font-mono)",
    fontSize: "12.5px",
  },
  ".k2b-ste-table td:has([data-notebook-total])": { fontWeight: "600" },
});

/** The formula that a person writes has its result or error right below the
 * input field, described to screen readers. Reuse the same evaluation as
 * the inactive grid and exports. */
let resultIds = 0;
const activeFormulaPreview = (optionsFor: (table: Table, locale: string) => PrettyTableOptions, currentLocale: () => string): Extension =>
  ViewPlugin.define((view) => {
    let field: HTMLElement | null = null;
    /** What the person writes in: the field, or the line above the table. */
    let input: Element | null = null;
    let result: HTMLElement | null = null;
    /** The chip explains the function around the caret, so it follows the caret. */
    let unfinished = false;
    let alive = true;
    const place = () => {
      const box = field?.getBoundingClientRect();
      if (!box || !result) return;
      result.style.left = `${Math.max(8, Math.min(box.left, innerWidth - result.offsetWidth - 8))}px`;
      const below = box.bottom + 4;
      result.style.top = `${below + result.offsetHeight > innerHeight ? Math.max(0, box.top - 4 - result.offsetHeight) : below}px`;
    };
    const clear = () => {
      input?.removeAttribute("aria-describedby");
      result?.remove();
      result = null;
      unfinished = false;
      field = null;
      input = null;
      removeEventListener("scroll", place, true);
      removeEventListener("resize", place);
    };
    const paint = () =>
      queueMicrotask(() => {
        if (!alive) return;
        const focused = view.dom.ownerDocument.activeElement;
        const writes = focused?.matches(".k2b-ste-field, .k2b-ste-line-input") && view.dom.contains(focused);
        // The result stands at the cell, also while the person writes in the line above the table.
        const target = (writes && focused!.closest(".k2b-ste-block, .k2b-ste-table")?.querySelector<HTMLElement>(".k2b-ste-field")) || null;
        if (target !== field || focused !== input) clear();
        if (!target || !isFormula(target.textContent ?? "")) {
          clear();
          return;
        }
        const wrap = target.closest<HTMLElement>(".k2b-ste-table");
        const table = wrap && tablesIn(view.state).find((table) => table.from === view.posAtDOM(wrap));
        const row = Number(wrap?.dataset.activeR),
          column = Number(wrap?.dataset.activeC);
        if (!table || row === 0) {
          clear();
          return;
        }
        if (!result) {
          result = wrap.ownerDocument.createElement("div");
          result.className = "cm-notebook-active-result";
          result.id = `cm-notebook-active-result-${++resultIds}`;
          result.popover = "manual";
          result.setAttribute("role", "status");
          result.contentEditable = "false";
          wrap.append(result);
          // Without popovers (Safari before 17) the result stands where it is placed in the table.
          result.showPopover?.();
          field = target;
          input = focused;
          input?.setAttribute("aria-describedby", result.id);
          addEventListener("scroll", place, true);
          addEventListener("resize", place);
        }
        const locale = currentLocale();
        const presentation = createPrettyTablePresentation(presentationData(table), optionsFor(table, locale));
        const evaluated = presentation.rows[row - 1]?.cells[column]?.result;
        if (!evaluated) {
          clear();
          return;
        }
        // Inside a function that is not finished, its arguments help more than the error.
        unfinished = parseFormula(target.textContent ?? "").kind === "error";
        const caret = unfinished && formulaAtCaret(view.state, view.state.selection.main.head);
        const help = caret ? functionHelp(caret) : null;
        // An error says what is wrong and what helps, on one wrapping line; a valid result shows quietly.
        const error = evaluated.kind === "error" && !help;
        result.toggleAttribute("data-error", error);
        result.replaceChildren();
        if (error) {
          const icon = result.ownerDocument.createElement("i");
          icon.className = "ti ti-alert-triangle";
          icon.setAttribute("aria-hidden", "true");
          result.append(icon);
        }
        const message = result.ownerDocument.createElement("span");
        message.textContent =
          help ??
          (evaluated.kind === "error"
            ? formatFormulaError(evaluated, locale).replace(/\n→ /, " · ")
            : formatFormulaValue(evaluated.value, locale));
        result.append(message);
        yieldToCompletions();
        place();
      });
    // The result sits in the top layer, right where the suggestions open; while they show, they are what matters.
    const yieldToCompletions = () => {
      if (result) result.style.visibility = completionStatus(view.state) ? "hidden" : "";
    };
    view.contentDOM.addEventListener("focusin", paint);
    view.contentDOM.addEventListener("focusout", paint);
    // The field keeps the focus while the person goes to another cell or opens one.
    view.contentDOM.addEventListener("k2b-ste-cell-focus", paint);
    return {
      update(update) {
        if (update.docChanged || (update.selectionSet && unfinished)) paint();
        yieldToCompletions();
      },
      destroy() {
        alive = false;
        view.contentDOM.removeEventListener("focusin", paint);
        view.contentDOM.removeEventListener("focusout", paint);
        view.contentDOM.removeEventListener("k2b-ste-cell-focus", paint);
        clear();
      },
    };
  });

/** Spread renderCell and formulas into the parent's existing TableHost; add extension only in grid mode.
 * `cellHtml` is what it draws and `connectCell` what a person can do in it; a page without a browser uses the first alone.
 * This factory does not install tableGrid, the old tablesExtension, or any key handlers. */
export const createNotebookTablePresentation = (
  options: TablePresentationOptions,
): {
  cellHtml: (raw: string, table: Table, row: number, column: number) => string;
  connectCell: (element: HTMLElement) => void;
  /** The links and files that the cells of a table draw. */
  drawn: (state: EditorState, table: Table) => DrawnPart[];
  renderCell: NonNullable<TableHost["renderCell"]>;
  formulas: NonNullable<TableHost["formulas"]>;
  extension: Extension;
  /** What the cells need on a page without a browser, too: their look and the note around them. `extension` holds it. */
  cells: Extension;
} => {
  const snapshots = new WeakMap<Table, { locale: string; presentation: ReturnType<typeof createPrettyTablePresentation> }>();
  const currentLocale = () => options.locale?.() ?? (typeof document === "undefined" ? "en" : document.documentElement.lang || "en");
  const optionsFor = (table: Table, locale: string): PrettyTableOptions => {
    const note = noteOf.get(table);
    return { ...options, locale, named: note && addressesOf(note) };
  };
  const cellHtml = (_raw: string, table: Table, row: number, column: number) => {
    const locale = currentLocale();
    let snapshot = snapshots.get(table);
    if (!snapshot || snapshot.locale !== locale) {
      snapshot = {
        locale,
        presentation: createPrettyTablePresentation(presentationData(table), optionsFor(table, locale)),
      };
      snapshots.set(table, snapshot);
    }
    const { presentation } = snapshot;
    // Links stay usable without focusing the cell and replacing the anchor with raw source.
    const drawn = (html: string) => applyLigatures(html.replaceAll("<a ", '<a contenteditable="false" '));
    if (row === 0) return drawn(presentation.headerHtml(column));
    const html = drawn(presentation.cellHtml(row - 1, column));
    // The attribute stands in the content, so a page without a browser marks the cell as well.
    return presentation.rows[row - 1]?.isTotalRow ? html.replace(/^<span/, '<span data-notebook-total=""') : html;
  };
  const connectCell = (element: HTMLElement) => {
    // Links remain usable without focusing the cell and replacing the anchor
    // with raw source before the browser can complete its click.
    connectReferences(element, options.openLink);
  };
  const drawn = (state: EditorState, table: Table) => {
    const references = { ...options, named: addressesOf(state) };
    return table.lines.flatMap((line, index) =>
      index === 1
        ? []
        : line.cells.flatMap((cell) =>
            cellReferences(displayCell(cell.text), index === 0, references).map(({ url, from }): DrawnPart => {
              // A cell shows an escaped pipe as "|", so the address is looked up in its source, behind the ones in code before it.
              const at = state.sliceDoc(cell.from, cell.to).indexOf(url, from);
              return { kind: "link", url, from: cell.from + Math.max(0, at) };
            }),
          ),
    );
  };
  const cells: Extension = [presentationTheme, tablesOfNote];
  return {
    extension: [cells, activeFormulaPreview(optionsFor, currentLocale)],
    formulas: { move: moveTableFormulas, rename: renameTableColumn, read: readTableFormula, point: pointInFormula },
    cells,
    cellHtml,
    connectCell,
    drawn,
    renderCell(element, raw, table, row, column) {
      element.innerHTML = cellHtml(raw, table, row, column);
      // The cell keeps its mark while a person writes in it and its content is the raw text.
      element.toggleAttribute("data-notebook-total", element.querySelector("[data-notebook-total]") !== null);
      connectCell(element);
    },
  };
};

/** Source result chips only: no block replacement, atomic ranges or arrow navigation.
 * Install in Markdown mode. A host with mixed source/grid areas can restrict the
 * source-visible tables with sourceVisible; never decorate a replaced grid range. */
export const notebookSourceFormulasExtension = (
  options: { locale?: () => string; sourceVisible?: (state: EditorState, table: Table) => boolean } = {},
): Extension => {
  const decorate = (state: EditorState): DecorationSet => {
    const ranges: Range<Decoration>[] = [];
    const locale = options.locale?.() ?? (typeof document === "undefined" ? "en" : document.documentElement.lang || "en");
    for (const table of tablesIn(state)) {
      if (options.sourceVisible && !options.sourceVisible(state, table)) continue;
      const presentation = createPrettyTablePresentation(presentationData(table), { locale });
      table.lines.slice(2).forEach((line, row) => {
        line.cells.forEach((cell, column) => {
          const value = presentation.rows[row]?.cells[column];
          if (!value || !isFormula(value.raw)) return;
          ranges.push(Decoration.widget({ widget: formulaPreviewWidget(value.result, locale), side: 1 }).range(cell.to));
        });
      });
    }
    return Decoration.set(ranges, true);
  };
  return StateField.define<DecorationSet>({
    create: decorate,
    update: (value, tr) =>
      tr.docChanged || (options.sourceVisible && tr.selection) || tr.effects.some((effect) => effect.is(refreshMarkdownDecorationsEffect))
        ? decorate(tr.state)
        : value,
    provide: (field) => EditorView.decorations.from(field),
  });
};
