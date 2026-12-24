import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { packageFolders, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/** Consumer scripts use the bounded wrappers; any direct Bun launch needs its own native deadline. */
export const checkPackedConsumerProcessesSource = (file: string, source: string): Finding[] => {
  const { sourceFile, findings } = parseSource(file, source);
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(sourceFile) === "Bun" &&
      ["spawn", "spawnSync"].includes(node.expression.name.text)
    ) {
      const options = node.arguments.find((argument) => ts.isObjectLiteralExpression(argument));
      const timeout =
        options &&
        ts.isObjectLiteralExpression(options) &&
        options.properties.some(
          (property) =>
            (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
            property.name.getText(sourceFile) === "timeout" &&
            !(ts.isPropertyAssignment(property) && /^(?:0|undefined|null)$/.test(property.initializer.getText(sourceFile))),
        );
      if (!timeout)
        findings.push({
          file,
          line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
          message: "Packed-consumer Bun.spawn/spawnSync needs an explicit timeout; prefer the bounded packed-consumer helpers (#5360).",
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

export const rule: Rule = {
  name: "packed-consumer-processes",
  description: "Packed-consumer commands cannot block a shard without a deadline",
  run: async ({ workspaceRoot }) =>
    [
      ...packageFolders(workspaceRoot)
        .map((folder) => relative(workspaceRoot, join(folder, "scripts/check-packed-consumer.ts")))
        .filter((file) => existsSync(join(workspaceRoot, file))),
      "scripts/fixtures/packed-consumer-command.ts",
      "scripts/fixtures/packed-consumer-infrastructure.ts",
      "scripts/check-cloud-packed-consumer.ts",
    ].flatMap((file) => checkPackedConsumerProcessesSource(file, readFileSync(join(workspaceRoot, file), "utf8"))),
};
