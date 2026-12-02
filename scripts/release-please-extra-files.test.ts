import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Generic } from "release-please/build/src/updaters/generic";
import { Version } from "release-please/build/src/version";

const root = resolve(import.meta.dir, "..");
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The generic extra files of one release-please package, as repository paths. */
async function genericExtraFiles(packagePath: string): Promise<string[]> {
  const config: unknown = JSON.parse(await readFile(join(root, "release-please-config.json"), "utf8"));
  const entry = isRecord(config) && isRecord(config.packages) ? config.packages[packagePath] : undefined;
  const files = isRecord(entry) && Array.isArray(entry["extra-files"]) ? entry["extra-files"] : [];
  return files.flatMap((file) => {
    const path = typeof file === "string" ? file : isRecord(file) && file.type === "generic" ? file.path : undefined;
    if (typeof path !== "string") return [];
    // A leading slash names a repository path; otherwise the path is relative to the package (strategies/base.js addPath).
    return [path.startsWith("/") ? path.replace(/^\/+/, "") : `${packagePath}/${path}`];
  });
}

// Grids stamps the stdlib release on every issued financial document. A hand-kept copy of the
// version stayed behind in the release PR that bumped stdlib, so its tests failed there (#4103).
test("the npm-stdlib release bumps the stdlib version that Grids stamps on issued documents", async () => {
  const stamp = "packages/grids/src/document-profiles/stdlib-version.ts";
  expect(await genericExtraFiles("packages/stdlib")).toContain(stamp);
  const updated = new Generic({ version: Version.parse("9.8.7") }).updateContent(await readFile(join(root, stamp), "utf8"));
  expect(updated).toContain('export const stdlibVersion = "9.8.7";');
});
