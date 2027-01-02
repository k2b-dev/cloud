import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots, siteRoots } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * The search and the filters of a list stand right above it, below all figures: `Pane controls` draws them there. This
 * rule follows each `FilterBar` from where it is written to where it is drawn, through the functions, constants and
 * components of the application, and then looks at what the same pane draws first under the bar.
 *
 * A view whose filters change several lists, or only figures and charts, keeps its bar above all of them. It says so
 * once, in a comment right above that place: `list-bar: several lists – <which>` or `list-bar: no list – <what>`.
 *
 * The rule reads the syntax and runs nothing. It does not see a bar that reaches its place through a `let` set later, a
 * spread object, a namespace import or `Dynamic`. Where it loses a bar on any other way, it says so and fails.
 *
 * A search field in the head of a page is fine while its list follows right below. With something permanent between
 * them, such as figures, it goes to `Pane controls` too. A notice or a way back to the start, which pass, may stand there.
 * Every tab and state of the page counts. A field of its own (`Input type="search"`, also in a component) does not stand
 * in `Pane status`, in `Pane above` or before the figures either.
 *
 * It does not see a search that is no `Input type="search"`, and a pane whose parts come only through the `props` of a
 * frame: there it looks at the search in the head without what the page hands over.
 */
/** Pages that still have the search in their head and something permanent below it. They change with issue #7897. */
const SEARCH_IN_HEAD = [
  "apps/cloud/services/contacts/src/frontend/_components/AdminBooks.island.tsx",
  "apps/cloud/services/core/src/pages/admin/groups/GroupsScreen.tsx",
  "apps/cloud/services/filesv2/src/frontend/admin-v2/Storages.tsx",
  "apps/cloud/services/mail/src/frontend/_components/v2/MailAdminKeptList.island.tsx",
  "apps/cloud/services/mail/src/frontend/_components/v2/MailAdminMailboxes.island.tsx",
  "apps/cloud/services/mail/src/frontend/_components/v2/MailAdminSecurity.island.tsx",
];
const MARKER = /list-bar: (?:several lists|no list) [–—-] \S.*\S/;
const PLACE = "hand it to `Pane controls`, which draws it right above the list; figures, charts and notices go into `Pane above`";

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
  "Chart",
  "ChartSnapshotView",
  "Check",
  "Chip",
  "Choice",
  "Disclosure",
  "FactGrid",
  "Facts",
  "Field",
  "Figures",
  "Inline",
  "Input",
  "ListOrder",
  "Notice",
  "Pending",
  "Progress",
  "Prose",
  "RangeBar",
  "Row",
  "Select",
  "Spark",
  "StatusRow",
  "Tabs",
  "Text",
  "Tools",
]);
/** Parts that are a piece of the list where they repeat: its rows and its groups. */
const REPEATS = new Set([undefined, "Disclosure", "Row", "Section"]);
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
    if (/^[a-z]/.test(name)) return undefined;
    const origin = partNamed(node, name, 0);
    return origin && [origin, ...rest].join(".");
  };
  /** Also under another name: `import { FilterBar as Filters }`, `const Filters = FilterBar`, or handed on by a file. */
  const partNamed = (at: ts.Node, name: string, depth: number): string | undefined => {
    if (depth > 4) return undefined;
    const own = declared(at, name);
    if (own) return ts.isIdentifier(own) ? partNamed(own, own.text, depth + 1) : undefined;
    const origin = imports(at.getSourceFile().fileName).get(name);
    if (!origin) return undefined;
    if (origin.from.startsWith("@k2b/ui")) return origin.name;
    const root = origin.file ? source(origin.file) : undefined;
    for (const statement of root?.statements ?? []) {
      if (!ts.isExportDeclaration(statement) || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) continue;
      const entry = statement.exportClause.elements.find((element) => element.name.text === origin.name);
      if (!entry) continue;
      const there = (entry.propertyName ?? entry.name).text;
      const from = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined;
      if (from?.startsWith("@k2b/ui")) return there;
      if (!from) return partNamed(entry, there, depth + 1);
    }
    return undefined;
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

/** The rule, with the pages that may keep their search in the head for now. */
export const ruleWith = (searchInHead: readonly string[]): Rule => ({
  name: "list-bar-place",
  description: "The search and the filters of a list stand in `Pane controls`, right above the list and below all figures",
  run: async ({ workspaceRoot }) => {
    const roots = [...packageRoots, ...siteRoots, "apps/cloud/docs/src"].map((dir) => join(workspaceRoot, dir));
    const library = join(workspaceRoot, "packages/ui/src/");
    const files = [...new Set(roots.flatMap((root) => listFiles(root, /\.tsx?$/)))]
      // the showcase draws one part alone, as its example
      .filter(
        (file) =>
          !isTestFile(file) && !/\.(?:fixture|d)\.tsx?$/.test(file) && !file.startsWith(library) && !file.includes("/src/ui/showcase/"),
      )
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

    // ── 1. Every bar is handed to `Pane controls` ────────────────────────────────────────────────────────────────────
    /** `of`: the part of `@k2b/ui` or the markup that takes it, and `as`: under which name. */
    type Place = { node: ts.Node; text: string; good: boolean; of?: Jsx; as?: string };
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
      if (part === "Pane") return [{ node: at, text: `\`Pane ${name}\``, good: name === "controls", of: owner, as: name }];
      if (part !== undefined || /^[a-z]/.test(tagOf(owner)))
        return [{ node: at, text: `\`${part ?? tagOf(owner)} ${name}\``, good: false, of: owner, as: name }];
      const component = app.functionOf(owner, tagOf(owner));
      // a component of a package, such as the frame of an area: its places are no place for a list's bar
      return component
        ? placesOfProp(component, name, seen)
        : [{ node: at, text: `\`${tagOf(owner)} ${name}\``, good: name === "controls" }];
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
            : found.map((place) => (place.good ? { ...place, text: `\`<${wrapped}>\` in \`Pane controls\``, good: false } : place));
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
    /** Every use of a name that `declaration` gives to a value, as the expression that stands for it. */
    const usesOf = (declaration: ts.Node, name: ts.Node | undefined) => {
      if (!name || !ts.isIdentifier(name)) return [];
      let scope: ts.Node = declaration.parent;
      while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
      return app.uses(declaration, name.text, scope).filter((use) => use !== name);
    };
    const calledOr = (node: ts.Node) => (ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : node);
    /** Where the member `name` of the object at `node` is read: `tools().bar`, `own.bar()`, `const { bar } = tools()`. */
    const readsOf = (node: ts.Node, name: string, seen: Set<ts.Node>): ts.Node[] => {
      if (seen.has(node)) return [];
      const next = new Set(seen).add(node);
      const on = (other: ts.Node) => readsOf(other, name, next);
      const parent = node.parent;
      if (
        ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isSatisfiesExpression(parent) ||
        ts.isNonNullExpression(parent) ||
        ts.isConditionalExpression(parent) ||
        ts.isBinaryExpression(parent)
      )
        return on(parent);
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return parent.name.text === name ? [calledOr(parent)] : [];
      if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
        if (ts.isIdentifier(parent.name)) return usesOf(parent, parent.name).flatMap(on);
        if (!ts.isObjectBindingPattern(parent.name)) return [];
        const taken = parent.name.elements.find((entry) => (entry.propertyName ?? entry.name).getText() === name);
        return usesOf(parent, taken?.name).map(calledOr);
      }
      let around: ts.Node | undefined;
      if (ts.isArrowFunction(parent) && parent.body === node) around = parent;
      if (ts.isReturnStatement(parent)) for (around = parent; around && !isFunction(around); ) around = around.parent;
      if (!around) return [];
      // `const tools = () => ({ … })`, `createMemo(on(key, () => ({ … })))`, `function tools() { return { … } }`
      let holder = around.parent;
      while (ts.isCallExpression(holder)) holder = holder.parent;
      const declaration = ts.isFunctionDeclaration(around) ? around : ts.isVariableDeclaration(holder) ? holder : undefined;
      return usesOf(declaration ?? around, declaration?.name).flatMap((use) => {
        const call = calledOr(use);
        return call === use ? [] : on(call);
      });
    };
    const placesOfMember = (declaration: ts.ObjectLiteralElementLike, name: string, seen: Set<ts.Node>): Place[] => {
      if (seen.has(declaration)) return [];
      const next = new Set(seen).add(declaration);
      return readsOf(declaration.parent, name, new Set()).flatMap((read) => places(read, next));
    };

    // ── 2. What the pane draws first under the bar is the list ──────────────────────────────────────────────────────
    /** The elements that use the components around a pane, the innermost first: they say what its `props` hold. */
    type Calls = readonly Jsx[];
    /** What is drawn there that is no list, in any state; `goes`: no state draws the list, so what follows may still
     * stand before it; `rows`: a state draws a list, and not only an empty or failed state in its place. */
    type Drawn = { first: Leaf[]; goes: boolean; rows: boolean };
    /** `over`: a list follows it. `of`: what a component draws there. */
    type Leaf = { node: ts.Node; text?: string; over?: boolean; of?: Leaf[] };
    const nothing: Drawn = { first: [], goes: true, rows: false };
    const list: Drawn = { first: [], goes: false, rows: true };
    /** Something this rule cannot read: it may be the list, so nothing below it is looked at. */
    const unknown: Drawn = { first: [], goes: false, rows: false };
    const either = (...ways: Drawn[]): Drawn => ({
      first: ways.flatMap((way) => way.first),
      goes: ways.every((way) => way.goes),
      rows: ways.some((way) => way.rows),
    });
    const inOrder = (nodes: readonly ts.Node[], calls: Calls, depth: number): Drawn => {
      let first: Leaf[] = [];
      let rows = false;
      let goes = true;
      for (const node of nodes) {
        const drawn = draws(node, calls, depth);
        if (drawn.rows) first = first.map((leaf) => ({ ...leaf, over: true }));
        rows ||= drawn.rows;
        if (goes) first.push(...drawn.first);
        goes &&= drawn.goes;
      }
      return { first, goes, rows };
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
    /** `content().body(List)`: the functions under that name in this file. */
    const membersNamed = (called: ts.PropertyAccessExpression) => {
      const members: ts.Expression[] = [];
      const visit = (child: ts.Node) => {
        if (ts.isPropertyAssignment(child) && child.name.getText() === called.name.text && isFunction(child.initializer))
          members.push(child.initializer);
        ts.forEachChild(child, visit);
      };
      visit(called.getSourceFile());
      return members;
    };
    /** What repeats is the list itself (a `Section` is a group of it), unless it repeats notices or other such parts. */
    const repeated = (row: Drawn) =>
      row.first.length > 0 && row.first.every(({ node }) => isJsx(node) && !REPEATS.has(app.part(node)))
        ? row
        : // the application's own markup that repeats may be a drawing, such as the lines of a graph
          { ...list, rows: row.rows || row.first.some(({ node }) => isJsx(node) && app.part(node) !== undefined) };
    /** What a pane, a fragment or a component draws first, in each of its states. */
    const draws = (node: ts.Node, calls: Calls, depth: number): Drawn => {
      if (depth > 24) return unknown;
      const into = (next: ts.Node, with_ = calls) => draws(next, with_, depth + 1);
      if (ts.isJsxText(node)) return node.text.trim() ? { first: [{ node, text: "words" }], goes: true, rows: false } : nothing;
      if (ts.isJsxExpression(node)) return node.expression ? into(node.expression) : nothing;
      if (ts.isJsxFragment(node)) return inOrder(node.children, calls, depth + 1);
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node))
        return into(node.expression);
      if (ts.isConditionalExpression(node)) return either(into(node.whenTrue), into(node.whenFalse));
      if (ts.isBinaryExpression(node)) {
        if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return either(into(node.right), nothing);
        return either(into(node.left), into(node.right));
      }
      if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))
        return { first: [{ node, text: "words" }], goes: true, rows: false };
      if (node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return nothing;
      if (isFunction(node)) return either(...results(node).map((result) => into(result)), ...(results(node).length ? [] : [nothing]));
      if (ts.isIdentifier(node)) {
        if (node.text === "undefined") return nothing;
        const value = app.declared(node, node.text);
        return value ? into(value) : unknown;
      }
      if (ts.isCallExpression(node)) {
        const called = node.expression;
        if (ts.isIdentifier(called)) {
          const value = app.declared(called, called.text);
          if (!value) return unknown;
          // `const list = createMemo(() => …)`
          const made = ts.isCallExpression(value) ? value.arguments.find(isFunction) : value;
          const drawn = made && isFunction(made) ? into(made) : unknown;
          // `paged(rows, (list) => <Table … />)`
          return { ...drawn, rows: drawn.rows || node.arguments.some((given) => isFunction(given) && into(given).rows) };
        }
        // `notes().map((note) => <Notice …>)`
        const draw = ts.isPropertyAccessExpression(called) && called.name.text === "map" ? node.arguments[0] : undefined;
        if (draw) return isFunction(draw) ? repeated(into(draw)) : unknown;
        if (!ts.isPropertyAccessExpression(called) || called.expression.getText() === "props") return unknown;
        const members = membersNamed(called);
        return members.length > 0 ? either(...members.map((member) => into(member))) : unknown;
      }
      if (ts.isPropertyAccessExpression(node)) {
        const [call, ...outer] = calls;
        const around = functionAround(node);
        const props = around && isFunction(around) ? around.parameters[0]?.name.getText() : undefined;
        if (!call || node.expression.getText() !== props) return unknown;
        if (node.name.text === "children") return inOrder(childrenOf(call), outer, depth + 1);
        const given = valueOf(attribute(call, node.name.text));
        return given ? into(given, outer) : nothing;
      }
      if (!isJsx(node)) return unknown;
      const tag = tagOf(node);
      const inside = () => inOrder(childrenOf(node), calls, depth + 1);
      if (tag === "For" || tag === "Index") {
        return repeated(inside());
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
        if (part === "Section" || SAYS.has(name)) return { first: [{ node, text: `\`${part}\`` }], goes: true, rows: false };
        if (part === "Canvas") return inside();
        if (part === "Empty" || part === "Failed") return { first: [], goes: false, rows: false };
        return list;
      }
      if (/^[a-z]/.test(tag)) {
        if (SAYS_MARKUP.has(tag)) return { first: [{ node, text: `\`<${tag}>\`` }], goes: true, rows: false };
        if (!["article", "aside", "div", "main", "section"].includes(tag)) return { ...list, rows: ["ol", "table", "ul"].includes(tag) };
        return onlyWords(node) ? { first: [{ node, text: `\`<${tag}>\`` }], goes: true, rows: false } : inside();
      }
      const component = app.functionOf(node, tag);
      if (!component) return unknown;
      const drawn = draws(component.node, [node, ...calls], depth + 1);
      // named where the page uses it: a shared part is right, and its place on this page is not
      const over = drawn.first.some((leaf) => leaf.over);
      return { ...drawn, first: drawn.first.length > 0 ? [{ node, text: `\`<${tag}>\``, over, of: drawn.first }] : [] };
    };
    /** What `Pane controls` draws that is no bar, in any state and through functions and components of the application. */
    const beside = (node: ts.Node | undefined, calls: Calls, depth = 0): Leaf[] => {
      if (!node || depth > 24) return [];
      const into = (next: ts.Node | undefined, with_ = calls) => beside(next, with_, depth + 1);
      if (ts.isJsxText(node) || ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))
        return node.getText().trim() ? [{ node, text: "words" }] : [];
      if (ts.isJsxExpression(node)) return into(node.expression);
      if (ts.isJsxFragment(node)) return node.children.flatMap((child) => into(child));
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node))
        return into(node.expression);
      if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap((way) => into(way));
      if (ts.isBinaryExpression(node))
        return node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
          ? into(node.right)
          : [...into(node.left), ...into(node.right)];
      if (isFunction(node)) return results(node).flatMap((result) => into(result));
      if (ts.isIdentifier(node)) return into(app.declared(node, node.text));
      if (ts.isCallExpression(node)) {
        const called = node.expression;
        if (ts.isPropertyAccessExpression(called))
          return called.name.text === "map" ? into(node.arguments[0]) : membersNamed(called).flatMap((member) => into(member));
        const value = ts.isIdentifier(called) ? app.declared(called, called.text) : undefined;
        return into(value && ts.isCallExpression(value) ? value.arguments.find(isFunction) : value);
      }
      if (ts.isPropertyAccessExpression(node)) {
        const [call, ...outer] = calls;
        const around = functionAround(node);
        const props = around && isFunction(around) ? around.parameters[0]?.name.getText() : undefined;
        if (!call || node.expression.getText() !== props) return [];
        if (node.name.text === "children") return childrenOf(call).flatMap((child) => into(child, outer));
        return into(valueOf(attribute(call, node.name.text)), outer);
      }
      if (!isJsx(node)) return [];
      const tag = tagOf(node);
      if (FLOW.has(tag) || tag.endsWith(".Provider"))
        return [...childrenOf(node).flatMap((child) => into(child)), ...into(valueOf(attribute(node, "fallback")))];
      const part = app.part(node);
      if (part === "FilterBar" || (part !== undefined && LAYERS.has(part))) return [];
      const component = part === undefined && /^[A-Z]/.test(tag) ? app.functionOf(node, tag) : undefined;
      if (component) return beside(component.node, [node, ...calls], depth + 1).length > 0 ? [{ node, text: `\`<${tag}>\`` }] : [];
      // a component of another package is not read
      return part === undefined && /^[A-Z]/.test(tag) ? [] : [{ node, text: `\`<${tag}>\`` }];
    };
    /** The uses of the component around a pane that takes its parts from its `props`. */
    const callsOf = (pane: Jsx, depth = 0): Calls[] => {
      const around = functionAround(pane);
      const controls = valueOf(attribute(pane, "controls"));
      if (!around || !isFunction(around) || depth > 4) return [[]];
      const props = around.parameters[0]?.name.getText();
      const takes = [controls, ...childrenOf(pane)].some((node) => node?.getText().includes(`${props}.`));
      const declaration = ts.isFunctionDeclaration(around) ? around : around.parent;
      const name = (ts.isFunctionDeclaration(declaration) || ts.isVariableDeclaration(declaration)) && declaration.name;
      if (!takes || !name || !ts.isIdentifier(name)) return [[]];
      const given =
        controls && ts.isPropertyAccessExpression(controls) && controls.expression.getText() === props ? controls.name.text : undefined;
      let scope: ts.Node = declaration.parent;
      while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
      const found = app.uses(declaration, name.text, scope).flatMap((use): Calls[] => {
        const call = ts.isJsxOpeningElement(use.parent) ? use.parent.parent : use.parent;
        if (!isJsx(call) || (given && !attribute(call, given))) return [];
        return callsOf(call, depth + 1).map((outer) => [call, ...outer]);
      });
      return found.length > 0 || given ? found : [[]];
    };

    // ── 3. A search in the head of a page stands over its list, without figures between them ────────────────────────
    const isSearch = (node: ts.Node) =>
      isJsx(node) &&
      (app.part(node) === "HeadSearch" ||
        (app.part(node) === "Input" && attribute(node, "type")?.initializer?.getText().includes("search") === true));
    /** Whether a part draws a search field, also through the functions and components of the application. */
    const searched = new Map<ts.Node, boolean>();
    const holdsSearch = (node: ts.Node): boolean => {
      const known = searched.get(node);
      if (known !== undefined) return known;
      // a component that draws itself adds nothing
      searched.set(node, false);
      const part = isJsx(node) ? app.part(node) : undefined;
      let held = isSearch(node);
      if (!held && (part === undefined || !LAYERS.has(part))) {
        const value = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && app.declared(node, node.expression.text);
        const component =
          isJsx(node) && part === undefined && /^[A-Z]/.test(tagOf(node)) ? app.functionOf(node, tagOf(node))?.node : undefined;
        held =
          (value && isFunction(value) && holdsSearch(value)) ||
          (component !== undefined && holdsSearch(component)) ||
          (ts.forEachChild(node, (child) => holdsSearch(child) || undefined) ?? false);
      }
      searched.set(node, held);
      return held;
    };
    /** Every pane of a workspace, in each of its tabs and states. What opens beside a list is no list of this search. */
    const panesOf = (node: ts.Node | undefined, depth = 0): Jsx[] => {
      if (!node || depth > 12) return [];
      const among = (nodes: readonly (ts.Node | undefined)[]) => nodes.flatMap((next) => panesOf(next, depth + 1));
      if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return among([node.expression]);
      if (ts.isConditionalExpression(node)) return among([node.whenTrue, node.whenFalse]);
      if (ts.isBinaryExpression(node)) return among([node.left, node.right]);
      if (isFunction(node)) return among(results(node));
      if (ts.isCallExpression(node)) return ts.isIdentifier(node.expression) ? among([app.declared(node, node.expression.text)]) : [];
      if (ts.isJsxFragment(node)) return among(node.children);
      if (!isJsx(node)) return [];
      const part = app.part(node);
      if (part === "Pane") return attribute(node, "detail") ? [] : [node];
      if (part !== undefined && LAYERS.has(part)) return [];
      return among([...childrenOf(node), part === undefined ? app.functionOf(node, tagOf(node))?.node : undefined]);
    };

    /** It passes: a notice, or the button back to the start of a long list. */
    const passes = (leaf: Leaf): boolean => {
      if (leaf.of) return leaf.of.every(passes);
      const part = isJsx(leaf.node) ? app.part(leaf.node) : undefined;
      if (part === "Notice" || part === "Pending") return true;
      for (let around = leaf.node.parent; (part === "Bar" || part === "Button") && around && !isFunction(around); around = around.parent)
        if (isJsx(around) && tagOf(around) === "Show") return true;
      return false;
    };
    const inHead = new Set<string>();
    /** What a pane draws between its top and its list, and what does not pass there. */
    const overList = (pane: Jsx) => {
      const above = valueOf(attribute(pane, "above"));
      return inOrder([...(above ? [above] : []), ...childrenOf(pane)], [], 0).first.filter((leaf) => leaf.over && !passes(leaf));
    };
    const searchOver = (node: Jsx) => {
      const head = valueOf(attribute(node, "head"));
      if (!head || !holdsSearch(head)) return;
      const file = relative(workspaceRoot, node.getSourceFile().fileName);
      for (const pane of app.part(node) === "Pane" ? [node] : childrenOf(node).flatMap((child) => panesOf(child)))
        for (const leaf of attribute(pane, "controls") ? [] : overList(pane)) {
          inHead.add(file);
          if (!searchInHead.includes(file))
            report(
              leaf.node,
              `${leaf.text} stands between the search in the head and its list: put the search into a \`FilterBar\` in \`Pane controls\`, and this into \`Pane above\`.`,
            );
        }
    };

    // ── 4. Nor does a search field of its own stand in the status, in `above` or before the figures ─────────────────
    /**
     * Where a pane takes the field, also inside a row such as a `Bar`. Inside a `FilterBar` the bar's own place counts.
     * The place for filters in a `StatusRow` is right above the list as long as nothing permanent follows.
     */
    const fieldPlaces = (node: ts.Node, seen = new Set<ts.Node>([node]), inRow = false): Place[] =>
      places(node, new Set()).flatMap((place) => {
        const part = place.of && app.part(place.of);
        if (part === "Pane") return place.of && inRow && overList(place.of).length === 0 ? [] : [place];
        const row = place.of?.parent.parent;
        if (row && ts.isJsxAttribute(row) && row.name.getText() === "head") return [];
        if (!place.of || seen.has(place.of) || part === "FilterBar" || LAYERS.has(part ?? "") || /^on[A-Z]/.test(place.as ?? "")) return [];
        return fieldPlaces(place.of, seen.add(place.of), inRow || (part === "StatusRow" && place.as === "filters"));
      });
    /** Written into a `FilterBar` right there, as nearly every search is. */
    const inBar = (node: ts.Node): boolean =>
      !ts.isSourceFile(node) && ((isJsx(node) && app.part(node) === "FilterBar") || inBar(node.parent));
    const fieldWrong = (node: ts.Node, text: string) => {
      const reason = marker(node);
      if (reason) marked.push(`${relative(workspaceRoot, where(node))} ${reason}`);
      else report(node, `The search stands in ${text}, not right above its list: put it into a \`FilterBar\` in \`Pane controls\`.`);
    };
    /** A field among `nodes` with something permanent between it and the list: after it there, or `below` them. */
    const fieldBefore = (nodes: readonly ts.Node[], text: string, below = false) => {
      const leaves = inOrder(nodes, [], 0).first;
      leaves.forEach((leaf, index) => {
        if (!isJsx(leaf.node) || app.part(leaf.node) === "Section" || !holdsSearch(leaf.node)) return;
        if (below || leaves.slice(index + 1).some((next) => next.over && !passes(next))) fieldWrong(leaf.node, text);
      });
    };

    for (const [file, text] of app.texts) {
      if (!/FilterBar|HeadSearch|Pane\b|\btype="search"|\bhead=/.test(text)) continue;
      const root = app.source(file);
      if (!root) continue;
      const visit = (node: ts.Node) => {
        if (isJsx(node) && app.part(node) === "FilterBar") {
          // `statements="only"` says what is set in a row of the page's own; the page offers its filters elsewhere
          const only = attribute(node, "statements")?.initializer?.getText() === '"only"';
          const found = only ? [] : places(node, new Set());
          if (!only && found.length === 0)
            report(
              node,
              `This rule cannot read where this bar is drawn: write it into \`Pane controls\` itself, or into a function, a constant or a component that stands there.`,
            );
          for (const place of found) {
            const reason = marker(node) ?? marker(place.node);
            if (place.good && !reason) continue;
            if (place.good) report(place.node, "This bar stands in `Pane controls`, so the comment `list-bar: …` says nothing: remove it.");
            else if (reason) marked.push(`${relative(workspaceRoot, where(place.node))} ${reason}`);
            else
              report(
                place.node,
                `The search and the filters stand in ${place.text}, not right above their list: ${PLACE}. A view with several lists or none says so right above this line: \`list-bar: several lists – <which>\` or \`list-bar: no list – <what>\`.`,
              );
          }
        }
        if (isJsx(node)) searchOver(node);
        if (isSearch(node) && !inBar(node))
          for (const place of fieldPlaces(node)) if (place.as === "status" || place.as === "above") fieldWrong(place.node, place.text);
        if (isJsx(node) && app.part(node) === "Pane") {
          if (childrenOf(node).some(holdsSearch)) fieldBefore(childrenOf(node), "the children of the `Pane`");
        } else if (ts.isJsxElement(node) || ts.isJsxFragment(node))
          node.children.forEach((child, index) => {
            const before = node.children.slice(0, index);
            if (
              isJsx(child) &&
              /\bPane\b/.test(child.getText()) &&
              before.some(holdsSearch) &&
              panesOf(child).some((pane) => overList(pane).length > 0)
            )
              fieldBefore(before, "front of the `Pane`", true);
          });
        if (isJsx(node) && app.part(node) === "Pane") {
          const controls = valueOf(attribute(node, "controls"));
          if (controls)
            for (const calls of callsOf(node)) {
              for (const leaf of inOrder(childrenOf(node), calls, 0).first)
                report(leaf.node, `${leaf.text} stands between the search and its list: put it into \`Pane above\`, or into the list.`);
              // the place holds the bar alone
              for (const leaf of beside(controls, calls))
                report(leaf.node, `${leaf.text} stands beside the bar in \`Pane controls\`: put it into \`Pane above\`, or into the bar.`);
            }
        }
        ts.forEachChild(node, visit);
      };
      visit(root);
    }
    for (const file of searchInHead)
      if (!inHead.has(file))
        findings.set(file, {
          file: join(workspaceRoot, file),
          message:
            "Nothing permanent stands between a search in the head and its list here any more: remove this page from `SEARCH_IN_HEAD`.",
        });
    const kept = [...new Set(marked)];
    if (kept.length > 0)
      console.log(
        `      list-bar-place: ${kept.length} view(s) keep the bar above all:\n${kept.map((line) => `        ${line}`).join("\n")}`,
      );
    return [...app.unreadable, ...findings.values()];
  },
});

export const rule = ruleWith(SEARCH_IN_HEAD);
