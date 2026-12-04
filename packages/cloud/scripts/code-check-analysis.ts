/** Compiler-only preparation, built separately so the bundle worker never loads TypeScript. */
import ts from "@typescript/typescript6";
import { runtimeModuleSpecifiers } from "../src/code/checker-analysis";
import { codeCheckHostSource } from "../src/code/checker-bundle-source";
import type { CodeCheckRequest, CodeVersionManifest } from "../src/code/checker-contract";
import type { CodeBundleRequest } from "./code-check-worker";

export { analyzeCode } from "../src/code/checker-analysis";

/** Prepare trusted bundle inputs without changing the source or its runtime import order. */
export function prepareCodeBundle(request: CodeCheckRequest, entrypoints: CodeVersionManifest["entrypoints"]): CodeBundleRequest {
  return {
    ...request,
    entrypoints,
    hostSource: codeCheckHostSource(entrypoints, request.sdk.manifest.mode === "code_run"),
    imports: Object.fromEntries(
      Object.entries(request.files).map(([name, source]) => [
        name,
        runtimeModuleSpecifiers(ts.createSourceFile(name, source, ts.ScriptTarget.ESNext, false)),
      ]),
    ),
  };
}
