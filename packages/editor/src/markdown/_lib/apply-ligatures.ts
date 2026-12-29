import { mapHtmlText } from "../../html-text";
import { findLigatures } from "../lib/ligatures";
import { escapeHtml } from "./escape-html";

const LIGATURE_SKIP = /^<(?:code|pre|a|time)[\s>]|\bclass="[^"]*\b(?:katex|md-formula-ok|md-formula-error)\b/;

/**
 * The same display ligatures in the HTML of a rendered widget (notice cards, table cells), so its prose matches the
 * editor text and the Book.
 */
export const applyLigatures = (html: string): string =>
  mapHtmlText(html, LIGATURE_SKIP, (text) => {
    const matches = findLigatures(text);
    if (matches.length === 0) return null;
    let drawn = "";
    let last = 0;
    for (const match of matches) {
      drawn += `${escapeHtml(text.slice(last, match.from))}<span class="cm-ligature" title="${escapeHtml(match.source)}">${match.symbol}</span>`;
      last = match.to;
    }
    // One wrapper keeps the text a single item in flex containers such as table cells.
    return `<span>${drawn}${escapeHtml(text.slice(last))}</span>`;
  });
