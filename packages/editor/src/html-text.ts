import { charactersOf } from "#characters";

/** Reads and rewrites the text of HTML that the editor and its hosts wrote themselves. It needs no DOM on a server. */

/** Marked leaves exactly these references in its HTML and escapes every other `&`. */
const REFERENCE = /&(?:#\d{1,7}|#x[\da-f]{1,6}|\w+);/gi;

const VOID = new Set(["br", "hr", "img", "input", "wbr"]);

/**
 * Rewrites the text of HTML this package wrote itself. `change` gets each run of text as the browser would read it and
 * returns HTML, or `null` to leave it. Text inside an element whose start tag matches `skip` stays as it is.
 */
export const mapHtmlText = (html: string, skip: RegExp, change: (text: string) => string | null): string => {
  const open: boolean[] = [];
  return html.replace(/<(?:"[^"]*"|'[^']*'|[^"'>])*>|[^<]+/g, (token) => {
    if (token[0] !== "<") return open.at(-1) ? token : (change(token.replace(REFERENCE, charactersOf)) ?? token);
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
    // A caption says what the picture shows, so the picture does not say it once more.
    .replace(/<img\b(?:"[^"]*"|[^">])*>(?=\s*<figcaption\b)/g, "")
    .replace(/<img\b(?:"[^"]*"|[^">])*?\salt="([^"]*)"(?:"[^"]*"|[^">])*>/g, "$1")
    .replace(/<br\b[^>]*>/gi, " ");
  mapHtmlText(plain, /\saria-hidden="true"/, (part) => {
    text += part;
    return null;
  });
  return text.trim();
};
