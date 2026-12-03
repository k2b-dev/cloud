/** Bundles the server-side SQLite rebuild subprocess; invoked by the public Cloud build. */
import { resolve } from "node:path";

if (process.argv.includes("--help")) {
  console.log("Build the Grids transfer worker. Invoked by the Cloud build with DIST_DIR set.");
} else {
  const dist = process.env.DIST_DIR;
  if (!dist) throw new Error("The Cloud build must set DIST_DIR.");
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../src/assets/transfer-rebuild.worker.js")],
    target: "bun",
    outdir: resolve(dist, "assets"),
    naming: "transfer-rebuild.worker.js",
  });
  if (!result.success) throw new Error(`Transfer worker build failed: ${result.logs.join("\n")}`);
}
