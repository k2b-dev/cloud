import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots } from "../workspace";
import type { Finding } from "./rule";

const skippedDirectories = new Set(["node_modules", "dist", "build", "_ssr", ".local"]);

/** The file names of image builds: `Dockerfile`, `Dockerfile.dev` and `checker.Dockerfile`. */
export const dockerfilePattern = /^(?:Dockerfile(?:\..+)?|.+\.Dockerfile)$/;

/** Recursively lists files below `dir` whose name matches `pattern`, skipping build outputs. */
export const listFiles = (dir: string, pattern: RegExp, out: string[] = []): string[] => {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skippedDirectories.has(entry.name)) listFiles(path, pattern, out);
      continue;
    }
    if (entry.isFile() && pattern.test(entry.name)) out.push(path);
  }
  return out;
};

/** Every file of the libraries, services and tools whose name matches `pattern`; the docs and the PWAs are not part of it. */
export const listPackageFiles = (root: string, pattern: RegExp): string[] =>
  packageRoots.flatMap((dir) => listFiles(join(root, dir), pattern));

/** The folder of every library, service and tool on disk, whether or not the workspace list names it. */
export const packageFolders = (root: string): string[] =>
  packageRoots
    .flatMap((dir) => {
      const path = join(root, dir);
      if (existsSync(join(path, "package.json"))) return [path];
      return isDirectory(path) ? readdirSync(path).map((name) => join(path, name)) : [];
    })
    .filter(isDirectory)
    .sort();

export const sourceFilePattern = /\.(?:ts|tsx)$/;

export const isTestFile = (path: string): boolean => /\.(?:test|spec)\.(?:ts|tsx)$/.test(path);

export const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

/** The text of a parse diagnostic, whether TypeScript gives it as a string or as a chain. */
const diagnosticText = (message: unknown): string | null => {
  if (typeof message === "string") return message;
  if (message && typeof message === "object" && "messageText" in message) return diagnosticText(message.messageText);
  return null;
};

/**
 * Parses source in the grammar its extension names: TSX for `.tsx`, TS for everything else. Parsed as TSX, a generic
 * arrow function in a `.ts` file (`<T>(value: T) => …`) reads as a JSX tag, and the rest of the file is never visited.
 * A file that still does not parse comes back as a finding, so a rule never stops checking a file silently.
 */
export const parseSource = (file: string, source: string): { sourceFile: ts.SourceFile; findings: Finding[] } => {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  // TypeScript keeps syntax errors on the source file without a public accessor; read them checked.
  const diagnostics: unknown = Reflect.get(sourceFile, "parseDiagnostics");
  const first: unknown = Array.isArray(diagnostics) ? diagnostics[0] : undefined;
  if (!first || typeof first !== "object" || !("start" in first) || typeof first.start !== "number") return { sourceFile, findings: [] };
  const text = "messageText" in first ? diagnosticText(first.messageText) : null;
  return {
    sourceFile,
    findings: [
      {
        file,
        line: sourceFile.getLineAndCharacterOfPosition(first.start).line + 1,
        message: `Does not parse as ${kind === ts.ScriptKind.TSX ? "TSX" : "TS"} (${text ?? "syntax error"}), so the rule cannot check the rest of this file`,
      },
    ],
  };
};

/**
 * The functions of a file (`function load`, `const load = () => …`), found from a name where it is used: the nearest
 * declaration of that name in an enclosing scope wins, so a parameter or a local that shadows a function hides it. Only
 * a name in expression position is a use: the `next` of `wizard.next()`, of `{ next: 1 }` or of a JSX attribute names
 * no function of the file. A name bound by destructuring is not seen and does not shadow.
 */
export const localFunctions = (sourceFile: ts.SourceFile): ((name: ts.Identifier) => ts.Node | undefined) => {
  // per scope node, its names: the body of a function, or undefined for any other value
  const scopes = new Map<ts.Node, Map<string, ts.Node | undefined>>();
  const declare = (scope: ts.Node, name: string, body: ts.Node | undefined) => {
    const names = scopes.get(scope) ?? new Map<string, ts.Node | undefined>();
    scopes.set(scope, names.set(name, body));
  };
  const collect = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name) declare(node.parent, node.name.text, node.body);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const value = node.initializer;
      const body = value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) ? value.body : undefined;
      declare(node.parent.parent.parent, node.name.text, body);
    }
    if (ts.isParameter(node) && ts.isIdentifier(node.name)) declare(node.parent, node.name.text, undefined);
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);
  return (name) => {
    const parent = name.parent;
    if (!ts.isShorthandPropertyAssignment(parent) && "name" in parent && parent.name === name) return undefined;
    for (let scope: ts.Node | undefined = parent; scope; scope = scope.parent) {
      const names = scopes.get(scope);
      if (names?.has(name.text)) return names.get(name.text);
    }
    return undefined;
  };
};
