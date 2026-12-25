import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createConfig, type SsrOptions, type SsrResult } from "@k2b/ssr";

/** Register the same island-aware compiler in every server-rendering test. Local Bun.build plugins stay local. */
export function registerSsrTestPlugin<T extends object = object>(options: SsrOptions<T>): SsrResult<T>;
export function registerSsrTestPlugin<T extends Pick<SsrResult<object>, "plugin">>(config: T): T;
export function registerSsrTestPlugin(options: SsrOptions | Pick<SsrResult<object>, "plugin">) {
  // The plugin looks for islands in every folder below its root, and the folders of others in there may be unreadable.
  if ("rootDir" in options && options.rootDir && resolve(options.rootDir) === resolve(tmpdir()))
    throw new Error("registerSsrTestPlugin: use a folder of the test's own (mkdtemp) as rootDir, not the whole temporary folder.");
  const config = "plugin" in options ? options : createConfig(options);
  Bun.plugin(config.plugin());
  return config;
}
