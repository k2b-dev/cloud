/** One app stylesheet finding, with a one-based line number. */
export type V2CssFinding = { line: number; message: string };

const replacement = "a v2 primitive owns spacing, lines and type; draw freely only inside <Canvas>";
const CANVAS_SCOPE = "data-k2-canvas";
const hostColours = new Set(["--k2-app", "--k2-app-ink", "--k2-amount-in", "--k2-amount-out"]);

/** Blank comments and strings without moving any source offset or newline. Quotes inside comments and escaped
 * quotes inside strings never change which text is CSS. Keep attribute names and actual selectors available. */
const cssCode = (source: string, compactComments = false): string => {
  const text = source.split("");
  const blank = (start: number, end: number) => {
    for (let at = start; at < end; at++) if (text[at] !== "\n" && text[at] !== "\r") text[at] = " ";
  };
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (char === "\\") {
      at++;
      continue;
    }
    if (source.slice(at, at + 4).toLowerCase() === "url(" && (at === 0 || !/[\w-]/.test(source[at - 1]!))) {
      let end = at + 4;
      while (/\s/.test(source[end] ?? "") && end < source.length) end++;
      if (source[end] !== '"' && source[end] !== "'") {
        // An unquoted URL (including a bad-url with an apostrophe) consumes through its closing parenthesis.
        // A quote there does not begin a string that could swallow the stylesheet's later rules.
        while (end < source.length && source[end] !== ")") {
          if (source[end] === "\\") end++;
          end++;
        }
        const after = Math.min(end + 1, source.length);
        blank(at, after);
        at = after - 1;
        continue;
      }
    }
    if (char === "/" && source[at + 1] === "*") {
      const end = source.indexOf("*/", at + 2);
      const after = end === -1 ? source.length : end + 2;
      blank(at, after);
      // Selector comments separate tokens without adding a descendant combinator, even across a newline.
      // Only host matching needs the compact form; the main scan keeps all source offsets and line numbers.
      if (compactComments) for (let index = at; index < after; index++) text[index] = "";
      at = after - 1;
    } else if (char === '"' || char === "'") {
      const start = at++;
      while (at < source.length && source[at] !== char) {
        if (source[at] === "\\") {
          at += source[at + 1] === "\r" && source[at + 2] === "\n" ? 3 : 2;
          continue;
        }
        // CSS recovers from a bad string at an unescaped newline; the rules after it still apply.
        if (/[\n\r\f]/.test(source[at]!)) break;
        at++;
      }
      const after = source[at] === char ? at + 1 : Math.min(at, source.length);
      blank(start, after);
      at = after - 1;
    }
  }
  return text.join("");
};

/** The final compound targets the host scope itself, possibly with an app class or a theme attribute. */
const targetsHost = (prelude: string) => {
  // v2's dark scope excludes an explicitly light scope with :not(...). Mask only plain scope modifiers,
  // before splitting the outer selector list: the modifier itself can contain a list.
  const selectors = prelude
    .replace(/\[[^\]]*\]/g, "§")
    .replace(/:(?:not|where|is)\(([^()]*)\)/g, (whole, args: string) => (/^[\w.#\s,>+~*§-]*$/.test(args) ? "§" : whole));
  return selectors.split(",").every((selector) => {
    const target =
      selector
        .replace(/\[[^\]]*\]/g, "§")
        .trim()
        .split(/[\s>+~]+/)
        .at(-1) ?? "";
    return /^(?:[\w-]+|\*)?(?:[.#][\w-]+|§)*$/.test(target) && /\.k2-ui(?:[.#§]|$)/.test(target);
  });
};

/** Rules that restyle v2 classes, attributes or tokens. Colour-only host scope configuration is allowed. */
export const checkV2Css = (source: string): V2CssFinding[] => {
  const text = cssCode(source);
  const lineAt = (index: number) => text.slice(0, index).split("\n").length;
  const hits: V2CssFinding[] = [];
  const ends = new Map<number, number>();
  const stack: number[] = [];
  for (let at = 0; at < text.length; at++) {
    if (text[at] === "{") stack.push(at);
    else if (text[at] === "}") {
      const start = stack.pop();
      if (start !== undefined) ends.set(start, at);
    }
  }
  const hostRules: { start: number; end: number }[] = [];
  for (const match of text.matchAll(/(?:^|(?<=[{};]))(\s*)([^{};]+?)\s*\{/g)) {
    const code = match[2]!.trim();
    const start = match.index! + match[0].length - 1;
    const end = ends.get(start) ?? text.length;
    const prelude = source.slice(match.index! + match[1]!.length, start).trim();
    if (prelude.startsWith("@")) continue;
    const at = lineAt(match.index! + match[1]!.length);
    // Name the class the rule targets: the last one in the selector.
    const classes = [...code.matchAll(/\.k2-[\w-]+/g)];
    const k2Class = classes.at(-1);
    const k2Attribute = [...code.matchAll(/\[\s*(data-k2-[\w-]+)/g)]
      .map((attribute) => attribute[1]!)
      .find((name) => name !== CANVAS_SCOPE);
    // The documented host colours are configuration, only on the scope and in a block containing nothing else.
    const body = text.slice(start + 1, end);
    const declarations = body
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean);
    if (
      classes.every((name) => name[0] === ".k2-ui") &&
      !k2Attribute &&
      targetsHost(cssCode(prelude, true)) &&
      !/[{}]/.test(body) &&
      declarations.every((part) => hostColours.has(part.split(":")[0]!.trim()))
    ) {
      hostRules.push({ start, end });
      continue;
    }
    if (k2Class) hits.push({ line: at, message: `${prelude} restyles the v2 class ${k2Class[0]}; ${replacement}` });
    else if (k2Attribute) hits.push({ line: at, message: `${prelude} restyles the v2 attribute ${k2Attribute}; ${replacement}` });
  }
  for (const match of text.matchAll(/(--k2-[\w-]+)\s*:/g)) {
    if (hostColours.has(match[1]!) && hostRules.some(({ start, end }) => match.index! > start && match.index! < end)) continue;
    hits.push({ line: lineAt(match.index!), message: `sets the v2 token ${match[1]}; tokens belong to @k2b/ui/v2` });
  }
  return hits;
};
