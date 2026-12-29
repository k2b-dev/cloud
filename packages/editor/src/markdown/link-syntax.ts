import type { MarkdownConfig } from "@lezer/markdown";

/** An address and a title in round brackets, as Markdown writes them behind the name of a link. */
const TARGET =
  /\([ \t\n]*(<(?:\\.|[^\n<>\\])*>|(?:\\.|[^\s()\\<]|\([^\s()]*\))(?:\\.|[^\s()\\]|\([^\s()]*\))*)(?:[ \t\n]+("(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|\((?:\\[^]|[^()\\])*\)))?[ \t\n]*\)/
    .source;
/** A name may hold pictures, code and brackets, but no link of its own. */
const NAME =
  /\[((?:!\[(?:\\[^]|[^[\]\\])*\](?:\([^()\n]*\))?|\[(?:\\[^]|[^[\]\\])*\](?!\([^()\n]*\))|\\[^]|`[^`]*`|`(?![^`]*`)|[^[\]\\`])*)\]/.source;
const LINK = new RegExp(`^${NAME}${TARGET}`);
const EMPTY_OR_TARGET = new RegExp(`^(?:\\([ \\t\\n]*\\)|${TARGET})`);
const PAIR = new RegExp(`^${NAME}(?=[[(])`);
/**
 * Brackets that are text: a pair before a link, as in `[1][Plan](address)`, and a name whose address is not finished, as
 * in `[Plan]([Stage](address "Title")`.
 */
const isTextPair = (rest: string) => {
  const pair = PAIR.exec(rest)?.[0];
  if (!pair) return false;
  const after = rest.slice(pair.length);
  return after[0] === "[" ? LINK.test(after) : !EMPTY_OR_TARGET.test(after);
};
const isBracket = (label: string) => /(?:^|[^\\!])\[/.test(label);

/**
 * Links that the parser gives up because of a bracket next to them, while Markdown and Book draw them: it takes the inner
 * pair of `[Plan [2026]](address)`, and both pairs of `[1][Plan](address)`, for a link by a word.
 */
export const bracketLinkSyntax: MarkdownConfig = {
  parseInline: [
    {
      name: "BracketLink",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== 91) return -1;
        const afterPair = pos > cx.offset && cx.char(pos - 1) === 93;
        const rest = cx.slice(pos, cx.end);
        if (!rest.includes("](")) return -1;
        if (isTextPair(rest)) return pos + 1;
        if (!afterPair && rest.indexOf("[", 1) < 0) return -1;
        const match = LINK.exec(rest);
        if (!match) return -1;
        const [whole, label, url, title] = match as unknown as [string, string, string, string | undefined];
        if (!afterPair && !isBracket(label)) return -1;
        const open = pos + label.length + 2;
        const from = whole.indexOf(url, label.length + 3);
        const children = [
          cx.elt("LinkMark", pos, pos + 1),
          ...cx.parser.parseInline(label, pos + 1),
          cx.elt("LinkMark", open - 1, open),
          cx.elt("LinkMark", open, open + 1),
          cx.elt("URL", pos + from, pos + from + url.length),
        ];
        if (title !== undefined) {
          const at = whole.lastIndexOf(title);
          children.push(cx.elt("LinkTitle", pos + at, pos + at + title.length));
        }
        children.push(cx.elt("LinkMark", pos + whole.length - 1, pos + whole.length));
        return cx.addElement(cx.elt("Link", pos, pos + whole.length, children));
      },
    },
    {
      name: "BracketPicture",
      before: "Image",
      parse: (cx, next, pos) => (next === 33 && cx.char(pos + 1) === 91 && isTextPair(cx.slice(pos + 1, cx.end)) ? pos + 2 : -1),
    },
    {
      name: "BracketPair",
      before: "LinkEnd",
      parse(cx, next, pos) {
        if (next !== 93) return -1;
        // Inside other brackets, the end of a pair that is text must not take their beginning for its own.
        const rest = cx.slice(pos + 1, cx.end);
        if (rest[0] === "[") return LINK.test(rest) ? pos + 1 : -1;
        return rest[0] === "(" && !EMPTY_OR_TARGET.test(rest) ? pos + 1 : -1;
      },
    },
  ],
};
