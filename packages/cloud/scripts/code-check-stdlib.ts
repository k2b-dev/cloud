/** Prepare platform-owned libraries once, while building the runner image. */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import ts from "@typescript/typescript6";
import { z } from "zod";
import { CODE_LIBRARY_IMPORTS } from "../src/code/checker-imports";

export async function buildCodeStdlib(destination: string) {
  const entry = Bun.resolveSync("@k2b/stdlib", import.meta.dir);
  const source = dirname(entry);
  const compiler = join(
    dirname(
      Bun.resolveSync(
        `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
        dirname(Bun.resolveSync("typescript/package.json", import.meta.dir)),
      ),
    ),
    "lib/tsc",
  );
  const types = join(destination, "types");
  await mkdir(types, { recursive: true });
  const child = Bun.spawn(
    [
      compiler,
      "--ignoreConfig",
      "--strict",
      "--declaration",
      "--emitDeclarationOnly",
      "--target",
      "esnext",
      "--module",
      "preserve",
      "--moduleResolution",
      "bundler",
      "--skipLibCheck",
      "--types",
      "bun",
      "--rootDir",
      source,
      "--outDir",
      types,
      ...Object.keys(CODE_LIBRARY_IMPORTS).map((name) => Bun.resolveSync(name, import.meta.dir)),
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (exit !== 0) throw new Error(`Could not prepare stdlib declarations: ${stdout}${stderr}`);
  // Close the declaration graph at image build time. Rewrite peer imports to staged
  // relative files so neither checker needs the workspace or npm resolution at runtime.
  const options: ts.CompilerOptions = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.Preserve,
    types: [],
    strict: true,
    skipLibCheck: true,
  };
  const resolveType = (name: string, containing: string) =>
    ts.resolveModuleName(
      name,
      containing.startsWith(`${types}/`) && !name.startsWith(".") ? join(source, relative(types, containing)) : containing,
      options,
      ts.sys,
    ).resolvedModule;
  const host = ts.createCompilerHost(options);
  host.resolveModuleNames = (names, containing) => names.map((name) => resolveType(name, containing));
  const program = ts.createProgram(
    Object.values(CODE_LIBRARY_IMPORTS).map((name) => join(types, name)),
    options,
    host,
  );
  const sources = program.getSourceFiles().filter((file) => !program.isSourceFileDefaultLibrary(file));
  const names = new Map(
    sources.map((file) => {
      const name = file.fileName.startsWith(`${types}/`)
        ? relative(types, file.fileName)
        : `peers/${file.fileName.slice(file.fileName.lastIndexOf("/node_modules/") + 14)}`;
      if (name.startsWith("../") || (!file.fileName.startsWith(`${types}/`) && !file.fileName.includes("/node_modules/")))
        throw new Error(`Unstaged library type: ${file.fileName}`);
      return [file.fileName, name];
    }),
  );
  const declarations: Record<string, string> = {};
  for (const file of sources) {
    const name = names.get(file.fileName)!;
    const replacements: { start: number; end: number; value: string }[] = [];
    function visit(node: ts.Node) {
      const literal =
        ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
          ? node.moduleSpecifier
          : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
            ? node.argument.literal
            : undefined;
      if (literal && ts.isStringLiteral(literal)) {
        const target = resolveType(literal.text, file.fileName)?.resolvedFileName;
        const staged = target && names.get(target);
        if (!staged) throw new Error(`Unresolved library type: ${literal.text} in ${name}`);
        let path = relative(dirname(name), staged);
        if (!path.startsWith(".")) path = `./${path}`;
        replacements.push({ start: literal.getStart(file), end: literal.getEnd(), value: JSON.stringify(path) });
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
    let text = file.text;
    for (const change of replacements.sort((a, b) => b.start - a.start))
      text = text.slice(0, change.start) + change.value + text.slice(change.end);
    declarations[name] = text;
  }
  for (const [name, text] of Object.entries(declarations)) {
    await mkdir(dirname(join(types, name)), { recursive: true });
    await writeFile(join(types, name), text);
  }
  const runtime: Record<string, string> = {};
  for (const name of Object.keys(CODE_LIBRARY_IMPORTS)) {
    const built = await Bun.build({
      entrypoints: [Bun.resolveSync(name, import.meta.dir)],
      target: "browser",
      format: "esm",
      minify: true,
    });
    if (!built.success || built.outputs.length !== 1) throw new Error(`Could not bundle ${name}: ${built.logs.join("\n")}`);
    runtime[name] = await built.outputs[0]!.text();
  }
  const { version } = z.object({ version: z.string() }).parse(await Bun.file(join(source, "../package.json")).json());
  const library = { version, declarations, runtime };
  await writeFile(join(destination, "stdlib.json"), JSON.stringify(library));
  return library;
}

if (import.meta.main) {
  if (Bun.argv.includes("--help"))
    console.log(
      "Usage: bun code-check-stdlib.ts OUTPUT_DIRECTORY\nPrepare the platform's allowed stdlib runtimes and declarations for the Code checker.",
    );
  else {
    const destination = Bun.argv[2];
    if (!destination) throw new Error("An output directory is required");
    const library = await buildCodeStdlib(resolve(destination));
    console.log(
      JSON.stringify({
        version: library.version,
        runtimeBytes: Object.fromEntries(Object.entries(library.runtime).map(([name, text]) => [name, Buffer.byteLength(text)])),
        declarationFiles: Object.keys(library.declarations).length,
      }),
    );
  }
}
