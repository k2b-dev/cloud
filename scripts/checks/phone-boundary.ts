import { readFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "@typescript/typescript6";
import { inPackageFolder } from "../workspace";
import { isTestFile, listPackageFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

// The phone is every window below 64rem (1024 px): the Cloud shell, @k2b/ui v1 and v2, and every app switch there
// together. A layer with a phone boundary of its own lays out half a phone beside the other half, as the former
// 768 px boundary did between 768 and 1023 px. Container queries describe a host, not the window, and stay free.
const old = String.raw`(?:48rem|47\.99\d*rem|768px|767(?:\.\d+)?px)`;
const condition = new RegExp(String.raw`\(\s*(?:(?:min|max)-width\s*:\s*${old}|width\s*[<>]=?\s*${old})\s*\)`, "i");
const withoutContainers = (text: string) => text.replace(/@container\b[^{]*/g, "");
const inScope = (file: string) =>
  inPackageFolder(file, "src") &&
  /\.(?:css|ts|tsx)$/.test(file) &&
  !isTestFile(file) &&
  !/\.(?:test|spec)\.css$/.test(file) &&
  !/\.(?:browser-(?:harness|fixture|suite))\./.test(file) &&
  !/(?:^|\/)(?:dist|__tests__|test|tests)\//.test(file);

export const checkPhoneBoundarySource = (file: string, source: string): Finding[] => {
  if (!inScope(file)) return [];
  const findings: Finding[] = [];
  const add = (position: number, detail: string) =>
    findings.push({
      file,
      line: source.slice(0, position).split("\n").length,
      message: `${detail.replace(/\s+/g, " ").trim()} keeps the old phone boundary; the phone is every window below 64rem (1024 px).`,
    });
  if (file.endsWith(".css")) {
    const css = source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
    for (const match of css.matchAll(/@media\b([^{};]+)\{/g)) if (condition.test(match[1]!)) add(match.index, `@media ${match[1]!}`);
    return findings;
  }
  const { sourceFile: parsed, findings: unparsed } = parseSource(file, source);
  findings.push(...unparsed.map((finding) => ({ ...finding, file })));
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      if (condition.test(withoutContainers(node.text))) add(node.getStart(parsed), node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return findings;
};

export const rule: Rule = {
  name: "phone-boundary",
  description: "Every viewport phone query uses the one phone boundary, 64rem (1024 px)",
  run: async ({ workspaceRoot }) =>
    listPackageFiles(workspaceRoot, /\.(?:css|ts|tsx)$/)
      .sort()
      .flatMap((path) => {
        const file = relative(workspaceRoot, path);
        return inScope(file)
          ? checkPhoneBoundarySource(file, readFileSync(path, "utf8")).map((finding) => ({ ...finding, file: path }))
          : [];
      }),
};
