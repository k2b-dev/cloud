/**
 * Code, the accounts of objects and the accounts of people with rights of their own only read what is public. A shared
 * condition that names the column `permission` matches public entries for them, whatever level these give. So the query
 * may not read the level from the entry: a public entry with Edit would let the key of an object write. This rule finds
 * such a query and names the function to use, `buildAccessPrincipalPermission()`.
 *
 * What counts: the level of the entry (`a.permission`, a bare `permission`, `a.*`) in the `SELECT` in which the shared
 * condition stands, compared with more than View, sorted by, aggregated or returned. What does not: `<> 'none'`,
 * `>= 'read'`, the list of all three levels, and the level of an entry in another `SELECT` of the statement.
 *
 * Applications wrap the shared functions and use the wrapper in other files. So the rule puts the SQL text together as
 * the code does: through constants, functions with their arguments, objects, conditions and imports inside a package.
 * What it finds there and cannot read counts as the level of the entry, unless it is `null`, so the query is reported.
 *
 * It stays silent where it does not find the shared condition in the query at all: behind a wrapper that one package
 * exports to another, a class or `await import()`, in what an async function returns, in a parameter with neither a
 * type nor a default value, or assigned to a member of an object, as in `parts.match = …`. It also misses a level that
 * another `SELECT` reads, that leaves the database as a whole row, as in `to_jsonb(a)`, or whose name is only known
 * when the code runs, as in `sql(column)`.
 *
 * {@link ALLOWED} holds the queries that never ask for such an account.
 */
import { readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, listPackageFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const MESSAGE =
  "reads the level of the access entry itself in a query whose shared condition also matches public entries for accounts that may only read them, so a public entry with Edit would let the key of an object write. Take the level from buildAccessPrincipalPermission() (docs: identity/authorization#filter-lists-in-sql)";

type Allowed = { count: number; why: string };
export const ALLOWED: Readonly<Record<string, Allowed>> = {
  "apps/cloud/services/pulse/src/service/access-control.ts": {
    count: 1,
    why: "asks for a person only, who gets the level of a public entry",
  },
};

const CONDITIONS = new Set(["buildAccessPrincipalCondition", "buildAccessPrincipalTierConditions"]);
const LEVEL = "buildAccessPrincipalPermission";
const MAX_DEPTH = 40;
/** Stands in the SQL for everything that the code does not show, and can be any alias, as in `sql(`${alias}.permission`)`. */
const ANY = "any_name";
/** SQL that can bind an entry or read its level. */
const ENTRY = /\bpermission\b|\bauth\.access\b|\*/i;
const CHOICES = new Set([ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.QuestionQuestionToken]);

/** What the parameters of the functions around an expression stand for. */
type Env = ReadonlyMap<ts.Node, Bound>;
type Bound = { node: ts.Node; env: Env };
type Value =
  | (Bound & { kind: "node" })
  /** A shared condition with a level column. Of its tiers, only `public` matches a public entry. */
  | { kind: "match"; column: string; tiers: boolean }
  | { kind: "level" };
type FunctionNode = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration;
type Declaration = { path: readonly string[]; value?: ts.Node; parameter?: ts.ParameterDeclaration; from?: string };
/** What a piece of code holds itself, and the other pieces that it names. */
type Facts = { condition: boolean; entry: boolean; names: ts.Node[] };
type Module = {
  file: string;
  source: ts.SourceFile;
  scopes: Map<ts.Node, Map<string, Declaration>>;
  /** Later values of a variable: `where = …` and `where.push(…)`. */
  assigned: Map<string, { target: ts.Identifier; value: ts.Node }[]>;
  calls: Map<string, ts.CallExpression[]>;
  /** The text of every `type` and `interface`. */
  types: Map<string, string>;
  /** `export { a as b } from "…"` by the outer name, and the files of `export * from "…"`. */
  exported: Map<string, { name: string; from?: string }>;
  stars: string[];
};

const NO_ENV: Env = new Map();
/** The folder that holds the `src` of a file, such as `apps/cloud/services/spaces/`. */
const packageOf = (file: string): string => /^(.*?\/)src\//.exec(file)?.[1] ?? dirname(file);
const isFunction = (node: ts.Node): node is FunctionNode =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node);
const isAsync = (fn: FunctionNode): boolean => fn.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword) === true;
const lastName = (node: ts.Node): string | undefined =>
  ts.isIdentifier(node) ? node.text : ts.isPropertyAccessExpression(node) ? node.name.text : undefined;
const nameText = (name: ts.PropertyName | ts.BindingName | undefined): string | undefined =>
  name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;

/** The text of a string, with {@link ANY} for what is put into it, and for everything that is no string. */
const spelled = (node: ts.Node): string => {
  if (ts.isStringLiteralLike(node)) return node.text;
  return ts.isTemplateExpression(node)
    ? [node.head, ...node.templateSpans.map(({ literal }) => literal)].map(({ text }) => text).join(ANY)
    : ANY;
};

const readModule = (file: string, text: string): Module => {
  const { sourceFile: source } = parseSource(file, text);
  const module: Module = {
    file,
    source,
    scopes: new Map(),
    assigned: new Map(),
    calls: new Map(),
    types: new Map(),
    exported: new Map(),
    stars: [],
  };
  const add = <T>(map: Map<string, T[]>, name: string, value: T) => map.set(name, [...(map.get(name) ?? []), value]);
  const declare = (scope: ts.Node, name: ts.BindingName, declaration: Declaration) => {
    if (ts.isIdentifier(name)) {
      const names = module.scopes.get(scope) ?? new Map<string, Declaration>();
      module.scopes.set(scope, names.set(name.text, declaration));
      return;
    }
    for (const element of name.elements) {
      if (!ts.isBindingElement(element)) continue;
      // An element of an array stands for the whole array.
      const key = ts.isObjectBindingPattern(name) && !element.dotDotDotToken ? nameText(element.propertyName ?? element.name) : undefined;
      declare(scope, element.name, key ? { ...declaration, path: [...declaration.path, key] } : declaration);
    }
  };
  const visit = (node: ts.Node, scope: ts.Node): void => {
    let inner = scope;
    if (ts.isBlock(node) || isFunction(node) || ts.isCaseBlock(node) || ts.isForOfStatement(node) || ts.isForStatement(node)) inner = node;
    if (ts.isFunctionDeclaration(node) && node.name) declare(scope, node.name, { path: [], value: node });
    if (ts.isParameter(node)) declare(scope, node.name, { path: [], parameter: node });
    if (ts.isVariableDeclaration(node)) {
      const loop = node.parent.parent;
      declare(scope, node.name, { path: [], value: node.initializer ?? (ts.isForOfStatement(loop) ? loop.expression : undefined) });
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named))
        for (const item of named.elements)
          declare(scope, item.name, { path: [(item.propertyName ?? item.name).text], from: node.moduleSpecifier.text });
      if (named && ts.isNamespaceImport(named)) declare(scope, named.name, { path: [], from: node.moduleSpecifier.text });
    }
    if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) module.types.set(node.name.text, node.getText(source));
    if (ts.isExportDeclaration(node)) {
      const from = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
      if (node.exportClause && ts.isNamedExports(node.exportClause))
        for (const item of node.exportClause.elements)
          module.exported.set(item.name.text, { name: (item.propertyName ?? item.name).text, from });
      else if (from) module.stars.push(from);
    }
    if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      add(module.assigned, node.left.text, { target: node.left, value: node.right });
    if (ts.isCallExpression(node)) {
      const name = lastName(node.expression);
      if (name) add(module.calls, name, node);
      if (name === "push" && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression))
        for (const value of node.arguments)
          add(module.assigned, node.expression.expression.text, { target: node.expression.expression, value });
    }
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, source);
  return module;
};

/** What a function returns. An async one returns a promise, which is no SQL. */
const returned = (fn: FunctionNode): ts.Node[] => {
  if (!fn.body || isAsync(fn)) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const out: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (isFunction(node)) return;
    if (ts.isReturnStatement(node) && node.expression) out.push(node.expression);
    ts.forEachChild(node, visit);
  };
  visit(fn.body);
  return out;
};

/** SQL text as the code puts it together. `marks` are the shared conditions in it, `pieces` say where the text comes from. */
type Query = { text: string; marks: { at: number; column: string }[]; pieces: { at: number; node: ts.Node; from: number }[] };

/** Puts SQL together from the sources of a repository, also from what the callers of a function pass to it as SQL. */
class Reader {
  readonly #modules = new Map<string, Module>();
  /** What is being read right now, so nothing is read inside itself. */
  readonly #reading: Bound[] = [];
  readonly #writing: Bound[] = [];
  /** The names being written. One can stand in its own value, as in `where = sql`${where} AND …``. */
  readonly #spelling = new Set<Declaration>();
  readonly #passed = new Map<ts.ParameterDeclaration, { node: ts.Node; callee?: ts.Node }[]>();
  readonly #known = new Map<Declaration, Value[]>();
  readonly #calling: FunctionNode[] = [];
  readonly #facts = new Map<ts.Node, Facts>();
  readonly #reached = { condition: new Map<ts.Node, boolean>(), entry: new Map<ts.Node, boolean>() };
  readonly #packages: ReadonlyMap<string, string[]>;
  readonly #sqlTypes = new Map<string, boolean>();
  constructor(readonly sources: ReadonlyMap<string, string>) {
    this.#packages = Map.groupBy(sources.keys(), packageOf);
  }

  module(file: string): Module | undefined {
    const known = this.#modules.get(file);
    const text = this.sources.get(file);
    if (known || text === undefined) return known;
    const module = readModule(file, text);
    this.#modules.set(file, module);
    return module;
  }

  #import(from: string, file: string): Module | undefined {
    const base = from.startsWith("@/") ? join(packageOf(file), "src", from.slice(2)) : from.startsWith(".") && join(dirname(file), from);
    if (!base) return undefined;
    const path = normalize(base);
    const found = [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`, `${path}/index.tsx`].find((name) => this.sources.has(name));
    return found ? this.module(found) : undefined;
  }

  /** Where a name that a file exports is declared. */
  #exported(module: Module | undefined, name: string, depth = 0): { declaration: Declaration; module: Module } | undefined {
    if (!module || depth > MAX_DEPTH) return undefined;
    const renamed = module.exported.get(name);
    if (renamed?.from) return this.#exported(this.#import(renamed.from, module.file), renamed.name, depth + 1);
    const declaration = module.scopes.get(module.source)?.get(renamed?.name ?? name);
    if (declaration) return this.#origin(declaration, module, depth + 1);
    for (const from of module.stars) {
      const found = this.#exported(this.#import(from, module.file), name, depth + 1);
      if (found) return found;
    }
    return undefined;
  }

  /** The declaration behind an import. */
  #origin(declaration: Declaration, module: Module, depth = 0): { declaration: Declaration; module: Module } | undefined {
    const [name] = declaration.path;
    if (!declaration.from) return { declaration, module };
    return name ? this.#exported(this.#import(declaration.from, module.file), name, depth) : undefined;
  }

  /** The declaration that a name stands for, or the member of `import * as` that `name.member` stands for. */
  #lookup(node: ts.Identifier | ts.PropertyAccessExpression): { declaration: Declaration; module: Module } | undefined {
    const name = ts.isIdentifier(node) ? node : node.expression;
    const module = this.module(node.getSourceFile().fileName);
    const declaration = module && ts.isIdentifier(name) ? this.#declaration(name, module) : undefined;
    if (!module || !declaration) return undefined;
    if (ts.isIdentifier(node)) return this.#origin(declaration, module);
    return declaration.from && !declaration.path.length
      ? this.#exported(this.#import(declaration.from, module.file), node.name.text)
      : undefined;
  }

  /**
   * Whether a shared condition can come out of a piece of code, or with `entry` also other SQL about an access entry,
   * through everything that the code names. It is quick and says yes too often; the rest of the code is not read at all.
   */
  reaches(goal: "condition" | "entry", root: ts.Node): boolean {
    const answers = this.#reached[goal];
    const seen = new Set<ts.Node>([root]);
    let found = false;
    for (const node of seen) {
      const known = answers.get(node);
      const facts = this.#factsOf(node);
      found = known ?? facts[goal];
      if (found) break;
      if (known === undefined) for (const next of facts.names) seen.add(next);
    }
    if (found) answers.set(root, true);
    else for (const node of seen) answers.set(node, false);
    return found;
  }

  #factsOf(root: ts.Node): Facts {
    const known = this.#facts.get(root);
    if (known) return known;
    const facts: Facts = { condition: false, entry: false, names: [] };
    this.#facts.set(root, facts);
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node) || ts.isAwaitExpression(node) || (isFunction(node) && isAsync(node))) return;
      if (ts.isTaggedTemplateExpression(node) && ENTRY.test(node.template.getText())) facts.entry = true;
      // A name for `sql("a.permission")` or `sql.unsafe("a.permission")`.
      if ((ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) && /\bpermission\b/.test(spelled(node))) facts.entry = true;
      // `permission: null` says something about entries, too.
      if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && nameText(node.name) === "permission")
        facts.entry = true;
      if (ts.isPropertyAssignment(node)) return visit(node.initializer);
      if (!ts.isPropertyAccessExpression(node) && !ts.isIdentifier(node)) return ts.forEachChild(node, visit);
      const shared = this.#sharedName(node);
      if (shared) {
        facts.entry = true;
        facts.condition ||= CONDITIONS.has(shared);
        return;
      }
      const { declaration, module } = this.#lookup(node) ?? {};
      if (declaration?.value) facts.names.push(declaration.value);
      if (declaration?.parameter && module) facts.names.push(...this.#passes(declaration.parameter, module).map((passed) => passed.node));
      if (module && ts.isIdentifier(node)) facts.names.push(...(module.assigned.get(node.text) ?? []).map(({ value }) => value));
      if (ts.isPropertyAccessExpression(node)) visit(node.expression);
    };
    visit(root);
    return facts;
  }

  #declaration(name: ts.Identifier, module: Module): Declaration | undefined {
    for (let scope: ts.Node | undefined = name.parent; scope; scope = scope.parent) {
      const found = module.scopes.get(scope)?.get(name.text);
      if (found) return found;
    }
    return undefined;
  }

  #declared({ path, value, parameter }: Declaration, module: Module, env: Env, depth: number): Value[] {
    if (value) return this.#path(this.values(value, env, depth), path, depth);
    if (!parameter) return [];
    const bound = env.get(parameter);
    if (bound) return this.#path(this.values(bound.node, bound.env, depth), path, depth);
    const initial = parameter.initializer ? this.values(parameter.initializer, env, depth) : [];
    const passed = this.#passes(parameter, module).flatMap(({ node, callee }) => {
      if (!this.reaches("entry", node)) return [];
      // Another function can have the same name.
      const called =
        !callee || this.values(callee, NO_ENV, depth + 1).some((found) => found.kind === "node" && found.node === parameter.parent);
      return called ? this.values(node, NO_ENV, depth + 1) : [];
    });
    return this.#path([...initial, ...passed], path, depth);
  }

  /** Whether a type can hold a piece of SQL. Most parameters are plain values, and nobody has to look up their callers. */
  #typeHoldsSql(type: string, module: Module): boolean {
    if (/\b(?:SQLQuery|AccessPrincipalColumns|AccessPrincipalTierConditions|ReturnType)\b/.test(type)) return true;
    return [...new Set(type.match(/\b[A-Z]\w*/g))].some((name) => {
      const imported = module.scopes.get(module.source)?.get(name);
      const home = imported?.from ? this.#import(imported.from, module.file) : module;
      const text = home?.types.get(imported?.path[0] ?? name);
      if (!home || !text) return false;
      const key = `${home.file}:${name}`;
      const known = this.#sqlTypes.get(key);
      if (known !== undefined) return known;
      // A type that names itself holds SQL only through another member.
      this.#sqlTypes.set(key, false);
      const holds = this.#typeHoldsSql(text, home);
      this.#sqlTypes.set(key, holds);
      return holds;
    });
  }

  /** What the calls of a function pass for one of its parameters, with the called name unless it is a callback. */
  #passes(parameter: ts.ParameterDeclaration, module: Module): { node: ts.Node; callee?: ts.Node }[] {
    const known = this.#passed.get(parameter);
    const fn = parameter.parent;
    if (known || !isFunction(fn)) return known ?? [];
    const holder = fn.parent;
    const out: { node: ts.Node; callee?: ts.Node }[] = [];
    const name = nameText(ts.isVariableDeclaration(holder) || ts.isPropertyAssignment(holder) ? holder.name : fn.name);
    // A callback, as in `parts.map((part) => …)`, gets something of the receiver or of the other arguments.
    if (ts.isCallExpression(holder)) {
      if (ts.isPropertyAccessExpression(holder.expression)) out.push({ node: holder.expression.expression });
      out.push(...holder.arguments.flatMap((node) => (node === fn ? [] : [{ node }])));
    } else if (name && (parameter.type ? this.#typeHoldsSql(parameter.type.getText(), module) : parameter.initializer)) {
      const index = fn.parameters.indexOf(parameter);
      for (const file of this.#packages.get(packageOf(module.file)) ?? [])
        if (this.sources.get(file)?.includes(name))
          for (const call of this.module(file)?.calls.get(name) ?? []) {
            const node = call.arguments[index];
            if (node) out.push({ node, callee: call.expression });
          }
    }
    this.#passed.set(parameter, out);
    return out;
  }

  #path(values: Value[], path: readonly string[], depth: number): Value[] {
    return path.reduce((current, name) => current.flatMap((value) => this.#property(value, name, depth)), values);
  }

  #property(value: Value, name: string, depth: number): Value[] {
    if (value.kind === "match") return value.tiers && name === "public" ? [{ ...value, tiers: false }] : [];
    if (value.kind === "level" || !ts.isObjectLiteralExpression(value.node)) return [];
    for (const property of value.node.properties.toReversed()) {
      if (ts.isSpreadAssignment(property)) {
        const found = this.values(property.expression, value.env, depth + 1).flatMap((part) => this.#property(part, name, depth + 1));
        if (found.length) return found;
      } else if (nameText(property.name) === name) return this.#member(property, value.env, depth);
    }
    return [];
  }

  #member(property: ts.ObjectLiteralElementLike, env: Env, depth: number): Value[] {
    if (ts.isPropertyAssignment(property)) return this.values(property.initializer, env, depth + 1);
    if (ts.isShorthandPropertyAssignment(property)) return this.values(property.name, env, depth + 1);
    if (ts.isSpreadAssignment(property)) return this.values(property.expression, env, depth + 1);
    return ts.isMethodDeclaration(property) ? [{ kind: "node", node: property, env }] : [];
  }

  /**
   * What an expression can stand for: templates, objects, functions and shared conditions. One that cannot be followed
   * stands for itself, so nobody takes it for nothing.
   */
  values(node: ts.Node, env: Env, depth: number): Value[] {
    if (depth > MAX_DEPTH || this.#reading.some((open) => open.node === node && open.env === env)) return [];
    this.#reading.push({ node, env });
    const found = this.#values(node, env, depth);
    this.#reading.pop();
    return found.length ? found : [{ kind: "node", node, env }];
  }

  #values(node: ts.Node, env: Env, depth: number): Value[] {
    if (ts.isAwaitExpression(node)) return [];
    const next = (child: ts.Node) => this.values(child, env, depth + 1);
    const named = ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) ? this.#lookup(node) : undefined;
    if (named) {
      const { declaration, module } = named;
      // Outside a call, a name always stands for the same values.
      const known = env.size ? undefined : this.#known.get(declaration);
      if (known) return known;
      const found = this.#declared(declaration, module, env, depth);
      if (ts.isIdentifier(node))
        for (const { target, value } of module.assigned.get(node.text) ?? [])
          if (this.#declaration(target, module) === declaration) found.push(...next(value));
      if (!env.size && this.#reading.length === 1) this.#known.set(declaration, found);
      return found;
    }
    if (ts.isCallExpression(node)) return this.#call(node, env, depth);
    if (ts.isPropertyAccessExpression(node)) return next(node.expression).flatMap((value) => this.#property(value, node.name.text, depth));
    if (ts.isElementAccessExpression(node))
      return next(node.expression).flatMap((value) =>
        value.kind === "node" && ts.isObjectLiteralExpression(value.node)
          ? value.node.properties.flatMap((property) => this.#member(property, value.env, depth))
          : [value],
      );
    if (ts.isConditionalExpression(node)) return [...next(node.whenTrue), ...next(node.whenFalse)];
    if (ts.isBinaryExpression(node)) return CHOICES.has(node.operatorToken.kind) ? [...next(node.left), ...next(node.right)] : [];
    if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((element) => next(element));
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSpreadElement(node)
    )
      return next(node.expression);
    return [{ kind: "node", node, env }];
  }

  #call(node: ts.CallExpression, env: Env, depth: number): Value[] {
    const shared = this.#sharedName(node.expression);
    if (shared === LEVEL) return [{ kind: "level" }];
    if (shared) return this.#columns(node, env, depth).map((column) => ({ kind: "match", column, tiers: shared.includes("Tier") }));
    const callees = this.values(node.expression, env, depth + 1).flatMap((value) =>
      value.kind === "node" && isFunction(value.node) && this.reaches("entry", value.node) ? [{ fn: value.node, env: value.env }] : [],
    );
    if (callees.length)
      return callees.flatMap(({ fn, env: outer }) => {
        // A function that builds a tree calls itself; two rounds show everything that it can put in.
        if (this.#calling.filter((running) => running === fn).length > 1) return [];
        const inner = new Map(outer);
        for (const [index, parameter] of fn.parameters.entries()) {
          const argument = node.arguments[index];
          if (argument) inner.set(parameter, { node: argument, env });
        }
        this.#calling.push(fn);
        const results = returned(fn).flatMap((value) => this.values(value, inner, depth + 1));
        this.#calling.pop();
        return results;
      });
    // `parts.map(…)`, `sql.join(…)`, a function that says nothing about entries: anything passed to it can end up in the result.
    const receiver = ts.isPropertyAccessExpression(node.expression) ? [node.expression.expression] : [];
    return [...receiver, ...node.arguments].flatMap((part) =>
      this.values(part, env, depth + 1).flatMap((value) =>
        value.kind === "node" && isFunction(value.node)
          ? returned(value.node).flatMap((result) => this.values(result, value.env, depth + 1))
          : [value],
      ),
    );
  }

  /** The name of a shared function, also when a file imports it under another one. */
  #sharedName(callee: ts.Node): string | undefined {
    const name = lastName(callee);
    const module = ts.isIdentifier(callee) ? this.module(callee.getSourceFile().fileName) : undefined;
    const declaration = module && ts.isIdentifier(callee) ? this.#declaration(callee, module) : undefined;
    const original = declaration?.from ? declaration.path[0] : name;
    return original && (original === LEVEL || CONDITIONS.has(original)) ? original : undefined;
  }

  /** The level columns that a shared condition names: none for `null`, and {@link ANY} for one that cannot be read. */
  #columns(node: ts.CallExpression, env: Env, depth: number): string[] {
    const [argument] = node.arguments;
    let found: (Value | undefined)[] = argument ? this.values(argument, env, depth + 1) : [undefined];
    for (const name of ["columns", "permission"])
      found = found.flatMap((value) => {
        const inner = value ? this.#property(value, name, depth) : [];
        return inner.length ? inner : [undefined];
      });
    return found.flatMap((value) => {
      if (value?.kind !== "node") return [ANY];
      if (value.node.kind === ts.SyntaxKind.NullKeyword) return [];
      return [ts.isTaggedTemplateExpression(value.node) ? this.#text(value.node, value.env, depth).text.trim() : ANY];
    });
  }

  #text(template: ts.TaggedTemplateExpression, env: Env, depth: number): Query {
    const out: Query = { text: "", marks: [], pieces: [] };
    if (this.#writing.some((open) => open.node === template && open.env === env)) return out;
    this.#writing.push({ node: template, env });
    const source = template.getSourceFile().text;
    const write = (node: ts.Node, from: number, to: number) => {
      out.pieces.push({ at: out.text.length, node, from });
      out.text += source.slice(from, to);
    };
    const { template: body } = template;
    if (ts.isNoSubstitutionTemplateLiteral(body)) {
      write(body, body.getStart() + 1, body.end - 1);
    } else write(body.head, body.head.getStart() + 1, body.head.end - 2);
    for (const span of ts.isTemplateExpression(body) ? body.templateSpans : []) {
      const name = ts.isIdentifier(span.expression) ? this.#lookup(span.expression)?.declaration : undefined;
      const read = !(name && this.#spelling.has(name)) && this.reaches("entry", span.expression);
      if (name && read) this.#spelling.add(name);
      if (!read) out.text += ` ${ANY} `;
      for (const value of read ? this.values(span.expression, env, depth + 1) : []) {
        if (value.kind === "match") {
          out.marks.push({ at: out.text.length, column: value.column });
          out.text += " MATCHES ";
        } else if (value.kind === "level") out.text += " GIVEN ";
        else if (ts.isTaggedTemplateExpression(value.node)) {
          const part = this.#text(value.node, value.env, depth + 1);
          const at = out.text.length + 1;
          out.marks.push(...part.marks.map((mark) => ({ ...mark, at: mark.at + at })));
          out.pieces.push(...part.pieces.map((piece) => ({ ...piece, at: piece.at + at })));
          out.text += ` ${part.text} `;
        } else {
          out.pieces.push({ at: out.text.length + 1, node: value.node, from: value.node.getStart() });
          out.text += ` ${spelled(value.node)} `;
        }
      }
      if (name && read) this.#spelling.delete(name);
      write(span.literal, span.literal.getStart() + 1, span.literal.end - (span.literal.kind === ts.SyntaxKind.TemplateTail ? 1 : 2));
    }
    this.#writing.pop();
    return out;
  }

  query(template: ts.TaggedTemplateExpression): Query {
    return this.#text(template, NO_ENV, 0);
  }

  /** Whether a shared condition in this file names a level column, or gets its columns from elsewhere. */
  matchesPublic(file: string): boolean {
    const calls = [...(this.module(file)?.calls.values() ?? [])].flat();
    return calls.some((call) => {
      const shared = this.#sharedName(call.expression);
      return shared !== undefined && shared !== LEVEL && this.#columns(call, NO_ENV, 0).length > 0;
    });
  }
}

type Range = { start: number; end: number };

/** The `SELECT`s around a place, from the inside out: the parentheses, cut at a `UNION`. */
const selectsAround = (text: string, at: number): Range[] => {
  const out: Range[] = [];
  let start = at;
  let end = at;
  for (;;) {
    for (let depth = 0; start > 0; start--) {
      const char = text[start - 1];
      if (char === ")") depth++;
      if (char === "(" && depth-- === 0) break;
    }
    for (let depth = 0; end < text.length; end++) {
      const char = text[end];
      if (char === "(") depth++;
      if (char === ")" && depth-- === 0) break;
    }
    const range = { start, end };
    let depth = 0;
    for (const match of text.slice(start, end).matchAll(/[()]|\b(?:UNION|EXCEPT|INTERSECT)\b/gi)) {
      const place = start + match.index;
      if (match[0] === "(") depth++;
      else if (match[0] === ")") depth--;
      else if (depth === 0 && place < at) range.start = place + match[0].length;
      else if (depth === 0 && range.end === end) range.end = place;
    }
    out.push(range);
    if (start === 0) return out;
    start--;
    end++;
  }
};

const FINE_AFTER = new RegExp(
  `^\\s*(?:(?:=|<>|!=|>)\\s*'none'|>=\\s*'read'|IN\\s*\\(\\s*(?=[^)]*'read')(?=[^)]*'write')(?=[^)]*'admin')[^)]*\\)|IS\\s+(?:NOT\\s+)?NULL\\b)`,
  "i",
);
const FINE_BEFORE = /'none'(?:::[\w.]+)?\s*(?:=|<>|!=|<)\s*$/i;

/** The places of a query that read the level of the entry which its shared condition matches. */
const levelReads = ({ text: original, marks }: Query): number[] => {
  // Comments and the brackets in a string say nothing about the query.
  const text = original
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, (comment) => " ".repeat(comment.length))
    .replace(/'[^'\n]*'/g, (value) => value.replace(/[()]/g, "_"));
  const places = new Set<number>();
  for (const { at, column } of marks) {
    // A column that cannot be read can have any alias. One without an alias is a bare `permission`.
    const readable = /^(?:(\w+)\s*\.\s*)?"?permission"?$/i.exec(column);
    const alias = !readable || readable[1] === ANY ? "\\w+" : readable[1] && `(?:${readable[1]}|${ANY})`;
    const around = selectsAround(text, at);
    const binds = (range: Range) =>
      new RegExp(`\\bauth\\.access\\s+(?:AS\\s+)?${alias ?? ""}\\b`, "i").test(text.slice(range.start, range.end));
    // The smallest one that reads the entry. A fragment without its FROM counts as a whole.
    const bound = around.find(binds);
    const range = bound ?? { start: 0, end: text.length };
    const select = text.slice(range.start, range.end);
    const own = alias ? `${alias}\\s*\\.\\s*"?permission"?(?![\\w"])` : `"?permission"?(?![\\w"])`;
    for (const match of select.matchAll(new RegExp(`(?<![\\w.":])${own}`, "gi"))) {
      if (!alias && /\bAS\s+$/i.test(select.slice(0, match.index))) continue;
      places.add(range.start + match.index);
    }
    if (!bound) continue;
    // Without an alias, `permission` is the column of the entry, unless it names a result of the SELECT.
    const result = /\bAS\s+"?permission\b/i.test(select);
    for (const match of select.matchAll(/(?<![\w.":])permission(?![\w"(])/gi)) {
      const before = select.slice(0, match.index);
      const place = range.start + match.index;
      const nested = selectsAround(text, place).find((inner) => /^\s*(?:SELECT|WITH)\b/i.test(text.slice(inner.start, inner.end)));
      if (nested && nested.start > range.start) continue;
      if (/\bAS\s+$/i.test(before) || (result && /\bBY\s+(?:[\w.\s]+,\s*)*$/i.test(before))) continue;
      places.add(place);
    }
    // Every column of the row, except where EXISTS only asks whether there is one.
    const exists = /\bEXISTS\s*\($/i.test(text.slice(0, range.start));
    if (!exists)
      for (const match of select.matchAll(
        new RegExp(`\\bSELECT\\s+(?:DISTINCT\\s+)?\\*|(?<![\\w.])${alias ?? "access"}\\s*\\.\\s*\\*`, "gi"),
      )) {
        const nested = selectsAround(text, range.start + match.index).findIndex(({ start }) => start === range.start);
        if (nested === 0) places.add(range.start + match.index);
      }
  }
  return [...places].filter((place) => {
    const length = /^[\w".\s]*?permission"?/i.exec(text.slice(place))?.[0].length ?? 0;
    return !(FINE_AFTER.test(text.slice(place + length)) || FINE_BEFORE.test(text.slice(0, place)));
  });
};

type Source = { file: string; source: string };

export const checkAccessEntryLevels = (sources: Iterable<Source>, allowed: Readonly<Record<string, Allowed>> = ALLOWED): Finding[] => {
  const files = new Map([...sources].map(({ file, source }) => [file, source]));
  const reader = new Reader(files);
  const found = new Map<string, Set<number>>();
  const check = (template: ts.TaggedTemplateExpression) => {
    if (!reader.reaches("condition", template)) return;
    const query = reader.query(template);
    for (const place of levelReads(query)) {
      const piece = query.pieces.toSorted((left, right) => left.at - right.at).findLast(({ at }) => at <= place);
      if (!piece) continue;
      const file = piece.node.getSourceFile().fileName;
      found.set(file, (found.get(file) ?? new Set()).add(Math.min(piece.from + place - piece.at, piece.node.end)));
    }
  };
  // Imports are followed inside a package, so one whose conditions all say `null` holds no such query.
  const packages = new Set<string>();
  for (const [file, text] of files)
    if (/\bbuildAccessPrincipal(?:Tier)?Condition/.test(text) && !packages.has(packageOf(file)) && reader.matchesPublic(file))
      packages.add(packageOf(file));
  for (const [file, text] of files) {
    if (!packages.has(packageOf(file)) || !/\bauth\.access\b|\bpermission\b/i.test(text)) continue;
    const visit = (node: ts.Node): void => {
      // The outer template holds what stands inside it.
      if (ts.isTaggedTemplateExpression(node)) check(node);
      else ts.forEachChild(node, visit);
    };
    const module = reader.module(file);
    if (module) visit(module.source);
  }
  const findings: Finding[] = [];
  for (const file of new Set([...found.keys(), ...Object.keys(allowed)])) {
    const places = [...(found.get(file) ?? [])].sort((left, right) => left - right);
    const known = allowed[file]?.count ?? 0;
    if (places.length === known) continue;
    if (places.length < known)
      findings.push({ file, message: `has ${places.length} known queries instead of ${known}; lower the count in ALLOWED or remove it` });
    else
      for (const place of places)
        findings.push({ file, line: (files.get(file) ?? "").slice(0, place).split("\n").length, message: MESSAGE });
  }
  return findings;
};

export const rule: Rule = {
  name: "access-entry-levels",
  description: "queries that match public entries take the level of an entry from the shared function",
  run: async ({ workspaceRoot }) => {
    const files = [
      ...listPackageFiles(workspaceRoot, sourceFilePattern),
      ...listFiles(join(workspaceRoot, "apps/cloud/docs/examples"), sourceFilePattern),
    ]
      .filter((file) => !isTestFile(file) && !/[.-](?:test-)?fixtures?\b|\/fixtures\//.test(file))
      .sort();
    return checkAccessEntryLevels(files.map((file) => ({ file: relative(workspaceRoot, file), source: readFileSync(file, "utf8") }))).map(
      (finding) => ({ ...finding, file: join(workspaceRoot, finding.file ?? "") }),
    );
  },
};
