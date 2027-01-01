import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "@typescript/typescript6";
import { workspaceManifests } from "../workspace";

/**
 * Which modules a test process loads when it runs one test file, and whether the SSR compiler is there in time.
 *
 * Bun transpiles the whole static import graph before it runs any of it, so a static import of JSX fails even when a
 * registration stands above it; only `import()` and `require()` that run after the registration get the compiler. A
 * type-only import loads nothing, and neither do strings: a file a test reads as text, bundles with its own
 * `Bun.build` or starts as a process of its own is not loaded by the test. Bun never loads a module that a test
 * replaced with `mock.module` before an `import()`; a static import loads it before the replacement.
 *
 * An `import()` inside a function of the product runs only when a test takes the code there, such as a page that a
 * request handler loads. The graph cannot know that, so it follows `import()` inside a function only from tests and
 * their helpers.
 */

type Module = {
  static: string[];
  dynamic: string[];
  jsx: boolean;
  /** The `import()`s of `dynamic` that run while the module loads, not only when a function is called. */
  loading: string[];
  /** The modules it replaces with `mock.module`. */
  mocks: string[];
  /** Whether the module calls the registration, and the top-level `import()`s that run before that call. */
  registers: boolean;
  early: string[];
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
    const module: Module = { static: [], dynamic: [], loading: [], mocks: [], jsx: false, registers: false, early: [] };
    modules.set(file, module);
    // Bun.Transpiler refuses the shebang line that the runtime accepts.
    const source = readFileSync(file, "utf8").replace(/^#!.*/, "");
    const jsxFile = /\.[jt]sx$/.test(file);
    const scanned = (jsxFile ? scanners.tsx : scanners.ts).scanImports(source);
    // The scan lists the JSX runtime when the file has JSX of its own.
    module.jsx = jsxFile && scanned.some(({ path }) => /\/jsx(?:-dev)?-runtime$/.test(path));
    const imports = scanned.flatMap(({ kind, path }) => {
      const found = /\/jsx(?:-dev)?-runtime$/.test(path) ? undefined : resolveImport(file, path);
      return found ? [{ kind, path, found }] : [];
    });

    // Only a few questions need the syntax tree: where a registration and an `import()` stand, and `type: "text"`.
    const registering = source.includes("registerSsrTestPlugin(");
    const dynamic = imports.some(({ kind }) => kind === "dynamic-import");
    const lazy = dynamic && !helper(relative(root, file));
    const attributes = /\b(?:with|assert)\s*\{\s*type:\s*["'](?:text|file)["']/.test(source);
    const mocking = source.includes("mock.module(");
    const text = new Set<string>();
    const topLevel = new Set<string>();
    if (registering || mocking || dynamic || attributes) {
      const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, jsxFile ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      let call: number | undefined;
      const early: { specifier: string; position: number }[] = [];
      const visit = (node: ts.Node, deferred: boolean): void => {
        if (
          ts.isImportDeclaration(node) &&
          ts.isStringLiteralLike(node.moduleSpecifier) &&
          /type:\s*["'](?:text|file)["']/.test(node.attributes?.getText(sourceFile) ?? "")
        )
          text.add(node.moduleSpecifier.text);
        if (ts.isCallExpression(node)) {
          if (node.expression.getText(sourceFile) === "registerSsrTestPlugin") call ??= node.getStart(sourceFile);
          const [argument] = node.arguments;
          if (argument && ts.isStringLiteralLike(argument) && node.expression.getText(sourceFile) === "mock.module") {
            const replaced = resolveImport(file, argument.text);
            if (replaced) module.mocks.push(replaced);
          }
          if (!deferred && node.expression.kind === ts.SyntaxKind.ImportKeyword && argument && ts.isStringLiteralLike(argument)) {
            topLevel.add(argument.text);
            early.push({ specifier: argument.text, position: node.getStart(sourceFile) });
          }
        }
        ts.forEachChild(node, (child) => visit(child, deferred || ts.isFunctionLike(node)));
      };
      visit(sourceFile, false);
      module.registers = call !== undefined;
      module.early = early
        .filter(({ position }) => call !== undefined && position < call)
        .flatMap(({ specifier }) => resolveImport(file, specifier) ?? []);
    }
    for (const { kind, path, found } of imports) {
      if (text.has(path) || (lazy && kind === "dynamic-import" && !topLevel.has(path))) continue;
      (kind === "import-statement" ? module.static : module.dynamic).push(found);
      if (kind === "dynamic-import" && topLevel.has(path)) module.loading.push(found);
    }
    return module;
  };

  /** The modules whose static imports lead to JSX, a registration or an `import()`; no walk enters any other. */
  const interesting = new Set<string>();
  const index = (entries: string[]): void => {
    const importers = new Map<string, string[]>();
    const queue = new Set(entries);
    for (const file of queue) {
      const { static: imported, dynamic, early } = read(file);
      for (const next of [...imported, ...dynamic, ...early]) queue.add(next);
      for (const next of imported) importers.set(next, [...(importers.get(next) ?? []), file]);
    }
    const matching = new Set(
      [...queue].filter((file) => {
        const { jsx, registers, dynamic, mocks } = read(file);
        return jsx || registers || dynamic.length > 0 || mocks.length > 0;
      }),
    );
    for (const file of matching) for (const importer of importers.get(file) ?? []) matching.add(importer);
    for (const file of matching) interesting.add(file);
  };

  /** Every module that is transpiled together with `entry`, each with the chain of imports that reaches it. */
  const closure = (entry: string, mocked = new Set<string>()): Map<string, string[]> => {
    const chains = new Map([[entry, [entry]]]);
    for (const [file, chain] of chains)
      for (const next of read(file).static)
        if (!chains.has(next) && interesting.has(next) && !mocked.has(next)) chains.set(next, [...chain, next]);
    return chains;
  };

  /** Whether the `bunfig.toml` of the folder a test runs in preloads the compiler. */
  const preloaded = (test: string): boolean => {
    const folder = ancestors(dirname(test), root).find((dir) => isFile(join(dir, "package.json")) || isFile(join(dir, "bunfig.toml")));
    const bunfig = folder && join(folder, "bunfig.toml");
    if (!bunfig || !isFile(bunfig)) return false;
    const preload: unknown = (Bun.TOML.parse(readFileSync(bunfig, "utf8")) as { test?: { preload?: unknown } }).test?.preload;
    const files = [preload].flat().flatMap((path) => (typeof path === "string" ? (resolveImport(bunfig, path) ?? []) : []));
    index(files);
    return files.some(registersOnLoad);
  };

  const registersOnLoad = (entry: string): boolean => [...closure(entry).keys()].some((file) => read(file).registers);

  /** The imports that bring `test` to JSX before the compiler is registered, or `undefined` when none does. */
  const unregisteredJsx = (test: string): string[] | undefined => {
    if (preloaded(test)) return undefined;
    const seen = new Set<string>();
    const mocked = new Set<string>();
    const load = (entry: string, before: string[]): string[] | undefined => {
      if (seen.has(entry)) return undefined;
      seen.add(entry);
      const chains = closure(entry, mocked);
      for (const [file, chain] of chains) if (read(file).jsx) return [...before, ...chain];
      for (const file of chains.keys()) for (const replaced of read(file).mocks) mocked.add(replaced);
      let registered = registersOnLoad(entry);
      // A helper may register through a top-level `await import()`, which is done before the code that waits for it.
      for (const [file, chain] of chains) {
        if (registered) break;
        for (const next of read(file).loading) {
          if (mocked.has(next)) continue;
          const found = load(next, [...before, ...chain]);
          if (found) return found;
          registered = registersOnLoad(next);
          if (registered) break;
        }
      }
      for (const [file, chain] of chains) {
        const { dynamic, early } = read(file);
        for (const next of registered ? early : dynamic) {
          if (mocked.has(next)) continue;
          const found = load(next, [...before, ...chain]);
          if (found) return found;
          // `await import("./preload")` before `await import("./page")`, also inside a test.
          if (!registered && registersOnLoad(next)) break;
        }
      }
      return undefined;
    };
    return load(test, []);
  };

  /** Each test file with the imports that bring it to JSX before the compiler is registered. */
  return (tests: string[]): { test: string; chain: string[] }[] => {
    index(tests);
    return tests.flatMap((test) => {
      const chain = unregisteredJsx(test);
      return chain ? [{ test, chain }] : [];
    });
  };
};
