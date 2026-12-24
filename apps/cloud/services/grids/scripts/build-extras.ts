/** Bundles the server-side SQLite subprocesses (transfer rebuild, SQL console check); invoked by the public Cloud build. */
import { resolve } from "node:path";

if (process.argv.includes("--help")) {
  console.log("Build the Grids SQLite workers. Invoked by the Cloud build with DIST_DIR set.");
} else {
  const dist = process.env.DIST_DIR;
  if (!dist) throw new Error("The Cloud build must set DIST_DIR.");
  for (const name of ["transfer-rebuild.worker.js", "sql-check.worker.js"]) {
    const result = await Bun.build({
      entrypoints: [resolve(import.meta.dir, "../src/assets", name)],
      target: "bun",
      outdir: resolve(dist, "assets"),
      naming: name,
    });
    if (!result.success) throw new Error(`${name} build failed: ${result.logs.join("\n")}`);
  }
}
