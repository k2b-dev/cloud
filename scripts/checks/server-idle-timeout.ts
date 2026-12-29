import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * Servers that keep Bun's limit of 10 seconds without data, and why that loses no answer. A server that can stay
 * silent longer states `idleTimeout` instead of getting an entry here.
 */
const defaultIsEnough: Record<string, string> = {
  "apps/cloud/cli/src/index.ts": "the sign-in callback on loopback answers at once",
  "apps/cloud/pwas/pwa-auth/scripts/serve.ts": "files, and requests that only write to the database and a queue",
  "apps/cloud/services/gateway/src/index.ts": "the private ingress server answers from memory",
  "apps/cloud/services/runner/src/engine.ts": "the bridge to the sandbox sets the limit of each request with server.timeout",
  "apps/notes/server/runtime.ts": "files and database requests; WebSockets have a limit of their own",
};

/** Development servers, tests and their helpers ship to nobody. */
const notShipped =
  /^packages\/[^/]+\/scripts\/|(?:^|\/)(?:test|tests|bench|attacks|fixture|fixtures|verification)\/|(?:^|\/)(?:dev|test-server)\.tsx?$|[.-](?:fixture|harness|suite|browser-server)\.tsx?$/;

const propertyNames = (object: ts.ObjectLiteralExpression): Set<string> =>
  new Set(object.properties.flatMap((property) => (property.name && ts.isIdentifier(property.name) ? [property.name.text] : [])));

/**
 * Lines where `source` starts a server without saying how long it may stay silent: the options of `Bun.serve({…})`, and
 * a default export with `port` and `fetch`, which Bun serves. Options that are passed on as a value are checked where
 * they are written.
 */
export const serversWithoutLimit = (file: string, source: string): { lines: number[]; findings: Finding[] } => {
  const { sourceFile, findings } = parseSource(file, source);
  const lines: number[] = [];
  const report = (node: ts.Node) => lines.push(sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1);
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(sourceFile) === "Bun.serve") {
      const options = node.arguments[0];
      if (options && ts.isObjectLiteralExpression(options) && !propertyNames(options).has("idleTimeout")) report(node);
    }
    if (ts.isExportAssignment(node) && ts.isObjectLiteralExpression(node.expression)) {
      const names = propertyNames(node.expression);
      if (names.has("port") && names.has("fetch") && !names.has("idleTimeout")) report(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { lines, findings };
};

export const rule: Rule = {
  name: "server-idle-timeout",
  description: "A server that we ship says how long it may stay silent (idleTimeout)",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const used = new Set<string>();
    for (const root of ["apps", "packages"])
      for (const path of listFiles(join(workspaceRoot, root), sourceFilePattern)) {
        const file = relative(workspaceRoot, path);
        if (isTestFile(file) || notShipped.test(file)) continue;
        const source = readFileSync(path, "utf8");
        if (!source.includes("Bun.serve") && !source.includes("export default")) continue;
        const result = serversWithoutLimit(path, source);
        findings.push(...result.findings.map((finding) => ({ ...finding, file })));
        if (result.lines.length === 0) continue;
        if (file in defaultIsEnough) {
          used.add(file);
          continue;
        }
        for (const line of result.lines)
          findings.push({
            file,
            line,
            message:
              "Set idleTimeout: Bun closes a connection after 10 seconds without data, so a slower answer is lost. If this server can never be silent that long, say why in scripts/checks/server-idle-timeout.ts.",
          });
      }
    for (const file of Object.keys(defaultIsEnough))
      if (!used.has(file))
        findings.push({
          file: "scripts/checks/server-idle-timeout.ts",
          message: `${file} has no server without idleTimeout; remove its entry`,
        });
    return findings;
  },
};
