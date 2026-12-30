import { parseSizedMarkdownImage } from "@k2b/editor/markdown/lib/markdown-image";
import { markdownTokenizer } from "@k2b/ui";
import { Marked, type Token, type TokenizerExtension } from "marked";

/** Where code that begins in the first `length` signs of `source` ends, as the last such place; 0 without one. */
const codeEnd = (source: string, length: number): number => {
  let end = 0;
  for (let at = source.indexOf("`"); at >= 0 && at < length; ) {
    const run = /^`+/.exec(source.slice(at))![0].length;
    const close = new RegExp(`(?<!\`)\`{${run}}(?!\`)`).exec(source.slice(at + run).split(/\n[ \t]*\n/, 1)[0]!);
    if (close) end = at + run + close.index + run;
    at = source.indexOf("`", close ? end : at + run);
  }
  return end;
};

/** `$x$` and `\(x\)`. Code in it is code, and so are two "$" next to each other no beginning of a formula. */
export const inlineMathSyntax: TokenizerExtension = {
  name: "bookInlineMath",
  level: "inline",
  start: (src) => src.search(/\$|\\\(/),
  tokenizer(src) {
    const match = /^(?:\$(?!\$)([^$\n]+)\$(?!\$)|\\\(([^\n]*?)\\\))/.exec(src);
    if (match) return codeEnd(src, match[0].length) ? undefined : { type: "bookInlineMath", raw: match[0], latex: match[1] ?? match[2] };
    const signs = /^\$\$+/.exec(src)?.[0];
    return signs ? { type: "text", raw: signs, text: signs } : undefined;
  },
};

/** `==mark==`, `~sub~`, `^sup^` and `#tag`. */
export const inlineMarksSyntax: TokenizerExtension = {
  name: "bookInline",
  level: "inline",
  start: (src) => src.search(/==|(?<!~)~(?!~)|\^|(?:^|\s)#[A-Za-z]/),
  tokenizer(src) {
    const formatting = /^(?:==([^\n]+?)==|~([^~\s]+)~|\^([^\^\s]+)\^)/.exec(src);
    // A mark that ends in the middle of code is a sign of that code.
    if (formatting && codeEnd(src, formatting[0].length) <= formatting[0].length)
      return {
        type: "bookInline",
        raw: formatting[0],
        tag: formatting[1] ? "mark" : formatting[2] ? "sub" : "sup",
        tokens: this.lexer.inlineTokens(formatting[1] ?? formatting[2] ?? formatting[3]!),
      };
    // the end of the line before stays a line break
    const hash = /^([^\S\n]*)#([A-Za-z][\w-]*(?:\/[\w-]+)*)/.exec(src);
    return hash ? { type: "bookInline", raw: hash[0], hash: hash[2], prefix: hash[1] } : undefined;
  },
};

/** Share the sized-image dialect with the editor, including titles after the size. */
export const sizedImageSyntax: TokenizerExtension = {
  name: "bookSizedImage",
  level: "inline",
  start: (src) => src.indexOf("!["),
  tokenizer(src) {
    const image = parseSizedMarkdownImage(src);
    return image
      ? {
          type: "bookSizedImage",
          raw: src.slice(0, image.length),
          tokens: this.lexer.inlineTokens(image.alt),
          href: image.href,
          title: image.title,
          width: image.width,
          height: image.height,
        }
      : undefined;
  },
};

/** The names of HTML 4, in the order of their signs from the first one on. */
const NAMED: [first: number, names: string][] = [
  [
    160,
    "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml",
  ],
  [913, "Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho"],
  [931, "Sigma Tau Upsilon Phi Chi Psi Omega"],
  [
    945,
    "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega",
  ],
];
const SIGNS = new Map<string, string>([
  ...NAMED.flatMap(([first, names]) =>
    names.split(" ").map((name, index): [string, string] => [name, String.fromCodePoint(first + index)]),
  ),
  ["ensp", "\u2002"],
  ["emsp", "\u2003"],
  ["thinsp", "\u2009"],
  ...`amp & apos ' gt > lt < quot " OElig Œ oelig œ Scaron Š scaron š Yuml Ÿ fnof ƒ circ ˆ tilde ˜ ndash – mdash — lsquo ‘ rsquo ’ sbquo ‚ ldquo “ rdquo ” bdquo „ dagger † Dagger ‡ bull • hellip … permil ‰ prime ′ Prime ″ lsaquo ‹ rsaquo › oline ‾ frasl ⁄ euro € trade ™ larr ← uarr ↑ rarr → darr ↓ harr ↔ crarr ↵ lArr ⇐ uArr ⇑ rArr ⇒ dArr ⇓ hArr ⇔ forall ∀ part ∂ exist ∃ empty ∅ nabla ∇ isin ∈ notin ∉ ni ∋ prod ∏ sum ∑ minus − lowast ∗ radic √ prop ∝ infin ∞ ang ∠ and ∧ or ∨ cap ∩ cup ∪ int ∫ there4 ∴ sim ∼ cong ≅ asymp ≈ ne ≠ equiv ≡ le ≤ ge ≥ sub ⊂ sup ⊃ nsub ⊄ sube ⊆ supe ⊇ oplus ⊕ otimes ⊗ perp ⊥ sdot ⋅ loz ◊ spades ♠ clubs ♣ hearts ♥ diams ♦`
    .matchAll(/(\S+) (\S)/g)
    .map(([, name, sign]): [string, string] => [name!, sign!]),
]);
const decode = (text: string): string =>
  text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]*));/gi, (entity, decimal?: string, hex?: string, name?: string) => {
    if (name) return SIGNS.get(name) ?? entity;
    const point = decimal ? Number(decimal) : Number.parseInt(hex!, 16);
    return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : "\ufffd";
  });

const words = (tokens: readonly Token[]): string =>
  tokens
    .map((token) => {
      if (token.type === "bookInlineMath") return String(token.latex);
      if (token.type === "bookInline" && token.hash) return `${token.prefix}#${token.hash}`;
      if (token.type === "br") return " ";
      // An image counts with its alt text, which may hold marks of its own.
      if ("tokens" in token && token.tokens) return words(token.tokens);
      // A sign of its own after "\\", code, and a tag, which the page shows as it is written, name no other sign.
      if (token.type === "escape" || token.type === "codespan" || token.type === "html") return String(token.text);
      return "text" in token ? decode(String(token.text)) : "";
    })
    .join("");

/** The words of a drawn heading: without the marks of Markdown and the address of a link, and with every sign it shows. */
export const headingText = (tokens: readonly Token[]): string => words(tokens).replace(/\s+/g, " ").trim();

const marked = new Marked({ gfm: true, breaks: true }).setOptions({ tokenizer: markdownTokenizer() });
marked.use({ extensions: [inlineMathSyntax, inlineMarksSyntax, sizedImageSyntax] });

/**
 * The heading at the end of `source`, a line with "#" or a paragraph up to its underline, or `null` when it is none.
 * `lines` counts the heading's own lines with its underline. `definitions` are the addresses links name by a word.
 */
export const readHeading = (source: string, definitions: string): { level: number; text: string; lines: number } | null => {
  let last: Token | undefined;
  let length = 0;
  for (const token of marked.lexer(definitions && source.includes("[") ? `${source}\n\n${definitions}` : source)) {
    if (length >= source.length) break;
    length += token.raw.length;
    last = token;
  }
  if (last?.type !== "heading") return null;
  return { level: last.depth, text: headingText(last.tokens ?? []), lines: last.raw.trimEnd().split("\n").length };
};
