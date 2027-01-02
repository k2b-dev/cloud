import { basename, resolve } from "node:path";
import { ownerlessGuard } from "./ownerless-guard";

/** Compile a hydratable fixture, with Solid's strict development checks in the browser unless it is built as it ships. */
const buildEntry = async (entry: string, mode: "ssr" | "dom" | "modules" | "shipped") => {
  const generate = mode === "ssr" ? "ssr" : "dom";
  const { transformAsync } = await import("@babel/core");
  const typescript = (await import("@babel/preset-typescript")).default;
  const solid = (await import("babel-preset-solid")).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, entry)],
    target: generate === "ssr" ? "bun" : "browser",
    format: mode === "dom" || mode === "shipped" ? "iife" : "esm",
    ...(mode === "shipped" && { minify: true, define: { "process.env.NODE_ENV": '"production"' } }),
    ...(mode === "modules" && { splitting: true, metafile: true, naming: { entry: "[name].js", chunk: "[name]-[hash].js" } }),
    conditions: generate === "ssr" ? [] : mode === "shipped" ? ["browser"] : ["browser", "development"],
    plugins: [
      {
        name: "v2-entry",
        setup(builder) {
          builder.onLoad({ filter: /\.[jt]sx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate, hydratable: true }]],
            });
            if (!result?.code) throw new Error(`Could not transform ${path}`);
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, `${entry} bundle failed`);
  return build;
};

/** A server module or one self-contained browser script for a fixture in `packages/ui/test`. */
export const bundleV2Entry = async (entry: string, generate: "ssr" | "dom"): Promise<string> => {
  const build = await buildEntry(entry, generate);
  // the browser's bundle fails its test on a computation without an owner
  return generate === "dom" ? ownerlessGuard + (await build.outputs[0]!.text()) : build.outputs[0]!.text();
};

/** One browser script as an application ships it, for a fixture that measures time. `entry` may be the path of another checkout's. */
export const shippedV2Entry = async (entry: string): Promise<string> => (await buildEntry(entry, "shipped")).outputs[0]!.text();

/** Keep dynamic imports separate so a test can delay or refuse the real request for one control. */
export const splitV2Entry = async (entry: string) => {
  const build = await buildEntry(entry, "modules");
  if (!build.metafile) throw new Error(`Missing module graph for ${entry}`);
  const outputs = new Map(Object.entries(build.metafile.outputs).map(([path, output]) => [basename(path), output]));
  const scripts = new Map(await Promise.all(build.outputs.map(async (output) => [basename(output.path), await output.text()] as const)));
  return { outputs, scripts };
};
