import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { launchBrowser } from "../../../../../../packages/ui/test/browser";
import { testVariants } from "./preview.browser-fixture";
import { serveSite, showcases } from "./site.browser-fixture";

// Every example file at once: a new one needs no test of its own. Each variant renders on a wide screen and a phone
// without an error and without scrolling sideways, and its code compiles. What people operate renders in
// control-examples.browser.test.ts, the charts in charts-showcase.browser.test.ts.
const { variantSlug, variantValues } = await import("./values");
const { showcaseTemplates } = await import("../topics/build-results");
const { printCode } = await import("./code/template");
const variants = Object.entries(showcases).flatMap(([slug, item]) => Object.keys(item.variants).map((name) => ({ slug, item, name })));

test("every file under components is listed and has a template", () => {
  const files = readdirSync(join(import.meta.dir, "components"))
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => file.slice(0, -".tsx".length))
    .sort();
  expect(Object.keys(showcases).sort()).toEqual(files);
  expect(Object.keys(showcaseTemplates).sort()).toEqual(files);
});

test("the code of every variant compiles", async () => {
  const ts = (await import("@typescript/typescript6")).default;
  const config = resolve(import.meta.dir, "../../../tsconfig.json");
  const parsed = ts.getParsedCommandLineOfConfigFile(
    config,
    { noEmit: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  )!;
  const files = new Map(
    variants.map(({ slug, item, name }) => [
      join(import.meta.dir, "code", `${slug}.${variantSlug(name)}.generated.tsx`),
      printCode(showcaseTemplates[slug]!, variantValues(item, name), item.defaults ?? {}),
    ]),
  );
  const host = ts.createCompilerHost(parsed.options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (file) => files.has(file) || fileExists(file);
  host.readFile = (file) => files.get(file) ?? readFile(file);
  host.getSourceFile = (file, ...rest) => {
    const code = files.get(file);
    return code === undefined ? getSourceFile(file, ...rest) : ts.createSourceFile(file, code, rest[0]);
  };
  const program = ts.createProgram({ rootNames: [...files.keys()], options: parsed.options, host });
  const problems = [...files.keys()].flatMap((file) => {
    const source = program.getSourceFile(file)!;
    return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].map(
      (found) => `${file.split("/").at(-1)}: ${ts.flattenDiagnosticMessageText(found.messageText, " ")}`,
    );
  });
  expect(problems).toEqual([]);
}, 120_000);

testVariants("components", showcases, serveSite(launchBrowser));
