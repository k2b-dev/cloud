import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots, siteRoots } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * A typed date or time that refuses its text keeps its last value, so a button that saves without asking the field
 * stores a date nobody sees. Every such field is asked before the save, in one of these ways:
 *
 * - `createTypedFields` of `@k2b/ui`: the field stands in its `<typed.Fields>`, and the save uses `typed.check()`;
 * - a native `form`, which the browser does not send (one with `noValidate`, or one that a script sends with
 *   `requestSubmit()`, does not count);
 * - its component asks the browser itself with `reportValidity()` or `checkValidity()`;
 * - `onValidityChange`, for a page that has something of its own to do with the answer.
 *
 * The rule follows a helper or a component to every use, also in other files, and the content of a component to the
 * place where that component draws its `children`. A field that applies each value at once saves nothing later; it says
 * so on its line or the line above: `refused-dates: allow <reason>`.
 */

/** The fields that take typed text, by the entry they come from: the `DatePicker` of v2 is a calendar. */
const TYPED: Record<string, readonly string[]> = {
  "@k2b/ui/v2": ["DateInput", "DateTimeInput", "TimeInput"],
  "@k2b/ui": ["DatePicker", "DateRangePicker", "TimeInput"],
};
const ALLOWED = /refused-dates: allow \w/;

type Module = {
  file: string;
  source: string;
  sourceFile: ts.SourceFile;
  findings: Finding[];
  /** Local names of imports: where they come from and the name they have there. */
  imports: Map<string, { from: string; name: string }>;
};
type JsxTag = ts.JsxElement | ts.JsxSelfClosingElement;

const openingOf = (node: JsxTag) => (ts.isJsxElement(node) ? node.openingElement : node);
const tagOf = (node: JsxTag) => openingOf(node).tagName.getText();
const hasAttribute = (node: JsxTag, name: string) =>
  openingOf(node).attributes.properties.some((property) => ts.isJsxAttribute(property) && property.name.getText() === name);
const some = (node: ts.Node, test: (node: ts.Node) => boolean): boolean =>
  test(node) || (ts.forEachChild(node, (child) => some(child, test) || undefined) ?? false);
/** The name of a function or of the value that holds one: a component or a helper. */
const declaredName = (node: ts.Node) =>
  (ts.isFunctionDeclaration(node) || (ts.isVariableDeclaration(node) && node.initializer && !ts.isCallExpression(node.initializer))) &&
  node.name &&
  ts.isIdentifier(node.name)
    ? node.name.text
    : undefined;
const isMethodCall = (node: ts.Node, ...names: string[]) =>
  ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && names.includes(node.expression.name.text);

const createProject = (workspaceRoot: string) => {
  const files = [...packageRoots, ...siteRoots]
    .flatMap((dir) => listFiles(join(workspaceRoot, dir), /\.tsx?$/))
    .filter((file) => !isTestFile(file) && !/[\\/]test[\\/]/.test(file.slice(workspaceRoot.length)))
    .sort();
  const sources = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));
  const modules = new Map<string, Module>();

  /** The file a relative or `@/` specifier names; anything else keeps its name, such as `@k2b/ui/v2`. */
  const locate = (from: string, specifier: string) => {
    const src = /^(.*?[\\/]src)[\\/]/.exec(from)?.[1];
    const base = specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : specifier.startsWith("@/") && src
        ? join(src, specifier.slice(2))
        : undefined;
    if (!base) return specifier;
    return (
      [base, `${base}.tsx`, `${base}.ts`, join(base, "index.tsx"), join(base, "index.ts")].find((file) => sources.has(file)) ?? specifier
    );
  };
  const read = (file: string): Module | undefined => {
    const known = modules.get(file);
    const source = sources.get(file);
    if (known || source === undefined) return known;
    const { sourceFile, findings } = parseSource(file, source);
    const imports: Module["imports"] = new Map();
    const collect = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const from = locate(file, node.moduleSpecifier.text);
        const { name, namedBindings } = node.importClause ?? {};
        if (name) imports.set(name.text, { from, name: "default" });
        if (namedBindings && ts.isNamedImports(namedBindings))
          for (const each of namedBindings.elements) imports.set(each.name.text, { from, name: (each.propertyName ?? each.name).text });
      }
      // const Panel = lazy(() => import("./Panel"))
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const loaded = /\bimport\(\s*["']([^"']+)["']\s*\)(?:[\s\S]*?\bdefault:\s*\w+\.(\w+))?/.exec(node.initializer.getText());
        if (loaded?.[1] && ts.isCallExpression(node.initializer))
          imports.set(node.name.text, { from: locate(file, loaded[1]), name: loaded[2] ?? "default" });
      }
      ts.forEachChild(node, collect);
    };
    collect(sourceFile);
    const module = { file, source, sourceFile, findings, imports };
    modules.set(file, module);
    return module;
  };

  /** The names a file gives one of its own declarations to other files. */
  const exportedAs = (module: Module, name: string) => {
    const names: string[] = [];
    for (const statement of module.sourceFile.statements) {
      const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
      const exported = modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
      const declared = ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.some((declaration) => declaration.name.getText() === name)
        : ts.isFunctionDeclaration(statement) && statement.name?.text === name;
      if (exported && declared)
        names.push(modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword) ? "default" : name);
      if (ts.isExportAssignment(statement) && statement.expression.getText() === name) names.push("default");
      if (
        ts.isExportDeclaration(statement) &&
        !statement.moduleSpecifier &&
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause)
      )
        for (const each of statement.exportClause.elements) if ((each.propertyName ?? each.name).text === name) names.push(each.name.text);
    }
    return names;
  };

  /** Where the name of a helper or a component is drawn in a file: `<Name …>`, `name(…)` or `{name}`. */
  const drawnIn = (module: Module, name: string) => {
    const places: ts.Node[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && node.text === name) {
        const { parent } = node;
        if (ts.isJsxOpeningElement(parent) && parent.tagName === node) places.push(parent.parent);
        else if (ts.isJsxSelfClosingElement(parent) && parent.tagName === node) places.push(parent);
        else if ((ts.isCallExpression(parent) || ts.isJsxExpression(parent)) && parent.expression === node) places.push(parent);
      }
      ts.forEachChild(node, visit);
    };
    visit(module.sourceFile);
    return places.map((node) => ({ module, node }));
  };
  /** Every place where a declaration of a file is drawn, in this file and in those that import it. */
  const drawnAt = (module: Module, name: string) => {
    const places = drawnIn(module, name);
    for (const exported of exportedAs(module, name))
      for (const file of files) {
        // most files never name it: only the others are worth parsing
        const wanted = exported === "default" ? "import" : exported;
        if (file === module.file || !file.endsWith("x") || !sources.get(file)?.includes(wanted)) continue;
        if (
          exported === "default" &&
          !sources.get(file)?.includes(
            module.file
              .split(/[\\/]/)
              .at(-1)!
              .replace(/\.tsx?$/, ""),
          )
        )
          continue;
        const importer = read(file);
        for (const [local, from] of importer?.imports ?? [])
          if (importer && from.from === module.file && from.name === exported) places.push(...drawnIn(importer, local));
      }
    return places;
  };
  /** The declaration a tag names, in this file or in the one it is imported from. */
  const declarationOf = (module: Module, name: string): { module: Module; node: ts.Node } | undefined => {
    const imported = module.imports.get(name);
    const home = imported ? read(imported.from) : module;
    if (!home) return undefined;
    let found: ts.Node | undefined;
    const visit = (node: ts.Node): void => {
      const own = declaredName(node);
      if (own && (imported ? exportedAs(home, own).includes(imported.name) : own === name)) found ??= node;
      if (!found) ts.forEachChild(node, visit);
    };
    visit(home.sourceFile);
    return found && { module: home, node: found };
  };
  return { files, sources, read, drawnAt, declarationOf };
};

/** Whether something asks the field at `node` before a save, on its way out through elements, components and files. */
const isAsked = (project: ReturnType<typeof createProject>, module: Module, node: ts.Node, seen: Set<ts.Node>): boolean => {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isJsxElement(at)) {
      const tag = tagOf(at);
      if (tag === "form" && !hasAttribute(at, "noValidate")) {
        // A key listener of its own that sends the form runs before the field has read its text, so the browser finds
        // nothing to refuse: here the fields must be asked inside the form.
        return !some(at, (call) => isMethodCall(call, "requestSubmit"));
      }
      if (tag.endsWith(".Fields")) {
        const owner = tag.slice(0, -".Fields".length);
        const asks = (call: ts.Node) =>
          ts.isCallExpression(call) && call.expression.getText() === `${owner}.check` && !ts.isExpressionStatement(call.parent);
        if (some(module.sourceFile, asks)) return true;
      }
      const component = /^[A-Z]\w*$/.test(tag) ? project.declarationOf(module, tag) : undefined;
      if (component && !seen.has(component.node)) {
        seen.add(component.node);
        let asked = false;
        const visit = (inner: ts.Node): void => {
          if (ts.isJsxExpression(inner) && inner.expression && /(?:^|\.)children$/.test(inner.expression.getText()))
            asked ||= isAsked(project, component.module, inner, new Set(seen));
          ts.forEachChild(inner, visit);
        };
        visit(component.node);
        if (asked) return true;
      }
    }
    const name = declaredName(at);
    if (!name) continue;
    if (some(at, (call) => isMethodCall(call, "reportValidity", "checkValidity"))) return true;
    if (seen.has(at)) return false;
    seen.add(at);
    const places = project.drawnAt(module, name);
    // its uses say where it stands: each of them asks, or one of them saves unasked
    if (places.length) return places.every((place) => isAsked(project, place.module, place.node, new Set(seen)));
  }
  return false;
};

export const rule: Rule = {
  name: "refused-dates",
  description: "A page that saves typed dates and times asks the fields first, so it never stores a date the field does not show",
  run: async ({ workspaceRoot }) => {
    const project = createProject(workspaceRoot);
    const library = join(workspaceRoot, "packages/ui");
    const findings: Finding[] = [];
    for (const file of project.files) {
      // the library's own parts pass the answer on; its pages of examples do not save
      if (!file.endsWith(".tsx") || !relative(library, file).startsWith("..")) continue;
      if (!/\b(?:Date|Time|DateTime)Input\b|\bDate(?:Range)?Picker\b/.test(project.sources.get(file) ?? "")) continue;
      const module = project.read(file);
      if (!module) continue;
      const typed = new Map([...module.imports].filter(([, { from, name }]) => TYPED[from]?.includes(name)));
      if (typed.size === 0) continue;
      findings.push(...module.findings);
      const lines = module.source.split("\n");
      const visit = (node: ts.Node): void => {
        if ((ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && typed.has(tagOf(node))) {
          const line = module.sourceFile.getLineAndCharacterOfPosition(node.getStart(module.sourceFile)).line + 1;
          const allowed = lines.slice(Math.max(0, line - 2), line).some((text) => ALLOWED.test(text));
          // these take a day only from the calendar
          const picksOnly = hasAttribute(node, "appearance") || hasAttribute(node, "withTime");
          if (!allowed && !picksOnly && !hasAttribute(node, "onValidityChange") && !isAsked(project, module, node, new Set()))
            findings.push({
              file,
              line,
              message: `<${tagOf(node)}> keeps its last value while it refuses typed text, and nothing asks it before the save, so the page stores a date the field does not show. Put it in <typed.Fields> of \`const typed = createTypedFields()\` and start the save with \`if (!typed.check()) return;\`. A native <form> asks by itself. A field that applies every value at once says \`refused-dates: allow <reason>\` on the line above.`,
            });
        }
        ts.forEachChild(node, visit);
      };
      visit(module.sourceFile);
    }
    return findings;
  },
};
