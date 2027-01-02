import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { packageRoots, siteRoots } from "../workspace";
import { isTestFile, listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** The files of the icon font as the build of a stylesheet names them to leave them out of it. */
const leftOut = "./tabler-icons-*.woff2";

/** Whether a stylesheet takes in the icon preset of `@k2b/ui`, by itself or with everything else. */
export const importsIconFont = (css: string): boolean =>
  /@import\s+(?:url\()?["']@k2b\/ui\/(?:icons\/tabler|global|elements)\.css["']/.test(css.replace(/\/\*[\s\S]*?\*\//g, ""));

/** Whether a build script keeps the icon font out of the stylesheets it writes. */
export const leavesIconFontOut = (source: string): boolean => /\bexternal:\s*\[[^\]]*\]/.exec(source)?.[0].includes(leftOut) === true;

/**
 * Tabler divides its font into about fifty files, and a page loads those whose icons it shows. Bun writes files below
 * about 128 KB into the stylesheet. The build of the speedtest site did so with every part, and its page stayed blank
 * more than five seconds longer on a phone (#7391). A site that leaves the files out must also copy them beside its
 * stylesheet; the build test of each site asks for them.
 */
export const rule: Rule = {
  name: "icon-font-files",
  description: "A build whose stylesheet takes in the icon preset of @k2b/ui leaves the font files out of it",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const dir of [...packageRoots, ...siteRoots, "apps/cloud/docs"])
      for (const path of listFiles(join(workspaceRoot, dir), /\.css$/)) {
        const file = relative(workspaceRoot, path);
        if (file.includes("node_modules/") || !importsIconFont(readFileSync(path, "utf8"))) continue;
        let owner = dirname(path);
        while (owner !== workspaceRoot && !existsSync(join(owner, "package.json"))) owner = dirname(owner);
        const builds = listFiles(owner, sourceFilePattern).filter((source) => !isTestFile(source) && !source.includes("/node_modules/"));
        if (!builds.some((source) => leavesIconFontOut(readFileSync(source, "utf8"))))
          findings.push({
            file,
            message: `takes in the icon font of @k2b/ui, and no build of ${relative(workspaceRoot, owner)} leaves its files out; add external: ["${leftOut}"] to the build of this stylesheet and copy the files beside it`,
          });
      }
    return findings;
  },
};
