import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import ts from "@typescript/typescript6";
import { integrationImport } from "../run-tests";
import { workspaceManifests } from "../workspace";

/**
 * Whether the SSR compiler is there in time when a test process loads JSX for one test file.
 *
 * Bun transpiles a static import graph as a whole before it runs any of it, so a static import of JSX fails even when a
 * registration stands above it; only what `import()` and `require()` load after the registration gets the compiler.
 *
 * The check reads the source and does not run it, and it knows only these registrations. Everything else counts as not
 * registered:
 *
 * - A preload: the `bunfig.toml` of the folder, when the test is started with it.
 * - A static import of a module that registers at its top level, with no top-level `await` before that.
 * - A plain statement at the top of the test file: `registerSsrTestPlugin()` or `await import()` of such a module.
 * - The same in the callback of a `beforeAll` at the top of the file. It covers later `beforeAll` hooks and tests.
 * - The same in the callback of a `beforeEach` at the top of the file. It covers tests.
 * - A call of a helper, awaited when the helper is `async`, that registers in a plain statement of its body with only
 *   declarations and plain calls above it: no `if`, `try`, loop, `switch` or `return`. It also covers the rest of the
 *   helper. The same holds for the callback of the hooks above.
 *
 * A function declaration is hoisted, so no statement above it covers it. `mock.module` counts for what stands below it
 * in the same list of statements. A type-only import loads nothing, and neither do strings: a file a test reads as text,
 * bundles with its own `Bun.build` or starts as a process of its own is not loaded by the test.
 *
 * So a load the source does not show is not found: a path that is not a plain string, such as `new URL()` or a
 * template, and an `import()` inside a function of the product, such as a page that a request handler loads.
 */

type Module = {
  static: string[];
  dynamic: string[];
  jsx: boolean;
  /** Whether the module's own code can register, replace a module or load one later. */
  acts: boolean;
  /** The syntax tree, its functions by name and where its imported names come from; read only when the walk needs them. */
  code?: Code;
};

type Code = {
  sourceFile: ts.SourceFile;
  functions: Map<string, ts.FunctionLikeDeclaration>;
  /** Local name to the imported module and the name it has there; `*` is the module itself. */
  bindings: Map<string, { file: string; name: string }>;
  /** Modules of `export * from`. */
  stars: string[];
};

type Called = { file: string; node: ts.FunctionLikeDeclaration };

/** What holds at one place of a file. */
type State = {
  /** The compiler is registered here. */
  registered: boolean;
  /** An earlier `beforeAll` registers it, which covers later `beforeAll` hooks and tests. */
  afterAll: boolean;
  /** An earlier `beforeEach` registers it, which covers tests. */
  afterEach: boolean;
  mocked: Set<string>;
};

/**
 * Which statements of a list may register: all of them at the top of a file, in a hook or a helper only those with
 * nothing above that can leave the function early, elsewhere none.
 */
type Counts = "all" | "until-branch" | "none";

/** What loading a module does in a process that has not registered the compiler. */
type Loaded = {
  /** It has registered when an `await import()` of it returns. */
  registers: boolean;
  /** It has registered before the next static import of its importer runs. */
  atOnce: boolean;
  /** The imports that lead from it to JSX that gets no compiler. */
  chain?: string[];
};

const scanners = {
  ts: new Bun.Transpiler({ loader: "ts", trimUnusedImports: true }),
  tsx: new Bun.Transpiler({ loader: "tsx", trimUnusedImports: true }),
};
const extensions = [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs"];
const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();

const findFile = (path: string): string | undefined => {
  if (extensions.some((extension) => path.endsWith(extension)) && isFile(path)) return path;
  const stem = path.replace(/\.[cm]?jsx?$/, "");
  return [...extensions.map((e) => path + e), ...extensions.map((e) => stem + e), ...extensions.map((e) => join(path, `index${e}`))].find(
    isFile,
  );
};

/** The first target of a package `exports` or `imports` entry for a server-side test process. */
const target = (entry: unknown): string | undefined => {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object") return undefined;
  for (const [condition, value] of Object.entries(entry))
    if (["bun", "node", "import", "default"].includes(condition)) return target(value);
  return undefined;
};

/** Resolves `key` in a table with `*` patterns, as in `exports`, `imports` and tsconfig `paths`; the longest prefix wins. */
const match = (table: Record<string, unknown>, key: string): { entry: unknown; star: string } | undefined => {
  if (Object.hasOwn(table, key)) return { entry: table[key], star: "" };
  for (const pattern of Object.keys(table).sort((a, b) => b.indexOf("*") - a.indexOf("*"))) {
    const [head, tail] = pattern.split("*");
    if (tail !== undefined && key.startsWith(head!) && key.endsWith(tail) && key.length >= head!.length + tail.length)
      return { entry: table[pattern], star: key.slice(head!.length, key.length - tail.length) };
  }
  return undefined;
};

const ancestors = (dir: string, root: string): string[] =>
  dir === root || !dir.startsWith(root) ? [root] : [dir, ...ancestors(dirname(dir), root)];

const json = (path: string): Record<string, any> => ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8")).config ?? {};

/**
 * `helper` tells the tests and their helpers, whose `import()`s count wherever they stand. `evaluated` hears of every
 * module whose code is judged, so that a test can hold how often that happens.
 */
export const testGraph = (root: string, helper: (file: string) => boolean, evaluated: (file: string) => void = () => {}) => {
  const modules = new Map<string, Module>();
  const packages = new Map(
    (existsSync(join(root, "package.json")) ? workspaceManifests(root) : []).map((dir) => [
      json(join(root, dir, "package.json")).name as string,
      join(root, dir),
    ]),
  );
  const configs = new Map<string, Record<string, any>>();
  const config = (path: string) => {
    const known = configs.get(path) ?? json(path);
    configs.set(path, known);
    return known;
  };

  /** The tsconfig `paths` that apply in a folder, with the folder they are relative to. */
  const aliases = (dir: string): { base: string; paths: Record<string, string[]> } | undefined => {
    let path = ancestors(dir, root)
      .map((folder) => join(folder, "tsconfig.json"))
      .find(isFile);
    while (path) {
      const { compilerOptions, extends: parent } = config(path);
      if (compilerOptions?.paths) return { base: dirname(path), paths: compilerOptions.paths };
      path = typeof parent === "string" && parent.startsWith(".") ? resolve(dirname(path), parent) : undefined;
    }
    return undefined;
  };

  const found = new Map<string, string | undefined>();
  const locate = (path: string): string | undefined => {
    if (!found.has(path)) found.set(path, /\/(?:node_modules|dist)\//.test(path.slice(root.length)) ? undefined : findFile(path));
    return found.get(path);
  };

  /** The source file a specifier loads; `undefined` for what holds no JSX of the repository: npm, Bun, built `dist`. */
  const resolveImport = (from: string, specifier: string): string | undefined => {
    // A query loads the same file again.
    specifier = specifier.replace(/\?.*$/, "");
    const dir = dirname(from);
    if (specifier.startsWith(".") || specifier.startsWith("/")) return locate(resolve(dir, specifier));
    if (specifier.startsWith("#")) {
      const owner = ancestors(dir, root).find((folder) => isFile(join(folder, "package.json")));
      const found = owner && match(config(join(owner, "package.json")).imports ?? {}, specifier);
      const path = found && target(found.entry);
      return path ? locate(resolve(owner!, path.replaceAll("*", found!.star))) : undefined;
    }
    const alias = aliases(dir);
    const aliased = alias && match(alias.paths, specifier);
    if (aliased) return locate(resolve(alias!.base, (aliased.entry as string[])[0]!.replaceAll("*", aliased.star)));
    const name = specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
    const folder = packages.get(name);
    if (!folder) return undefined;
    const { exports = {} } = config(join(folder, "package.json"));
    const subpath = `.${specifier.slice(name.length)}`;
    const table = typeof exports === "object" && Object.keys(exports).every((key) => key.startsWith(".")) ? exports : { ".": exports };
    const found = match(table, subpath);
    const path = found && target(found.entry);
    return path ? locate(resolve(folder, path.replaceAll("*", found!.star))) : undefined;
  };

  const read = (file: string): Module => {
    const known = modules.get(file);
    if (known) return known;
    const module: Module = { static: [], dynamic: [], jsx: false, acts: false };
    modules.set(file, module);
    // Bun.Transpiler refuses the shebang line that the runtime accepts.
    const source = readFileSync(file, "utf8").replace(/^#!.*/, "");
    const jsxFile = /\.[jt]sx$/.test(file);
    const scanned = (jsxFile ? scanners.tsx : scanners.ts).scanImports(source);
    // The scan lists the JSX runtime when the file has JSX of its own.
    module.jsx = jsxFile && scanned.some(({ path }) => /\/jsx(?:-dev)?-runtime$/.test(path));
    // `type: "text"` and `type: "file"` load a string, not the module.
    const text = new Set<string>();
    if (/\b(?:with|assert)\s*\{\s*type:\s*["'](?:text|file)["']/.test(source))
      for (const statement of parse(file, source).statements)
        if (
          ts.isImportDeclaration(statement) &&
          ts.isStringLiteralLike(statement.moduleSpecifier) &&
          /type:\s*["'](?:text|file)["']/.test(statement.attributes?.getText() ?? "")
        )
          text.add(statement.moduleSpecifier.text);
    for (const { kind, path } of scanned) {
      const found = /\/jsx(?:-dev)?-runtime$/.test(path) || text.has(path) ? undefined : resolveImport(file, path);
      if (found) (kind === "import-statement" ? module.static : module.dynamic).push(found);
    }
    module.acts = module.dynamic.length > 0 || source.includes("registerSsrTestPlugin(") || source.includes("mock.module(");
    return module;
  };

  const parse = (file: string, source = readFileSync(file, "utf8")): ts.SourceFile =>
    ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

  const isHelper = (file: string): boolean => helper(relative(root, file));

  const specifierOf = (node: ts.Node): string | undefined => {
    if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node)) return specifierOf(node.expression);
    if (!ts.isCallExpression(node)) return undefined;
    const [argument] = node.arguments;
    const loads = node.expression.kind === ts.SyntaxKind.ImportKeyword || /^(?:import\.meta\.)?require$/.test(node.expression.getText());
    return loads && argument && ts.isStringLiteralLike(argument) ? argument.text : undefined;
  };

  const code = (file: string): Code => {
    const module = read(file);
    if (module.code) return module.code;
    const result: Code = { sourceFile: parse(file), functions: new Map(), bindings: new Map(), stars: [] };
    module.code = result;
    const bind = (local: string, specifier: string, name: string): void => {
      const found = resolveImport(file, specifier);
      if (found) result.bindings.set(local, { file: found, name });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionDeclaration(node) && node.name) result.functions.set(node.name.text, node);
      if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
        const named = node.importClause?.namedBindings;
        if (named && ts.isNamespaceImport(named)) bind(named.name.text, node.moduleSpecifier.text, "*");
        else
          for (const element of named?.elements ?? [])
            bind(element.name.text, node.moduleSpecifier.text, (element.propertyName ?? element.name).getText());
      }
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        const found = resolveImport(file, node.moduleSpecifier.text);
        if (!node.exportClause && found) result.stars.push(found);
        if (node.exportClause && ts.isNamedExports(node.exportClause))
          for (const element of node.exportClause.elements)
            bind(element.name.text, node.moduleSpecifier.text, (element.propertyName ?? element.name).getText());
      }
      if (ts.isVariableDeclaration(node) && node.initializer) {
        const { initializer, name } = node;
        if (ts.isIdentifier(name) && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)))
          result.functions.set(name.text, initializer);
        const specifier = specifierOf(initializer);
        if (specifier && ts.isIdentifier(name)) bind(name.text, specifier, "*");
        if (specifier && ts.isObjectBindingPattern(name))
          for (const element of name.elements) bind(element.name.getText(), specifier, (element.propertyName ?? element.name).getText());
      }
      ts.forEachChild(node, visit);
    };
    visit(result.sourceFile);
    return result;
  };

  /** The function that `name` means in a test or helper file. */
  const lookup = (file: string, name: string, seen = new Set<string>()): Called | undefined => {
    if (!isHelper(file) || seen.has(`${file}:${name}`)) return undefined;
    seen.add(`${file}:${name}`);
    const { functions, bindings, stars } = code(file);
    const node = functions.get(name);
    if (node) return { file, node };
    const binding = bindings.get(name);
    if (binding) return lookup(binding.file, binding.name, seen);
    for (const star of stars) {
      const found = lookup(star, name, seen);
      if (found) return found;
    }
    return undefined;
  };

  /** The modules whose static imports lead to JSX or to code that acts; no walk enters any other. */
  const interesting = new Set<string>();
  /** The modules whose static imports or `import()`s lead to JSX; only a test among them can load it. */
  const reachesJsx = new Set<string>();
  const index = (entries: string[]): void => {
    const importers = new Map<string, string[]>();
    const loaders = new Map<string, string[]>();
    const queue = new Set(entries);
    for (const file of queue) {
      const { static: imported, dynamic } = read(file);
      for (const next of [...imported, ...dynamic]) {
        queue.add(next);
        loaders.set(next, [...(loaders.get(next) ?? []), file]);
      }
      for (const next of imported) importers.set(next, [...(importers.get(next) ?? []), file]);
    }
    const spread = (into: Set<string>, edges: Map<string, string[]>, from: (module: Module) => boolean): void => {
      const matching = new Set([...queue].filter((file) => from(read(file))));
      for (const file of matching) for (const importer of edges.get(file) ?? []) matching.add(importer);
      for (const file of matching) into.add(file);
    };
    spread(interesting, importers, ({ jsx, acts }) => jsx || acts);
    spread(reachesJsx, loaders, ({ jsx }) => jsx);
  };

  /** Every module that is transpiled together with `entry`, each with the chain of imports that reaches it. */
  const closure = (entry: string, mocked: Set<string>): Map<string, string[]> => {
    const chains = new Map([[entry, [entry]]]);
    for (const [file, chain] of chains)
      for (const next of read(file).static)
        if (!chains.has(next) && interesting.has(next) && !mocked.has(next)) chains.set(next, [...chain, next]);
    return chains;
  };

  /** Whether a file that the folder's integration runner imports, or the runner itself, names this preload. */
  const runnerNames = (folder: string, command: string, preload: string): boolean => {
    const script = command.split(" ").find((word) => /\.[cm]?tsx?$/.test(word));
    const runner = script && locate(resolve(folder, script));
    if (!runner) return false;
    const files = new Set([runner]);
    for (const file of files) {
      if (readFileSync(file, "utf8").includes(basename(preload))) return true;
      for (const next of read(file).static) if (next.startsWith(folder)) files.add(next);
    }
    return false;
  };

  /**
   * The `bunfig.toml` preloads of the folder a test runs in. A script with `--cwd` starts the test elsewhere, and so does
   * an integration runner of the folder's own: it applies only the preloads it names itself. A runner that lists its files
   * runs only integration files; one without a list, such as a certification run, may run any.
   */
  const preloads = (test: string): string[] => {
    const folder = ancestors(dirname(test), root).find((dir) => isFile(join(dir, "package.json")) || isFile(join(dir, "bunfig.toml")));
    const bunfig = folder && join(folder, "bunfig.toml");
    if (!bunfig || !isFile(bunfig)) return [];
    const manifest = join(folder, "package.json");
    const scripts: Record<string, string> = isFile(manifest) ? (config(manifest).scripts ?? {}) : {};
    if (Object.entries(scripts).some(([name, command]) => /^test($|:part:)/.test(name) && /--cwd[= ]/.test(command))) return [];
    const preload: unknown = (Bun.TOML.parse(readFileSync(bunfig, "utf8")) as { test?: { preload?: unknown } }).test?.preload;
    const files = [preload].flat().flatMap((path) => (typeof path === "string" ? (resolveImport(bunfig, path) ?? []) : []));
    const runner = scripts["test:integration"];
    if (!runner || (scripts["test:integration:list"] && !integrationImport.test(readFileSync(test, "utf8")))) return files;
    return files.filter((file) => runnerNames(folder, runner, file));
  };

  const literalLoad = (file: string, node: ts.Node): string | undefined => {
    const specifier = specifierOf(node);
    return specifier === undefined ? undefined : resolveImport(file, specifier);
  };

  const hasAwait = (node: ts.Node): boolean =>
    ts.isAwaitExpression(node) ||
    (ts.isForOfStatement(node) && !!node.awaitModifier) ||
    (!ts.isFunctionLike(node) && (ts.forEachChild(node, (child) => hasAwait(child) || undefined) ?? false));
  /** Whether one of the modules, or what they import, has a top-level `await`. */
  const waits = (entries: string[]): boolean => {
    const files = new Set(entries);
    for (const file of files) {
      if (code(file).sourceFile.statements.some(hasAwait)) return true;
      for (const next of read(file).static) files.add(next);
    }
    return false;
  };

  const none: Loaded = { registers: false, atOnce: false };
  const known = new Map<string, Loaded>();
  /** What is being worked out, with its depth. */
  const pending = new Map<string, number>();
  /** The outermost unfinished result that the current one has run into. */
  let lowest = Number.POSITIVE_INFINITY;
  /**
   * Works `key` out once. A result that ran into an unfinished one further out, as between two helpers that import each
   * other, holds only for this walk and is not kept; otherwise one test file would decide what another one is told.
   */
  const remember = (key: string, work: () => Loaded): Loaded => {
    const before = known.get(key);
    if (before) return before;
    const open = pending.get(key);
    if (open !== undefined) {
      lowest = Math.min(lowest, open);
      return none;
    }
    const depth = pending.size;
    const outer = lowest;
    lowest = Number.POSITIVE_INFINITY;
    pending.set(key, depth);
    const result = work();
    pending.delete(key);
    const complete = lowest >= depth;
    if (complete) known.set(key, result);
    lowest = complete ? outer : Math.min(outer, lowest);
    return result;
  };
  const keyOf = (file: string, mocked: Set<string>): string => [file, ...[...mocked].sort()].join("\n");

  const unmocked = new Set<string>();
  /**
   * `mock.module` only takes modules away, so a load that is right without it is right with it, unless it replaces a
   * module that registers. Only the others are worked out again: every test file replaces its own set of modules.
   */
  const analyze = (entry: string, mocked: Set<string>): Loaded => {
    if (!interesting.has(entry)) return none;
    const plain = load(entry, unmocked);
    if (mocked.size === 0 || (!plain.chain && ![...mocked].some((file) => analyze(file, unmocked).registers))) return plain;
    return load(entry, mocked);
  };

  /** What `import()` of `entry` does: its static imports run first, each module once, then its own code. */
  const load = (entry: string, mocked: Set<string>): Loaded =>
    remember(`load ${keyOf(entry, mocked)}`, () => {
      // Bun transpiles the whole static graph before any of it runs.
      for (const [file, chain] of closure(entry, mocked)) if (read(file).jsx) return { ...none, chain };
      let covered = false;
      const seen = new Set<string>();
      const run = (chain: string[]): string[] | undefined => {
        const file = chain.at(-1)!;
        seen.add(file);
        for (const next of read(file).static) {
          if (seen.has(next) || mocked.has(next) || !interesting.has(next)) continue;
          const found = run([...chain, next]);
          if (found) return found;
        }
        if (covered) return undefined;
        const result = own(file, mocked);
        if (result.chain) return [...chain.slice(0, -1), ...result.chain];
        covered = result.atOnce;
        return undefined;
      };
      const chain = run([entry]);
      if (chain) return { ...none, chain };
      return { registers: covered || own(entry, mocked).registers, atOnce: covered };
    });

  /** What the code of `entry` itself does when no import before it has registered. */
  const own = (entry: string, mocked: Set<string>): Loaded => remember(`own ${keyOf(entry, mocked)}`, () => evaluate(entry, mocked));

  const evaluate = (entry: string, mocked: Set<string>): Loaded => {
    const { static: imported, acts } = read(entry);
    const helperFile = isHelper(entry) && entry.startsWith(root);
    if (!acts && !helperFile) return none;
    evaluated(entry);
    let found: string[] | undefined;

    /** Whether a plain statement registers. */
    const registers = (statement: ts.Node, file: string, seen = new Set<ts.Node>()): boolean => {
      const expressions = ts.isExpressionStatement(statement)
        ? [statement.expression]
        : ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.flatMap((declaration) => declaration.initializer ?? [])
          : [];
      return expressions.some((expression) => registersBy(expression, file, seen));
    };
    const registersBy = (expression: ts.Expression, file: string, seen: Set<ts.Node>): boolean => {
      const awaited = ts.isAwaitExpression(expression);
      const call = ts.isAwaitExpression(expression) ? expression.expression : expression;
      if (!ts.isCallExpression(call)) return false;
      const name = call.expression.getText();
      if (name === "registerSsrTestPlugin") return true;
      if (call.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const next = literalLoad(file, call);
        return awaited && next !== undefined && !mocked.has(next) && analyze(next, mocked).registers;
      }
      const called = ts.isIdentifier(call.expression) ? lookup(file, name) : undefined;
      if (!called?.node.body || called.node.asteriskToken || seen.has(called.node)) return false;
      if (!awaited && ts.getCombinedModifierFlags(called.node) & ts.ModifierFlags.Async) return false;
      seen.add(called.node);
      const { body } = called.node;
      if (!ts.isBlock(body)) return registersBy(body, called.file, seen);
      return registersInBody(body, called.file, seen);
    };
    /** Whether a plain statement of a function body registers, with only statements above it that cannot leave it. */
    const registersInBody = (body: ts.Block, file: string, seen: Set<ts.Node>): boolean => {
      for (const statement of body.statements) {
        if (registers(statement, file, seen)) return true;
        if (!isPlain(statement)) return false;
      }
      return false;
    };
    /** A declaration or a plain call: no `if`, `try`, loop, `switch` or `return`. */
    const isPlain = (statement: ts.Statement): boolean =>
      ts.isExpressionStatement(statement) ||
      ts.isVariableStatement(statement) ||
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement);

    /** The names under which the file has `test` and `it` from `bun:test`. */
    const testNames = new Set<string>();
    for (const statement of code(entry).sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier)) continue;
      const named = statement.importClause?.namedBindings;
      if (statement.moduleSpecifier.text !== "bun:test" || !named || !ts.isNamedImports(named)) continue;
      for (const element of named.elements)
        if (/^(?:test|it)$/.test((element.propertyName ?? element.name).getText())) testNames.add(element.name.text);
    }
    /** `test(…)`, and with a modifier such as `test.skipIf(x)(…)` or `test.each(rows)(…)`. */
    const isTest = (callee: ts.Expression): boolean =>
      ts.isIdentifier(callee)
        ? testNames.has(callee.text)
        : (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) && isTest(callee.expression);

    const callbackOf = (node: ts.Node): ts.ArrowFunction | ts.FunctionExpression | undefined =>
      ts.isArrowFunction(node) || ts.isFunctionExpression(node) ? node : undefined;

    /** Reads a list of statements from top to bottom. */
    const list = (statements: readonly ts.Statement[], state: State, counts: Counts, top = false): void => {
      const here = { ...state };
      let branched = false;
      for (const statement of statements) {
        if (found) return;
        const call = ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) ? statement.expression : undefined;
        const name = call?.expression.getText();
        const [argument] = call?.arguments ?? [];
        const hook = top && (name === "beforeAll" || name === "beforeEach") && argument ? callbackOf(argument) : undefined;
        if (hook) {
          body(hook, { ...here, registered: here.registered || here.afterAll }, "until-branch");
          const covers = ts.isBlock(hook.body) ? registersInBody(hook.body, entry, new Set()) : registersBy(hook.body, entry, new Set());
          if (covers && name === "beforeAll") here.afterAll = true;
          if (covers && name === "beforeEach") here.afterEach = true;
          continue;
        }
        visit(statement, here);
        if ((counts === "all" || (counts === "until-branch" && !branched)) && registers(statement, entry)) here.registered = true;
        branched ||= !isPlain(statement);
        if (name === "mock.module") {
          const replaced = argument && ts.isStringLiteralLike(argument) ? resolveImport(entry, argument.text) : undefined;
          if (replaced) here.mocked = new Set([...here.mocked, replaced]);
        }
      }
    };

    const body = (node: ts.FunctionLikeDeclaration, state: State, counts: Counts): void => {
      if (!node.body) return;
      if (ts.isBlock(node.body)) list(node.body.statements, state, counts);
      else visit(node.body, state);
    };

    /** Judges every load below `node` at the place where it stands. */
    const visit = (node: ts.Node, state: State): void => {
      if (found) return;
      if (ts.isBlock(node)) {
        list(node.statements, state, "none");
        return;
      }
      if (ts.isFunctionLike(node)) {
        // A callback is no helper: what it registers covers nothing.
        const counts = ts.isCallExpression(node.parent) ? "none" : "until-branch";
        if (helperFile) body(node as ts.FunctionLikeDeclaration, ts.isFunctionDeclaration(node) ? hoisted : state, counts);
        return;
      }
      if (ts.isCallExpression(node) && helperFile) {
        const name = node.expression.getText();
        const hook = name === "beforeAll" || name === "beforeEach";
        const test = isTest(node.expression);
        if (hook || test || /^describe\b/.test(name)) {
          visit(node.expression, state);
          const registered = state.registered || ((hook || test) && state.afterAll) || (test && state.afterEach);
          for (const argument of node.arguments) {
            const callback = callbackOf(argument);
            if (callback) body(callback, { ...state, registered }, "none");
            else visit(argument, state);
          }
          return;
        }
      }
      const next = state.registered ? undefined : literalLoad(entry, node);
      if (next && !state.mocked.has(next)) {
        const result = analyze(next, state.mocked);
        if (result.chain) {
          found = [entry, ...result.chain];
          return;
        }
      }
      ts.forEachChild(node, (child) => visit(child, state));
    };

    const { statements } = code(entry).sourceFile;
    // What holds for a hoisted function: nothing of what stands above it.
    const hoisted: State = { registered: false, afterAll: false, afterEach: false, mocked };
    list(statements, hoisted, "all", true);
    const first = statements.findIndex(hasAwait);
    const atOnce =
      statements.slice(0, first < 0 ? statements.length : first).some((statement) => registers(statement, entry)) && !waits(imported);
    return { registers: statements.some((statement) => registers(statement, entry)), atOnce, chain: found };
  };

  /** Each test file with the imports that bring it to JSX before the compiler is registered. */
  return (tests: string[]): { test: string; chain: string[] }[] => {
    const own = tests.map((test) => ({ test, preload: preloads(test) }));
    index(own.flatMap(({ test, preload }) => [test, ...preload]));
    return own.flatMap(({ test, preload }) => {
      if (!reachesJsx.has(test) || preload.some((file) => analyze(file, new Set()).registers)) return [];
      const { chain } = analyze(test, new Set());
      return chain ? [{ test, chain }] : [];
    });
  };
};
