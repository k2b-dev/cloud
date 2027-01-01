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
 * The check does not follow the order in which code runs. It accepts only what is right at a glance and reports every
 * other load of JSX:
 *
 * - The `bunfig.toml` of the folder preloads the registration, and the test is started with it.
 * - A statement at the top of the file registers, directly, through a function of a helper that registers, or by loading
 *   a helper that registers at its own top level. What stands below it is covered.
 * - In a hook or a test, what stands below a registration of the same function is covered, and a registration in a
 *   `beforeAll` or `beforeEach` also covers the hooks and tests below it.
 *
 * `mock.module` counts for what stands below it in the same list of statements. `require()` counts like `import()`, and
 * a function that is only defined counts where it stands. A type-only import loads nothing, and neither do strings: a
 * file a test reads as text, bundles with its own `Bun.build` or starts as a process of its own is not loaded by the
 * test. The check looks into functions of tests and their helpers only: an `import()` inside a function of the product,
 * such as a page that a request handler loads, would need the run itself to tell whether a test reaches it.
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
  /** An earlier `beforeAll` or `beforeEach` registers it, which covers later hooks and tests only. */
  hooked: boolean;
  mocked: Set<string>;
};

/** What loading a module does in a process that has not registered the compiler. */
type Loaded = { registers: boolean; chain?: string[] };

const testCall = /^(?:test|it)\b|^test[A-Z]\w*\(|^\w*Test\b/;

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

/** `helper` tells the tests and their helpers, whose `import()`s count wherever they stand. */
export const testGraph = (root: string, helper: (file: string) => boolean) => {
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
    const loads = node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === "require";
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

  const known = new Map<string, Loaded>();
  const pending = new Set<string>();
  const analyze = (entry: string, mocked: Set<string>): Loaded => {
    const before = mocked.size === 0 ? known.get(entry) : undefined;
    if (before) return before;
    if (pending.has(entry) || !interesting.has(entry)) return { registers: false };
    pending.add(entry);
    const result = evaluate(entry, mocked);
    pending.delete(entry);
    if (mocked.size === 0) known.set(entry, result);
    return result;
  };

  const evaluate = (entry: string, mocked: Set<string>): Loaded => {
    // Bun transpiles the whole static graph before any of it runs.
    for (const [file, chain] of closure(entry, mocked)) if (read(file).jsx) return { registers: false, chain };
    const { static: imported, acts } = read(entry);
    let registered = false;
    for (const next of imported) {
      if (mocked.has(next)) continue;
      const result = analyze(next, mocked);
      if (!registered && result.chain) return { registers: false, chain: [entry, ...result.chain] };
      registered ||= result.registers;
    }
    const helperFile = isHelper(entry) && entry.startsWith(root);
    if (!acts && !helperFile) return { registers: registered };
    let found: string[] | undefined;

    /** Whether the statement itself registers, whatever stands around it. */
    const registers = (statement: ts.Node, file: string, seen = new Set<ts.Node>()): boolean => {
      const expressions = ts.isExpressionStatement(statement)
        ? [statement.expression]
        : ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.flatMap((declaration) => declaration.initializer ?? [])
          : [];
      return expressions.some((expression) => registersBy(expression, file, seen));
    };
    const registersBy = (expression: ts.Expression, file: string, seen: Set<ts.Node>): boolean => {
      const call = ts.isAwaitExpression(expression) ? expression.expression : expression;
      if (!ts.isCallExpression(call)) return false;
      const name = call.expression.getText();
      if (name === "registerSsrTestPlugin") return true;
      const next = literalLoad(file, call);
      if (next) return !mocked.has(next) && analyze(next, mocked).registers;
      return ts.isIdentifier(call.expression) && registersWhenCalled(lookup(file, name), seen);
    };
    const registersWhenCalled = (called: Called | undefined, seen = new Set<ts.Node>()): boolean => {
      if (!called?.node.body || seen.has(called.node)) return false;
      seen.add(called.node);
      const { body } = called.node;
      return ts.isBlock(body)
        ? body.statements.some((statement) => registers(statement, called.file, seen))
        : registersBy(body, called.file, seen);
    };

    /** Reads a list of statements from top to bottom, and says whether the compiler is registered after it. */
    const list = (statements: readonly ts.Statement[], state: State): boolean => {
      const here = { ...state };
      for (const statement of statements) {
        if (found) break;
        const block = ts.isBlock(statement) ? statement : ts.isTryStatement(statement) ? statement.tryBlock : undefined;
        visit(statement, here);
        if (registers(statement, entry) || block?.statements.some((inner) => registers(inner, entry))) here.registered = true;
        const call = ts.isExpressionStatement(statement) ? statement.expression : undefined;
        if (call && ts.isCallExpression(call) && call.expression.getText() === "mock.module") {
          const [argument] = call.arguments;
          const replaced = argument && ts.isStringLiteralLike(argument) ? resolveImport(entry, argument.text) : undefined;
          if (replaced) here.mocked = new Set([...here.mocked, replaced]);
        }
        state.hooked ||= here.hooked;
      }
      return here.registered;
    };

    const body = (node: ts.FunctionLikeDeclaration, state: State): void => {
      if (!node.body) return;
      if (ts.isBlock(node.body)) list(node.body.statements, state);
      else visit(node.body, state);
    };

    /** Judges every load below `node` at the place where it stands. */
    const visit = (node: ts.Node, state: State): void => {
      if (found) return;
      if (ts.isBlock(node)) {
        list(node.statements, state);
        return;
      }
      if (ts.isFunctionLike(node)) {
        if (helperFile) body(node as ts.FunctionLikeDeclaration, { ...state, hooked: false });
        return;
      }
      if (ts.isCallExpression(node) && helperFile) {
        const name = node.expression.getText();
        const hook = name === "beforeAll" || name === "beforeEach";
        const inHook = hook || testCall.test(name);
        if (inHook || /^describe\b/.test(name)) {
          visit(node.expression, state);
          for (const argument of node.arguments) {
            const callback = ts.isArrowFunction(argument) || ts.isFunctionExpression(argument);
            const passed = callback
              ? { file: entry, node: argument }
              : ts.isIdentifier(argument)
                ? lookup(entry, argument.text)
                : undefined;
            if (callback) body(argument, { ...state, registered: state.registered || (inHook && state.hooked) });
            else visit(argument, state);
            if (hook && registersWhenCalled(passed)) state.hooked = true;
          }
          return;
        }
      }
      const next = literalLoad(entry, node);
      if (next && !state.registered && !state.mocked.has(next)) {
        const result = analyze(next, state.mocked);
        if (result.chain) {
          found = [entry, ...result.chain];
          return;
        }
      }
      ts.forEachChild(node, (child) => visit(child, state));
    };

    const after = list(code(entry).sourceFile.statements, { registered, hooked: false, mocked });
    return { registers: after, chain: found };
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
