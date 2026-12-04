import type { z } from "zod";
import { CloudResourceHrefSchema, CloudResourceReferenceSchema } from "../contracts/capabilities";

/** A provider reader's current presentation; neither this snapshot nor its routes grant access. */
export const CloudAiPresentedResourceSchema = CloudResourceReferenceSchema.extend({
  title: CloudResourceReferenceSchema.shape.title.unwrap(),
  href: CloudResourceHrefSchema,
  /** Optional provider route rendered with PanelLayout, never a full application shell. */
  frameHref: CloudResourceHrefSchema.optional(),
}).strict();
export type CloudAiPresentedResource = z.infer<typeof CloudAiPresentedResourceSchema>;
