/** Trusted child role. Source is parsed/bundled, never imported into this Bun process. */

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CodeCheckRequest, CodeVersionManifest } from "../src/code/checker-contract";
import { resolveLocal } from "../src/code/checker-imports";

export type CodeBundleRequest = CodeCheckRequest & {
  entrypoints: CodeVersionManifest["entrypoints"];
  hostSource: string;
  imports: Record<string, string[]>;
};

if (Bun.argv.includes("--help")) {
  console.log("Usage: bun --no-env-file code-check-worker.ts analyze|bundle REQUEST_JSON");
} else {
  const requestPath = Bun.argv[3]!;
  const request: CodeBundleRequest = JSON.parse(await readFile(requestPath, "utf8"));
  if (Bun.argv[2] === "analyze") {
    // Keep this a separate image file: inlining it lifts its external compiler import into the bundle role too.
    const analysisPath = join(import.meta.dir, import.meta.path.endsWith(".ts") ? "code-check-analysis.ts" : "check-analysis.js");
    const { analyzeCode, prepareCodeBundle }: typeof import("./code-check-analysis") = await import(analysisPath);
    const analysis = analyzeCode(request);
    if (!analysis.diagnostics.length) {
      // Prepare while this process already has TypeScript loaded. The bundle phase needs no compiler.
      const prepared = prepareCodeBundle(request, analysis.entrypoints);
      await writeFile(requestPath, JSON.stringify(prepared));
    }
    console.log(JSON.stringify(analysis));
  } else if (Bun.argv[2] === "bundle") {
    const modules = new Set<string>();
    const build = await Bun.build({
      entrypoints: ["code:host"],
      target: "browser",
      jsx: { runtime: "classic", factory: "jsx" },
      format: "esm",
      splitting: false,
      plugins: [
        {
          name: "code-virtual-files",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              if (args.path === "code:entry") return { path: request.entry, namespace: "code" };
              if (args.path === "code:host" || args.path === "@sdk") return { path: args.path, namespace: "code" };
              const name = resolveLocal(args.path, args.importer === "code:entry" ? request.entry : args.importer, request.files);
              if (!name) throw new Error("code_import_forbidden");
              return { path: name, namespace: "code" };
            });
            builder.onLoad({ filter: /.*/, namespace: "code" }, (args) => {
              const name = args.path === "code:entry" ? request.entry : args.path;
              if (name === "code:host") return { contents: request.hostSource, loader: "js" };
              if (name === "@sdk") return { contents: request.sdk.runtime, loader: "js" };
              modules.add(name);
              const contents = request.files[name];
              const dependencies = request.imports[name];
              if (contents === undefined || dependencies === undefined) throw new Error("code_missing_source");
              // Bun elides unused TS value imports in virtual namespaces even with verbatimModuleSyntax.
              // Explicit side-effect imports preserve the same ESM dependency order used by analysis.
              const prefix = dependencies.map((specifier) => `import ${JSON.stringify(specifier)};`).join("");
              const preserved = contents.replace(/^(#![^\n]*(?:\n|$))?/, (shebang) => `${shebang}${prefix}`);
              return { contents: preserved, loader: name.endsWith(".tsx") ? "tsx" : "ts" };
            });
          },
        },
      ],
    });
    if (!build.success || build.outputs.length !== 1) throw new Error("code_bundle_failed");
    const bundle = await build.outputs[0]!.text();
    if (Buffer.byteLength(bundle) > (request.limits?.bundleBytes ?? 0)) throw new Error("code_bundle_limit");
    console.log(JSON.stringify({ bundle, modules: [...modules] }));
  } else throw new Error("code_check_unknown_role");
}
