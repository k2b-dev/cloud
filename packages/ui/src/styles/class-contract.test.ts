/**
 * Package-wide guard for the two class-name contracts that the Cloud extraction
 * broke silently and repeatedly.
 *
 * 1. `styles/entry.css` imports the package-owned source sheets. Those sources
 *    may `@reference "tailwindcss"` for compile-time symbols, but never import
 *    Tailwind's generated utilities, so the built stylesheet contains no generic
 *    utilities. A Cloud utility left in component markup (`flex`, `gap-2`,
 *    `text-zinc-600`, …) therefore styles nothing for a standalone consumer.
 *    This is exactly how the whole `src/content` group shipped structurally unstyled.
 * 2. In `.k2b-ui` the package owns `k2b-` names and the two shared parts of
 *    Placeholder. An unprefixed name (`.input`, `.paper`, `.segmented-control`, …)
 *    silently restyles a consumer's own markup.
 *
 * The check is static on purpose: it covers every component, including ones no
 * render test instantiates, and it needs no props. It resolves local variables,
 * accessors, arrays, conditionals and template expressions used by `class`
 * attributes, so dynamically composed package classes remain visible.
 *
 * Requires the built stylesheet — `bun run build` (the package `test` script
 * does that first).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "@typescript/typescript6";

const packageRoot = resolve(import.meta.dir, "../..");
const stylesPath = resolve(packageRoot, "dist/styles.css");
if (!existsSync(stylesPath)) throw new Error("dist/styles.css is missing — run `bun run build` before this test");
const styles = readFileSync(stylesPath, "utf8");

// Hosts use this utility without any package component emitting it.
test("ships the keyboard hint utility with a reserved box", () => {
  expect(styles).toMatch(/\.k2b-kbd-hint\s*\{[^}]*visibility:\s*hidden/);
  expect(styles).toMatch(/:where\(html\[data-k2b-kbd=["']?on["']?\]\)\s+\.k2b-ui\s+\.k2b-kbd-hint\s*\{[^}]*visibility:\s*visible/);
});

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) ? [path] : [];
  });

const sources = walk(resolve(packageRoot, "src"));

/**
 * Class families the package renders but does not own the names of.
 * `ti`/`ti-*` come from the optional Tabler preset; `cd-*` are emitted by the
 * package's own Markdown and SQL highlighters; `hl-*`, `md-*` and `stdlib-chart-*` are emitted by
 * `@k2b/stdlib` and cannot be renamed without forking it. `maplibregl-*` is the DOM
 * MapLibre builds inside MapView, styled by the package instead of MapLibre's stylesheet.
 * `cm-*` is CodeMirror's DOM, including its Yjs awareness binding.
 */
const isForeignContract = (token: string) =>
  token === "ti" ||
  token.startsWith("ti-") ||
  token.startsWith("cd-") ||
  token.startsWith("hl-") ||
  token.startsWith("md-") ||
  token.startsWith("stdlib-") ||
  token.startsWith("maplibregl-") ||
  // pdf.js wraps tagged text in its text layer in `markedContent` spans.
  token === "markedContent" ||
  // v2's public mark for a floating bar: v1's floating controls carry it, so on a v2 page they wear its look.
  token === "k2-floatbar" ||
  token.startsWith("cm-");

/** Marker classes: CopyButton uses its base styles; Navigation styles its lists and rows. */
const HOOK_CLASSES = new Set(["k2b-copy-button", "k2b-navigation"]);

/**
 * `is-*` / `has-*` state modifiers are the package's own convention and are
 * always written compound with a `k2b-` class (`.k2b-pagination__page.is-current`),
 * so they cannot reach unrelated consumer markup on their own.
 */
const isStateModifier = (token: string) => /^(?:is|has)-[\w-]+$/.test(token);

const literalClassTokens = (source: string): string[] => {
  const sourceFile = ts.createSourceFile("component.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  type Definition = { node: ts.Node; scope: ts.Node };
  const definitions = new Map<string, Definition[]>();
  const lexicalScope = (node: ts.Node): ts.Node => {
    let current = node.parent;
    while (current && !ts.isBlock(current) && !ts.isSourceFile(current) && !ts.isFunctionLike(current)) {
      current = current.parent;
    }
    return current ?? sourceFile;
  };
  const rememberDefinitions = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      definitions.set(node.name.text, [...(definitions.get(node.name.text) ?? []), { node: node.initializer, scope: lexicalScope(node) }]);
    } else if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      definitions.set(node.name.text, [...(definitions.get(node.name.text) ?? []), { node: node.body, scope: lexicalScope(node) }]);
    }
    ts.forEachChild(node, rememberDefinitions);
  };
  rememberDefinitions(sourceFile);
  const definitionFor = (identifier: ts.Identifier): ts.Node | undefined => {
    const scopes: ts.Node[] = [];
    let current: ts.Node | undefined = identifier;
    while (current) {
      if (ts.isBlock(current) || ts.isSourceFile(current) || ts.isFunctionLike(current)) scopes.push(current);
      current = current.parent;
    }
    return (definitions.get(identifier.text) ?? [])
      .filter((definition) => scopes.includes(definition.scope))
      .sort((left, right) => {
        const scopeDistance = scopes.indexOf(left.scope) - scopes.indexOf(right.scope);
        return scopeDistance || right.node.getStart(sourceFile) - left.node.getStart(sourceFile);
      })[0]?.node;
  };

  const tokens = new Set<string>();
  const addText = (value: string) => {
    for (const token of value.split(/\s+/)) if (token) tokens.add(token);
  };
  const seen = new Set<ts.Node>();
  const collectReturns = (body: ts.Block) => {
    const visit = (node: ts.Node) => {
      if (ts.isReturnStatement(node) && node.expression) collect(node.expression);
      else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
    };
    ts.forEachChild(body, visit);
  };
  const collect = (node: ts.Node | undefined): void => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (ts.isStringLiteralLike(node)) {
      addText(node.text);
    } else if (ts.isTemplateExpression(node)) {
      addText(node.head.text);
      for (const span of node.templateSpans) {
        collect(span.expression);
        addText(span.literal.text);
      }
    } else if (ts.isIdentifier(node)) {
      collect(definitionFor(node));
    } else if (ts.isConditionalExpression(node)) {
      collect(node.whenTrue);
      collect(node.whenFalse);
    } else if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) collect(node.right);
      else if (
        node.operatorToken.kind === ts.SyntaxKind.PlusToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      ) {
        collect(node.left);
        collect(node.right);
      }
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) collect(element);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      collect(node.expression);
      for (const argument of node.arguments ?? []) collect(argument);
    } else if (ts.isPropertyAccessExpression(node)) {
      if (["concat", "filter", "flat", "join", "map"].includes(node.name.text)) collect(node.expression);
    } else if (ts.isElementAccessExpression(node)) {
      // A consumer-owned lookup (for example `styles[props.tone]`) cannot be
      // resolved statically without treating unrelated lookup keys as classes.
      // Render suites cover those external values.
    } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      if (ts.isBlock(node.body)) collectReturns(node.body);
      else collect(node.body);
    } else if (ts.isBlock(node)) {
      collectReturns(node);
    } else if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAwaitExpression(node)
    ) {
      collect(node.expression);
    }
  };

  const visitClasses = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && (node.name.text === "class" || node.name.text === "className")) {
      if (node.initializer && ts.isStringLiteral(node.initializer)) addText(node.initializer.text);
      else if (node.initializer && ts.isJsxExpression(node.initializer)) collect(node.initializer.expression);
    }
    ts.forEachChild(node, visitClasses);
  };
  visitClasses(sourceFile);
  return [...tokens];
};

const dynamicClassEvidence = new Map(
  [
    ["content/Pagination.tsx", "k2b-pagination__page--wide-only"],
    ["content/StructuredDataPreview.tsx", "k2b-content-structured-data"],
    ["surfaces/Avatar.tsx", "k2b-avatar"],
  ].map(([file, token]) => [resolve(packageRoot, "src", file!), token!]),
);

describe("@k2b/ui class extraction coverage", () => {
  test("sees package classes composed through local expressions", () => {
    for (const [file, token] of dynamicClassEvidence) {
      expect(literalClassTokens(readFileSync(file, "utf8")), relative(packageRoot, file)).toContain(token);
    }
  });

  test("resolves representative conditionals, arrays, accessors and templates", () => {
    const source = `
      const accessor = () => \`k2b-root \${active ? "is-active" : ""}\`;
      const joined = ["k2b-array", enabled && "has-value"].filter(Boolean).join(" ");
      <><div class={accessor()} /><div class={joined} /><div class={wide ? "" : "k2b-wide"} /></>;
    `;
    expect(literalClassTokens(source).sort()).toEqual(["has-value", "is-active", "k2b-array", "k2b-root", "k2b-wide"].sort());
  });
});

/** Splits at separators outside parentheses, so a pseudo-class argument stays in its compound. */
const splitTopLevel = (text: string, separator: RegExp): string[] => {
  const parts = [""];
  let depth = 0;
  for (const char of text) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (depth === 0 && separator.test(char)) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts;
};

// Every class the shipped stylesheet names, read once: a fresh pattern over the whole stylesheet per token took
// seconds and ran past the test timeout on a loaded machine.
const styledClasses = new Set(Array.from(styles.matchAll(/\.([\w-]+)/g), (match) => match[1]!));
// Each entry point must style its own markup. The Web Components bundle includes the HTML kit and v2.
const classesIn = (name: string) =>
  new Set(Array.from(readFileSync(resolve(packageRoot, "dist", name), "utf8").matchAll(/\.([\w-]+)/g), (match) => match[1]!));
const styledV2Classes = classesIn("v2.css");
const styledElementClasses = classesIn("elements.css");
// Placeholder shares its illustration and inline action with v2. Both entry points must style every part.
const sharedSources = new Set(
  ["illustration.tsx", "motif-frame.tsx", "state-drawings.ts", "state-action.tsx", "state-sentence.tsx"].map((file) =>
    resolve(packageRoot, "src/internal", file),
  ),
);
const sharedParts = new Set([...sharedSources].flatMap((file) => literalClassTokens(readFileSync(file, "utf8"))));
// …under the two v1 parts that show them: Placeholder and a chart without data.
const sharedPlaces = /\.k2b-(?:placeholder|chart__empty)\b/;
const classesFor = (file: string) => {
  const path = relative(packageRoot, file);
  if (path.startsWith("src/elements/")) return styledElementClasses;
  if (path.startsWith("src/v2/")) return styledV2Classes;
  return styledClasses;
};
const hasRule = (token: string, file: string) => classesFor(file).has(token) && (!sharedSources.has(file) || styledV2Classes.has(token));
const ownsClass = (token: string, file: string) => {
  const classes = classesFor(file);
  // The fields and chart host legacy controls in their own scoped root.
  if (classes === styledElementClasses && token === "k2b-ui") return true;
  return token.startsWith(classes === styledClasses && !sharedSources.has(file) ? "k2b-" : "k2-");
};

describe("@k2b/ui package class contract", () => {
  test("renders no class the shipped stylesheet cannot style", () => {
    const unstyled = sources.flatMap((file) =>
      literalClassTokens(readFileSync(file, "utf8"))
        .filter((token) => !isForeignContract(token) && !HOOK_CLASSES.has(token) && !hasRule(token, file))
        .map((token) => `${relative(packageRoot, file)}: ${token}`),
    );

    expect(unstyled).toEqual([]);
  });

  test("renders only package-owned or externally-contracted class names", () => {
    const foreign = sources.flatMap((file) =>
      literalClassTokens(readFileSync(file, "utf8"))
        .filter((token) => !ownsClass(token, file) && !isForeignContract(token) && !isStateModifier(token))
        .map((token) => `${relative(packageRoot, file)}: ${token}`),
    );

    expect(foreign).toEqual([]);
  });

  test("claims no unprefixed class name inside the package scope", () => {
    const stylesDir = resolve(packageRoot, "src/styles");
    const owned = new Set<string>();

    for (const file of readdirSync(stylesDir).filter((name) => name.endsWith(".css") && name !== "entry.css")) {
      const css = readFileSync(join(stylesDir, file), "utf8");
      for (const rule of css.matchAll(/([^{}]+)\{/g)) {
        const selector = rule[1]!.replace(/\/\*[\s\S]*?\*\//g, "").trim();
        if (!selector || selector.startsWith("@")) continue;

        for (const part of splitTopLevel(selector, /,/).map((entry) => entry.trim())) {
          // Only the compound that a rule actually targets matters: a selector
          // headed by a `k2b-` ancestor cannot reach unrelated consumer markup.
          // A class inside `:is()` or `:has()` belongs to the compound around it.
          for (const compound of splitTopLevel(part, /[\s>~+]/).filter(Boolean)) {
            const classes = [...compound.matchAll(/\.([\w-]+)/g)].map((match) => match[1]!);
            const unprefixed = classes.filter(
              (name) => name !== "k2b-ui" && name !== "k2-ui" && name !== "dark" && !name.startsWith("k2b-"),
            );
            if (!unprefixed.length) continue;
            if (classes.some((name) => name.startsWith("k2b-") && name !== "k2b-ui")) continue;
            for (const name of unprefixed) {
              if (sharedParts.has(name) && sharedPlaces.test(part)) continue;
              if (!isForeignContract(name)) owned.add(`${file}: .${name}`);
            }
          }
        }
      }
    }

    expect([...owned].sort()).toEqual([]);
  });
});
