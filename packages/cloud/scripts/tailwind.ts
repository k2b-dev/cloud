import type { BunPlugin, PluginBuilder } from "bun";
import tailwind from "bun-plugin-tailwind";

// Bun drops adjacent same-condition @supports rules (oven-sh/bun#24770).
// Remove this part when Bun merges them. Tailwind's supported browsers implement color-mix().
// Match one same-property declaration in either Tailwind shape, with identical importance.
const colorMixPolyfill =
  /^([ \t]*)([^\s:;{}]+): ([^\n]+);\n\1@supports \(color: color-mix\(in lab, red, red\)\) \{\n(?:\1  \2: ([^\n]*color-mix\([^\n]+);\n|\1  & \{\n\1    \2: ([^\n]*color-mix\([^\n]+);\n\1  \}\n)\1\}/gm;

// bun-plugin-tailwind 0.1.2 embeds Tailwind 4.1.14. Match Tailwind 4.3.5's @property probe:
// WebKit supports block trimming and registered properties but not inline trimming. The older
// probe makes it apply fallback variables to every element and pseudo-element on every mount.
// Bun adds a space before "not" when the plugin reads an already bundled stylesheet.
const propertyFallback =
  /^@layer properties \{\n  @supports \(\(-webkit-hyphens: none\) and \( ?not \(margin-trim: inline\)\)\) or \(\(-moz-orient: inline\) and \( ?not \(color:rgb\(from red r g b\)\)\)\) \{\n    (?:\*, ::before, ::after, ::backdrop|:root, ?:host) \{\n      --/gm;

// The typography plugin writes rules that make a small change style the whole page again, on every page. It has no
// setting for them, so the build writes the same rules with a name in each place. `not-prose` was an attribute selector
// on `class`, which every changed class touches; the class matches the same elements with the same weight. What follows
// a heading was `*`; a list of the tags that a text can hold matches the same elements. That list helps only where a
// list of the page holds none of these tags: a heading has no class that could stand on the left side, so in a list
// whose rows have a `+` rule of their own, a row that comes or goes still styles the whole list (#6986).
const textTags =
  "a, abbr, address, article, aside, audio, b, bdi, bdo, blockquote, br, button, canvas, center, cite, code, data, datalist, dd, del, " +
  "details, dfn, dialog, dir, div, dl, dt, em, embed, fieldset, figcaption, figure, font, footer, form, h1, h2, h3, h4, h5, h6, header, " +
  "hgroup, hr, i, iframe, img, input, ins, kbd, label, legend, li, main, map, mark, math, menu, meter, nav, object, ol, output, p, picture, " +
  "pre, progress, q, ruby, s, samp, search, section, select, slot, small, solid-client, solid-island, span, strong, sub, summary, sup, svg, " +
  "table, template, textarea, time, u, ul, var, video";
const afterHeading = /:where\((h[1-6]|hr) ?\+ ?\*\)(?=:not\(:where\(\[class~="?not-prose)/g;
const notProse = /\[class~="?not-prose"?\]/g;

// Semicolons inside strings or functions belong to a value. A second
// declaration on the same line is authored CSS and must remain untouched.
const singleValue = (value: string): boolean => {
  let quote = "";
  let depth = 0;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "\\") {
      index++;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "/" && value[index + 1] === "*") {
      const end = value.indexOf("*/", index + 2);
      if (end === -1) return false;
      index = end + 1;
      continue;
    }
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (depth === 0 && (char === ";" || char === "{" || char === "}")) return false;
    if (depth < 0) return false;
  }
  return depth === 0 && quote === "";
};

const unwrapColorMix = (match: string, indent: string, property: string, fallback: string, flat: string, nested: string): string => {
  const mixed = flat ?? nested;
  if (!singleValue(fallback) || !singleValue(mixed)) return match;
  if (/\s!important\s*$/.test(fallback) !== /\s!important\s*$/.test(mixed)) return match;
  return `${indent}${property}: ${mixed};`;
};

export function wrapTailwindPlugin(plugin: BunPlugin): BunPlugin {
  return {
    ...plugin,
    setup(build) {
      const onLoad: PluginBuilder["onLoad"] = (constraints, callback) => {
        build.onLoad(constraints, async (args) => {
          const result = await callback(args);
          if (result?.loader !== "css" || !("contents" in result) || typeof result.contents !== "string") return result;
          const contents = result.contents
            .replace(colorMixPolyfill, unwrapColorMix)
            .replace(propertyFallback, (match) => match.replace("margin-trim: inline", "margin-trim: block"))
            .replace(afterHeading, `:where($1 + :where(${textTags}))`)
            .replace(notProse, ".not-prose");
          return contents === result.contents ? result : { ...result, contents };
        });
        return wrappedBuild;
      };
      const wrappedBuild = new Proxy(build, {
        get(target, property, receiver) {
          return property === "onLoad" ? onLoad : Reflect.get(target, property, receiver);
        },
      });
      return plugin.setup(wrappedBuild);
    },
  };
}

export default wrapTailwindPlugin(tailwind);
