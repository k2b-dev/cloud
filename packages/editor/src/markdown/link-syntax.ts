import type { InlineContext, MarkdownConfig } from "@lezer/markdown";

/** The signs of a text by their place, and -1 behind its end. */
type Signs = Pick<InlineContext, "char">;

const [TAB, LINE, SPACE, BANG, QUOTE, APOSTROPHE] = [9, 10, 32, 33, 34, 39];
const [ROUND, ROUND_END, LESS, GREATER, BRACKET, BACKSLASH, BRACKET_END, BACKTICK] = [40, 41, 60, 62, 91, 92, 93, 96];

/**
 * How deep brackets stand in the name of a link, as in Book. A name also ends the search at a deeper one, so a row of
 * open brackets costs no more than its length.
 */
const DEPTH = 3;

/** Behind the next `close`, or -1 where the text or the first of `stops` comes before it. A sign after "\\" is none. */
const behind = (text: Signs, at: number, close: number, stops: readonly number[] = []): number => {
  for (let char = text.char(at); char >= 0 && !stops.includes(char); char = text.char(at)) {
    at += char === BACKSLASH ? 2 : 1;
    if (char === close) return at;
  }
  return -1;
};

/** Behind "(…)" at `at`, whatever stands in it, or -1. */
const roundEnd = (text: Signs, at: number): number => {
  if (text.char(at) !== ROUND) return -1;
  for (let char = text.char(++at); char >= 0 && char !== ROUND && char !== LINE; char = text.char(++at))
    if (char === ROUND_END) return at + 1;
  return -1;
};

/** Behind the next backtick, or -1. */
const behindCode = (text: Signs, at: number): number => {
  for (let char = text.char(at); char >= 0; char = text.char(++at)) if (char === BACKTICK) return at + 1;
  return -1;
};

/**
 * Behind the name that begins at `at`, or -1. A name may hold pictures, code and brackets, but no link of its own. Every
 * sign is read one way and once: while somebody writes, a paragraph holds many names that have no end.
 */
const nameEnd = (text: Signs, at: number): number => {
  if (text.char(at) !== BRACKET) return -1;
  /** For each open bracket, whether it begins the name of a picture. */
  const open: boolean[] = [];
  let before = -1;
  for (let char = text.char(at); char >= 0; char = text.char(at)) {
    at++;
    if (char === BACKSLASH) at++;
    else if (char === BACKTICK && open.length === 1) at = Math.max(at, behindCode(text, at));
    else if (char === BRACKET) {
      if (open.push(before === BANG) > DEPTH) return -1;
    } else if (char === BRACKET_END) {
      const picture = open.pop();
      if (!open.length) return at;
      const address = roundEnd(text, at);
      if (address >= 0 && !picture) return -1;
      at = Math.max(at, address);
    }
    before = char;
  }
  return -1;
};
const isBlank = (char: number) => char === SPACE || char === TAB || char === LINE;
const isSpace = (char: number) => /\s/.test(String.fromCharCode(char));
const behindBlanks = (text: Signs, at: number): number => {
  while (isBlank(text.char(at))) at++;
  return at;
};
/** Behind an address without "<": it holds no space, and round brackets only in pairs. */
const bareEnd = (text: Signs, at: number): number => {
  /** Where an open pair begins; without its end, the address ends before it. */
  let pair = -1;
  for (let char = text.char(at); ; char = text.char(at)) {
    const escaped = char === BACKSLASH && pair < 0;
    if (char < 0 || isSpace(char) || (escaped && text.char(at + 1) < 0)) break;
    if (char === ROUND) {
      if (pair >= 0) break;
      pair = at;
    } else if (char === ROUND_END) {
      if (pair < 0) break;
      pair = -1;
    }
    at += escaped ? 2 : 1;
  }
  return pair < 0 ? at : pair;
};

type Span = { from: number; to: number };
/** The address and the title in round brackets, as Markdown writes them behind the name of a link. */
const targetAt = (text: Signs, at: number): { url: Span; title: Span | null; to: number } | null => {
  if (text.char(at) !== ROUND) return null;
  const from = behindBlanks(text, at + 1);
  const url = { from, to: text.char(from) === LESS ? behind(text, from + 1, GREATER, [LESS, LINE]) : bareEnd(text, from) };
  if (url.to <= from) return null;
  let to = behindBlanks(text, url.to);
  const quote = text.char(to);
  let title: Span | null = null;
  if (to > url.to && (quote === QUOTE || quote === APOSTROPHE || quote === ROUND)) {
    title = { from: to, to: quote === ROUND ? behind(text, to + 1, ROUND_END, [ROUND]) : behind(text, to + 1, quote) };
    if (title.to < 0) return null;
    to = behindBlanks(text, title.to);
  }
  return text.char(to) === ROUND_END ? { url, title, to: to + 1 } : null;
};
const isLink = (text: Signs, at: number): boolean => {
  const end = nameEnd(text, at);
  return end >= 0 && targetAt(text, end) !== null;
};
const isEmptyOrTarget = (text: Signs, at: number): boolean =>
  text.char(behindBlanks(text, at + 1)) === ROUND_END || targetAt(text, at) !== null;

/**
 * Brackets that are text, up to `end`: a pair before a link, as in `[1][Plan](address)`, and a name whose address is not
 * finished, as in `[Plan]([Stage](address "Title")`.
 */
const isTextPair = (text: Signs, end: number): boolean => {
  const next = end < 0 ? -1 : text.char(end);
  return next === BRACKET ? isLink(text, end) : next === ROUND && !isEmptyOrTarget(text, end);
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
        if (next !== BRACKET) return -1;
        const end = nameEnd(cx, pos);
        if (end < 0) return -1;
        if (isTextPair(cx, end)) return pos + 1;
        const target = targetAt(cx, end);
        if (!target) return -1;
        const afterPair = pos > cx.offset && cx.char(pos - 1) === BRACKET_END;
        const label = cx.slice(pos + 1, end - 1);
        if (!afterPair && !isBracket(label)) return -1;
        const { url, title, to } = target;
        return cx.addElement(
          cx.elt("Link", pos, to, [
            cx.elt("LinkMark", pos, pos + 1),
            ...cx.parser.parseInline(label, pos + 1),
            cx.elt("LinkMark", end - 1, end),
            cx.elt("LinkMark", end, end + 1),
            cx.elt("URL", url.from, url.to),
            ...(title ? [cx.elt("LinkTitle", title.from, title.to)] : []),
            cx.elt("LinkMark", to - 1, to),
          ]),
        );
      },
    },
    {
      name: "BracketPicture",
      before: "Image",
      parse: (cx, next, pos) => (next === BANG && cx.char(pos + 1) === BRACKET && isTextPair(cx, nameEnd(cx, pos + 1)) ? pos + 2 : -1),
    },
    {
      name: "BracketPair",
      before: "LinkEnd",
      parse(cx, next, pos) {
        if (next !== BRACKET_END) return -1;
        // Inside other brackets, the end of a pair that is text must not take their beginning for its own.
        return isTextPair(cx, pos + 1) ? pos + 1 : -1;
      },
    },
  ],
};

/** The parser reads no Markdown in `^sup^` and `~sub~`. Book draws the links and pictures there, so they are read here. */
export const scriptLinkSyntax: MarkdownConfig = {
  parseInline: (["Superscript", "Subscript"] as const).map((name) => ({
    name: `${name}Link`,
    before: name,
    parse(cx, next, pos) {
      if (next !== (name === "Superscript" ? 94 : 126)) return -1;
      let end = pos + 1;
      let link = false;
      for (let char = cx.char(end); char !== next; char = cx.char(++end)) {
        if (char < 0 || isSpace(char)) return -1;
        link ||= char === BRACKET || char === LESS;
      }
      if (!link) return -1;
      const inner = cx.parser.parseInline(cx.slice(pos + 1, end), pos + 1);
      return cx.addElement(
        cx.elt(name, pos, end + 1, [cx.elt(`${name}Mark`, pos, pos + 1), ...inner, cx.elt(`${name}Mark`, end, end + 1)]),
      );
    },
  })),
};
