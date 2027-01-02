/** What copied cells give to other programs. */
import type { EditorView } from "@codemirror/view";
import type { TableTools } from "./table";
import { escapeHtml, firstRow, hasHeader, rowCount, type Table, width } from "./table-lines";

type CopyTools = Pick<TableTools, "cells" | "renderCell">;
type Area = ReturnType<TableTools["areaOf"]>;

/** What a person reads in these cells, with computed values and without controls. */
export const shownCells = (view: EditorView, { cells, renderCell }: CopyTools, t: Table, { r0, r1, c0, c1 }: Area) =>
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
export const tsv = (grid: string[][]) =>
  grid.map((row) => row.map((value) => (/[\t\r\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)).join("\t")).join("\n");
export const tableHtml = (grid: string[][], header: boolean) =>
  `<table>${grid
    .map((row, r) => {
      const tag = header && r === 0 ? "th" : "td";
      return `<tr>${row.map((value) => `<${tag}>${escapeHtml(value)}</${tag}>`).join("")}</tr>`;
    })
    .join("")}</table>`;

/** Puts the chosen cells into the clipboard as a person sees them. */
export const copyShown = (view: EditorView, tools: TableTools, data: DataTransfer, t: Table, area: Area) => {
  const shown = shownCells(view, tools, t, area);
  const one = area.r0 === area.r1 && area.c0 === area.c1;
  data.setData("text/plain", one ? shown[0]![0]! : tsv(shown));
  if (!one) data.setData("text/html", tableHtml(shown, area.r0 === 0));
};

/** Copies the visible table through the browser clipboard, with spreadsheet and rich-text payloads. */
export const copyTable = async (view: EditorView, tools: TableTools, wrap: HTMLElement, format: "table" | "markdown"): Promise<void> => {
  const t = tools.currentTable(view, wrap);
  if (!t) throw new Error("Table is no longer available");
  if (format === "markdown") {
    await navigator.clipboard.writeText(view.state.sliceDoc(t.from, t.to));
    return;
  }
  const grid = shownCells(view, tools, t, { r0: firstRow(t), r1: rowCount(t) - 1, c0: 0, c1: width(t) - 1 });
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
