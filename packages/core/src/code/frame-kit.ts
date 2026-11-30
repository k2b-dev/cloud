import { resolve } from "node:path";
import type { CodeFrameKit } from "@k2b/cloud/code";
import { coreSettings, logger } from "@k2b/cloud/services";
import { publicCloudOrigin } from "@k2b/cloud/shared";
import { z } from "zod";

const ManifestSchema = z.strictObject({ css: z.string(), stdlib: z.string(), finance: z.string(), chart: z.string() });
let manifest: Promise<z.infer<typeof ManifestSchema> | null> | undefined;
let warned = false;

/**
 * The kit files of this Core build (`scripts/code-kit-assets.ts`), read once: their names change only with a build.
 * Without them a page still works, unstyled and without stdlib or charts, and the log says why.
 */
const readManifest = () =>
  (manifest ??= Bun.file(resolve(process.cwd(), "public/code-kit/manifest.json"))
    .json()
    .then((value: unknown) => ManifestSchema.parse(value))
    .catch((error: unknown) => {
      // Asked again next time, so a kit built after start is found; said once.
      if (!warned)
        logger("core:code-page-kit").warn("Code page kit is missing; pages render without it", {
          error: error instanceof Error ? error.message : String(error),
        });
      warned = true;
      manifest = undefined;
      return null;
    }));

/** The kit for a page's frame, as absolute URLs of the public Cloud origin (`app.url`). */
export async function codeFrameKit(): Promise<CodeFrameKit | null> {
  const files = await readManifest();
  if (!files) return null;
  const origin = publicCloudOrigin(await coreSettings.get<string>("app.url"));
  const url = (file: string) => `${origin}/public/code-kit/${encodeURIComponent(file)}`;
  return { origin, css: url(files.css), stdlib: url(files.stdlib), finance: url(files.finance), chart: url(files.chart) };
}
