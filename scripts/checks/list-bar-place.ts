import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots, siteRoots } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * The search and the filters of a list stand right above it, below all figures: a pane draws the `FilterBar` of its
 * `status` right above its children. This rule follows each `FilterBar` from where it is written to where it is drawn,
 * through the functions, constants and components of the application, and then looks at what the same pane draws first
 * under the bar.
 *
 * A view whose filters change several lists, or only figures and charts, keeps its bar above all of them. It says so
 * once, in a comment right above that place: `list-bar: several lists – <which>` or `list-bar: no list – <what>`.
 */
const MARKER = /list-bar: (?:several lists|no list) [–—-] \S.*\S/;
const PLACE = "hand it to `Pane status`, which draws it right above the list";
const SAY =
  "A view with several lists or none says so right above its `status`: `list-bar: several lists – <which>` or `list-bar: no list – <what>`.";

/** Solid's own control flow: it draws its children and nothing of its own. */
const FLOW = new Set(["Show", "Switch", "Match", "For", "Index", "Suspense", "ErrorBoundary", "Dynamic", "Portal"]);
/** Parts in a layer of their own: a bar in one belongs to the list in it, and a pane draws nothing for it. */
const LAYERS = new Set([
  "Announcer",
  "Dialog",
  "Drawer",
  "Menu",
  "Popover",
  "SelectionBar",
  "Sheet",
  "Toast",
  "UnsavedBar",
  "VisuallyHidden",
]);
/** Parts that never are a list: words, figures, notices and rows of controls. */
const SAYS = new Set([
  "Band",
  "Bar",
  "Button",
  "Cells",
  "Chip",
  "FactGrid",
  "Facts",
  "Figures",
  "Inline",
  "ListOrder",
  "Notice",
  "Pending",
  "Progress",
  "Prose",
  "RangeBar",
  "Spark",
  "StatusRow",
  "Tabs",
  "Text",
  "Tools",
]);
/** The application's own markup that is no list and holds none. */
const SAYS_MARKUP = new Set([
  "a",
  "button",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "label",
  "p",
  "span",
  "svg",
]);

type Jsx = ts.JsxElement | ts.JsxSelfClosingElement;
type Component = { file: string; node: ts.FunctionLikeDeclaration };

const opening = (node: Jsx) => (ts.isJsxElement(node) ? node.openingElement : node);
const tagOf = (node: Jsx) => opening(node).tagName.getText();
const childrenOf = (node: Jsx | ts.JsxFragment): readonly ts.JsxChild[] => (ts.isJsxSelfClosingElement(node) ? [] : node.children);
const isJsx = (node: ts.Node): node is Jsx => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
const attribute = (node: Jsx, name: string) =>
  opening(node).attributes.properties.find((entry): entry is ts.JsxAttribute => ts.isJsxAttribute(entry) && entry.name.getText() === name);
const valueOf = (entry: ts.JsxAttribute | undefined): ts.Expression | undefined => {
  const value = entry?.initializer;
  return value && ts.isJsxExpression(value) ? value.expression : value;
};
const isFunction = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node);
/** What a function gives back: its expression, or the values of its own `return`s. */
const results = (node: ts.FunctionLikeDeclaration): ts.Expression[] => {
  const body = "body" in node ? node.body : undefined;
  if (!body) return [];
  if (!ts.isBlock(body)) return [body];
  const found: ts.Expression[] = [];
  const visit = (child: ts.Node) => {
    if (isFunction(child)) return;
    if (ts.isReturnStatement(child) && child.expression) found.push(child.expression);
    ts.forEachChild(child, visit);
  };
  visit(body);
  return found;
};

/** The sources of the applications, read and parsed once, and the names one file takes from another. */
const program = (files: readonly string[]) => {
  const texts = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));
  const parsed = new Map<string, ts.SourceFile>();
  const unreadable: Finding[] = [];
  const source = (file: string): ts.SourceFile | undefined => {
    const known = parsed.get(file);
    if (known) return known;
    const text = texts.get(file);
    if (text === undefined) return undefined;
    const { sourceFile, findings } = parseSource(file, text);
    unreadable.push(...findings);
    parsed.set(file, sourceFile);
    return sourceFile;
  };
  const resolve = (from: string, specifier: string) => {
    if (!specifier.startsWith(".")) return undefined;
    const path = join(dirname(from), specifier);
    return [path, `${path}.tsx`, `${path}.ts`, join(path, "index.tsx"), join(path, "index.ts")].find((file) => texts.has(file));
  };
  /** The names of a file that come from elsewhere: the file (or the package) and the name there. */
  const taken = new Map<string, Map<string, { from: string; file?: string; name: string }>>();
  const imports = (file: string) => {
    const known = taken.get(file);
    if (known) return known;
    const names = new Map<string, { from: string; file?: string; name: string }>();
    taken.set(file, names);
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const from = node.moduleSpecifier.text;
        const target = resolve(file, from);
        if (node.importClause?.name) names.set(node.importClause.name.text, { from, file: target, name: "default" });
        const bindings = node.importClause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings))
          for (const entry of bindings.elements)
            names.set(entry.name.text, { from, file: target, name: (entry.propertyName ?? entry.name).text });
      }
      // const Calendar = lazy(() => import("./Calendar"))
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const specifier = node.arguments[0];
        let owner: ts.Node = node;
        while (owner.parent && !ts.isVariableDeclaration(owner)) owner = owner.parent;
        if (specifier && ts.isStringLiteral(specifier) && ts.isVariableDeclaration(owner) && ts.isIdentifier(owner.name))
          names.set(owner.name.text, { from: specifier.text, file: resolve(file, specifier.text), name: "default" });
      }
      ts.forEachChild(node, visit);
    };
    const root = source(file);
    if (root) visit(root);
    return names;
  };
  /** The value a name stands for in its file: a function, or what a constant holds. */
  const declared = (at: ts.Node, name: string): ts.Node | undefined => {
    for (let scope: ts.Node | undefined = at.parent; scope; scope = scope.parent) {
      if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
      for (const statement of scope.statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
        if (ts.isVariableStatement(statement))
          for (const entry of statement.declarationList.declarations)
            if (ts.isIdentifier(entry.name) && entry.name.text === name) return entry.initializer;
      }
    }
    return undefined;
  };
  const exported = (file: string, name: string): ts.Node | undefined => {
    const root = source(file);
    if (!root) return undefined;
    for (const statement of root.statements) {
      if (name === "default") {
        if (ts.isExportAssignment(statement))
          return ts.isIdentifier(statement.expression) ? declared(statement.expression, statement.expression.text) : statement.expression;
        if (ts.isFunctionDeclaration(statement) && statement.modifiers?.some((entry) => entry.kind === ts.SyntaxKind.DefaultKeyword))
          return statement;
      } else if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
      else if (ts.isVariableStatement(statement))
        for (const entry of statement.declarationList.declarations)
          if (ts.isIdentifier(entry.name) && entry.name.text === name) return entry.initializer;
      if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause))
        for (const entry of statement.exportClause.elements)
          if (entry.name.text === name && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
            const next = resolve(file, statement.moduleSpecifier.text);
            return next ? exported(next, (entry.propertyName ?? entry.name).text) : undefined;
          }
    }
    return undefined;
  };
  /** A part of `@k2b/ui`, by the name it has there; undefined for the application's own and for markup. */
  const part = (node: Jsx): string | undefined => {
    const [name = "", ...rest] = tagOf(node).split(".");
    const origin = imports(node.getSourceFile().fileName).get(name);
    return origin?.from.startsWith("@k2b/ui") ? [origin.name, ...rest].join(".") : undefined;
  };
  /** A function the name stands for, in this file or in the one it comes from. */
  const functionOf = (at: ts.Node, name: string): Component | undefined => {
    const own = declared(at, name);
    const origin = own ? undefined : imports(at.getSourceFile().fileName).get(name);
    let node = own ?? (origin?.file ? exported(origin.file, origin.name) : undefined);
    if (node && ts.isCallExpression(node)) {
      // lazy(() => import(…)), or a component a helper of the application wraps
      const lazily = imports(node.getSourceFile().fileName).get(name);
      node = lazily?.file ? exported(lazily.file, lazily.name) : node.arguments.find(isFunction);
    }
    return node && isFunction(node) ? { file: node.getSourceFile().fileName, node } : undefined;
  };
  /** Every place that uses a name of `file`: in the file itself and, where it is exported, in those that import it. */
  const uses = (declaration: ts.Node, name: string, scope: ts.Node): ts.Identifier[] => {
    const found: ts.Identifier[] = [];
    const collect = (root: ts.Node, word: string) => {
      const visit = (node: ts.Node) => {
        if (ts.isIdentifier(node) && node.text === word && node.parent !== declaration) {
          const parent = node.parent;
          const names =
            (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
            ts.isJsxAttribute(parent) ||
            ts.isImportSpecifier(parent) ||
            ts.isImportClause(parent) ||
            ts.isJsxClosingElement(parent) ||
            ts.isTypeReferenceNode(parent) ||
            ts.isTypeQueryNode(parent) ||
            (ts.isPropertyAssignment(parent) && parent.name === node);
          if (!names) found.push(node);
        }
        ts.forEachChild(node, visit);
      };
      visit(root);
    };
    collect(scope, name);
    if (!ts.isSourceFile(scope)) return found;
    const file = scope.fileName;
    const byDefault =
      ts.isFunctionDeclaration(declaration) && declaration.modifiers?.some((entry) => entry.kind === ts.SyntaxKind.DefaultKeyword);
    // only a file that names this one's module can import it
    const path = file.replace(/(?:\/index)?\.tsx?$/, "");
    const module = path.slice(path.lastIndexOf("/") + 1);
    for (const [other, text] of texts) {
      if (other === file || !(text.includes(`/${module}"`) || text.includes(`/${module}.tsx"`))) continue;
      for (const [local, origin] of imports(other))
        if (
          origin.file === file &&
          (origin.name === name || (origin.name === "default" && (byDefault || exported(file, "default") === declaration)))
        ) {
          const root = source(other);
          if (root) collect(root, local);
        }
    }
    return found;
  };
  return { texts, source, part, functionOf, declared, uses, unreadable };
};

export const rule: Rule = {
  name: "list-bar-place",
  description: "The search and the filters of a list stand in `Pane status`, right above the list and below all figures",
  run: async ({ workspaceRoot }) => {
    const roots = [...packageRoots, ...siteRoots, "apps/cloud/docs/src"].map((dir) => join(workspaceRoot, dir));
    const library = join(workspaceRoot, "packages/ui/src/");
    const files = [...new Set(roots.flatMap((root) => listFiles(root, /\.tsx?$/)))]
      .filter((file) => !isTestFile(file) && !/\.(?:fixture|d)\.tsx?$/.test(file) && !file.startsWith(library))
      .sort();
    const app = program(files);
    const findings = new Map<string, Finding>();
    const marked: string[] = [];
    const lineOf = (node: ts.Node) => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
    const where = (node: ts.Node) => `${node.getSourceFile().fileName}:${lineOf(node)}`;
    const report = (node: ts.Node, message: string) => {
      const key = where(node);
      if (!findings.has(key)) findings.set(key, { file: node.getSourceFile().fileName, line: lineOf(node), message });
    };
    /** The comment that names a view with several lists or none, on the line of `node` or right above it. */
    const marker = (node: ts.Node) => {
      const lines = (app.texts.get(node.getSourceFile().fileName) ?? "").split("\n");
      const at = lineOf(node) - 1;
      let from = at;
      while (from > 0 && /^\s*(?:\/\/|\/\*|\*|\{\/\*)/.test(lines[from - 1] ?? "")) from -= 1;
      return MARKER.exec(
        lines
          .slice(from, at + 1)
          .filter((line) => /\/\/|\/\*|^\s*\*/.test(line))
          .join(" "),
      )?.[0];
    };

    // ── 1. Every bar is handed to `Pane status` ─────────────────────────────────────────────────────────────────────
    type Place = { node: ts.Node; text: string; good: boolean };
    const functionAround = (node: ts.Node) => {
      let current: ts.Node | undefined = node;
      while (current && !(isFunction(current) && current.parameters[0])) current = current.parent;
      return current;
    };
    /** Where a component puts what it is given under `name`. */
    const placesOfProp = (component: Component, name: string, seen: Set<ts.Node>): Place[] => {
      const first = component.node.parameters[0];
      if (!first || seen.has(component.node)) return [];
      const next = new Set(seen).add(component.node);
      const found: Place[] = [];
      const bound = ts.isObjectBindingPattern(first.name)
        ? first.name.elements.find((entry) => (entry.propertyName ?? entry.name).getText() === name)?.name.getText()
        : undefined;
      const props = ts.isIdentifier(first.name) ? first.name.text : undefined;
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAccessExpression(node) && node.name.text === name && node.expression.getText() === props)
          found.push(...places(node, next));
        else if (bound && ts.isIdentifier(node) && node.text === bound && ts.isJsxExpression(node.parent))
          found.push(...places(node, next));
        else if (ts.isJsxSpreadAttribute(node) && node.expression.getText() === props) {
          const element = node.parent.parent.parent;
          const owner = ts.isJsxOpeningElement(node.parent.parent) ? element : node.parent.parent;
          if (isJsx(owner)) found.push(...placesOfAttribute(owner, name, node, next));
        }
        ts.forEachChild(node, visit);
      };
      if (component.node.body) visit(component.node.body);
      return found;
    };
    const placesOfAttribute = (owner: Jsx, name: string, at: ts.Node, seen: Set<ts.Node>): Place[] => {
      const part = app.part(owner);
      if (part === "Pane") return [{ node: at, text: `\`Pane ${name}\``, good: name === "status" }];
      if (part !== undefined || /^[a-z]/.test(tagOf(owner)))
        return [{ node: at, text: `\`${part ?? tagOf(owner)} ${name}\``, good: false }];
      const component = app.functionOf(owner, tagOf(owner));
      // a component of a package, such as the frame of an area: its places are no place for a list's bar
      return component ? placesOfProp(component, name, seen) : [{ node: at, text: `\`${tagOf(owner)} ${name}\``, good: name === "status" }];
    };
    /** Follows what is drawn at `node` up to the place that takes it. */
    const places = (node: ts.Node, seen: Set<ts.Node>): Place[] => {
      let wrapped: string | undefined;
      for (let current = node; current.parent; current = current.parent) {
        const parent: ts.Node = current.parent;
        if (ts.isJsxAttribute(parent)) {
          const element = parent.parent.parent;
          const owner = ts.isJsxOpeningElement(element) ? element.parent : element;
          if (!isJsx(owner)) return [];
          const name = parent.name.getText();
          if (FLOW.has(tagOf(owner))) {
            if (name !== "fallback") return [];
            current = owner;
            continue;
          }
          const found = placesOfAttribute(owner, name, parent, seen);
          return wrapped === undefined
            ? found
            : found.map((place) => (place.good ? { ...place, text: `\`<${wrapped}>\` in \`Pane status\``, good: false } : place));
        }
        if (isJsx(parent)) {
          const tag = tagOf(parent);
          if (FLOW.has(tag) || tag.endsWith(".Provider")) continue;
          const part = app.part(parent);
          if (part === "Pane") return [{ node, text: "the children of the `Pane`", good: false }];
          if (part !== undefined && LAYERS.has(part)) return [];
          const component = part === undefined && /^[A-Z]/.test(tag) ? app.functionOf(parent, tag) : undefined;
          if (component) return placesOfProp(component, "children", seen);
          wrapped ??= tag;
          continue;
        }
        if (isFunction(parent) || ts.isVariableDeclaration(parent)) {
          const named = isFunction(parent) && ts.isFunctionDeclaration(parent) ? parent : parent.parent;
          if (isFunction(parent) && !ts.isFunctionDeclaration(parent)) {
            // `filters: () => <FilterBar … />`, read as `content().filters()`
            if (ts.isPropertyAssignment(named)) return placesOfMember(named, named.name.getText(), seen);
            if (!ts.isVariableDeclaration(named)) continue;
          }
          const declaration = ts.isVariableDeclaration(parent) ? parent : ts.isVariableDeclaration(named) ? named : parent;
          if (seen.has(declaration)) return [];
          const name = ts.isVariableDeclaration(declaration) || ts.isFunctionDeclaration(declaration) ? declaration.name : undefined;
          if (!name || !ts.isIdentifier(name)) return [];
          let scope: ts.Node = declaration.parent;
          while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
          const next = new Set(seen).add(declaration);
          return app.uses(declaration, name.text, scope).flatMap((use) => {
            const element = ts.isJsxOpeningElement(use.parent) ? use.parent.parent : use.parent;
            return places(isJsx(element) ? element : use, next);
          });
        }
        if (ts.isPropertyAssignment(parent)) return placesOfMember(parent, parent.name.getText(), seen);
      }
      return [];
    };
    const placesOfMember = (declaration: ts.Node, name: string, seen: Set<ts.Node>): Place[] => {
      if (seen.has(declaration)) return [];
      const next = new Set(seen).add(declaration);
      const found: Place[] = [];
      const visit = (node: ts.Node) => {
        const called = ts.isPropertyAccessExpression(node) && ts.isCallExpression(node.parent) && node.parent.expression === node;
        if (called && node.name.text === name && node.expression.getText() !== "props") found.push(...places(node.parent, next));
        ts.forEachChild(node, visit);
      };
      visit(declaration.getSourceFile());
      return found;
    };

    // ── 2. What the pane draws first under the bar is the list ──────────────────────────────────────────────────────
    /** The elements that use the components around a pane, the innermost first: they say what its `props` hold. */
    type Calls = readonly Jsx[];
    /** What is drawn there that is no list, in any state; `goes`: no state draws the list, so what follows may still
     * stand before it. */
    type Drawn = { first: Leaf[]; goes: boolean };
    type Leaf = { node: ts.Node; text?: string };
    const nothing: Drawn = { first: [], goes: true };
    /** A list, what stands in its place, or something this rule cannot read. */
    const list: Drawn = { first: [], goes: false };
    const either = (...ways: Drawn[]): Drawn => ({ first: ways.flatMap((way) => way.first), goes: ways.every((way) => way.goes) });
    const inOrder = (nodes: readonly ts.Node[], calls: Calls, depth: number): Drawn => {
      const first: Leaf[] = [];
      for (const node of nodes) {
        const drawn = draws(node, calls, depth);
        first.push(...drawn.first);
        if (!drawn.goes) return { first, goes: false };
      }
      return { first, goes: true };
    };
    /** Out of sight, or only for the eye, such as the headings of a list's columns. */
    const unread = (node: Jsx) =>
      /\bsr-only\b/.test(attribute(node, "class")?.getText() ?? "") || attribute(node, "aria-hidden") !== undefined;
    /** An element of the application with words in it and nothing that could be a list. */
    const onlyWords = (node: Jsx) => {
      let words = false;
      let more = false;
      const visit = (child: ts.Node) => {
        if (isJsx(child) && unread(child)) return;
        if (isJsx(child) && /^(?:[A-Z]|table$|tbody$|ul$|ol$|dl$|canvas$|iframe$|video$)/.test(tagOf(child))) more = true;
        if (ts.isPropertyAccessExpression(child) && ["children", "map", "innerHTML"].includes(child.name.text)) more = true;
        if (
          (ts.isJsxText(child) && child.text.trim()) ||
          (ts.isJsxExpression(child) && child.expression && !ts.isJsxAttribute(child.parent))
        )
          words = true;
        ts.forEachChild(child, visit);
      };
      visit(node);
      return words && !more;
    };
    /** What a pane, a fragment or a component draws first, in each of its states. */
    const draws = (node: ts.Node, calls: Calls, depth: number): Drawn => {
      if (depth > 24) return list;
      const into = (next: ts.Node, with_ = calls) => draws(next, with_, depth + 1);
      if (ts.isJsxText(node)) return node.text.trim() ? { first: [{ node, text: "words" }], goes: true } : nothing;
      if (ts.isJsxExpression(node)) return node.expression ? into(node.expression) : nothing;
      if (ts.isJsxFragment(node)) return inOrder(node.children, calls, depth + 1);
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node))
        return into(node.expression);
      if (ts.isConditionalExpression(node)) return either(into(node.whenTrue), into(node.whenFalse));
      if (ts.isBinaryExpression(node)) {
        if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return either(into(node.right), nothing);
        return either(into(node.left), into(node.right));
      }
      if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return { first: [{ node, text: "words" }], goes: true };
      if (node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return nothing;
      if (isFunction(node)) return either(...results(node).map((result) => into(result)), ...(results(node).length ? [] : [nothing]));
      if (ts.isIdentifier(node)) {
        if (node.text === "undefined") return nothing;
        const value = app.declared(node, node.text);
        return value ? into(value) : list;
      }
      if (ts.isCallExpression(node)) {
        const called = node.expression;
        if (ts.isIdentifier(called)) {
          const value = app.declared(called, called.text);
          if (!value) return list;
          // `const list = createMemo(() => …)`
          const made = ts.isCallExpression(value) ? value.arguments.find(isFunction) : value;
          return made && isFunction(made) ? into(made) : list;
        }
        if (!ts.isPropertyAccessExpression(called) || called.expression.getText() === "props") return list;
        // `content().body(List)`: the member of that name in this file
        const members: ts.Expression[] = [];
        const visit = (child: ts.Node) => {
          if (ts.isPropertyAssignment(child) && child.name.getText() === called.name.text && isFunction(child.initializer))
            members.push(child.initializer);
          ts.forEachChild(child, visit);
        };
        visit(node.getSourceFile());
        return members.length > 0 ? either(...members.map((member) => into(member))) : list;
      }
      if (ts.isPropertyAccessExpression(node)) {
        const [call, ...outer] = calls;
        const around = functionAround(node);
        const props = around && isFunction(around) ? around.parameters[0]?.name.getText() : undefined;
        if (!call || node.expression.getText() !== props) return list;
        if (node.name.text === "children") return inOrder(childrenOf(call), outer, depth + 1);
        const given = valueOf(attribute(call, node.name.text));
        return given ? into(given, outer) : nothing;
      }
      if (!isJsx(node)) return list;
      const tag = tagOf(node);
      const inside = () => inOrder(childrenOf(node), calls, depth + 1);
      if (tag === "For" || tag === "Index") {
        // what repeats is the list itself (a `Section` is a group of it), unless it repeats notices or other such parts
        const row = inside();
        const says = (leaf: Leaf) => isJsx(leaf.node) && ![undefined, "Section"].includes(app.part(leaf.node));
        return row.first.length > 0 && row.first.every(says) ? row : list;
      }
      if (unread(node)) return nothing;
      if (tag === "Show" || tag === "Switch" || tag === "Suspense" || tag === "ErrorBoundary") {
        const fallback = valueOf(attribute(node, "fallback"));
        const body = tag === "Switch" ? either(nothing, ...childrenOf(node).map((child) => into(child))) : inside();
        return tag === "Suspense" ? either(body, fallback ? into(fallback) : body) : either(body, fallback ? into(fallback) : nothing);
      }
      if (tag === "Match" || tag.endsWith(".Provider")) return inside();
      const part = app.part(node);
      if (part !== undefined) {
        const [name = ""] = part.split(".");
        if (LAYERS.has(name)) return nothing;
        if (part === "Section" && !attribute(node, "title")) return inside();
        if (part === "Section" || SAYS.has(name)) return { first: [{ node, text: `\`${part}\`` }], goes: true };
        if (part === "Canvas") return inside();
        return list;
      }
      if (/^[a-z]/.test(tag)) {
        if (SAYS_MARKUP.has(tag)) return { first: [{ node, text: `\`<${tag}>\`` }], goes: true };
        if (!["article", "aside", "div", "main", "section"].includes(tag)) return list;
        return onlyWords(node) ? { first: [{ node, text: `\`<${tag}>\`` }], goes: true } : inside();
      }
      const component = app.functionOf(node, tag);
      if (!component) return list;
      const drawn = draws(component.node, [node, ...calls], depth + 1);
      // named where the page uses it: a shared part is right, and its place on this page is not
      return { ...drawn, first: drawn.first.length > 0 ? [{ node, text: `\`<${tag}>\`` }] : [] };
    };
    /** What a pane is given there holds a bar of its list, in any state. */
    const holdsBar = (node: ts.Node, calls: Calls, depth = 0, seen = new Set<ts.Node>()): boolean => {
      if (depth > 12 || seen.has(node)) return false;
      seen.add(node);
      const into = (next: ts.Node | undefined, with_ = calls) => next !== undefined && holdsBar(next, with_, depth + 1, seen);
      if (isJsx(node)) {
        const part = app.part(node);
        if (part === "FilterBar") return attribute(node, "statements")?.initializer?.getText() !== '"only"';
        const tag = tagOf(node);
        if (part === undefined && /^[A-Z]/.test(tag) && !FLOW.has(tag) && into(app.functionOf(node, tag)?.node, [node, ...calls]))
          return true;
      } else if (ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node.parent) && !ts.isJsxAttribute(node.parent)) {
        return into(app.declared(node, node.text));
      } else if (ts.isPropertyAccessExpression(node)) {
        const around = functionAround(node);
        const props = around && isFunction(around) ? around.parameters[0]?.name.getText() : undefined;
        const [call, ...outer] = calls;
        if (call && node.expression.getText() === props) return into(valueOf(attribute(call, node.name.text)), outer);
        // `content().status()`: the member of that name in this file
        if (ts.isCallExpression(node.parent) && node.parent.expression === node && node.expression.getText() !== props) {
          let found = false;
          const visit = (child: ts.Node) => {
            if (ts.isPropertyAssignment(child) && child.name.getText() === node.name.text && isFunction(child.initializer))
              found ||= into(child.initializer);
            ts.forEachChild(child, visit);
          };
          visit(node.getSourceFile());
          return found;
        }
        return false;
      }
      let found = false;
      ts.forEachChild(node, (child) => {
        // what a handler does later is not drawn here
        found ||= !(ts.isJsxAttribute(child) && /^on[A-Z]/.test(child.name.getText())) && into(child);
      });
      return found;
    };
    /** The uses of the component around a pane that takes its parts from its `props`. */
    const callsOf = (pane: Jsx, depth = 0): Calls[] => {
      const around = functionAround(pane);
      const status = valueOf(attribute(pane, "status"));
      if (!around || !isFunction(around) || depth > 4) return [[]];
      const props = around.parameters[0]?.name.getText();
      const takes = [status, ...childrenOf(pane)].some((node) => node?.getText().includes(`${props}.`));
      const declaration = ts.isFunctionDeclaration(around) ? around : around.parent;
      const name = (ts.isFunctionDeclaration(declaration) || ts.isVariableDeclaration(declaration)) && declaration.name;
      if (!takes || !name || !ts.isIdentifier(name)) return [[]];
      const given = status && ts.isPropertyAccessExpression(status) && status.expression.getText() === props ? status.name.text : undefined;
      let scope: ts.Node = declaration.parent;
      while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
      const found = app.uses(declaration, name.text, scope).flatMap((use): Calls[] => {
        const call = ts.isJsxOpeningElement(use.parent) ? use.parent.parent : use.parent;
        if (!isJsx(call) || (given && !attribute(call, given))) return [];
        return callsOf(call, depth + 1).map((outer) => [call, ...outer]);
      });
      return found.length > 0 || given ? found : [[]];
    };

    for (const [file, text] of app.texts) {
      if (!text.includes("FilterBar") && !/\bstatus=/.test(text)) continue;
      const root = app.source(file);
      if (!root) continue;
      const visit = (node: ts.Node) => {
        if (isJsx(node) && app.part(node) === "FilterBar") {
          // `statements="only"` says what is set in a row of the page's own; the page offers its filters elsewhere
          const only = attribute(node, "statements")?.initializer?.getText() === '"only"';
          for (const place of only ? [] : places(node, new Set())) {
            const reason = marker(node) ?? marker(place.node);
            if (place.good) continue;
            if (reason) marked.push(`${relative(workspaceRoot, where(place.node))} ${reason}`);
            else report(place.node, `The search and the filters stand in ${place.text}, not right above their list: ${PLACE}. ${SAY}`);
          }
        }
        if (isJsx(node) && app.part(node) === "Pane") {
          const place = attribute(node, "status");
          const status = valueOf(place);
          for (const calls of place && status ? callsOf(node) : []) {
            if (!place || !status || !holdsBar(status, calls)) continue;
            const between = inOrder(childrenOf(node), calls, 0).first;
            // the frame of an area takes the status of many pages: the page that gives it says what its bar changes
            const given = calls.flatMap((call) => attribute(call, "status") ?? []);
            const at = given.find((entry) => marker(entry)) ?? place;
            const reason = marker(at);
            if (reason && between.length > 0) marked.push(`${relative(workspaceRoot, where(at))} ${reason}`);
            else if (reason) report(at, "The list stands right under this bar, so the comment `list-bar: …` says nothing: remove it.");
            else
              for (const leaf of between)
                report(
                  leaf.node,
                  `${leaf.text} stands between the search and its list: put it into \`Pane above\`, or into the list. ${SAY}`,
                );
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(root);
    }
    const kept = [...new Set(marked)];
    if (kept.length > 0)
      console.log(
        `      list-bar-place: ${kept.length} view(s) keep the bar above all:\n${kept.map((line) => `        ${line}`).join("\n")}`,
      );
    return [...app.unreadable, ...findings.values()];
  },
};
