import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import postcss, { type AtRule, type ChildNode, type Container, type Rule } from "postcss";
import selectorParser, { type Node, type Selector } from "postcss-selector-parser";
import { FIRST_SIGN, FIRST_STYLES_FILE, type FirstStylesCatalog, type FirstStylesSheet } from "../src/_internal/first-styles";

// The catalog of a stylesheet: every rule with the classes that a page must hold before the rule can match anything. The
// server reads it to send a first visit only the rules of its page (src/_internal/first-styles.ts). It is made from the
// finished sheet, so an application needs no list of its own: whatever its sheet says is in the catalog.
//
// A rule may only be left out when it surely matches nothing. So everything here errs on the side of keeping: a selector
// this file cannot read names no class, and a rule without a class is always kept.

/** Pseudo-classes that match only when one of their selectors finds an element, so that selector's classes are needed. */
const NEEDS_ARGUMENT = /^:(?:is|where|has|matches|-webkit-any|-moz-any)$/i;
/** More combinations than this are not worth their place: the term is left out, and the rule is kept more often. */
const MAX_WAYS = 24;

type Ways = string[][];
const NO_NEED: Ways = [[]];

const waysOfSelector = (selector: Selector): Ways => {
  let ways: Ways = NO_NEED;
  for (const node of selector.nodes) {
    const more = waysOfNode(node);
    if (more.some((way) => way.length === 0) || ways.length * more.length > MAX_WAYS) continue;
    ways = ways.flatMap((way) => more.map((other) => [...new Set([...way, ...other])]));
  }
  return ways;
};

const waysOfNode = (node: Node): Ways => {
  if (selectorParser.isClassName(node)) return [[node.value]];
  if (selectorParser.isPseudo(node) && NEEDS_ARGUMENT.test(node.value) && node.nodes.length > 0)
    return node.nodes.flatMap((selector) => waysOfSelector(selector));
  return NO_NEED;
};

/** The sets of classes of which a page must hold one before the rule can match; empty when it can always match. */
export const classWays = (rule: Pick<Rule, "selector">): Ways => {
  let ways: Ways;
  try {
    ways = selectorParser()
      .astSync(rule.selector)
      .nodes.flatMap((selector) => waysOfSelector(selector));
  } catch {
    return [];
  }
  return ways.some((way) => way.length === 0) ? [] : ways;
};

/** At-rules around other rules. Every other at-rule is one piece that always stays, such as `@property`. */
const GROUPS = new Set(["media", "supports", "container", "layer", "scope", "starting-style"]);

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();
/** A rule or a declaration without the white space between its parts; values and selectors stay as they are written. */
const compact = (node: ChildNode): string => {
  if (node.type === "comment") return "";
  if (node.type === "decl") {
    const value = node.prop.startsWith("--") ? node.value.trim() || " " : oneLine(node.value);
    return `${node.prop}:${value}${node.important ? "!important" : ""}`;
  }
  const head = node.type === "rule" ? oneLine(node.selector) : atHead(node);
  return node.nodes ? `${head}{${inside(node)}}` : `${head};`;
};
const inside = (container: Container): string => {
  let text = "";
  let before: ChildNode | undefined;
  for (const node of container.nodes ?? []) {
    if (node.type === "comment") continue;
    if (before?.type === "decl") text += ";";
    text += compact(node as ChildNode);
    before = node as ChildNode;
  }
  return text;
};
const atHead = (node: AtRule) => `@${node.name}${node.params ? ` ${oneLine(node.params)}` : ""}`;

/** The characters that `content` draws. */
const drawnSigns = (rule: Container): number[] => {
  const signs = new Set<number>();
  rule.walkDecls("content", ({ value }) => {
    for (const [, code, plain] of value.matchAll(/\\([0-9a-f]{1,6})\s?|([^\0-\x7f])/giu))
      signs.add(code ? Number.parseInt(code, 16) : plain!.codePointAt(0)!);
  });
  return [...signs];
};

/** The characters of a font file of icons. Any other font, also one that is not read here, has none and always stays. */
const faceRanges = (face: AtRule): number[] => {
  let ranges: number[] = [];
  face.walkDecls("unicode-range", ({ value }) => {
    ranges = value.split(",").flatMap((part) => {
      const match = /^u\+([0-9a-f]+)(?:-([0-9a-f]+))?$/i.exec(part.trim());
      return match ? [Number.parseInt(match[1]!, 16), Number.parseInt(match[2] ?? match[1]!, 16)] : [Number.NaN, Number.NaN];
    });
  });
  return ranges.every((sign) => sign >= FIRST_SIGN) ? ranges : [];
};

/** Cuts one finished stylesheet, served at `address`, into its rules. */
export const catalogSheet = (css: string, address: string): FirstStylesSheet => {
  const sheet: FirstStylesSheet = { text: "", classes: [], groups: [], rules: [], lists: [0] };
  const parts: string[] = [];
  let length = 0;
  const ids = new Map<string, number>();
  const write = (text: string): [number, number] => {
    // Inside a page an address counts from the page, and only `</style` could end the styles.
    const safe = text
      .replace(/url\(\s*(["']?)(?![a-z][a-z0-9+.-]*:|[/#"'])([^"')]+)\1\s*\)/gi, (_, quote: string, path: string) => {
        const url = new URL(path, new URL(address, "https://cloud.invalid"));
        return `url(${quote}${url.pathname}${url.search}${url.hash}${quote})`;
      })
      .replace(/<\/(?=style)/gi, "<\\/");
    parts.push(safe);
    length += safe.length;
    return [length - safe.length, length];
  };
  const list = (values: number[]): number => sheet.lists.push(...values) - values.length;
  const idOf = (name: string): number => {
    const known = ids.get(name);
    if (known !== undefined) return known;
    ids.set(name, sheet.classes.length);
    return sheet.classes.push(name) - 1;
  };
  const rule = (group: number, text: string, ways: Ways = [], signs: number[] = [], ranges: number[] = []) => {
    sheet.rules.push(
      group,
      ...write(text),
      ways.length ? list([ways.length, ...ways.flatMap((way) => [way.length, ...way.map(idOf)])]) : 0,
      signs.length ? list([signs.length, ...signs]) : 0,
      ranges.length ? list([ranges.length / 2, ...ranges]) : 0,
    );
  };
  const walk = (container: Container, group: number) => {
    for (const child of container.nodes ?? []) {
      const node = child as ChildNode;
      if (node.type === "comment") continue;
      if (node.type === "decl") throw new Error(`${address}: a declaration stands outside a rule`);
      if (node.type === "rule") {
        // `:not(&)` and `:is(&, .other)` inside a rule also match where the rule itself does not.
        let turned = false;
        node.walkRules((nested) => {
          turned ||= nested !== node && /\(.*&/s.test(nested.selector) && /:not\(|,/.test(nested.selector);
        });
        rule(group, compact(node), turned ? [] : classWays(node), drawnSigns(node));
        continue;
      }
      if (node.name === "charset") continue;
      if (node.name === "import" || node.name === "namespace") throw new Error(`${address}: @${node.name} cannot stand inside a page`);
      if (GROUPS.has(node.name) && node.nodes) {
        const id = sheet.groups.length / 3;
        sheet.groups.push(group, ...write(atHead(node)));
        // The first block of a layer decides its place among the layers, also when none of its rules stays.
        if (node.name === "layer") rule(id, "");
        walk(node, id);
        continue;
      }
      rule(group, compact(node), [], [], node.name === "font-face" ? faceRanges(node) : []);
    }
  };
  walk(postcss.parse(css), -1);
  return { ...sheet, text: parts.join("") };
};

/**
 * Writes the catalog beside the server of a build: the app's own sheet, and for Core the two shared ones. A sheet that
 * cannot stand inside a page is left out, and the pages that link it get their complete styles first.
 */
export const writeFirstStyles = async (dist: string, appId: string, release: string): Promise<void> => {
  const catalog: FirstStylesCatalog = { release, sheets: {} };
  for (const file of [...(appId === "core" ? ["tabler-icons.css", "global.css"] : []), `${appId}/app.css`]) {
    const path = resolve(dist, "public", file);
    if (!existsSync(path)) continue;
    try {
      catalog.sheets[`/public/${file}`] = catalogSheet(await readFile(path, "utf8"), `/public/${file}`);
    } catch (error) {
      console.warn(`The first visit waits for all of /public/${file}:`, error instanceof Error ? error.message : error);
    }
  }
  await writeFile(resolve(dist, FIRST_STYLES_FILE), JSON.stringify(catalog));
};
