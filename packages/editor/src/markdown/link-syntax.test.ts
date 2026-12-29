import { describe, expect, test } from "bun:test";
import { GFM, type InlineContext, type MarkdownConfig, parser, Subscript, Superscript } from "@lezer/markdown";
import { sizedImageSyntax } from "./image-syntax";
import { bracketLinkSyntax, scriptLinkSyntax } from "./link-syntax";

/** Reads `text` as the editor does and counts every sign that the rules for brackets look at. */
const signsReadIn = (text: string): number => {
  let signs = 0;
  const counting = (cx: InlineContext) =>
    new Proxy(cx, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name, target);
        if (typeof value !== "function") return value;
        return (...parameters: unknown[]) => {
          const result: unknown = value.apply(target, parameters);
          if (name === "char") signs++;
          if (name === "slice") signs += String(result).length;
          return result;
        };
      },
    });
  const counted = (syntax: MarkdownConfig): MarkdownConfig => ({
    ...syntax,
    parseInline: syntax.parseInline?.map(({ parse, ...rest }) => ({
      ...rest,
      parse: (cx, next, pos) => parse(counting(cx), next, pos),
    })),
  });
  parser.configure([GFM, Subscript, Superscript, sizedImageSyntax, counted(bracketLinkSyntax), counted(scriptLinkSyntax)]).parse(text);
  return signs;
};

describe("reading brackets costs as much as the text is long", () => {
  const picture = "![Photo](attach://abc123) ";
  test.each([
    ["an open bracket before pictures", (count: number) => `[x ${picture.repeat(count)}`],
    ["a closed pair around pictures", (count: number) => `[Photos: ${picture.repeat(count)}]`],
    ["pictures without an address", (count: number) => `[x ${"![Photo] ".repeat(count)}`],
    ["pictures with half an address", (count: number) => `[x ${"![Photo](attach://abc123 ".repeat(count)}`],
    ["pictures behind each other's names", (count: number) => `[x ${"![Photo](a)(b)".repeat(count)}`],
    ["a link around pictures", (count: number) => `[Photos: ${picture.repeat(count)}](note://abc123)`],
    ["open brackets", (count: number) => "[x ".repeat(count)],
    ["open brackets in a row", (count: number) => "[".repeat(count)],
    ["pictures nobody closed", (count: number) => "![x ".repeat(count)],
    ["pairs", (count: number) => "[1]".repeat(count)],
    ["pairs behind an open bracket", (count: number) => `[x ${"[1] ".repeat(count)}`],
    ["links", (count: number) => "[Plan](note://abc123) ".repeat(count)],
    ["links behind an open bracket", (count: number) => `[x ${"[Plan](note://abc123) ".repeat(count)}`],
    ["links nobody closed", (count: number) => "[Plan](note://abc123 ".repeat(count)],
    ["titles nobody closed", (count: number) => `[Plan](note://abc123 "x `.repeat(count)],
    ["addresses with brackets", (count: number) => `[Plan](${"(a)".repeat(count)}`],
    ["backticks", (count: number) => `[x ${"` [y` ".repeat(count)}`],
    ["backslashes", (count: number) => `[x ${"\\[".repeat(count)}`],
    ["raised words", (count: number) => "^[Plan](note://abc123)".repeat(count)],
  ])("%s", (_name, row) => {
    const [short, long] = [signsReadIn(row(100)), signsReadIn(row(200))];
    // Twice the text takes about twice the signs, and no sign is read again and again.
    expect(long).toBeLessThanOrEqual(2.2 * short);
    expect(long).toBeLessThanOrEqual(12 * row(200).length);
  });
});

describe("links with brackets beside them", () => {
  const read = (text: string) => {
    const links: string[] = [];
    parser
      .configure([GFM, Subscript, Superscript, sizedImageSyntax, bracketLinkSyntax, scriptLinkSyntax])
      .parse(text)
      .iterate({
        enter: ({ name, from, to, node }) => {
          const url = node.getChild("URL");
          if ((name === "Link" || name === "Image") && url) links.push(`${name} ${text.slice(from, to)} > ${text.slice(url.from, url.to)}`);
        },
      });
    return links;
  };

  test.each<[text: string, ...links: string[]]>([
    ["[Plan [2026]](a)", "Link [Plan [2026]](a) > a"],
    ["[[[x]]](a)", "Link [[[x]]](a) > a"],
    ["[1][Plan](a)", "Link [Plan](a) > a"],
    ['[Plan]([Stage](a "Title")', 'Link [Stage](a "Title") > a'],
    ["[Plan [x]](<a b> 'It''s')"],
    ["[Plan [x]](<a b> 'Title' )", "Link [Plan [x]](<a b> 'Title' ) > <a b>"],
    ["[Plan [x]](a(b)c (Title))", "Link [Plan [x]](a(b)c (Title)) > a(b)c"],
    ["[Plan [x]](a(b c)"],
    ["[Plan [x]](a b)"],
    ["[Plan [x]]()"],
    ["[a [b](c) d](e)", "Link [b](c) > c"],
    ["[a [b] ![c](d) `]` \\]](e)", "Link [a [b] ![c](d) `]` \\]](e) > e", "Image ![c](d) > d"],
    ["[a [b] ![c](d) ![e](f)](g)", "Link [a [b] ![c](d) ![e](f)](g) > g", "Image ![c](d) > d", "Image ![e](f) > f"],
    ["![1][Plan](a)", "Link [Plan](a) > a"],
    ["x^[Plan](a)^", "Link [Plan](a) > a"],
    ["x~![Plan](a)~", "Image ![Plan](a) > a"],
    ["x^[The plan](a)^", "Link [The plan](a) > a"],
    ["~~[Plan](a)~~", "Link [Plan](a) > a"],
  ])("%s", (text, ...links) => {
    expect(read(text)).toEqual(links);
  });
});
