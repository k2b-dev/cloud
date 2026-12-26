import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The two scripts of the maintenance page, by the file of the mini game they start from. */
const ENTRIES = { offer: "offer-entry.ts", game: "entry.ts" } as const;
export type ScriptName = keyof typeof ENTRIES;
/** Its name in the image. */
export const scriptAsset = (name: ScriptName): string => `maintenance-${name}.js`;

/** One minified script without imports, from the mini game's source. */
export const bundleMaintenanceScript = async (name: ScriptName): Promise<string> => {
  const source = dirname(fileURLToPath(import.meta.resolve("@k2b/cloud/maintenance-game")));
  const built = await Bun.build({
    entrypoints: [resolve(source, ENTRIES[name])],
    target: "browser",
    format: "iife",
    minify: true,
    // Bun reads the environment into a browser bundle unless told not to; this one is public.
    env: "disable",
  });
  const [script] = built.outputs;
  if (!built.success || !script) throw new AggregateError(built.logs, `Could not bundle the script "${name}".`);
  return (await script.text()).trim();
};
