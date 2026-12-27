import { readFileSync } from "node:fs";

/**
 * Macros that the build runs: they put what a worker needs into the code of the page as text, so the worker starts from
 * a `blob:` address. Such a worker keeps the content security policy of the page and cannot send anything either; one
 * that loads from a file of the site would have no policy at all.
 */

/** The bundle of `pdf.worker.ts`, with `@k2b/stdlib/pdf` and its library. */
export function workerSource() {
  const build = Bun.spawnSync([
    process.execPath,
    "build",
    `${import.meta.dir}/pdf.worker.ts`,
    "--target=browser",
    "--minify",
    "--format=esm",
  ]);
  if (!build.success) throw new Error(build.stderr.toString());
  return build.stdout.toString();
}

/** The two decoders pdf.js needs for scanned pages (JBIG2 and JPEG 2000), as base64 text. */
export function decoders(): Record<string, string> {
  const read = (name: string) => readFileSync(Bun.resolveSync(`pdfjs-dist/wasm/${name}.wasm`, import.meta.dir)).toString("base64");
  return { "jbig2.wasm": read("jbig2"), "openjpeg.wasm": read("openjpeg") };
}
