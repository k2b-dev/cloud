/** One app stylesheet finding, with a one-based line number. */
export type V2CssFinding = { line: number; message: string };

const replacement = "a v2 primitive owns spacing, lines and type; draw freely only inside <Canvas>";
const CANVAS_SCOPE = "data-k2-canvas";

/** Rules of one app stylesheet that restyle v2: a `k2-` class or `data-k2-` attribute in a selector, or a `--k2-` token set. */
export const checkV2Css = (source: string): V2CssFinding[] => {
  // Blank comments and keep every line number.
  const text = source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  const lineAt = (index: number) => text.slice(0, index).split("\n").length;
  const hits: V2CssFinding[] = [];
  for (const match of text.matchAll(/(?:^|(?<=[{};]))(\s*)([^{};]+?)\s*\{/g)) {
    const prelude = match[2]!.trim();
    if (prelude.startsWith("@")) continue;
    const at = lineAt(match.index! + match[1]!.length);
    // Name the class the rule targets: the last one in the selector.
    const k2Class = [...prelude.matchAll(/\.k2-[\w-]+/g)].at(-1);
    const k2Attribute = [...prelude.matchAll(/\[\s*(data-k2-[\w-]+)/g)]
      .map((attribute) => attribute[1]!)
      .find((name) => name !== CANVAS_SCOPE);
    if (k2Class) hits.push({ line: at, message: `${prelude} restyles the v2 class ${k2Class[0]}; ${replacement}` });
    else if (k2Attribute) hits.push({ line: at, message: `${prelude} restyles the v2 attribute ${k2Attribute}; ${replacement}` });
  }
  for (const match of text.matchAll(/(--k2-[\w-]+)\s*:/g))
    hits.push({ line: lineAt(match.index!), message: `sets the v2 token ${match[1]}; tokens belong to @k2b/ui/v2` });
  return hits;
};

