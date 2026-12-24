import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "@typescript/typescript6";

test("the site and its production build check sources, including after an island build", () => {
  const site = resolve(import.meta.dir, "..");
  const fixture = mkdtempSync(join(tmpdir(), "docs-inputs-"));
  try {
    mkdirSync(join(fixture, "src/_ssr"), { recursive: true });
    writeFileSync(join(fixture, "src/server.tsx"), "");
    writeFileSync(join(fixture, "src/_ssr/asset.ts"), "");
    for (const name of ["tsconfig.json", "tsconfig.build.json"]) {
      // Resolve the real configuration and its parents. Only the directory listing comes from the fixture.
      const project = ts.getParsedCommandLineOfConfigFile(
        join(site, name),
        {},
        {
          ...ts.sys,
          readDirectory: (_, ...args) => ts.sys.readDirectory(fixture, ...args),
          onUnRecoverableConfigFileDiagnostic: (error) => {
            throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
          },
        },
      );
      expect(project?.fileNames, name).toEqual([join(fixture, "src/server.tsx")]);
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
