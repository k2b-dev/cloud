import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { packageRoots } from "../workspace";
import { listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** Tests, and the servers, pages and harnesses that browser tests share. */
const testFile = /\.(?:test|spec)\.tsx?$|(?:[.-](?:fixture|harness|suite|server|page)|-browser)\.tsx?$|\/test\/.*\.tsx?$/;

/** Files whose subject is the font itself. */
const about: Record<string, string> = {
  "packages/cloud/scripts/tabler-drawings.test.ts": "compares the font with the single drawings",
  "packages/ui/scripts/tabler-fonts.test.ts": "tests the build of the icon sheet",
  "packages/ui/src/icons/tabler-filled-aliases.test.ts": "compares code points with Tabler's sheet",
  "apps/cloud/services/core/scripts/tabler-assets.test.ts": "tests what Core serves",
  "apps/cloud/services/core/scripts/tabler-font.browser.test.ts": "tests what Core serves",
  "apps/cloud/services/core/scripts/icon-font.test-fixture.ts": "takes away the font files that an update replaces",
  "apps/tools/src/tools/pdf/pdf.browser.test.ts": "embeds a font file in a PDF",
};

/** The lines of a test source that take one font file of the icon sheet, or the font of the npm package. */
export const findPartialIconFonts = (source: string): number[] =>
  source.split("\n").flatMap((line, index) => {
    const fromPackage = line.includes("@tabler/icons-webfont");
    // a pattern for one font address, without the `g` that would find every one
    const oneAddress = [...line.matchAll(/\/((?:\\.|[^/\\\n])*woff2(?:\\.|[^/\\\n])*)\/([a-z]*)/g)].some(
      ([, pattern, flags]) =>
        !flags!.includes("g") && (pattern!.includes("tabler-icons") ? /tabler-icons-\[/.test(pattern!) : /^url\\\(/.test(pattern!)),
    );
    return fromPackage || (oneAddress && source.includes("tabler")) ? [index + 1] : [];
  });

/**
 * Tabler divides its font into about fifty files. A fixture that served only the first one answered 404 for the others,
 * and WebKit then tried every other file, one after the other, with a new layout after each. Three dashboard tests timed
 * out, and the icons stayed on an old version for it (#7391). `packages/ui/test/icon-font.ts` serves the font as people get it.
 */
export const rule: Rule = {
  name: "test-icon-font",
  description: "Browser tests serve every file of the icon font, through packages/ui/test/icon-font.ts",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const dir of [...packageRoots, "tests", "scripts/fixtures"])
      for (const path of listFiles(join(workspaceRoot, dir), sourceFilePattern)) {
        const file = relative(workspaceRoot, path);
        if (file.includes("node_modules/") || !testFile.test(file) || about[file]) continue;
        for (const line of findPartialIconFonts(readFileSync(path, "utf8")))
          findings.push({
            file,
            line,
            message:
              "serves a part of the icon font, or the font of the npm package; use iconSheet and iconFontFile from packages/ui/test/icon-font.ts",
          });
      }
    return findings;
  },
};
