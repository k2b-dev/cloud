/** Reads and rewrites the text of HTML that the editor and its hosts wrote themselves. Free of DOM and Bun APIs. */

/** The characters that rendered Markdown and people write by name. A browser knows more; an unknown name stays as typed. */
const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  thinsp: "\u2009",
  ensp: "\u2002",
  emsp: "\u2003",
  shy: "\u00ad",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  micro: "µ",
  sect: "§",
  middot: "·",
  bull: "•",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  laquo: "«",
  raquo: "»",
  bdquo: "„",
  ldquo: "“",
  rdquo: "”",
  sbquo: "‚",
  lsquo: "‘",
  rsquo: "’",
  times: "×",
  divide: "÷",
  plusmn: "±",
  minus: "−",
  ne: "≠",
  le: "≤",
  ge: "≥",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
  harr: "↔",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  sup2: "²",
  sup3: "³",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  szlig: "ß",
};

const decodeEntities = (html: string): string =>
  html.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]*));/gi, (entity, decimal?: string, hex?: string, name?: string) => {
    if (name) return Object.hasOwn(NAMED, name) ? NAMED[name]! : entity;
    const code = decimal ? Number(decimal) : Number.parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "\ufffd";
  });

const VOID = new Set(["br", "hr", "img", "input", "wbr"]);

/**
 * Rewrites the text of HTML this package wrote itself. `change` gets each run of text as the browser would read it and
 * returns HTML, or `null` to leave it. Text inside an element whose start tag matches `skip` stays as it is.
 */
export const mapHtmlText = (html: string, skip: RegExp, change: (text: string) => string | null): string => {
  const open: boolean[] = [];
  return html.replace(/<(?:"[^"]*"|'[^']*'|[^"'>])*>|[^<]+/g, (token) => {
    if (token[0] !== "<") return open.at(-1) ? token : (change(decodeEntities(token)) ?? token);
    if (token[1] === "/") open.pop();
    else if (!token.endsWith("/>") && !VOID.has(/^<([a-z\d]*)/i.exec(token)![1]!.toLowerCase()))
      open.push(open.at(-1) === true || skip.test(token));
    return token;
  });
};

/**
 * What a person reads in the HTML of a table cell: no signs of Markdown, no address behind a link, and none of the
 * icons and hosts that the page hides from a screen reader. A picture counts as its text, a formula as its source.
 */
export const textOfHtml = (html: string): string => {
  let text = "";
  const plain = html
    .replace(/<!--[^]*?-->/g, "")
    .replace(/<math\b[^]*?<annotation\b[^>]*>([^<]*)<\/annotation>[^]*?<\/math>/g, "$1")
    .replace(/<figcaption\b[^>]*>[^<]*<\/figcaption>/g, "")
    .replace(/<img\b(?:"[^"]*"|[^">])*?\salt="([^"]*)"(?:"[^"]*"|[^">])*>/g, "$1")
    .replace(/<br\s*\/?>/g, " ");
  mapHtmlText(plain, /\saria-hidden="true"/, (part) => {
    text += part;
    return null;
  });
  return text.trim();
};
