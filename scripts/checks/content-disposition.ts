import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { workspacePackages } from "../workspace";
import { isTestFile, listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** The one place that writes a name into the header. */
const platform = "packages/cloud/src/server/content-disposition.ts";

/**
 * A `filename=` or `filename*=` parameter whose value is interpolated into a template or joined with `+`. It follows the
 * `;` of a header or starts a string, which tells it apart from a column named `filename` in SQL.
 */
const builtName = /(?<=[;"'`]\s*)filename\*?=(?:\\?["']|UTF-8'')*[^"`;\n]*(?:\$\{|["'`]\s*\+)/gi;

/** The parts of a mail and of a form upload carry a file name by other rules. */
const otherFormat = /Content-Disposition:|form-data/;

/** Lines of `source` that put a name into a `Content-Disposition` value by hand. */
export const handWrittenDispositions = (source: string): number[] =>
  [...source.matchAll(builtName)].flatMap((match) => {
    const line = source.slice(0, match.index).split("\n").length;
    return otherFormat.test(source.split("\n")[line - 1] ?? "") ? [] : [line];
  });

/**
 * A header holds only Latin-1, so a name put into it by hand fails the download for a dash or an emoji, and a quote in
 * the name ends it early. `contentDisposition` of `@k2b/cloud/server` writes every name.
 */
export const rule: Rule = {
  name: "content-disposition",
  description: "A file name gets into a Content-Disposition header only through contentDisposition",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const folder of workspacePackages(workspaceRoot))
      for (const file of listFiles(join(workspaceRoot, folder), sourceFilePattern).sort()) {
        const path = relative(workspaceRoot, file);
        const inner = relative(join(workspaceRoot, folder), file);
        if (path === platform || isTestFile(path) || path.includes("/_fixtures/") || /^(?:test|scripts|bench)\//.test(inner)) continue;
        for (const line of handWrittenDispositions(readFileSync(file, "utf8")))
          findings.push({ file, line, message: "write the header with contentDisposition from @k2b/cloud/server" });
      }
    return findings;
  },
};
