import { GFM, parser } from "@lezer/markdown";
import { mayHavePlaceholders, type PlaceholderContext, placeholderData, placeholdersIn, placeholderText } from "./placeholders";

// ==========================
// Fills in the placeholders of a template. The server calls it for the browser, the CLI and the assistant alike.
// ==========================

const markdown = parser.configure(GFM);
type Range = { from: number; to: number };
type Place = Range & { kind: "code" | "address" | "data" | "cell" };

/** Blocks whose lines are data: a date is `2026-12-26` there, and nothing is Markdown. */
const DATA_BLOCK = /^ {0,3}:::(?:data|query|chart|map|toc)[ \t]*\n[\s\S]*?(?:^ {0,3}:::[ \t]*$|$(?![\s\S]))/gm;

/** The places of a text where a placeholder does not simply become words, in their order; code holds nothing else. */
const placesOf = (text: string): Place[] => {
  const places: Place[] = Array.from(text.matchAll(DATA_BLOCK), ({ index, 0: block }) => ({
    from: index,
    to: index + block.length,
    kind: "data",
  }));
  markdown.parse(text).iterate({
    enter: ({ name, from, to }) => {
      if (name === "FencedCode" || name === "CodeBlock" || name === "InlineCode") places.push({ from, to, kind: "code" });
      else if (name === "URL") places.push({ from, to, kind: "address" });
      else if (name === "TableCell") places.push({ from, to, kind: "cell" });
    },
  });
  return places;
};

/** What of a line stands before the words of a quote, a list item, a task or a heading. */
const LINE_START = /^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*(?:\[[ xX]\][ \t]+)?(?:#{1,6}[ \t]+)?$/;

/** A name is words: none of its signs becomes Markdown, a formula, a tag or a cell of its own. */
const asWords = (name: string, starts: boolean, cell: boolean): string => {
  const words = name
    .replace(/[\\`*_[\]~#]/g, "\\$&")
    .replace(/&(?=#?\w+;)/g, "&amp;")
    .replace(/<(?=\S)/g, "&lt;")
    .replace(/[$^]|={2,}/g, (signs) => Array.from(signs, (sign) => `&#${sign.charCodeAt(0)};`).join(""));
  const line = starts
    ? words
        .replace(/^[-+](?=\s)/, "\\$&")
        .replace(/^[>:=@|]/, (sign) => `&#${sign.charCodeAt(0)};`)
        .replace(/^(\d{1,9})([.)])(?=\s)/, "$1\\$2")
    : words;
  return cell ? line.replace(/\|/g, "\\|") : line;
};

/** The day of a German date would start a numbered list: "26. Dez." A space that does not break keeps it a date. */
const asDate = (date: string, starts: boolean): string => (starts ? date.replace(/^(\d{1,2}\.) /, "$1\u00a0") : date);

/** The pieces of the filled-in text. What is filled in is never looked at again, so a name that reads `{{date}}` stays one. */
const pieces = (text: string, context: PlaceholderContext): string[] => {
  const found = placeholdersIn(text);
  if (found.length === 0) return [text];
  const places = placesOf(text).sort((a, b) => a.from - b.from);
  const open: Place[] = [];
  let next = 0;
  let done = 0;
  const result: string[] = [];
  for (const { from, to, placeholder } of found) {
    while (next < places.length && places[next]!.from <= from) open.push(places[next++]!);
    for (let index = open.length - 1; index >= 0; index--) if (open[index]!.to < to) open.splice(index, 1);
    const inside = (kind: Place["kind"]) => open.some((place) => place.kind === kind);
    if (inside("code")) continue;
    result.push(text.slice(done, from));
    done = to;
    if (inside("data")) result.push(placeholderData(placeholder, context));
    else if (inside("address")) result.push(encodeURIComponent(placeholderData(placeholder, context)));
    else {
      const value = placeholderText(placeholder, context);
      const cell = open.find((place) => place.kind === "cell");
      const starts = cell
        ? text.slice(cell.from, from).trim() === ""
        : LINE_START.test(text.slice(text.lastIndexOf("\n", from - 1) + 1, from));
      result.push(placeholder.name === "author" ? asWords(value, starts, !!cell) : asDate(value, starts));
    }
  }
  result.push(text.slice(done));
  return result;
};

/** The text with every placeholder filled in, or null when it would be longer than `maxLength`. */
export const fillPlaceholders = (text: string, context: PlaceholderContext, maxLength = Number.POSITIVE_INFINITY): string | null => {
  if (!mayHavePlaceholders(text)) return text.length > maxLength ? null : text;
  const filled = pieces(text, context);
  return filled.reduce((length, piece) => length + piece.length, 0) > maxLength ? null : filled.join("");
};
