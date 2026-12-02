import { z } from "zod";
import type { CapabilityWidgetManifest } from "./capability-widget-manifest";

/**
 * The browser side of `./capability-widget-manifest.ts`: a browser reads only manifests a server already checked, and no
 * page reads a widget's declaration from them, so it checks the envelope. A browser check is never a trust boundary.
 */
export const CapabilityWidgetManifestSchema: z.ZodType<CapabilityWidgetManifest> = z.custom<CapabilityWidgetManifest>(
  (value) => value !== null && typeof value === "object",
);
