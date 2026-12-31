import { dates } from "@k2b/stdlib";
import {
  type EvalError,
  type EvalResult,
  type EvalValue,
  evaluateFormula,
  evaluateTableCell,
  formatValue,
  formulaErrorText,
  isFormula,
  isTotalRow,
  type ProgressValue,
  parseProgressValue,
  textOfHtml,
} from "../formula";
import { applyLigatures } from "./_lib/apply-ligatures";
import { escapeHtml } from "./_lib/escape-html";
import { drawnReferences, inlinePieces, pieceHtml, type ReferenceUrls } from "./_lib/inline-references";
import type { NamedAddress } from "./_lib/link-target";
import { prettyTableMessages } from "./pretty-table-messages";

export type PrettyTableAlign = "left" | "right" | "center" | null;

export type PrettyTableData = {
  caption?: string;
  headers: string[];
  rows: string[][];
  align?: PrettyTableAlign[];
};

/** Marked words begin with "=" as well and are no formula. */
const isTypedText = (raw: string): boolean => !isFormula(raw) || /^==[^\n]+==$/.test(raw);

const TAG_RE = /(^|\s)#([a-zA-Z][\w-]*(?:\/[\w-]+)*)/g;
const ISO_DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export { escapeHtml };

const alignClass = (align: PrettyTableAlign): string => {
  if (align === "right") return " md-align-right";
  if (align === "center") return " md-align-center";
  return "";
};

const renderIsoDateTime = (raw: string, locale?: string): string | null => {
  const value = raw.trim();
  if (!ISO_DATE_TIME_RE.test(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `<time datetime="${escapeHtml(value)}" title="${escapeHtml(value)}">${escapeHtml(dates.formatDateTime(date, { locale }))}</time>`;
};

const stashHtml = (html: string, placeholders: string[]): string => {
  placeholders.push(html);
  return `\u0000${placeholders.length - 1}\u0000`;
};

const restoreHtml = (html: string, placeholders: string[]): string =>
  html.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => placeholders[Number(index)] ?? "");

const renderInlineFormatting = (html: string): string =>
  html
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
    .replace(/~~([^~\n]+)~~/g, "<s>$1</s>")
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|[\s(])_([^_\n]+)_/g, "$1<em>$2</em>");

const referenceUrls = ({ named, resolveUrl }: Pick<PrettyTableOptions, "named" | "resolveUrl">, locale?: string): ReferenceUrls => ({
  resolve: (kind, url) => resolveUrl?.(kind, url) ?? (kind === "note" ? url : null),
  named,
  locale,
});

/** The links of a cell, and with `code` also its code, each as finished HTML that later steps leave alone. */
const protectPieces = (raw: string, urls: ReferenceUrls, placeholders: string[], code: boolean): string => {
  let text = "";
  let at = 0;
  for (const piece of inlinePieces(raw, { named: urls.named })) {
    const html = piece.kind === "link" ? pieceHtml(piece, urls) : code ? `<code>${escapeHtml(piece.text)}</code>` : null;
    if (html === null) continue;
    text += raw.slice(at, piece.from) + stashHtml(html, placeholders);
    at = piece.to;
  }
  return text + raw.slice(at);
};

/** The links a cell or the title of a column draws. The result of a formula draws none. */
export const cellReferences = (
  raw: string,
  isTitle: boolean,
  options: Pick<PrettyTableOptions, "named" | "resolveUrl">,
): { url: string; from: number }[] => (isTitle || isTypedText(raw) ? drawnReferences(raw, referenceUrls(options)) : []);

/** The title of a column shows its text as it is typed, and its links. */
const renderTitle = (raw: string, options: PrettyTableOptions, locale?: string): string => {
  const placeholders: string[] = [];
  return restoreHtml(escapeHtml(protectPieces(raw, referenceUrls(options, locale), placeholders, false)), placeholders);
};

const renderInlineMarkdown = (raw: string, options: PrettyTableOptions, locale?: string): string => {
  const formattedDateTime = renderIsoDateTime(raw, locale);
  if (formattedDateTime) return formattedDateTime;

  const placeholders: string[] = [];
  const withProtectedLinks = protectPieces(raw, referenceUrls(options, locale), placeholders, true);

  const escaped = escapeHtml(withProtectedLinks);
  const formatted = renderInlineFormatting(escaped);
  const withTags = formatted.replace(TAG_RE, (_match, prefix: string, tag: string) => {
    const href = options.resolveUrl?.("tag", tag.toLowerCase()) ?? "#";
    const title = prettyTableMessages.resolve(locale ? [locale] : []).t.showNotesWithTag({ tag: tag.toLowerCase() });
    return `${prefix}<a href="${escapeHtml(href)}" class="cm-tag-pill inline-flex items-center px-1.5 py-0.5 rounded not-dark:bg-emerald-50 dark:bg-emerald-950/40 not-dark:text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 no-underline align-baseline font-medium" title="${escapeHtml(title)}">#${escapeHtml(tag)}</a>`;
  });

  return restoreHtml(withTags, placeholders);
};

const renderProgressCell = (progress: ProgressValue, label: string, alignCls: string, title: string): string => {
  const pct = Math.round(progress.ratio * 100);
  return `<span class="md-table-cell md-table-progress${alignCls}" title="${escapeHtml(title)}"><span class="md-table-progress-track" aria-hidden="true"><span class="md-table-progress-fill" style="width:${pct}%"></span></span><span>${escapeHtml(label)}</span></span>`;
};

export const formatFormulaValue = (value: EvalValue, locale = "en"): string => formatValue(value, locale);

const errorSubject = (error: EvalError): string | undefined => {
  const quoted = error.message.match(/["“]([^"”]+)["”]/)?.[1];
  if (quoted) return quoted;
  return error.message.match(/^([A-Z][A-Z0-9_]*)\s*:/)?.[1];
};

export const formatFormulaError = (error: EvalError, locale?: string): string => {
  const t = prettyTableMessages.resolve(locale ? [locale] : []).t;
  if (error.unread) {
    const { text, column, row, either } = error.unread;
    const cell = column === undefined || row === undefined ? t.unreadText({ text }) : t.unreadCell({ text, column, row: String(row) });
    if (!either) return t.notOneNumber({ cell });
    const [thousands, decimal] = either.map((value) => formatFormulaValue(value, locale));
    // With one more decimal nobody can take the second value for thousands.
    return t.ambiguousNumber({ cell, thousands: thousands!, decimal: decimal!, written: `${decimal}0` });
  }
  const name = errorSubject(error) ?? t.formulaName;
  const message = (() => {
    switch (error.code) {
      case "UNKNOWN_FUNCTION":
        return t.unknownFunction({ name });
      case "UNKNOWN_COLUMN":
        return t.unknownColumn({ name });
      case "WRONG_ARG_COUNT":
        return t.wrongArgumentCount({ name });
      case "NON_NUMERIC":
        return t.nonNumeric({ name });
      case "DIV_BY_ZERO":
        return t.divisionByZero({ name });
      case "TYPE_ERROR":
        return t.typeError({ name });
      case "CIRCULAR_REF":
        return t.circularReference({ name });
      case "PARSE_ERROR":
        return t.parseError;
      case "NEEDS_FUNCTION":
        return t.needsFunction({ name });
      case "OWN_CELL":
        return t.ownCell({ name });
      case "OUT_OF_TABLE":
        return t.outOfTable({ name });
      case "REF_GONE":
        return t.referenceGone;
      case "SIZE_MISMATCH":
        return t.sizeMismatch({ name });
      case "NOT_FOUND":
        return t.notFound({ name });
      case "EMPTY_SEARCH":
        return t.emptySearch;
      case "EMPTY_LIMIT":
        return t.emptyLimit({ sign: name });
      case "UNKNOWN_SIGN":
        return t.unknownSign({ sign: name });
      case "NOT_A_DATE":
        // A message without a quoted text is about a result outside the calendar.
        return error.message.includes('"') ? t.notADate({ name }) : t.dateOutOfRange;
      case "EMPTY_DATE":
        return t.emptyDate;
      case "TOO_LONG":
        return t.tooLong;
      case "TOO_DEEP":
        return t.tooDeep;
      case "RANGE_TOO_LARGE":
        return t.rangeTooLarge({ name });
      case "RESULT_TOO_LONG":
        return t.resultTooLong;
      case "TOO_COMPLEX":
        return t.tooComplex({ name });
    }
  })();
  return error.suggestion ? `${message}\n→ ${t.suggestion({ value: error.suggestion })}` : message;
};

/** A typed text as the page draws it, in a cell or as the title of a column. */
const typedHtml = (raw: string, isTitle: boolean, options: PrettyTableOptions, locale?: string): string => {
  const { renderInline } = options;
  if (isTitle) return renderInline?.(raw) ?? renderTitle(raw, options, locale);
  return renderInline ? (renderIsoDateTime(raw, locale) ?? renderInline(raw)) : renderInlineMarkdown(raw, options, locale);
};

const renderBodyCellContent = (
  cell: string,
  alignCls: string,
  result: EvalResult,
  options: PrettyTableOptions,
  locale?: string,
): string => {
  if (isTypedText(cell)) return `<span class="md-table-cell${alignCls}">${typedHtml(cell, false, options, locale)}</span>`;
  if (result.kind === "ok") {
    const progress = parseProgressValue(result.value);
    if (progress) return renderProgressCell(progress, formatFormulaValue(result.value, locale), alignCls, cell);
    return `<span class="md-table-cell md-formula-ok${alignCls}" title="${escapeHtml(cell)}"><i class="ti ti-math-function"></i>${escapeHtml(formatFormulaValue(result.value, locale))}</span>`;
  }
  const tooltip = formatFormulaError(result, locale);
  return `<span class="md-table-cell md-formula-error${alignCls}" title="${escapeHtml(tooltip)}">⚠ ${escapeHtml(formulaErrorText(cell, result))}</span>`;
};

export type PrettyTableOptions = {
  locale?: string;
  renderInline?: (raw: string) => string;
  /** The text a person reads in the HTML of `renderInline`, when that HTML is not finished yet. */
  textOf?: (html: string) => string;
  /** Note references, files and lower-case tags belong to the host's routing. Without an address a file stays source. */
  resolveUrl?: (kind: "note" | "tag" | "file", ref: string) => string;
  /** The address that a link names by a word, as in `[the plan][p]`. It stands elsewhere in the note, never in a table. */
  named?: NamedAddress;
};

/** The table and its charts consume the same values, including formula failures. */
export const evaluatePrettyTable = (data: PrettyTableData, options: PrettyTableOptions = {}) => {
  const { locale } = options;
  // Rendered HTML of this package has no ligatures yet; its hosts add them when they draw it.
  const textOf = options.textOf ?? ((html: string) => textOfHtml(applyLigatures(html)));
  const showCell = (typed: string, isTitle: boolean) => textOf(typedHtml(typed, isTitle, options, locale));
  return data.rows.map((row, currentRow) => ({
    isTotalRow: isTotalRow(row),
    cells: data.headers.map((_, currentCol) => {
      const raw = row[currentCol] ?? "";
      const ctx = { headers: data.headers, rows: data.rows, currentRow, currentCol, locale, showCell };
      return { raw, result: isFormula(raw) ? evaluateFormula(raw, ctx) : evaluateTableCell(currentRow, currentCol, ctx) };
    }),
  }));
};

/** One evaluated snapshot shared by full-table and editable-grid presentation.
 * Row indexes refer to body rows; all returned HTML is view-only. */
export const createPrettyTablePresentation = (data: PrettyTableData, options: PrettyTableOptions = {}) => {
  const locale = options.locale ?? (typeof document === "undefined" ? "en" : document.documentElement.lang || "en");
  const align = data.align ?? [];
  const rows = evaluatePrettyTable(data, { ...options, locale });
  return {
    rows,
    headerHtml: (column: number): string => {
      const raw = data.headers[column] ?? "";
      return `<span class="md-table-cell${alignClass(align[column] ?? null)}">${typedHtml(raw, true, options, locale)}</span>`;
    },
    cellHtml: (row: number, column: number): string => {
      const cell = rows[row]?.cells[column];
      return cell ? renderBodyCellContent(cell.raw, alignClass(align[column] ?? null), cell.result, options, locale) : "";
    },
  };
};

export const renderPrettyTableHtml = (data: PrettyTableData, options: PrettyTableOptions = {}): string => {
  const presentation = createPrettyTablePresentation(data, options);
  const caption = data.caption
    ? `<div class="md-block-handle" data-block-name="${escapeHtml(data.caption)}">${escapeHtml(data.caption)}</div>`
    : "";
  const headerHtml = data.headers.map((_, i) => `<th scope="col">${presentation.headerHtml(i)}</th>`).join("");
  // An all-empty GFM header is the approved header-off representation.
  const head = data.headers.some((cell) => cell.trim()) ? `<thead><tr>${headerHtml}</tr></thead>` : "";
  const bodyHtml = presentation.rows
    .map((row, rowIndex) => {
      const cells = data.headers.map((_, colIdx) => `<td>${presentation.cellHtml(rowIndex, colIdx)}</td>`).join("");
      return row.isTotalRow ? `<tr class="md-table-total-row">${cells}</tr>` : `<tr>${cells}</tr>`;
    })
    .join("");
  return `${caption}<div class="md-table-wrap"><table class="md-table">${head}<tbody>${bodyHtml}</tbody></table></div>`;
};
